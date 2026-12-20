// Split transactions (D061): a transaction's lines count in their own
// categories, each once, while the transaction stays one row for balances.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { balanceOn, createAccount } from '../../src/main/ledger/accounts'
import { monthBudgets, setBudget } from '../../src/main/ledger/budgets'
import {
  createCategory,
  deleteCategory,
} from '../../src/main/ledger/categories'
import { categoryTrend, reportData } from '../../src/main/ledger/reports'
import {
  createTransaction,
  deleteTransaction,
} from '../../src/main/ledger/transactions'
import { linkTransfer } from '../../src/main/ledger/transfers'
import type { Db } from '../../src/main/vault/database'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let db: Db
const ids: Record<string, number> = {}

const account = (name: string) => {
  const result = createAccount(db, {
    name,
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  if (!result.ok) throw new Error('no account')
  return result.id
}
const category = (name: string, parent?: string) => {
  const result = createCategory(db, {
    name,
    parentId: parent ? ids[parent]! : null,
  })
  if (!result.ok) throw new Error('no category')
  return result.id
}
const add = (
  date: string,
  amountCents: number,
  description: string,
  categoryName: string | null,
  accountName = 'everyday',
) => {
  const result = createTransaction(db, {
    accountId: ids[accountName]!,
    date,
    amountCents,
    description,
    categoryId: categoryName ? ids[categoryName]! : null,
    notes: '',
  })
  if (!result.ok) throw new Error('no transaction')
  return result.id
}
/** Splits a transaction as the database holds it: lines, and no category of its own. */
const split = (id: number, lines: [number, string | null][]) => {
  db.prepare('UPDATE transactions SET category_id = NULL WHERE id = ?').run(id)
  const insert = db.prepare(
    `INSERT INTO split_lines (transaction_id, position, amount_cents, category_id)
     VALUES (?, ?, ?, ?)`,
  )
  lines.forEach(([cents, name], index) =>
    insert.run(id, index + 1, cents, name ? ids[name]! : null),
  )
}
const lineCount = (id: number) =>
  db
    .prepare('SELECT count(*) FROM split_lines WHERE transaction_id = ?')
    .pluck()
    .get(id) as number

beforeEach(() => {
  temp = tempDatabase('ledger-splits-')
  db = temp.db
  ids.everyday = account('Fake Everyday')
  ids.savings = account('Fake Savings')
  ids.food = category('Fake Food')
  ids.groceries = category('Fake Groceries', 'food')
  ids.household = category('Fake Household')
  ids.salary = category('Fake Salary')

  ids.woolworths = add('2026-05-03', -10000, 'FAKE WOOLWORTHS', 'groceries')
  split(ids.woolworths, [
    [-7000, 'groceries'],
    [-3000, 'household'],
  ])
  add('2026-05-04', -4000, 'FAKE COLES', 'groceries')
  ids.target = add('2026-05-05', -6000, 'FAKE TARGET', 'household')
  split(ids.target, [
    [-4500, 'household'],
    [-1500, null],
  ])
  add('2026-05-06', 1000, 'FAKE REFUND', 'household')
  add('2026-05-01', 300000, 'FAKE PAYROLL', 'salary')
  const out = add('2026-05-07', -50000, 'FAKE TRANSFER OUT', null)
  const into = add('2026-05-07', 50000, 'FAKE TRANSFER IN', null, 'savings')
  expect(linkTransfer(db, out, into)).toEqual({ ok: true })
})
afterEach(() => temp.dispose())

// Every figure below is summed by hand from the rows above.
describe('a split transaction', () => {
  it('counts each line in its own category in the month’s report', () => {
    const { report } = reportData(db, '2026-05', 'AUD')
    expect(report.incomeCents).toBe(300000)
    expect(report.spendingCents).toBe(11000 + 6500 + 1500)
    expect(report.categories).toEqual([
      { categoryId: ids.food, netCents: -11000 },
      { categoryId: ids.household, netCents: -6500 },
      { categoryId: null, netCents: -1500 },
      { categoryId: ids.salary, netCents: 300000 },
    ])
  })

  it('counts a line under its category’s parent in the trend', () => {
    const may = categoryTrend(db, ids.food!, '2026-05', 'AUD').at(-1)
    expect(may).toEqual({ month: '2026-05', spentCents: 11000 })
    const household = categoryTrend(db, ids.household!, '2026-05', 'AUD')
    expect(household.at(-1)?.spentCents).toBe(6500)
  })

  it('counts each line against its category’s budget', () => {
    expect(
      setBudget(db, {
        categoryId: ids.food!,
        month: '2026-05',
        amountCents: 10000,
      }),
    ).toEqual({ ok: true })
    const budgets = monthBudgets(db, '2026-05')
    const spent = (name: string) =>
      budgets.categories.find((entry) => entry.categoryId === ids[name])
        ?.spentCents
    expect(spent('food')).toBe(11000)
    expect(spent('groceries')).toBe(11000)
    expect(spent('household')).toBe(6500)
    expect(spent('salary')).toBe(0)
    expect(budgets.uncategorizedCents).toBe(1500)
  })

  it('leaves the account’s balance to the transaction’s own amount', () => {
    expect(balanceOn(db, ids.everyday!, '2026-05-31')).toBe(
      -10000 - 4000 - 6000 + 1000 + 300000 - 50000,
    )
  })

  it('keeps its amount while it has lines, and loses them when deleted', () => {
    const setAmount = db.prepare(
      'UPDATE transactions SET amount_cents = ? WHERE id = ?',
    )
    expect(() => setAmount.run(-9999, ids.woolworths)).toThrow(
      /keeps its amount/,
    )
    db.prepare('UPDATE transactions SET description = ? WHERE id = ?').run(
      'FAKE WOOLWORTHS 2',
      ids.woolworths,
    )
    expect(deleteTransaction(db, ids.woolworths!)).toEqual({ ok: true })
    expect(lineCount(ids.woolworths!)).toBe(0)
    expect(reportData(db, '2026-05', 'AUD').report.spendingCents).toBe(
      4000 + 6500 - 3000 + 1500,
    )
  })

  it('leaves a line of a deleted category uncategorized', () => {
    expect(deleteCategory(db, ids.household!)).toEqual({ ok: true })
    expect(lineCount(ids.woolworths!)).toBe(2)
    expect(lineCount(ids.target!)).toBe(2)
    const { report } = reportData(db, '2026-05', 'AUD')
    // The refund is uncategorized money in now, which counts as income.
    expect(report.incomeCents).toBe(300000 + 1000)
    expect(report.spendingCents).toBe(11000 + 3000 + 4500 + 1500)
  })
})
