// A file being imported, CSV or OFX. It waits here, in the vault host,
// between being chosen and being imported; the page sees only what it needs
// to decide. It is dropped when imported, when another file is chosen, and
// whenever the vault locks or unlocks.
import { randomUUID } from 'node:crypto'
import type { ImportRequest } from '../../shared/api'
import {
  type FileProblem,
  type ImportFile,
  type ImportPreview,
  type Mapping,
  type PreviewBalance,
  type PreviewRow,
  type RowError,
  type Unmatched,
} from '../../shared/imports'
import { isoDate } from '../../shared/dates'
import type { Checked } from '../../shared/ipc'
import type { BalanceCheck } from '../../shared/ledger'
import type { Currency } from '../../shared/money'
import { mapping as mappingSchema } from '../../shared/schemas'
import { askFirst, balanceOn, keepCheck, matches } from '../ledger/checks'
import { firstRule, listRules } from '../ledger/rules'
import { pairTransfers } from '../ledger/transfers'
import type { Db } from '../vault/database'
import { bankBalances, feesLeft, readRows, type StatedBalance } from './balance'
import {
  below,
  FileError,
  joinOverflow,
  MAX_ROWS,
  readTable,
  type Row,
  type Table,
} from './csv'
import { classify, type IncomingRow } from './dedup'
import { cleanText } from '../clean-text'
import { amountChoice, foreignCell } from './mapping'
import { readOfx, readOfxRow, type OfxFile } from './ofx'
import {
  datesOf,
  detectLayout,
  HEAD_ROWS,
  writesDayFirst,
  type Layout,
} from './templates'
import { dateQuestion, fittingOrders, parseBankAmount } from './values'

type Failure<Reason> = { ok: false; reason: Reason }

type Source =
  | { kind: 'csv'; table: Table; layout: Layout | null }
  | ({ kind: 'ofx' } & OfxFile)

interface Pending {
  id: string
  fileName: string
  bytes: Uint8Array
  source: Source
  /** Whether the bank is known to write the day first. */
  dayFirst: boolean
  /** The request last previewed: rows are chosen by index within it. */
  previewed: string | null
}

type Incoming = IncomingRow & { line: number }

/** The rows of the file for the accounts chosen, and the rows that cannot be imported. */
interface Read {
  incoming: Incoming[]
  errors: RowError[]
  /** The accounts given a row that cannot be imported. */
  unreadable: Set<number>
  /** The bank's balance for each account, for files that state one. */
  stated: StatedBalance[]
  balanceSign: ImportPreview['balanceSign']
  unposted: string[]
  amounts: ImportPreview['amounts']
  fees: ImportPreview['fees']
}

/** The settings that decide which row has which index, and its status. */
const requestKey = (request: ImportRequest) =>
  JSON.stringify([
    request.encoding,
    mappingSchema.parse(request.mapping),
    request.targets.map((target) => [target.key, target.accountId]),
  ])

/** The first row as a key for the columns the user chose for its file. */
const signatureOf = (header: Row | undefined) =>
  (header?.cells ?? [])
    .map((cell) => cleanText(cell).toLowerCase())
    .join('\u001f')

