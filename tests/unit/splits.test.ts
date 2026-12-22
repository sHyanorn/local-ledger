// Split transactions (D061): a transaction's lines count in their own
// categories, each once, while the transaction stays one row for balances.
import { parse } from 'csv-parse/sync'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ledgerCsv } from '../../src/main/export/csv'
import { statementPage } from '../../src/main/export/report-page'
import { statement, statementSheets } from '../../src/main/export/statement'
import { createAccount } from '../../src/main/ledger/accounts'
import { balanceOn } from '../../src/main/ledger/checks'
import { monthBudgets, setBudget } from '../../src/main/ledger/budgets'
import {
  createCategory,
  deleteCategory,
  listCategories,
} from '../../src/main/ledger/categories'
import { categoryTrend, reportData } from '../../src/main/ledger/reports'
import { createRule, ruleReach } from '../../src/main/ledger/rules'
import {
  createTransaction,
  deleteTransaction,
  pageTransactions,
  setTransactionCategory,
  totalTransactions,
  updateTransaction,
} from '../../src/main/ledger/transactions'
import {
  linkTransfer,
  pairTransfers,
  possibleTransfers,
  transferChoices,
} from '../../src/main/ledger/transfers'
import type { TransactionFilter } from '../../src/shared/ledger'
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
/** Lines as amount and category name; a split transaction has no category. */
type Lines = [number, string | null][]
const toLines = (lines: Lines) =>
  lines.map(([amountCents, name]) => ({
    amountCents,
    categoryId: name ? ids[name]! : null,
    note: '',
  }))
const add = (
  date: string,
  amountCents: number,
  description: string,
  category: string | null | Lines,
  accountName = 'everyday',
) => {
  const result = createTransaction(db, {
    accountId: ids[accountName]!,
    date,
    amountCents,
    description,
    categoryId: typeof category === 'string' ? ids[category]! : null,
    notes: '',
    lines: Array.isArray(category) ? toLines(category) : [],
  })
  if (!result.ok) throw new Error('no transaction')
  return result.id
}
const row = (id: number) =>
  pageTransactions(db, { filter: {}, limit: 100 }).rows.find(
    (transaction) => transaction.id === id,
  )!
/** What the dialog would send for this transaction, as it is. */
const fieldsOf = (id: number) => {
  const {
    accountId,
    date,
    amountCents,
    description,
    categoryId,
    notes,
    lines,
  } = row(id)
  return {
    id,
    accountId,
    date,
    amountCents,
    description,
    categoryId,
    notes,
    lines,
  }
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

  ids.woolworths = add('2026-05-03', -10000, 'FAKE WOOLWORTHS', [
    [-7000, 'groceries'],
    [-3000, 'household'],
  ])
  add('2026-05-04', -4000, 'FAKE COLES', 'groceries')
  ids.target = add('2026-05-05', -6000, 'FAKE TARGET', [
    [-4500, 'household'],
    [-1500, null],
  ])
  add('2026-05-06', 1000, 'FAKE REFUND', 'household')
  add('2026-05-01', 300000, 'FAKE PAYROLL', 'salary')
  ids.out = add('2026-05-07', -50000, 'FAKE TRANSFER OUT', null)
  ids.into = add('2026-05-07', 50000, 'FAKE TRANSFER IN', null, 'savings')
  expect(linkTransfer(db, ids.out, ids.into)).toEqual({ ok: true })
})
afterEach(() => {
  // Whatever a test did, every split transaction still holds together.
  const broken = db
    .prepare(
      `SELECT t.id FROM transactions t JOIN split_lines s ON s.transaction_id = t.id
       GROUP BY t.id
       HAVING count(*) < 2 OR sum(s.amount_cents) <> t.amount_cents
         OR t.category_id IS NOT NULL
         OR t.id IN (SELECT id FROM transfer_members)
         OR min(s.amount_cents * t.amount_cents) <= 0`,
    )
    .all()
  expect(broken).toEqual([])
  temp.dispose()
})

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

