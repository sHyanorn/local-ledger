// Which incoming rows the ledger already holds. Nothing here changes or
// removes a transaction: it only decides which rows are new.
//
// A row's fingerprint is its account, date, amount and description, plus its
// occurrence among identical rows of the file (YNAB's import_id has no
// description). Two genuine purchases alike in every way are occurrences 1 and
// 2, so both import; a later file that overlaps gives them the same
// fingerprints, so neither repeats. A row of an OFX file with the bank's ID
// for it, the FITID, is fingerprinted by that ID, date and amount instead,
// marked `fitid:`, so only the same ID, date and amount make a duplicate.
//
// A row with a FITID the account holds under another date or amount is a
// likely duplicate of the transaction with that FITID nearest in date, then
// in amount: banks give a transaction again a day later or for another
// amount, and a second instalment of one FITID left for the user to tick
// costs less than a transaction counted twice without notice (D058).
//
// Any other row without an exact match may still be a transaction already
// there: one of the same amount in the same account within a few days. An
// imported one counts only when the words of one payee (payeeOf) include
// every word of the other, so a bus fare beside an imported coffee of the
// same amount stays new while a row the bank reformatted is caught; one
// entered by hand counts by amount and date alone, since it is often typed in
// other words, and so does one imported with a FITID, since CSV files and OFX
// files word descriptions differently. A row with a FITID is never a likely
// duplicate of a transaction with another FITID, as a different FITID is a
// different transaction; it takes any other by amount and date alone, for the
// same reason. Each existing transaction answers for one row at most, so two
// alike rows against one transaction leave one of them new.
import { createHash } from 'node:crypto'
import type { ExistingMatch, RowStatus } from '../../shared/imports'
import { cleanText } from '../clean-text'
import { matchKey } from '../ledger/match-key'
import { payeeOf } from '../ledger/rules'
import type { Db } from '../vault/database'

/** Days apart that a reworded or hand-entered transaction may be. */
const MATCH_DAYS = 4
/** Unclaimed candidates of one distance considered for each incoming row. */
const NEAREST = 5
/** Marks the fingerprint of a row with a FITID. */
const FITID = 'fitid:'

export interface IncomingRow {
  index: number
  accountId: number
  date: string
  cents: number
  description: string
  /** The row's cells in a CSV file. */
  cells?: readonly string[]
  /** The amount before a fee was taken off it, as earlier versions imported it. */
  beforeFee?: number
  /** The bank's ID of the transaction, given by an OFX file. */
  fitid?: string | null
}

interface Classified {
  fingerprint: string
  status: RowStatus
  match: ExistingMatch | null
  /** The transaction a duplicate is, with its amount now. */
  held: { id: number; amountCents: number } | null
}

/** Fingerprints in file order; identical rows are counted, not merged. */
export function fingerprints(rows: readonly IncomingRow[]): string[] {
  const seen = new Map<string, number>()
  return rows.map((row) => {
    const values = row.fitid
      ? [row.fitid, row.date, row.cents]
      : [row.date, row.cents, matchKey(row.description)]
    const key = [row.accountId, row.fitid ? FITID : '', ...values].join(
      '\u001f',
    )
    const occurrence = (seen.get(key) ?? 0) + 1
    seen.set(key, occurrence)
    const hash = createHash('sha256')
      .update([...values, occurrence].join('\u001f'))
      .digest('hex')
    return row.fitid ? FITID + hash : hash
  })
}

const DAY = 86_400_000
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY
const shiftDate = (date: string, days: number) =>
  new Date((dayNumber(date) + days) * DAY).toISOString().slice(0, 10)

const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 1),
  )

/** Words two descriptions share, of all their words: 0 to 1. */
export function similarity(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): number {
  if (left.size === 0 && right.size === 0) return 0
  let shared = 0
  for (const word of left) if (right.has(word)) shared++
  return shared / (left.size + right.size - shared)
}

/** Whether every word of one set is in the other. */
const within = (left: ReadonlySet<string>, right: ReadonlySet<string>) => {
  const [small, large] = left.size <= right.size ? [left, right] : [right, left]
  for (const word of small) if (!large.has(word)) return false
  return true
}

/** A transaction that may be a row's, unless another row has claimed it. */
interface Candidate extends ExistingMatch {
  source: 'typed' | 'fitid' | 'imported'
  claimed: boolean
}

/** Gives the first few unclaimed, and goes past each claimed one once. */
function firstOf(candidates: readonly Candidate[]): () => Candidate[] {
  let first: Candidate[] = []
  let next = 0
  return () => {
    first = first.filter(({ claimed }) => !claimed)
    while (first.length < NEAREST && next < candidates.length) {
      const candidate = candidates[next++]!
      if (!candidate.claimed) first.push(candidate)
    }
    return first
  }
}

