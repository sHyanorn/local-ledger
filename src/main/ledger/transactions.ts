// Transactions newest first, a page at a time. Pages continue from the last
// row shown (keyset paging), so a page costs the same however deep it is.
import type { Created, Outcome } from '../../shared/ipc'
import type {
  CurrencyTotal,
  SplitLine,
  Transaction,
  TransactionCursor,
  TransactionFields,
  TransactionFilter,
  TransactionPage,
} from '../../shared/ledger'
import { parseAmount } from '../../shared/money'
import type { Db } from '../vault/database'
import { found, orNotFound } from './errors'

const COLUMNS = `t.id, t.account_id AS accountId, t.date,
  t.amount_cents AS amountCents, t.description,
  t.category_id AS categoryId, ifnull(t.notes, '') AS notes, a.currency,
  other.account_id AS transferAccountId`

/** The other side of a transaction's transfer, when it has one, as `other`. */
export const TRANSFER_JOIN = `
  LEFT JOIN transfer_links lo ON lo.out_id = t.id AND lo.status = 'confirmed'
  LEFT JOIN transfer_links li ON li.in_id = t.id AND li.status = 'confirmed'
  LEFT JOIN transactions other ON other.id = coalesce(lo.in_id, li.out_id)`

/** LIKE treats % and _ as wildcards; a search means them literally. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&')

/**
 * The amounts a search text names: both signs of "75.85", or the one given
 * by a sign before or after a "$", with thousands commas as the list writes
 * them; none when it is not an amount.
 */
function amountsIn(text: string): number[] {
  const plain = text.replace(/^([+-]?)\$/, '$1')
  const cents = parseAmount(plain)
  if (cents === null) return []
  return /^[+-]/.test(plain) ? [cents] : [cents, -cents]
}

/** The split transactions. */
const SPLIT = 'SELECT transaction_id FROM split_lines'

/** The filter's category, with its subcategories, as a test of a category_id. */
function inCategory(category: number | 'none'): {
  sql: string
  params: unknown[]
} {
  return category === 'none'
    ? { sql: 'category_id IS NULL', params: [] }
    : {
        sql: 'category_id IN (SELECT id FROM categories WHERE id = ? OR parent_id = ?)',
        params: [category, category],
      }
}

/**
 * Each matching amount's part in the filter's category: a split
 * transaction's lines there, so the list adds up as reports do (D061).
 */
function categoryPart(filter: TransactionFilter): {
  sql: string
  params: unknown[]
} {
  if (filter.category === undefined)
    return { sql: 't.amount_cents', params: [] }
  const { sql, params } = inCategory(filter.category)
  return {
    sql: `coalesce((SELECT sum(s.amount_cents) FROM split_lines s
            WHERE s.transaction_id = t.id AND s.${sql}), t.amount_cents)`,
    params,
  }
}

/** The WHERE clause, on transactions as `t`, of those that match the filter. */
export function matching(
  filter: TransactionFilter,
  after?: TransactionCursor,
): { sql: string; params: unknown[] } {
  const clauses: string[] = []
  const params: unknown[] = []
  if (filter.id !== undefined) {
    clauses.push('t.id = ?')
    params.push(filter.id)
  }
  if (filter.accountId !== undefined) {
    clauses.push('t.account_id = ?')
    params.push(filter.accountId)
  }
  if (filter.category !== undefined) {
    // A split transaction is in the categories of its lines (D061).
    const { sql, params: values } = inCategory(filter.category)
    clauses.push(
      `(t.id IN (${SPLIT} WHERE ${sql}) OR (t.${sql} AND t.id NOT IN (${SPLIT})))`,
    )
    params.push(...values, ...values)
  }
  if (filter.category === 'none') {
    // A transfer needs no category, so it is not left to categorize.
    clauses.push('t.id NOT IN (SELECT id FROM transfer_members)')
  }
  if (filter.from !== undefined) {
    clauses.push('t.date >= ?')
    params.push(filter.from)
  }
  if (filter.to !== undefined) {
    clauses.push('t.date <= ?')
    params.push(filter.to)
  }
  const text = filter.text?.trim()
  if (text) {
    const pattern = `%${escapeLike(text)}%`
    const amounts = amountsIn(text)
    clauses.push(
      `(t.description LIKE ? ESCAPE '\\' OR ifnull(t.notes, '') LIKE ? ESCAPE '\\'
        OR t.id IN (${SPLIT} WHERE note LIKE ? ESCAPE '\\')
        OR t.amount_cents IN (${amounts.map(() => '?').join(', ')}))`,
    )
    params.push(pattern, pattern, pattern, ...amounts)
  }
  if (after) {
    clauses.push('(t.date, t.id) < (?, ?)')
    params.push(after.date, after.id)
  }
  return {
    sql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  }
}