describe('saving lines', () => {
  const edited = (id: number) =>
    db.prepare('SELECT edited FROM transactions WHERE id = ?').pluck().get(id)

  it('gives a transaction back with its lines in order', () => {
    expect(row(ids.woolworths!)).toMatchObject({
      amountCents: -10000,
      categoryId: null,
      lines: toLines([
        [-7000, 'groceries'],
        [-3000, 'household'],
      ]),
    })
    expect(row(ids.out!).lines).toEqual([])
  })

  it('replaces the lines, with a new amount or none', () => {
    const lines = [
      { amountCents: -9000, categoryId: ids.groceries!, note: 'Fake bread' },
      { amountCents: -2000, categoryId: null, note: '' },
      { amountCents: -1000, categoryId: ids.household!, note: '' },
    ]
    const fields = { ...fieldsOf(ids.woolworths!), amountCents: -12000 }
    expect(updateTransaction(db, { ...fields, lines })).toEqual({ ok: true })
    expect(row(ids.woolworths!)).toMatchObject({ amountCents: -12000, lines })
    // An empty note is stored as none, as an empty transaction note is.
    expect(
      db
        .prepare('SELECT count(*) FROM split_lines WHERE note IS NULL')
        .pluck()
        .get(),
    ).toBe(2 + 2)

    const unsplit = { ...fields, categoryId: ids.groceries!, lines: [] }
    expect(updateTransaction(db, unsplit)).toEqual({ ok: true })
    expect(row(ids.woolworths!)).toMatchObject({
      categoryId: ids.groceries,
      lines: [],
    })
    expect(lineCount(ids.woolworths!)).toBe(0)
  })

  it('counts new lines as an edit, and the same lines as none', () => {
    const fields = { ...fieldsOf(ids.target!), lines: row(ids.target!).lines }
    expect(updateTransaction(db, fields)).toEqual({ ok: true })
    expect(edited(ids.target!)).toBe(0)
    const [first, second] = fields.lines
    const moved = [first!, { ...second!, categoryId: ids.household! }]
    expect(updateTransaction(db, { ...fields, lines: moved })).toEqual({
      ok: true,
    })
    expect(edited(ids.target!)).toBe(1)
  })

  it('takes no category of its own outside the lines', () => {
    expect(setTransactionCategory(db, ids.woolworths!, ids.food!)).toEqual({
      ok: false,
      reason: 'not-found',
    })
    expect(row(ids.woolworths!).categoryId).toBeNull()
  })

  it('stops being a transfer when given lines', () => {
    const lines = toLines([
      [-20000, 'household'],
      [-30000, null],
    ])
    expect(updateTransaction(db, { ...fieldsOf(ids.out!), lines })).toEqual({
      ok: true,
    })
    expect(row(ids.out!).transferAccountId).toBeNull()
    expect(row(ids.into!).transferAccountId).toBeNull()
  })

  it('saves nothing when a line’s category is gone', () => {
    const lines = toLines([
      [-500, 'household'],
      [-500, null],
    ])
    lines[1]!.categoryId = 999
    const fields = {
      accountId: ids.everyday!,
      date: '2026-05-08',
      amountCents: -1000,
      description: 'FAKE KMART',
      categoryId: null,
      notes: '',
      lines,
    }
    const count = () =>
      db.prepare('SELECT count(*) FROM transactions').pluck().get()
    const before = count()
    expect(createTransaction(db, fields)).toEqual({
      ok: false,
      reason: 'not-found',
    })
    expect(count()).toBe(before)
    expect(
      updateTransaction(db, {
        ...fieldsOf(ids.woolworths!),
        amountCents: -1000,
        lines,
      }),
    ).toEqual({ ok: false, reason: 'not-found' })
    expect(row(ids.woolworths!)).toMatchObject({
      amountCents: -10000,
      lines: toLines([
        [-7000, 'groceries'],
        [-3000, 'household'],
      ]),
    })
  })
})

