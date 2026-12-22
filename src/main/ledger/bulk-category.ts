// Changing the category of many transactions at once, and undoing it (D071).
// What the last change replaced waits in a temporary table, which stays in
// memory and goes with the database connection. Triggers on it note what
// happens to those transactions meanwhile, whoever writes: a new category is
// kept by the undo, and a deleted transaction leaves the table, so a later
// one that gets its id is not taken for it.
import type { Results } from '../../shared/ipc'
import type { CategoryChange } from '../../shared/ledger'
import type { Db } from '../vault/database'
import { matching } from './transactions'

/** A split transaction's categories are its lines', and a transfer needs none. */
const LEFT = `(id IN (SELECT id FROM transfer_members)
  OR id IN (SELECT transaction_id FROM split_lines))`

/** Names the change an undo is for, so an older page's undo finds nothing. */
let changes = 0

function forget(db: Db): void {
  db.exec(`
    DROP TRIGGER IF EXISTS temp.category_undo_deleted;
    DROP TRIGGER IF EXISTS temp.category_undo_newer;
    DROP TRIGGER IF EXISTS temp.category_undo_edited;
    DROP TABLE IF EXISTS temp.category_undo;
  `)
}

function watch(db: Db): void {
  db.exec(`
    CREATE TEMP TRIGGER category_undo_deleted AFTER DELETE ON main.transactions
    BEGIN
      DELETE FROM category_undo WHERE id = OLD.id;
    END;
    CREATE TEMP TRIGGER category_undo_newer
      AFTER UPDATE OF category_id ON main.transactions
      WHEN NEW.category_id IS NOT OLD.category_id
    BEGIN
      UPDATE category_undo SET newer = 1 WHERE id = NEW.id;
    END;
    CREATE TEMP TRIGGER category_undo_edited AFTER UPDATE ON main.transactions
      WHEN NEW.account_id IS NOT OLD.account_id OR NEW.date IS NOT OLD.date
        OR NEW.amount_cents IS NOT OLD.amount_cents
        OR NEW.description IS NOT OLD.description
        OR NEW.notes IS NOT OLD.notes
    BEGIN
      UPDATE category_undo SET edited = 1 WHERE id = NEW.id;
    END;
  `)
}

/**
 * Gives the selected transactions a category, or none, as a change by hand
 * does. Those of a filter are the ones that match it now.
 */
export function categorize(
  db: Db,
  { selection, categoryId }: CategoryChange,
): Results['transactions:categorize'] {
  return db.transaction((): Results['transactions:categorize'] => {
    if (
      categoryId !== null &&
      !db.prepare('SELECT 1 FROM categories WHERE id = ?').get(categoryId)
    )
      return { ok: false, reason: 'not-found' }
    forget(db)
    db.exec(`
      DROP TABLE IF EXISTS temp.selected;
      CREATE TEMP TABLE selected (id INTEGER PRIMARY KEY);
      CREATE TEMP TABLE category_undo (
        id INTEGER PRIMARY KEY,
        category_id INTEGER,
        edited INTEGER NOT NULL,
        change INTEGER NOT NULL,
        newer INTEGER NOT NULL DEFAULT 0
      );
    `)
    if ('ids' in selection) {
      const add = db.prepare(
        'INSERT OR IGNORE INTO temp.selected SELECT id FROM transactions WHERE id = ?',
      )
      for (const id of selection.ids) add.run(id)
    } else {
      const { sql, params } = matching(selection.filter)
      db.prepare(
        `INSERT INTO temp.selected SELECT t.id FROM transactions t ${sql}`,
      ).run(...params)
      const drop = db.prepare('DELETE FROM temp.selected WHERE id = ?')
      for (const id of selection.except) drop.run(id)
    }
    const left = db
      .prepare(`DELETE FROM temp.selected WHERE ${LEFT}`)
      .run().changes
    const change = ++changes
    db.prepare(
      `INSERT INTO temp.category_undo (id, category_id, edited, change)
       SELECT id, category_id, edited, ? FROM transactions
       WHERE id IN (SELECT id FROM temp.selected) AND category_id IS NOT ?`,
    ).run(change, categoryId)
    const changed = db
      .prepare(
        `UPDATE transactions SET category_id = ?, edited = 1
         WHERE id IN (SELECT id FROM temp.category_undo)`,
      )
      .run(categoryId).changes
    const rest = db
      .prepare('SELECT count(*) FROM temp.selected')
      .pluck()
      .get() as number
    db.exec('DROP TABLE temp.selected')
    if (changed === 0) forget(db)
    else watch(db)
    return {
      ok: true,
      change: changed === 0 ? null : change,
      changed,
      already: rest - changed,
      left,
    }
  })()
}

/**
 * Puts back the categories the change replaced, except on a transaction
 * given another since, split or paired as a transfer. A category deleted
 * since leaves its transactions uncategorized.
 */
export function undoCategorize(
  db: Db,
  { change }: { change: number },
): Results['transactions:undo-categorize'] {
  return db.transaction((): Results['transactions:undo-categorize'] => {
    const waiting = db
      .prepare(
        "SELECT 1 FROM sqlite_temp_schema WHERE type = 'table' AND name = 'category_undo'",
      )
      .get()
    if (
      !waiting ||
      !db
        .prepare('SELECT 1 FROM temp.category_undo WHERE change = ?')
        .get(change)
    )
      return { ok: false, reason: 'not-found' }
    const kept = db
      .prepare(`DELETE FROM temp.category_undo WHERE newer OR ${LEFT}`)
      .run().changes
    db.exec('DROP TRIGGER temp.category_undo_newer')
    const restored = db
      .prepare(
        `UPDATE transactions SET
           category_id = (SELECT id FROM categories WHERE id = u.category_id),
           edited = u.edited
         FROM temp.category_undo u WHERE u.id = transactions.id`,
      )
      .run().changes
    forget(db)
    return { ok: true, restored, kept }
  })()
}