export function pageTransactions(
  db: Db,
  {
    filter,
    after,
    limit,
  }: { filter: TransactionFilter; after?: TransactionCursor; limit: number },
): TransactionPage {
  const { sql, params } = matching(filter, after)
  const part = categoryPart(filter)
  const categoryCents =
    filter.category === undefined ? '' : `, ${part.sql} AS categoryCents`
  // One row more than asked tells whether another page follows.
  const rows = db
    .prepare(
      `SELECT ${COLUMNS}${categoryCents}
       FROM transactions t JOIN accounts a ON a.id = t.account_id
       ${TRANSFER_JOIN}
       ${sql}
       ORDER BY t.date DESC, t.id DESC
       LIMIT ?`,
    )
    .all(...part.params, ...params, limit + 1) as Omit<Transaction, 'lines'>[]
  const more = rows.length > limit
  if (more) rows.pop()
  const last = rows.at(-1)
  const lines = linesOf(
    db,
    rows.map((row) => row.id),
  )
  return {
    rows: rows.map((row) => ({ ...row, lines: lines.get(row.id) ?? [] })),
    next: more && last ? { date: last.date, id: last.id } : null,
  }
}

/** The lines of these transactions that are split, in order, by transaction. */
function linesOf(db: Db, ids: readonly number[]): Map<number, SplitLine[]> {
  const byId = new Map<number, SplitLine[]>()
  if (ids.length === 0) return byId
  const rows = db
    .prepare(
      `SELECT transaction_id AS id, amount_cents AS amountCents,
         category_id AS categoryId, ifnull(note, '') AS note
       FROM split_lines
       WHERE transaction_id IN (${ids.map(() => '?').join(', ')})
       ORDER BY transaction_id, position`,
    )
    .all(...ids) as ({ id: number } & SplitLine)[]
  for (const { id, ...line } of rows) {
    const list = byId.get(id) ?? []
    list.push(line)
    byId.set(id, list)
  }
  return byId
}

/** Writes a transaction's lines, in the SQLite transaction that writes it. */
function insertLines(db: Db, id: number, lines: readonly SplitLine[]): void {
  const insert = db.prepare(
    `INSERT INTO split_lines (transaction_id, position, amount_cents, category_id, note)
     VALUES (?, ?, ?, ?, ?)`,
  )
  lines.forEach((line, index) =>
    insert.run(
      id,
      index + 1,
      line.amountCents,
      line.categoryId,
      line.note === '' ? null : line.note,
    ),
  )
}

/** Totals of the matching transactions, one per currency. */
export function totalTransactions(
  db: Db,
  filter: TransactionFilter,
): CurrencyTotal[] {
  const { sql, params } = matching(filter)
  const part = categoryPart(filter)
  return db
    .prepare(
      `SELECT a.currency, count(*) AS count, sum(${part.sql}) AS cents
       FROM transactions t JOIN accounts a ON a.id = t.account_id
       ${sql}
       GROUP BY a.currency
       ORDER BY a.currency`,
    )
    .all(...part.params, ...params) as CurrencyTotal[]
}