describe('finding split transactions', () => {
  const may = { from: '2026-05-01', to: '2026-05-31' }
  /** The list under a filter: description and the amount shown, and its total. */
  const list = (filter: TransactionFilter) => ({
    rows: pageTransactions(db, { filter, limit: 100 }).rows.map((found) => [
      found.description,
      found.categoryCents ?? found.amountCents,
    ]),
    totals: totalTransactions(db, filter),
  })

  it('lists a split transaction under each category of its lines, with its part there', () => {
    expect(list({ ...may, category: ids.groceries! })).toEqual({
      rows: [
        ['FAKE COLES', -4000],
        ['FAKE WOOLWORTHS', -7000],
      ],
      totals: [{ currency: 'AUD', count: 2, cents: -11000 }],
    })
    expect(list({ ...may, category: ids.food! }).totals).toEqual([
      { currency: 'AUD', count: 2, cents: -11000 },
    ])
    expect(list({ ...may, category: ids.household! })).toEqual({
      rows: [
        ['FAKE REFUND', 1000],
        ['FAKE TARGET', -4500],
        ['FAKE WOOLWORTHS', -3000],
      ],
      totals: [{ currency: 'AUD', count: 3, cents: -6500 }],
    })
    expect(list({ ...may, category: 'none' })).toEqual({
      rows: [['FAKE TARGET', -1500]],
      totals: [{ currency: 'AUD', count: 1, cents: -1500 }],
    })
    // Without a category, a transaction is its whole amount.
    expect(list(may).totals).toEqual([
      { currency: 'AUD', count: 7, cents: 281000 },
    ])
  })

  it('adds up under each category as the month’s report does', () => {
    const { report } = reportData(db, '2026-05', 'AUD')
    for (const { categoryId, netCents } of report.categories) {
      const [total] = totalTransactions(db, {
        ...may,
        category: categoryId ?? 'none',
      })
      expect(total?.cents, String(categoryId)).toBe(netCents)
    }
  })

  it('finds a split transaction by a line’s note', () => {
    const fields = fieldsOf(ids.target!)
    fields.lines[1] = { ...fields.lines[1]!, note: 'Fake batteries' }
    expect(updateTransaction(db, fields)).toEqual({ ok: true })
    expect(list({ text: 'batteries' }).rows).toEqual([['FAKE TARGET', -6000]])
  })

  it('counts a split transaction once in each category of its lines, and once under their parent', () => {
    const counts = (name: string) => {
      const found = listCategories(db).find((entry) => entry.id === ids[name])
      return [found?.transactionCount, found?.splitCount]
    }
    // Food counts its subcategories' transactions, as filtering by it does.
    expect(['food', 'groceries', 'household', 'salary'].map(counts)).toEqual([
      [2, 1],
      [2, 1],
      [3, 2],
      [1, 0],
    ])
    // Lines in two subcategories of Food are one transaction under Food.
    ids.takeaway = category('Fake Takeaway', 'food')
    const fields = fieldsOf(ids.woolworths!)
    fields.lines[1] = { ...fields.lines[1]!, categoryId: ids.takeaway }
    expect(updateTransaction(db, fields)).toEqual({ ok: true })
    expect(['food', 'groceries', 'takeaway', 'household'].map(counts)).toEqual([
      [2, 1],
      [2, 1],
      [1, 1],
      [2, 1],
    ])
  })
})

describe('what leaves a split transaction alone', () => {
  it('a rule, which categorizes only transactions with no lines', () => {
    const plain = add('2026-05-08', -2500, 'FAKE TARGET 2', null)
    const rule = { pattern: 'FAKE TARGET', match: 'contains' as const }
    expect(ruleReach(db, rule)).toEqual({
      matches: 2,
      taken: 0,
      uncategorized: 1,
    })
    expect(
      createRule(db, { ...rule, categoryId: ids.household!, apply: true }),
    ).toMatchObject({ ok: true, applied: 1 })
    expect(row(plain).categoryId).toBe(ids.household)
    expect(row(ids.target!)).toMatchObject({
      categoryId: null,
      lines: toLines([
        [-4500, 'household'],
        [-1500, null],
      ]),
    })
  })

  it('a transfer, which never pairs a split transaction', () => {
    // As much into savings, the day the split purchase left everyday.
    const deposit = add('2026-05-05', 6000, 'FAKE DEPOSIT', null, 'savings')
    expect(possibleTransfers(db)).toEqual([])
    expect(pairTransfers(db)).toBe(0)
    expect(transferChoices(db, ids.target!)).toEqual([])
    expect(transferChoices(db, deposit)).toEqual([])
    const notAPair = { ok: false, reason: 'not-a-pair' }
    expect(linkTransfer(db, ids.target!, deposit)).toEqual(notAPair)
    expect(linkTransfer(db, deposit, ids.target!)).toEqual(notAPair)

    // Without its lines it is a candidate again.
    const unsplit = { ...fieldsOf(ids.target!), lines: [] }
    expect(updateTransaction(db, unsplit)).toEqual({ ok: true })
    expect(possibleTransfers(db)).toHaveLength(1)
  })

  it('a move to another account, which takes the lines along', () => {
    const before = reportData(db, '2026-05', 'AUD')
    const moved = { ...fieldsOf(ids.woolworths!), accountId: ids.savings! }
    expect(updateTransaction(db, moved)).toEqual({ ok: true })
    expect(row(ids.woolworths!).lines).toEqual(moved.lines)
    expect(reportData(db, '2026-05', 'AUD')).toEqual(before)
    expect(balanceOn(db, ids.savings!, '2026-05-31')).toBe(50000 - 10000)
  })
})

