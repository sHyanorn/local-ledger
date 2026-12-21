// Scheduled transactions (D064): each date a schedule falls on is handled
// once, by adding its transaction or taking one already in the ledger.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAccount, deleteAccount } from '../../src/main/ledger/accounts'
import {
  createCategory,
  deleteCategory,
} from '../../src/main/ledger/categories'
import {
  createTransaction,
  deleteTransaction,
} from '../../src/main/ledger/transactions'
import type { Db } from '../../src/main/vault/database'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let db: Db
let account: number
let category: number
beforeEach(() => {
  temp = tempDatabase('ledger-schedules-')
  db = temp.db
  const created = createAccount(db, {
    name: 'Fake Everyday',
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  const housing = createCategory(db, { name: 'Fake Housing', parentId: null })
  if (!created.ok || !housing.ok) throw new Error('no account or category')
  account = created.id
  category = housing.id
})
afterEach(() => temp.dispose())

const addTransaction = (date: string, amountCents: number) => {
  const result = createTransaction(db, {
    accountId: account,
    date,
    amountCents,
    description: 'Fake Rent',
    categoryId: null,
    notes: '',
    lines: [],
  })
  if (!result.ok) throw new Error('no transaction')
  return result.id
}

describe('the schedule tables', () => {
  const insert = (
    values: Partial<{
      amount_cents: number
      unit: string
      every: number
      first_date: string
      end_date: string | null
      times: number | null
    }> = {},
  ) =>
    Number(
      db
        .prepare(
          `INSERT INTO schedules (account_id, description, amount_cents,
             category_id, unit, every, first_date, end_date, times)
           VALUES (@account, 'Fake Rent', @amount_cents, @category, @unit,
             @every, @first_date, @end_date, @times)`,
        )
        .run({
          account,
          category,
          amount_cents: -200_000,
          unit: 'month',
          every: 1,
          first_date: '2026-01-31',
          end_date: null,
          times: null,
          ...values,
        }).lastInsertRowid,
    )
  const occurrences = () =>
    db
      .prepare(
        'SELECT schedule_id, date, transaction_id FROM schedule_occurrences',
      )
      .all()

  it('hold only a schedule that can repeat', () => {
    expect(insert()).toBeGreaterThan(0)
    expect(insert({ end_date: '2026-01-31' })).toBeGreaterThan(0)
    expect(insert({ times: 999 })).toBeGreaterThan(0)
    for (const values of [
      { amount_cents: 0 },
      { unit: 'fortnight' },
      { every: 0 },
      { every: 100 },
      { first_date: '2026-1-31' },
      { end_date: '2026-01-30' },
      { times: 0 },
      { times: 1000 },
      { end_date: '2026-12-31', times: 12 },
    ]) {
      expect(() => insert(values), JSON.stringify(values)).toThrow(
        /CHECK constraint failed/,
      )
    }
  })

  it('handle each date of a schedule once, and take each transaction once', () => {
    const schedule = insert()
    const taken = addTransaction('2026-01-31', -200_000)
    const record = db.prepare(
      'INSERT INTO schedule_occurrences (schedule_id, date, transaction_id) VALUES (?, ?, ?)',
    )
    record.run(schedule, '2026-01-31', taken)
    expect(() => record.run(schedule, '2026-01-31', null)).toThrow(
      /UNIQUE constraint failed/,
    )
    expect(() => record.run(insert(), '2026-01-31', taken)).toThrow(
      /UNIQUE constraint failed/,
    )
    // A deleted transaction leaves its date handled.
    deleteTransaction(db, taken)
    expect(occurrences()).toEqual([
      { schedule_id: schedule, date: '2026-01-31', transaction_id: null },
    ])
  })

  it('go with their account, and lose a deleted category', () => {
    const schedule = insert()
    db.prepare(
      "INSERT INTO schedule_occurrences (schedule_id, date) VALUES (?, '2026-01-31')",
    ).run(schedule)
    deleteCategory(db, category)
    expect(
      db.prepare('SELECT category_id FROM schedules').pluck().all(),
    ).toEqual([null])
    expect(deleteAccount(db, account)).toEqual({ ok: true })
    expect(db.prepare('SELECT count(*) FROM schedules').pluck().get()).toBe(0)
    expect(occurrences()).toEqual([])
  })
})