const row = ({ lines, ...fields }: TransactionFields) => ({
  ...fields,
  notes: fields.notes === '' ? null : fields.notes,
  split: lines.length > 0 ? 1 : 0,
})

/** Fails with not-found when the account or a category is gone. */
export function createTransaction(
  db: Db,
  fields: TransactionFields,
): Created<'not-found'> {
  return orNotFound(() =>
    db.transaction(() => {
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO transactions
             (account_id, date, amount_cents, description, category_id, notes)
           VALUES (@accountId, @date, @amountCents, @description, @categoryId, @notes)`,
        )
        .run(row(fields))
      const id = Number(lastInsertRowid)
      insertLines(db, id, fields.lines)
      return { ok: true as const, id }
    })(),
  )
}

export function updateTransaction(
  db: Db,
  { id, ...fields }: TransactionFields & { id: number },
): Outcome<'not-found'> {
  return orNotFound(() => {
    const before = linesOf(db, [id]).get(id) ?? []
    const same =
      before.length === fields.lines.length &&
      before.every(
        (line, index) =>
          line.amountCents === fields.lines[index]?.amountCents &&
          line.categoryId === fields.lines[index]?.categoryId &&
          line.note === fields.lines[index]?.note,
      )
    const values = { id, ...row(fields), linesChanged: same ? 0 : 1 }
    // A new amount or account means it is no longer that transfer; nor is
    // a transfer split.
    const unpair = db.prepare(
      `DELETE FROM transfer_links
       WHERE status = 'confirmed' AND (out_id = @id OR in_id = @id)
         AND (@split OR EXISTS (
           SELECT 1 FROM transactions WHERE id = @id
             AND (amount_cents IS NOT @amountCents
               OR account_id IS NOT @accountId)))`,
    )
    // Nor is it the row a later import of its old account left out.
    const unhold = db.prepare(
      `DELETE FROM import_skips
       WHERE transaction_id = @id AND EXISTS (
         SELECT 1 FROM transactions WHERE id = @id
           AND account_id IS NOT @accountId)`,
    )
    const update = db.prepare(
      `UPDATE transactions SET account_id = @accountId, date = @date,
           amount_cents = @amountCents, description = @description,
           category_id = @categoryId, notes = @notes,
           -- A fingerprint and a FITID belong to their account's imports.
           hash = CASE WHEN account_id IS @accountId THEN hash END,
           fitid = CASE WHEN account_id IS @accountId THEN fitid END,
           edited = edited OR account_id IS NOT @accountId
             OR date IS NOT @date OR amount_cents IS NOT @amountCents
             OR description IS NOT @description
             OR category_id IS NOT @categoryId OR notes IS NOT @notes
             OR @linesChanged
         WHERE id = @id`,
    )
    const { changes } = db.transaction(() => {
      unpair.run(values)
      unhold.run(values)
      // The old lines go first: the database keeps a split amount fixed.
      db.prepare('DELETE FROM split_lines WHERE transaction_id = ?').run(id)
      const result = update.run(values)
      if (result.changes > 0) insertLines(db, id, fields.lines)
      return result
    })()
    return found(changes)
  })
}

export function setTransactionCategory(
  db: Db,
  id: number,
  categoryId: number | null,
): Outcome<'not-found'> {
  return orNotFound(() => {
    const { changes } = db
      .prepare(
        `UPDATE transactions SET category_id = @categoryId,
           edited = edited OR category_id IS NOT @categoryId
         WHERE id = @id
           -- A split transaction's categories are its lines'.
           AND NOT EXISTS (SELECT 1 FROM split_lines WHERE transaction_id = @id)`,
      )
      .run({ id, categoryId })
    return found(changes)
  })
}

export function deleteTransaction(db: Db, id: number): Outcome<'not-found'> {
  const { changes } = db
    .prepare('DELETE FROM transactions WHERE id = ?')
    .run(id)
  return found(changes)
}