function remembered(db: Db, header: Row | undefined): Mapping | null {
  const row = db
    .prepare<[string], { mapping: string }>(
      'SELECT mapping FROM import_mappings WHERE signature = ?',
    )
    .get(signatureOf(header))
  if (!row) return null
  try {
    const parsed = mappingSchema.safeParse(JSON.parse(row.mapping))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

const sameColumns = (a: Mapping, { dateOrder, skip, ...b }: Mapping) =>
  JSON.stringify(mappingSchema.parse({ ...a, dateOrder, skip })) ===
  JSON.stringify(mappingSchema.parse({ ...b, dateOrder, skip }))

/**
 * Remembers columns the user changed for a file with a header, so the next
 * file with that header opens with them; choosing the detected ones forgets.
 * The order of day and month in it is not used again (D072).
 */
function rememberMapping(
  db: Db,
  { table, layout }: { table: Table; layout: Layout | null },
  mapping: Mapping,
): void {
  if (!mapping.header) return
  // The lines above the table are the file's own.
  const { skip, ...kept } = mapping
  const signature = signatureOf(below(table.rows, skip)[0])
  if (layout && sameColumns(mapping, layout.mapping)) {
    db.prepare('DELETE FROM import_mappings WHERE signature = ?').run(signature)
    return
  }
  db.prepare(
    `INSERT INTO import_mappings (signature, mapping) VALUES (?, ?)
     ON CONFLICT (signature) DO UPDATE SET mapping = excluded.mapping`,
  ).run(signature, JSON.stringify(kept))
}

/** The currency of every account a file can go into, or null when they differ. */
function onlyCurrency(db: Db): Currency | null {
  const [currency, another] = db
    .prepare<[], Currency>(
      'SELECT DISTINCT currency FROM accounts WHERE archived = 0',
    )
    .pluck()
    .all()
  return another === undefined ? (currency ?? null) : null
}

function problemOf(error: unknown): FileProblem {
  if (error instanceof FileError) return error.code
  throw error
}

/**
 * The rows of a CSV file through the request's columns. A row in another
 * currency than its account's cannot be imported into it.
 */
function readCsv(
  { table: read, layout }: { table: Table; layout: Layout | null },
  mapping: Mapping,
  accountOf: (key: string) => number | null,
  currencyOf: (accountId: number) => Currency,
): Read {
  const table = joinOverflow(
    below(read.rows, mapping.skip),
    read.delimiter,
    mapping.description[0],
  )
  const column = layout?.accountColumn ?? null
  const balanceColumn =
    mapping.balance === undefined
      ? (layout?.balanceColumn ?? null)
      : mapping.balance
  const cellsByLine = new Map(table.map((row) => [row.line, row.cells]))
  const cellsOf = (line: number) => cellsByLine.get(line) ?? []
  const keyOf = (line: number) =>
    column === null ? '' : cleanText(cellsOf(line)[column] ?? '')

  // A bank with several accounts in one file states what they hold.
  const {
    rows,
    errors: all,
    left,
    sign,
    feesProved,
  } = readRows(
    table,
    mapping,
    read.delimiter,
    column === null ? balanceColumn : null,
  )
  const errors = all.filter((error) => accountOf(keyOf(error.line)) !== null)
  const names = mapping.header ? (table[0]?.cells ?? []).map(cleanText) : []
  const foreign = foreignCell(table, names, mapping, sign !== null)
  // A file of several accounts can be for several currencies.
  const only = column === null ? accountOf('') : null
  const incoming: Incoming[] = []
  rows.forEach((row, index) => {
    const accountId = accountOf(keyOf(row.line))
    if (accountId === null) return
    const { line } = row
    const cells = cellsOf(line)
    const value = foreign(cells, currencyOf(accountId))
    if (value !== null) {
      errors.push({ line, problem: 'currency', value })
      return
    }
    incoming.push({ ...row, index, accountId, cells })
  })
  errors.sort((a, b) => a.line - b.line)
  const taken = incoming.map(({ line }) => ({ line, cells: cellsOf(line) }))
  // An amount owed rises with money out; the ledger's balance is then below
  // zero.
  const balanceOf = (line: number) => {
    if (balanceColumn === null) return null
    const text = cellsOf(line)[balanceColumn] ?? ''
    const balance = parseBankAmount(text, mapping.decimalComma)
    return sign === -1 && balance ? -balance : balance
  }
  return {
    incoming,
    errors,
    balanceSign: sign,
    unposted: left
      .filter(({ line }) => accountOf(keyOf(line)) !== null)
      .map(({ state }) => state),
    // What a balance would prove.
    amounts:
      sign === null
        ? amountChoice(
            names,
            taken,
            mapping,
            only === null ? null : currencyOf(only),
          )
        : null,
    fees: feesProved ? null : feesLeft(names, taken, mapping),
    unreadable: new Set(errors.map((error) => accountOf(keyOf(error.line))!)),
    stated:
      balanceColumn === null
        ? []
        : bankBalances(
            incoming.map((row) => ({
              ...row,
              key: keyOf(row.line),
              balance: balanceOf(row.line),
            })),
          ),
  }
}

/**
 * The transactions of an OFX file for the accounts chosen. A row in another
 * currency than its account's cannot be imported into it, and a balance in
 * another is not compared. The bank's balance before the first row is the
 * one stated less the account's rows to its day.
 */
function readOfxRows(
  { rows, balances }: OfxFile,
  accountOf: (key: string) => number | null,
  currencyOf: (accountId: number) => Currency,
): Read {
  const incoming: Incoming[] = []
  const errors: RowError[] = []
  const unreadable = new Set<number>()
  for (const row of rows) {
    const accountId = accountOf(row.key)
    if (accountId === null) continue
    const read = readOfxRow(row, currencyOf(accountId))
    if ('problem' in read) {
      errors.push(read)
      unreadable.add(accountId)
    } else incoming.push({ ...read, index: incoming.length, accountId })
  }
  return {
    incoming,
    errors,
    balanceSign: null,
    unposted: [],
    amounts: null,
    fees: null,
    unreadable,
    stated: [...balances].flatMap(
      ([key, { date, cents, currency }]): StatedBalance[] => {
        const accountId = accountOf(key)
        if (
          accountId === null ||
          currency !== currencyOf(accountId) ||
          // An account given the rows of two bank accounts.
          rows.some(
            (row) => row.key !== key && accountOf(row.key) === accountId,
          )
        ) {
          return []
        }
        const openingCents = incoming.reduce(
          (sum, row) =>
            row.accountId === accountId && row.date <= date
              ? sum - row.cents
              : sum,
          cents,
        )
        return [{ accountId, date, bankCents: cents, openingCents }]
      },
    ),
  }
}

/** The bank accounts in a file that holds several, with their row counts. */
function groupsOf(keys: readonly string[]): ImportFile['groups'] {
  const counts = new Map<string, number>()
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  return [...counts].map(([key, rows]) => ({ key, rows }))
}

function csvGroups(table: Table, layout: Layout | null): ImportFile['groups'] {
  if (layout?.accountColumn == null) return null
  const column = layout.accountColumn
  const { header, skip } = layout.mapping
  const rows = below(table.rows, skip).slice(header ? 1 : 0)
  return groupsOf(rows.map((row) => cleanText(row.cells[column] ?? '')))
}

export class ImportSession {
  #pending: Pending | null = null

  /** Reads the file and keeps it waiting; a file chosen earlier is dropped. */
  open(
    db: Db,
    fileName: string,
    bytes: Uint8Array,
  ): { ok: true; file: ImportFile } | Failure<FileProblem> {
    this.clear()
    let source: Source
    try {
      const ofx = readOfx(bytes)
      if (ofx) source = { kind: 'ofx', ...ofx }
      else {
        const table = readTable(bytes)
        source = {
          kind: 'csv',
          table,
          layout: detectLayout(table.rows, onlyCurrency(db)),
        }
      }
    } catch (error) {
      bytes.fill(0)
      return { ok: false, reason: problemOf(error) }
    }
    const id = randomUUID()
    this.#pending = {
      id,
      fileName,
      bytes,
      source,
      dayFirst: false,
      previewed: null,
    }
    if (source.kind === 'ofx') {
      const { encoding, rows, investments } = source
      return {
        ok: true,
        file: {
          id,
          fileName,
          format: 'ofx',
          encoding,
          template: null,
          mapping: null,
          columns: 0,
          balanceColumn: null,
          sample: [],
          // Rows of one account have no key (readOfx).
          groups: rows.some((row) => row.key)
            ? groupsOf(rows.map((row) => row.key))
            : null,
          investments,
        },
      }
    }
    const { table, layout } = source
    // A header remembered is the start of its table.
    const header = table.rows
      .slice(0, HEAD_ROWS)
      .find((row) => remembered(db, row) !== null)
    const skip = header ? header.line - 1 : layout?.mapping.skip
    const columns = remembered(db, header) ?? layout?.mapping
    const found = columns && { ...columns, ...(skip && { skip }) }
    const mapping = found
      ? {
          ...found,
          dateOrder: fittingOrders(datesOf(table.rows, found))[0] ?? 'dmy',
        }
      : null
    this.#pending.dayFirst = layout !== null && writesDayFirst(layout)
    return {
      ok: true,
      file: {
        id,
        fileName,
        format: 'csv',
        encoding: table.encoding,
        template: layout?.template ?? null,
        mapping,
        columns: Math.max(...table.rows.map((row) => row.cells.length)),
        balanceColumn: layout?.balanceColumn ?? null,
        sample: table.rows.slice(0, HEAD_ROWS + 2),
        groups: csvGroups(table, layout),
        investments: 0,
      },
    }
  }

  /** The rows as the request would import them, or why it cannot. */
  preview(
    db: Db,
    request: ImportRequest,
  ): { ok: true; preview: ImportPreview } | Failure<FileProblem | 'not-found'> {
    const built = this.#build(db, request)
    if (!built.ok) return built
    built.pending.previewed = requestKey(request)
    return { ok: true, preview: built.preview }
  }

  #build(
    db: Db,
    request: ImportRequest,
  ):
    | {
        ok: true
        pending: Pending
        preview: ImportPreview
        prints: string[]
        fitids: (string | null)[]
      }
    | Failure<FileProblem | 'not-found'> {
    const pending = this.#pending
    if (!pending || pending.id !== request.id) {
      return { ok: false, reason: 'not-found' }
    }
    const { source } = pending
    if (source.kind === 'csv' && request.encoding !== source.table.encoding) {
      try {
        source.table = readTable(pending.bytes, request.encoding)
      } catch (error) {
        return { ok: false, reason: problemOf(error) }
      }
    }
    if (
      source.kind === 'csv' &&
      below(source.table.rows, request.mapping.skip).length -
        (request.mapping.header ? 1 : 0) >
        MAX_ROWS
    ) {
      return { ok: false, reason: 'too-many-rows' }
    }
    const targets = new Map(
      request.targets.map((target) => [target.key, target.accountId]),
    )
    const accountIds = [...new Set(targets.values())].filter(
      (id) => id !== null,
    )
    const known = db
      .prepare<number[], { id: number; currency: Currency }>(
        `SELECT id, currency FROM accounts
         WHERE archived = 0 AND id IN (${accountIds.map(() => '?').join(',') || 'NULL'})`,
      )
      .all(...accountIds)
    if (known.length !== accountIds.length) {
      return { ok: false, reason: 'not-found' }
    }

    const accountOf = (key: string) => targets.get(key) ?? null
    const currencies = new Map(known.map(({ id, currency }) => [id, currency]))
    const currencyOf = (id: number) => currencies.get(id)!
    const {
      incoming,
      errors,
      unreadable,
      stated,
      balanceSign,
      unposted,
      amounts,
      fees,
    } =
      source.kind === 'ofx'
        ? readOfxRows(source, accountOf, currencyOf)
        : readCsv(source, request.mapping, accountOf, currencyOf)
    const classified = classify(db, incoming)
    const rules = listRules(db)
    // The bank's balance before the file may become the opening balance of
    // an account with no transactions and none, or replace one that an import
    // set when the file starts before the account's first transaction
    // (D068), unless a row of the file for it cannot be read: that balance
    // would take it in. A statement's balance can be of a later day than
    // its last row; with transactions of the ledger in between, which the
    // file lacks, the balance before the file is not known. One the user
    // typed has no import_openings row.
    const openingNow = db.prepare<
      [number],
      { cents: number; first: string | null; imported: 0 | 1 }
    >(
      `SELECT a.opening_balance_cents AS cents,
         (SELECT min(date) FROM transactions WHERE account_id = a.id) AS first,
         a.opening_balance_cents IS (
           SELECT set_cents FROM import_openings WHERE account_id = a.id
           ORDER BY rowid DESC LIMIT 1) AS imported
       FROM accounts a WHERE a.id = ?`,
    )
    const inBetween = db
      .prepare<[number, string, string], number>(
        `SELECT 1 FROM transactions
         WHERE account_id = ? AND date > ? AND date <= ? LIMIT 1`,
      )
      .pluck()
    // The first and last day of each account's rows in the file.
    const days = new Map<number, { first: string; last: string }>()
    for (const { accountId, date } of incoming) {
      const { first = date, last = date } = days.get(accountId) ?? {}
      days.set(accountId, {
        first: date < first ? date : first,
        last: date > last ? date : last,
      })
    }
    const balances = stated.flatMap(
      ({ openingCents, ...bank }): PreviewBalance[] => {
        const ledgerCents = balanceOn(db, bank.accountId, bank.date)
        if (ledgerCents === null) return []
        const now = openingNow.get(bank.accountId)
        const file = days.get(bank.accountId)
        const offered =
          now !== undefined &&
          file !== undefined &&
          openingCents !== now.cents &&
          !unreadable.has(bank.accountId) &&
          (now.imported
            ? now.first === null || file.first < now.first
            : now.first === null && now.cents === 0) &&
          !inBetween.get(bank.accountId, file.last, bank.date)
        return [
          {
            ...bank,
            ledgerCents,
            openingCents: offered ? openingCents : null,
            ...(offered && now.cents !== 0 && { replacesCents: now.cents }),
          },
        ]
      },
    )
    // The transactions the rows account for, by ID, each with the likely
    // duplicate it depends on. One whose amount differs from its row's is
    // left out, since it moves the balance as an unmatched one does.
    const matched = new Map<number, number | null>()
    incoming.forEach((row, position) => {
      const { held = null, match = null } = classified[position] ?? {}
      const found = held ?? match
      if (found?.amountCents === row.cents)
        matched.set(found.id, match ? row.index : null)
    })
    const between = db.prepare<
      [number, string, string],
      Omit<Unmatched, 'row'>
    >(
      `SELECT id, account_id AS accountId, date, amount_cents AS amountCents,
         description
       FROM transactions
       WHERE account_id = ? AND date BETWEEN ? AND ?
       ORDER BY date, id`,
    )
    // The transaction of a row that does not read would be listed too, and
    // the page names that row itself.
    const unmatched = balances
      .filter(({ accountId }) => !unreadable.has(accountId))
      .flatMap(({ accountId, date }): Unmatched[] =>
        between
          .all(accountId, days.get(accountId)?.first ?? date, date)
          .flatMap((found) => {
            const row = matched.get(found.id)
            return row === null ? [] : [{ ...found, row: row ?? null }]
          }),
      )
    return {
      ok: true,
      pending,
      prints: classified.map((entry) => entry.fingerprint),
      fitids: incoming.map((row) => row.fitid ?? null),
      preview: {
        rows: incoming.map((row, position): PreviewRow => ({
          index: row.index,
          line: row.line,
          accountId: row.accountId,
          date: row.date,
          amountCents: row.cents,
          description: row.description,
          status: classified[position]?.status ?? 'new',
          match: classified[position]?.match ?? null,
          categoryId: firstRule(rules, row.description)?.categoryId ?? null,
        })),
        errors,
        unposted,
        balances,
        unmatched,
        balanceSign,
        amounts,
        fees,
        dateQuestion:
          source.kind === 'ofx' || pending.dayFirst
            ? null
            : dateQuestion(datesOf(source.table.rows, request.mapping)),
      },
    }
  }

  /**
   * Imports the selected rows in one transaction, never one already in the
   * ledger, with the opening balances chosen from those offered, and
   * remembers columns the user changed for files with this header. Compares
   * the balance the file states at its end with the ledger's, and keeps it
   * when they match. Asks before it ends the match of a balance kept before
   * (D066), unless the balance the file states for the account on a later
   * day matches: then the bank itself dates a transaction in the earlier
   * period. An account whose opening balance is chosen always asks (D068).
   */
  commit(
    db: Db,
    request: ImportRequest & {
      selected: number[]
      openings: number[]
      confirmed?: boolean
    },
  ):
    | {
        ok: true
        id: number
        count: number
        paired: number
        balances: BalanceCheck[]
      }
    | Failure<FileProblem | 'not-found' | 'nothing' | 'changed'>
    | Checked {
    // The indexes name rows of the preview the user saw; settings changed
    // since would give them to other rows.
    const waiting = this.#pending
    if (
      waiting?.id === request.id &&
      waiting.previewed !== requestKey(request)
    ) {
      return { ok: false, reason: 'changed' }
    }
    const built = this.#build(db, request)
    if (!built.ok) return built
    const { pending, preview, prints, fitids } = built
    const selected = new Set(request.selected)
    const chosen = preview.rows.flatMap((row, position) =>
      selected.has(row.index) && row.status !== 'duplicate'
        ? [
            {
              row,
              fingerprint: prints[position] ?? null,
              fitid: fitids[position] ?? null,
            },
          ]
        : [],
    )
    if (chosen.length === 0) return { ok: false, reason: 'nothing' }

    const write = () => {
      const batchId = Number(
        db
          .prepare(
            'INSERT INTO import_batches (file_name, row_count) VALUES (?, 0)',
          )
          .run(pending.fileName).lastInsertRowid,
      )
      // The opening balance replaced, for undoing the import.
      const recordOpening = db.prepare(
        `INSERT INTO import_openings (batch_id, account_id, replaced_cents, set_cents)
         SELECT ?, id, opening_balance_cents, ? FROM accounts WHERE id = ?`,
      )
      const setOpening = db.prepare(
        'UPDATE accounts SET opening_balance_cents = ? WHERE id = ?',
      )
      for (const { accountId, openingCents } of preview.balances) {
        if (openingCents !== null && request.openings.includes(accountId)) {
          recordOpening.run(batchId, openingCents, accountId)
          setOpening.run(openingCents, accountId)
        }
      }
      const insert = db.prepare(
        `INSERT OR IGNORE INTO transactions
           (account_id, date, amount_cents, description, category_id,
            import_batch_id, hash, fitid)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      let count = 0
      for (const { row, fingerprint, fitid } of chosen) {
        count += insert.run(
          row.accountId,
          row.date,
          row.amountCents,
          row.description,
          row.categoryId,
          batchId,
          fingerprint,
          fitid,
        ).changes
      }
      db.prepare('UPDATE import_batches SET row_count = ? WHERE id = ?').run(
        count,
        batchId,
      )
      // Rows left out because an earlier import already brought them in:
      // undoing that import keeps them, for this one (D042).
      const skipExact = db.prepare(
        `INSERT OR IGNORE INTO import_skips (batch_id, transaction_id)
         SELECT ?, id FROM transactions
         WHERE account_id = ? AND hash = ? AND import_batch_id IS NOT NULL`,
      )
      const skipMatch = db.prepare(
        `INSERT OR IGNORE INTO import_skips (batch_id, transaction_id)
         SELECT ?, id FROM transactions
         WHERE id = ? AND import_batch_id IS NOT NULL`,
      )
      preview.rows.forEach((row, position) => {
        if (row.status === 'duplicate')
          skipExact.run(batchId, row.accountId, prints[position])
        else if (row.match && !selected.has(row.index))
          skipMatch.run(batchId, row.match.id)
      })
      if (pending.source.kind === 'csv') {
        rememberMapping(db, pending.source, request.mapping)
      }
      const paired = pairTransfers(db, batchId)
      // A transfer needs no category; one a rule gave on import goes.
      db.prepare(
        `UPDATE transactions SET category_id = NULL
         WHERE import_batch_id = ? AND id IN (SELECT id FROM transfer_members)`,
      ).run(batchId)
      const balances = preview.balances.flatMap(
        ({ accountId, date, bankCents }): BalanceCheck[] => {
          const ledgerCents = balanceOn(db, accountId, date)
          return ledgerCents === null
            ? []
            : [{ accountId, date, bankCents, ledgerCents }]
        },
      )
      const today = isoDate(new Date())
      for (const check of balances) keepCheck(db, check, today, batchId)
      return { ok: true as const, id: batchId, count, paired, balances }
    }
    const imported = askFirst(
      db,
      request.confirmed,
      write,
      ({ accountId, date }, { balances }) =>
        // With a new opening balance the later match may be of its making.
        !request.openings.includes(accountId) &&
        balances.some(
          (stated) =>
            stated.accountId === accountId &&
            stated.date > date &&
            matches(stated),
        ),
    )
    if (imported.ok) this.clear()
    return imported
  }

  discard(id: string): void {
    if (this.#pending?.id === id) this.clear()
  }

  /** Drops the waiting file and zeroes its bytes; its parsed text stays until collected. */
  clear(): void {
    this.#pending?.bytes.fill(0)
    this.#pending = null
  }
}