describe('exporting split transactions', () => {
  beforeEach(() => {
    const fields = { ...fieldsOf(ids.target!), notes: 'Fake receipt 12' }
    fields.lines[1] = { ...fields.lines[1]!, note: 'Fake batteries' }
    expect(updateTransaction(db, fields)).toEqual({ ok: true })
  })

  it('writes a CSV row per line, in its category, with its place and note', () => {
    const [header, ...rows] = parse(ledgerCsv(db), { bom: true }) as string[][]
    expect(header!.slice(-3)).toEqual(['Notes', 'Split', 'Line note'])
    const split = rows
      .filter((row) => row[3] === 'FAKE WOOLWORTHS' || row[3] === 'FAKE TARGET')
      .map((row) => [row[3], row[4], row[5], row[7], row[8], row[9]])
    expect(split).toEqual([
      [
        'FAKE WOOLWORTHS',
        '-70.00',
        'Fake Food › Fake Groceries',
        '',
        '1 of 2',
        '',
      ],
      ['FAKE WOOLWORTHS', '-30.00', 'Fake Household', '', '2 of 2', ''],
      [
        'FAKE TARGET',
        '-45.00',
        'Fake Household',
        'Fake receipt 12',
        '1 of 2',
        '',
      ],
      [
        'FAKE TARGET',
        '-15.00',
        '',
        'Fake receipt 12',
        '2 of 2',
        'Fake batteries',
      ],
    ])
    expect(rows.find((row) => row[3] === 'FAKE COLES')!.slice(8)).toEqual([
      '',
      '',
    ])
    // Each account's rows still add up to its balance.
    const everyday = rows
      .filter((row) => row[1] === 'Fake Everyday')
      .reduce((sum, row) => sum + Math.round(Number(row[4]) * 100), 0)
    expect(everyday).toBe(balanceOn(db, ids.everyday!, '2026-05-31'))
  })

  it('lists a line per row in the month’s statement, marked as in the CSV, with both notes', () => {
    const may = statement(db, '2026-05', 'AUD')
    const rows = may.rows.filter(
      (row) =>
        row.description === 'FAKE WOOLWORTHS' ||
        row.description === 'FAKE TARGET',
    )
    expect(
      rows.map((row) => [row.amountCents, row.category, row.split, row.notes]),
    ).toEqual([
      [-7000, 'Fake Food › Fake Groceries', '1 of 2', ''],
      [-3000, 'Fake Household', '2 of 2', ''],
      [-4500, 'Fake Household', '1 of 2', 'Fake receipt 12'],
      [-1500, '', '2 of 2', 'Fake receipt 12 · Fake batteries'],
    ])
    expect(
      may.rows.find((row) => row.description === 'FAKE COLES')?.split,
    ).toBe('')

    // The workbook gives the place in a column of its own.
    const sheet = statementSheets(may).find(
      (entry) => entry.name === 'Transactions',
    )!
    expect(sheet.rows[0]!.cells.at(-1)).toBe('Split')
    expect(
      sheet.rows
        .filter((row) => row.cells[2] === 'FAKE WOOLWORTHS')
        .map((row) => row.cells.at(-1)),
    ).toEqual(['1 of 2', '2 of 2'])
    // The PDF under the description, where the notes go.
    expect(statementPage(may)).toContain(
      'FAKE WOOLWORTHS<span class="note">Split · 1 of 2</span>',
    )
  })
})
