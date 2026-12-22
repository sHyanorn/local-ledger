// Past imports, and undoing one: its transactions leave the ledger, edited
// or not, except those a later import also held; the page asks first with
// the counts listed here.
import type { ImportBatch } from '../../shared/imports'
import type { Db } from '../vault/database'

/** A transaction of batch b that another import also held, and left out. */
const KEPT = `EXISTS (SELECT 1 FROM import_skips s
  WHERE s.transaction_id = t.id AND s.batch_id <> b.id)`

/** Imports with transactions still in the ledger, newest first. */
export function listBatches(db: Db): ImportBatch[] {
  return db
    .prepare(
      `SELECT id, fileName, importedAt, count(*) AS count, sum(kept) AS kept,
         sum(edited AND NOT kept) AS edited, sum(paired AND NOT kept) AS paired
       FROM (
         SELECT b.id, b.file_name AS fileName, b.imported_at AS importedAt,
           t.edited, t.id IN (SELECT id FROM transfer_members) AS paired,
           ${KEPT} AS kept
         FROM import_batches b JOIN transactions t ON t.import_batch_id = b.id
       )
       GROUP BY id
       ORDER BY id DESC`,
    )
    .all() as ImportBatch[]
}

/** A transaction that stays when its import is undone, for a later one. */
interface Kept {
  id: number
  accountId: number
  heir: number
}

/**
 * Takes back the opening balances the import set, before its transactions
 * go. An account's `import_openings` rows are a chain in the order they were
 * added (rowid): each replaced what the one before it set, and the last set
 * the opening balance the account has, unless the user has changed it since.
 * So the last gives back what it replaced, and any other hands that on to
 * the next, whose undo then puts it back.
 *
 * When some of the import's transactions stay, there is still a balance
 * before them: the one it set plus its transactions that go from the days up
 * to the first that stays; one of that same day came before the later file's
 * start, or the file would hold it. The import that takes them over takes over this row too.
 * What later rows of the chain brought in is left out of that, since the
 * balance counts only once those imports are undone (D068).
 */
function putBackOpenings(db: Db, id: number, kept: readonly Kept[]): void {
  interface Opening {
    at: number
    batchId: number
    accountId: number
    replaced: number
    cents: number
  }
  const columns = `rowid AS at, batch_id AS batchId, account_id AS accountId,
    replaced_cents AS replaced, set_cents AS cents`
  const chainOf = db.prepare<[number], Opening>(
    `SELECT ${columns} FROM import_openings WHERE account_id = ? ORDER BY rowid`,
  )
  const replace = db.prepare(
    'UPDATE import_openings SET replaced_cents = ? WHERE rowid = ?',
  )
  const staying = db
    .prepare<{ id: number; accountId: number; at: number }, string | null>(
      `SELECT min(date) FROM transactions
       WHERE account_id = @accountId AND import_batch_id IS NOT @id
         AND ifnull(import_batch_id, 0) NOT IN (
           SELECT batch_id FROM import_openings
           WHERE account_id = @accountId AND rowid > @at)`,
    )
    .pluck()
  const going = db
    .prepare<[number, number, string], number>(
      `SELECT ifnull(sum(amount_cents), 0) FROM transactions
       WHERE import_batch_id = ? AND account_id = ? AND date <= ?`,
    )
    .pluck()
  const accounts = db
    .prepare<[number], number>(
      'SELECT account_id FROM import_openings WHERE batch_id = ?',
    )
    .pluck()
    .all(id)
  for (const accountId of accounts) {
    const chain = chainOf.all(accountId)
    const own = chain.find((opening) => opening.batchId === id)!
    const later = chain.filter((opening) => opening.at > own.at)
    const heirs = kept
      .filter(
        (row) =>
          row.accountId === accountId &&
          !later.some((opening) => opening.batchId === row.heir),
      )
      .map((row) => row.heir)
    const heir =
      heirs.length > 0 ? heirs.reduce((a, b) => Math.min(a, b)) : null
    const first = staying.get({ id, accountId, at: own.at })
    const cents =
      heir !== null && first
        ? own.cents + (going.get(id, accountId, first) ?? 0)
        : own.replaced
    const next = later[0]
    if (next) {
      if (next.replaced === own.cents) replace.run(cents, next.at)
    } else {
      const { changes } = db
        .prepare(
          `UPDATE accounts SET opening_balance_cents = ?
           WHERE id = ? AND opening_balance_cents = ?`,
        )
        .run(cents, accountId, own.cents)
      if (changes === 0) continue
    }
    if (heir === null) continue
    // An import has one row for an account: an earlier one it took over
    // leaves the chain, and the row after it takes on what it replaced.
    const taken = chain.findIndex((opening) => opening.batchId === heir)
    const before = chain[taken]
    const after = chain[taken + 1]
    if (before && after) {
      if (after.replaced === before.cents)
        replace.run(before.replaced, after.at)
      db.prepare('DELETE FROM import_openings WHERE rowid = ?').run(before.at)
    }
    db.prepare(
      'UPDATE import_openings SET batch_id = ?, set_cents = ? WHERE rowid = ?',
    ).run(heir, cents, own.at)
  }
}

/**
 * Deletes the import's transactions and the import. A transaction a later
 * import also held stays, and belongs from now on to the earliest of those
 * imports, so undoing that one removes it. An opening balance the import
 * set goes back to the one it replaced, unless the user has changed it
 * since; `putBackOpenings` says what happens when a later import replaced
 * it in turn, or keeps some of the transactions.
 */
export function undoBatch(
  db: Db,
  id: number,
):
  | { ok: true; count: number; kept: number }
  | { ok: false; reason: 'not-found' } {
  return db.transaction(() => {
    const heirs = db
      .prepare<[number, number], Kept>(
        `SELECT t.id, t.account_id AS accountId, min(s.batch_id) AS heir
         FROM transactions t JOIN import_skips s ON s.transaction_id = t.id
         WHERE t.import_batch_id = ? AND s.batch_id <> ?
         GROUP BY t.id`,
      )
      .all(id, id)
    const move = db.prepare(
      'UPDATE transactions SET import_batch_id = ? WHERE id = ?',
    )
    const settle = db.prepare(
      'DELETE FROM import_skips WHERE batch_id = ? AND transaction_id = ?',
    )
    for (const { id: transaction, heir } of heirs) {
      move.run(heir, transaction)
      settle.run(heir, transaction)
    }
    putBackOpenings(db, id, heirs)
    const { changes } = db
      .prepare('DELETE FROM transactions WHERE import_batch_id = ?')
      .run(id)
    const batch = db.prepare('DELETE FROM import_batches WHERE id = ?').run(id)
    if (batch.changes === 0) return { ok: false, reason: 'not-found' } as const
    return { ok: true, count: changes, kept: heirs.length } as const
  })()
}