/**
 * The candidates of one amount and day, in order of ID, as a function that
 * gives each row the first few it may take. Those of one payee are grouped,
 * so a payee is compared with another once for all their transactions.
 */
function candidatesOf(
  all: readonly Candidate[],
  wordsOf: (text: string) => ReadonlySet<string>,
): (row: IncomingRow) => Candidate[] {
  const from = (source: Candidate['source']) =>
    all.filter((candidate) => candidate.source === source)
  const [typed, fitid] = [firstOf(from('typed')), firstOf(from('fitid'))]
  const imported = from('imported')
  const anyImported = firstOf(imported)
  const payees = [
    ...Map.groupBy(imported, ({ description }) =>
      [...wordsOf(description)].sort().join(' '),
    ).values(),
  ].map((own) => ({
    own,
    words: wordsOf(own[0]!.description),
    first: firstOf(own),
  }))
  const matched = new Map<ReadonlySet<string>, (() => Candidate[])[]>()
  const ofPayee = (payee: ReadonlySet<string>) => {
    let found = matched.get(payee)
    if (!found) {
      const same = payees.filter(({ words }) => within(words, payee))
      found =
        same.length > NEAREST
          ? [
              firstOf(
                same.flatMap(({ own }) => own).sort((a, b) => a.id - b.id),
              ),
            ]
          : same.map(({ first }) => first)
      matched.set(payee, found)
    }
    return found
  }
  return (row) =>
    (row.fitid
      ? [typed, anyImported]
      : [typed, fitid, ...ofPayee(wordsOf(row.description))]
    ).flatMap((first) => first())
}

