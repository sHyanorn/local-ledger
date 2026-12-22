// The categories a new vault starts with (D070), spending before income.
// They are ordinary rows from then on: nothing else reads this list.
import type { Db } from '../vault/database'

export const STARTER_CATEGORIES = [
  'Groceries',
  'Dining Out',
  'Housing',
  'Utilities',
  'Phone and Internet',
  'Transport',
  'Health',
  'Insurance',
  'Shopping',
  'Entertainment',
  'Travel',
  'Gifts',
  'Fees',
  'Salary',
  'Interest',
  'Other Income',
] as const

/** Adds them all or none. */
export function addStarterCategories(db: Db): void {
  const insert = db.prepare('INSERT INTO categories (name) VALUES (?)')
  db.transaction(() => {
    for (const name of STARTER_CATEGORIES) insert.run(name)
  })()
}
