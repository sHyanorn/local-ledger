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

/**
 * Deletes the import's transactions and the import. A transaction a later
 * import also held stays, and belongs from now on to the earliest of those
 * imports, so undoing that one removes it. An opening balance the import
 * set goes back to the one it replaced, unless the user has changed it
 * since. When a later import replaced it in turn, that one's stays, and
 * undoing that import then puts back what this one replaced (D068).
 */
export function undoBatch(
  db: Db,
  id: number,
):
  | { ok: true; count: number; kept: number }
  | { ok: false; reason: 'not-found' } {
  return db.transaction(() => {
    const heirs = db
      .prepare<[number, number], { id: number; heir: number }>(
        `SELECT t.id, min(s.batch_id) AS heir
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
    db.prepare(
      `UPDATE accounts SET opening_balance_cents = o.replaced_cents
       FROM import_openings o
       WHERE o.batch_id = ? AND o.account_id = accounts.id
         AND accounts.opening_balance_cents = o.set_cents
         AND NOT EXISTS (SELECT 1 FROM import_openings later
           WHERE later.account_id = o.account_id
             AND later.batch_id > o.batch_id)`,
    ).run(id)
    db.prepare(
      `UPDATE import_openings AS next SET replaced_cents = o.replaced_cents
       FROM import_openings o
       WHERE o.batch_id = ? AND o.account_id = next.account_id
         AND next.replaced_cents = o.set_cents
         AND next.batch_id = (SELECT min(later.batch_id)
           FROM import_openings later
           WHERE later.account_id = o.account_id
             AND later.batch_id > o.batch_id)`,
    ).run(id)
    const { changes } = db
      .prepare('DELETE FROM transactions WHERE import_batch_id = ?')
      .run(id)
    const batch = db.prepare('DELETE FROM import_batches WHERE id = ?').run(id)
    if (batch.changes === 0) return { ok: false, reason: 'not-found' } as const
    return { ok: true, count: changes, kept: heirs.length } as const
  })()
}