export function classify(db: Db, rows: readonly IncomingRow[]): Classified[] {
  const prints = fingerprints(rows)
  const wordSets = new Map<string, Set<string>>()
  // Without numbers for transfers too: a bank can word one with a new one.
  const wordsOf = (text: string) => {
    let set = wordSets.get(text)
    if (!set) wordSets.set(text, (set = words(payeeOf(text, false))))
    return set
  }
  const exact = db.prepare<
    [number, string],
    { id: number; amountCents: number }
  >(
    'SELECT id, amount_cents AS amountCents FROM transactions WHERE account_id = ? AND hash = ?',
  )
  // Transactions an exact fingerprint already accounts for.
  const taken = new Set<number>()
  const result: Classified[] = rows.map((row, position) => {
    const fingerprint = prints[position] ?? ''
    const found = exact.get(row.accountId, fingerprint)
    if (found) taken.add(found.id)
    return {
      fingerprint,
      status: found ? 'duplicate' : 'new',
      match: null,
      held: found ?? null,
    }
  })

  // Transactions matched exactly are no candidates; they leave before the
  // limit below, so they cannot crowd out a real one.
  db.exec(
    'CREATE TEMP TABLE IF NOT EXISTS dedup_taken (id INTEGER PRIMARY KEY)',
  )
  db.exec('DELETE FROM temp.dedup_taken')
  const take = db.prepare(
    'INSERT OR IGNORE INTO temp.dedup_taken (id) VALUES (?)',
  )
  for (const id of taken) take.run(id)

  // The nearest pairs are claimed first over the whole file (D075): a row
  // never takes a transaction that answers better for another row, whatever
  // the order of the file. Rows alike in every way are interchangeable.
  const waiting = rows
    .map((row, position) => ({
      row,
      entry: result[position]!,
      key: [row.date, matchKey(row.description), row.fitid ?? ''].join(
        '\u001f',
      ),
    }))
    .filter(({ entry }) => entry.status === 'new')
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const claim = (entry: Classified, match: ExistingMatch) => {
    take.run(match.id)
    entry.status = 'possible'
    entry.match = match
  }

  // An earlier version may have read the description from another column and
  // left a fee on the amount. What it imported keeps that fingerprint,
  // whatever the user has changed since, so each column is tried as the
  // description of the whole file (D058).
  const imported = db.prepare<[number], ExistingMatch & { hash: string }>(
    `SELECT id, date, amount_cents AS amountCents, description, hash
     FROM transactions
     WHERE account_id = ? AND hash IS NOT NULL
       AND id NOT IN (SELECT id FROM temp.dedup_taken)`,
  )
  const columns = Math.max(
    0,
    ...waiting.map(({ row }) => row.cells?.length ?? 0),
  )
  const unclaimed = new Map<string, ExistingMatch>()
  if (columns > 0)
    for (const id of new Set(waiting.map(({ row }) => row.accountId)))
      for (const { hash, ...match } of imported.all(id))
        unclaimed.set(`${id} ${hash}`, match)
  for (let column = 0; column < columns && unclaimed.size > 0; column++) {
    const earlier = fingerprints(
      rows.map((row) => ({
        ...row,
        cents: row.beforeFee ?? row.cents,
        description: cleanText(row.cells?.[column] ?? ''),
      })),
    )
    rows.forEach(({ accountId }, position) => {
      const key = `${accountId} ${earlier[position]}`
      const match = unclaimed.get(key)
      const entry = result[position]!
      if (!match || entry.status !== 'new') return
      claim(entry, match)
      unclaimed.delete(key)
    })
  }

  const sameFitid = db.prepare<[number, string, string, number], ExistingMatch>(
    `SELECT id, date, amount_cents AS amountCents, description
     FROM transactions
     WHERE account_id = ? AND fitid = ?
       AND id NOT IN (SELECT id FROM temp.dedup_taken)
     ORDER BY abs(julianday(date) - julianday(?)), abs(amount_cents - ?), id
     LIMIT 1`,
  )
  const byFitid = (row: IncomingRow) =>
    row.fitid
      ? sameFitid.get(row.accountId, row.fitid, row.date, row.cents)
      : undefined
  const daysApart = (match: ExistingMatch, row: IncomingRow) =>
    Math.abs(dayNumber(match.date) - dayNumber(row.date))
  waiting
    .flatMap(({ row, entry }) => {
      const match = byFitid(row)
      if (!match) return []
      const off = Math.abs(match.amountCents - row.cents)
      return [{ row, entry, days: daysApart(match, row), off }]
    })
    .sort((a, b) => a.days - b.days || a.off - b.off)
    .forEach(({ row, entry }) => {
      const match = byFitid(row)
      if (match) claim(entry, match)
    })

  // Any other row goes by amount and date: first those with a transaction of
  // the same day, then a day away, and so on; among them first those worded
  // alike, then those that share a word. Each looks at a few unclaimed
  // candidates, and claiming as it goes means no row runs short of them. The
  // candidates of one amount and day are read together, so many alike rows
  // do not each go through all of them (D075).
  const dates = waiting.map(({ row }) => row.date).sort()
  const amounts = new Set(waiting.map(({ row }) => row.cents))
  const stored = db.prepare<
    [number, string, string],
    Omit<Candidate, 'claimed'>
  >(
    `SELECT id, date, amount_cents AS amountCents, description,
       CASE WHEN hash IS NULL THEN 'typed'
         WHEN substr(hash, 1, 6) = '${FITID}' THEN 'fitid'
         ELSE 'imported' END AS source
     FROM transactions
     WHERE account_id = ? AND date BETWEEN ? AND ?
       AND id NOT IN (SELECT id FROM temp.dedup_taken)
     ORDER BY id`,
  )
  const dayKey = (accountId: number, cents: number, date: string) =>
    `${accountId} ${cents} ${date}`
  const byDay = new Map<string, Candidate[]>()
  if (dates.length > 0)
    for (const accountId of new Set(waiting.map(({ row }) => row.accountId)))
      for (const found of stored.iterate(
        accountId,
        shiftDate(dates[0]!, -MATCH_DAYS),
        shiftDate(dates.at(-1)!, MATCH_DAYS),
      )) {
        if (!amounts.has(found.amountCents)) continue
        const key = dayKey(accountId, found.amountCents, found.date)
        const day = byDay.get(key)
        if (day) day.push({ ...found, claimed: false })
        else byDay.set(key, [{ ...found, claimed: false }])
      }
  const candidates = new Map(
    [...byDay].map(([key, found]) => [key, candidatesOf(found, wordsOf)]),
  )
  /** The most alike of a row's first few candidates this many days away. */
  const mostAlike = (row: IncomingRow, days: number) => {
    const payee = wordsOf(row.description)
    let best: { match: Candidate; alike: number } | null = null
    const on = new Set([shiftDate(row.date, -days), shiftDate(row.date, days)])
    const few = [...on]
      .flatMap(
        (date) =>
          candidates.get(dayKey(row.accountId, row.cents, date))?.(row) ?? [],
      )
      .sort((a, b) => a.id - b.id)
      .slice(0, NEAREST)
    for (const match of few) {
      const alike = similarity(wordsOf(match.description), payee)
      if (!best || alike > best.alike) best = { match, alike }
    }
    return best
  }
  for (let days = 0; days <= MATCH_DAYS; days++) {
    for (const enough of [
      (alike: number) => alike === 1,
      (alike: number) => alike > 0,
      () => true,
    ]) {
      for (const { row, entry } of waiting) {
        if (entry.status !== 'new') continue
        const best = mostAlike(row, days)
        if (!best || !enough(best.alike)) continue
        const { id, date, amountCents, description } = best.match
        best.match.claimed = true
        claim(entry, { id, date, amountCents, description })
      }
    }
  }
  return result
}
