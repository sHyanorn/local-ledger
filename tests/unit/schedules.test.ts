// Scheduled transactions (D064): each date a schedule falls on is handled
// once, by adding its transaction or taking one already in the ledger.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  archiveAccount,
  createAccount,
  deleteAccount,
  listAccounts,
} from '../../src/main/ledger/accounts'
import {
  createCategory,
  deleteCategory,
  listCategories,
} from '../../src/main/ledger/categories'
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  postSchedules,
  updateSchedule,
} from '../../src/main/ledger/schedules'
import {
  createTransaction,
  deleteTransaction,
} from '../../src/main/ledger/transactions'
import { linkTransfer, rejectTransfer } from '../../src/main/ledger/transfers'
import type { SplitLine } from '../../src/shared/ledger'
import type { ScheduleFields } from '../../src/shared/schedules'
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

const addTransaction = (
  date: string,
  amountCents: number,
  categoryId: number | null = null,
  lines: SplitLine[] = [],
) => {
  const result = createTransaction(db, {
    accountId: account,
    date,
    amountCents,
    description: 'Fake Bank Row',
    categoryId,
    notes: '',
    lines,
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

const RENT: ScheduleFields = {
  accountId: 0,
  description: 'Fake Rent',
  amountCents: -200_000,
  categoryId: null,
  notes: 'Fake lease',
  unit: 'month',
  every: 1,
  firstDate: '2026-01-31',
  endDate: null,
  times: null,
}

/** A schedule of rent, saved on `today`; it has handled the dates due then. */
const schedule = (
  fields: Partial<ScheduleFields> = {},
  today = '2000-01-01',
) => {
  const result = createSchedule(
    db,
    { ...RENT, accountId: account, categoryId: category, ...fields },
    today,
  )
  if (!result.ok) throw new Error('no schedule')
  return result.id
}

/** The ledger's transactions in date order, as date, amount and description. */
const ledger = () =>
  db
    .prepare(
      `SELECT date, amount_cents AS amountCents, description FROM transactions
       ORDER BY date, id`,
    )
    .all()
const rent = (...dates: string[]) =>
  dates.map((date) => ({
    date,
    amountCents: -200_000,
    description: 'Fake Rent',
  }))
const handled = (id: number) =>
  db
    .prepare(
      `SELECT date, transaction_id AS transactionId FROM schedule_occurrences
       WHERE schedule_id = ? ORDER BY date`,
    )
    .all(id) as { date: string; transactionId: number | null }[]

describe('posting a schedule', () => {
  it('adds each date due, in date order, and nothing more that day', () => {
    schedule()
    expect(postSchedules(db, '2026-04-29')).toEqual({ added: 3, taken: 0 })
    expect(ledger()).toEqual(rent('2026-01-31', '2026-02-28', '2026-03-31'))
    expect(
      db
        .prepare(
          `SELECT category_id AS categoryId, notes, import_batch_id AS batch, hash
           FROM transactions ORDER BY id`,
        )
        .all(),
    ).toEqual(
      Array(3).fill({
        categoryId: category,
        notes: 'Fake lease',
        batch: null,
        hash: null,
      }),
    )
    expect(postSchedules(db, '2026-04-29')).toEqual({ added: 0, taken: 0 })
    expect(ledger()).toHaveLength(3)
  })

  it('adds the dates missed while the vault was closed, in date order', () => {
    const id = schedule()
    postSchedules(db, '2026-02-01')
    expect(postSchedules(db, '2026-05-30')).toEqual({ added: 3, taken: 0 })
    const ids = handled(id).map((row) => row.transactionId)
    expect(handled(id).map((row) => row.date)).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ])
    expect(ids).toEqual([...ids].sort((a, b) => a! - b!))
  })

  it('adds nothing again when the clock is set back, and goes on once it is right', () => {
    schedule()
    postSchedules(db, '2026-03-31')
    expect(postSchedules(db, '2026-01-01')).toEqual({ added: 0, taken: 0 })
    expect(postSchedules(db, '2026-03-31')).toEqual({ added: 0, taken: 0 })
    expect(postSchedules(db, '2026-04-30')).toEqual({ added: 1, taken: 0 })
    expect(ledger()).toEqual(
      rent('2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'),
    )
  })

  it('leaves nothing behind when it stops partway, and adds each date once after', () => {
    schedule()
    db.exec(`
      CREATE TEMP TRIGGER crash BEFORE INSERT ON schedule_occurrences
        WHEN (SELECT count(*) FROM schedule_occurrences) = 2
      BEGIN SELECT RAISE(ABORT, 'fake crash'); END
    `)
    expect(() => postSchedules(db, '2026-04-30', true)).toThrow('fake crash')
    expect(ledger()).toEqual([])
    db.exec('DROP TRIGGER crash')
    expect(postSchedules(db, '2026-04-30', true)).toEqual({
      added: 4,
      taken: 0,
    })
    expect(ledger()).toEqual(
      rent('2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'),
    )
  })

  it('does not add again a transaction the user deleted', () => {
    const id = schedule()
    postSchedules(db, '2026-02-28')
    // The last date handled too, which still counts as handled.
    for (const { transactionId } of handled(id))
      deleteTransaction(db, transactionId!)
    expect(postSchedules(db, '2026-03-31')).toEqual({ added: 1, taken: 0 })
    expect(ledger()).toEqual(rent('2026-03-31'))
  })

  it('adds one for each of two schedules of the same amount and day', () => {
    schedule()
    schedule({ description: 'Fake Rent' })
    expect(postSchedules(db, '2026-01-31')).toEqual({ added: 2, taken: 0 })
    expect(ledger()).toEqual(rent('2026-01-31', '2026-01-31'))
  })

  it('ends on its end date or after its number of times', () => {
    schedule({ endDate: '2026-03-15' })
    schedule({ times: 2, description: 'Fake Rent' })
    expect(postSchedules(db, '2027-01-01')).toEqual({ added: 4, taken: 0 })
    expect(ledger()).toEqual(
      rent('2026-01-31', '2026-01-31', '2026-02-28', '2026-02-28'),
    )
  })

  it('handles the dates of an archived account without adding them', () => {
    const id = schedule()
    archiveAccount(db, account, true)
    expect(postSchedules(db, '2026-02-28')).toEqual({ added: 0, taken: 0 })
    expect(handled(id)).toEqual([
      { date: '2026-01-31', transactionId: null },
      { date: '2026-02-28', transactionId: null },
    ])
    expect(listSchedules(db)[0]).toMatchObject({
      archived: true,
      lastDate: '2026-02-28',
    })
    archiveAccount(db, account, false)
    expect(postSchedules(db, '2026-03-31')).toEqual({ added: 1, taken: 0 })
    expect(ledger()).toEqual(rent('2026-03-31'))
  })
})

describe('dates that a clock ahead may have brought', () => {
  it('wait while one schedule has more than three, the others going on', () => {
    const lease = schedule()
    schedule({ unit: 'year', description: 'Fake Fee' })
    const asked = {
      added: 1,
      taken: 0,
      waiting: { count: 4, from: '2026-01-31', to: '2026-04-30' },
    }
    expect(postSchedules(db, '2026-04-30')).toEqual(asked)
    expect(handled(lease)).toEqual([])
    // Asked again the next time, until confirmed.
    expect(postSchedules(db, '2026-04-30')).toEqual({ ...asked, added: 0 })
    expect(postSchedules(db, '2026-04-30', true)).toEqual({
      added: 4,
      taken: 0,
    })
    expect(ledger()).toHaveLength(5)
    expect(postSchedules(db, '2026-05-31')).toEqual({ added: 1, taken: 0 })
  })

  it('wait when one is more than a year after the newest transaction', () => {
    addTransaction('2026-03-01', -100)
    schedule({ unit: 'year', firstDate: '2027-03-01' })
    expect(postSchedules(db, '2027-03-01')).toEqual({ added: 1, taken: 0 })
    schedule({ unit: 'year', firstDate: '2028-03-02' })
    expect(postSchedules(db, '2028-03-02')).toEqual({
      added: 1,
      taken: 0,
      waiting: { count: 1, from: '2028-03-02', to: '2028-03-02' },
    })
  })

  it('wait too when another schedule is saved, whose own do not', () => {
    const lease = schedule()
    const saved = createSchedule(
      db,
      { ...RENT, accountId: account, description: 'Fake Bond' },
      '2026-05-31',
    )
    expect(saved).toMatchObject({ ok: true, added: 5 })
    expect(handled(lease)).toEqual([])
    expect(
      updateSchedule(
        db,
        { ...RENT, accountId: account, id: lease, amountCents: -1 },
        '2026-05-31',
      ),
    ).toEqual({ ok: true, added: 5, taken: 0 })
  })

  it('are handled without a question in an archived account, which adds none', () => {
    const lease = schedule()
    archiveAccount(db, account, true)
    expect(postSchedules(db, '2026-12-31')).toEqual({ added: 0, taken: 0 })
    expect(handled(lease)).toHaveLength(12)
  })
})

describe('the dates of all schedules', () => {
  // The rent falls on 30 January and a bond of the same amount, with no
  // category, on 1 February. The bank has the rent on 31 January and a
  // purchase of the amount on 3 February. In date order the rent takes its
  // own row and the bond the purchase, as when the vault opens each day.
  const rows = () => {
    const shopping = createCategory(db, {
      name: 'Fake Shopping',
      parentId: null,
    })
    if (!shopping.ok) throw new Error('no category')
    return {
      rentRow: addTransaction('2026-01-31', -200_000, category),
      purchase: addTransaction('2026-02-03', -200_000, shopping.id),
    }
  }
  const BOND = {
    description: 'Fake Bond',
    categoryId: null,
    firstDate: '2026-02-01',
    times: 1,
  }

  it('are handled together in date order', () => {
    const bond = schedule(BOND)
    const lease = schedule({ firstDate: '2026-01-30', times: 1 })
    const { rentRow, purchase } = rows()
    expect(postSchedules(db, '2026-02-01')).toEqual({ added: 0, taken: 2 })
    expect(handled(lease)).toEqual([
      { date: '2026-01-30', transactionId: rentRow },
    ])
    expect(handled(bond)).toEqual([
      { date: '2026-02-01', transactionId: purchase },
    ])
  })

  it('take the same rows when the vault opens each day', () => {
    const bond = schedule(BOND)
    const lease = schedule({ firstDate: '2026-01-30', times: 1 })
    const { rentRow, purchase } = rows()
    for (const today of [
      '2026-01-29',
      '2026-01-30',
      '2026-01-31',
      '2026-02-01',
    ])
      expect(postSchedules(db, today).added).toBe(0)
    expect(handled(lease)[0]!.transactionId).toBe(rentRow)
    expect(handled(bond)[0]!.transactionId).toBe(purchase)
  })

  it('are handled in date order when a schedule is saved', () => {
    const lease = schedule({ firstDate: '2026-01-30', times: 1 })
    const { rentRow, purchase } = rows()
    const saved = createSchedule(
      db,
      { ...RENT, ...BOND, accountId: account },
      '2026-02-01',
    )
    expect(saved).toEqual({
      ok: true,
      id: expect.any(Number),
      added: 0,
      taken: 2,
    })
    expect(handled(lease)[0]!.transactionId).toBe(rentRow)
    expect(handled((saved as { id: number }).id)[0]!.transactionId).toBe(
      purchase,
    )
  })

  it('are handled in date order when a schedule is changed', () => {
    const bond = schedule(BOND)
    const lease = schedule({ firstDate: '2026-01-30', times: 1 })
    const { rentRow, purchase } = rows()
    expect(
      updateSchedule(
        db,
        { ...RENT, ...BOND, id: bond, accountId: account, notes: '' },
        '2026-02-01',
      ),
    ).toEqual({ ok: true, added: 0, taken: 2 })
    expect(handled(lease)[0]!.transactionId).toBe(rentRow)
    expect(handled(bond)[0]!.transactionId).toBe(purchase)
  })
})

describe('a transaction already in the ledger', () => {
  it('is taken for a date within 4 days of it, and none is added', () => {
    const early = addTransaction('2026-01-27', -200_000)
    const late = addTransaction('2026-04-04', -200_000)
    const id = schedule()
    expect(postSchedules(db, '2026-02-28')).toEqual({ added: 1, taken: 1 })
    expect(postSchedules(db, '2026-03-31')).toEqual({ added: 0, taken: 1 })
    expect(handled(id).map((row) => row.transactionId)).toEqual([
      early,
      expect.any(Number),
      late,
    ])
  })

  it('is left alone 5 days away, or with another amount or account', () => {
    addTransaction('2026-01-26', -200_000)
    addTransaction('2026-02-05', -200_000)
    addTransaction('2026-01-31', -200_001)
    const savings = createAccount(db, {
      name: 'Fake Savings',
      type: 'savings',
      currency: 'AUD',
      openingBalanceCents: 0,
    })
    if (!savings.ok) throw new Error('no account')
    createTransaction(db, {
      accountId: savings.id,
      date: '2026-01-31',
      amountCents: -200_000,
      description: 'Fake Bank Row',
      categoryId: null,
      notes: '',
      lines: [],
    })
    schedule()
    expect(postSchedules(db, '2026-01-31')).toEqual({ added: 1, taken: 0 })
  })

  it('is taken nearest the date first, then the one entered first', () => {
    addTransaction('2026-01-28', -200_000)
    const near = addTransaction('2026-02-02', -200_000)
    const id = schedule({ times: 1 })
    postSchedules(db, '2026-01-31')
    expect(handled(id)[0]!.transactionId).toBe(near)

    const before = addTransaction('2026-04-28', -200_000)
    addTransaction('2026-05-02', -200_000)
    const other = schedule({ firstDate: '2026-04-30', times: 1 })
    postSchedules(db, '2026-04-30')
    expect(handled(other)[0]!.transactionId).toBe(before)
  })

  it('is taken for its own day before a date some days off', () => {
    const row = addTransaction('2026-02-03', -200_000)
    const id = schedule({ unit: 'day', every: 3 })
    expect(postSchedules(db, '2026-02-03')).toEqual({ added: 1, taken: 1 })
    expect(handled(id)).toEqual([
      { date: '2026-01-31', transactionId: row + 1 },
      { date: '2026-02-03', transactionId: row },
    ])
  })

  it('is taken once, so the next date or schedule adds its own', () => {
    const row = addTransaction('2026-01-31', -200_000)
    const first = schedule({ unit: 'day' })
    const second = schedule({ unit: 'day', description: 'Fake Rent' })
    expect(postSchedules(db, '2026-02-01')).toEqual({ added: 3, taken: 1 })
    expect(handled(first).map((r) => r.transactionId)).toEqual([
      row,
      expect.any(Number),
    ])
    expect(handled(second).map((r) => r.transactionId)).not.toContain(row)
  })

  it('is left alone when it is a side of a transfer, paired or possible', () => {
    const savings = createAccount(db, {
      name: 'Fake Savings',
      type: 'savings',
      currency: 'AUD',
      openingBalanceCents: 0,
    })
    if (!savings.ok) throw new Error('no account')
    const saved = (date: string) => {
      const result = createTransaction(db, {
        accountId: savings.id,
        date,
        amountCents: 200_000,
        description: 'Fake Bank Row',
        categoryId: null,
        notes: '',
        lines: [],
      })
      if (!result.ok) throw new Error('no transaction')
      return result.id
    }
    // A transfer to savings of the rent's amount on each date: paired, then
    // offered to pair, then turned down, which is no transfer.
    const paired = linkTransfer(
      db,
      addTransaction('2026-01-31', -200_000),
      saved('2026-01-31'),
    )
    expect(paired).toEqual({ ok: true })
    addTransaction('2026-02-28', -200_000)
    saved('2026-03-02')
    const out = addTransaction('2026-03-31', -200_000)
    const into = saved('2026-03-31')
    expect(rejectTransfer(db, out, into)).toEqual({ ok: true })
    // The rent, and a schedule of money into savings.
    const rentId = schedule({ categoryId: null })
    const saving = schedule({
      accountId: savings.id,
      amountCents: 200_000,
      categoryId: null,
    })
    expect(postSchedules(db, '2026-02-28')).toEqual({ added: 4, taken: 0 })
    expect(postSchedules(db, '2026-03-31')).toEqual({ added: 0, taken: 2 })
    expect(handled(rentId)[2]!.transactionId).toBe(out)
    expect(handled(saving)[2]!.transactionId).toBe(into)
  })

  it('is taken only in the schedule’s category, or where either has none', () => {
    const other = createCategory(db, { name: 'Fake Shopping', parentId: null })
    if (!other.ok) throw new Error('no category')
    // A purchase of the same amount near the date is another expense.
    const purchase = addTransaction('2026-01-31', -200_000, other.id)
    const id = schedule()
    expect(postSchedules(db, '2026-01-31')).toEqual({ added: 1, taken: 0 })

    const same = addTransaction('2026-02-28', -200_000, category)
    const none = addTransaction('2026-03-31', -200_000)
    const split = addTransaction('2026-04-30', -200_000, null, [
      { amountCents: -150_000, categoryId: category, note: '' },
      { amountCents: -50_000, categoryId: other.id, note: '' },
    ])
    expect(postSchedules(db, '2026-04-30')).toEqual({ added: 0, taken: 3 })
    expect(
      handled(id)
        .slice(1)
        .map((r) => r.transactionId),
    ).toEqual([same, none, split])

    // A schedule with no category takes the purchase left alone above.
    const uncategorized = schedule({ categoryId: null, times: 1 })
    postSchedules(db, '2026-01-31')
    expect(handled(uncategorized)[0]!.transactionId).toBe(purchase)
  })

  it('is taken when split only for a line with a category that matches', () => {
    const shopping = createCategory(db, {
      name: 'Fake Shopping',
      parentId: null,
    })
    const rentals = createCategory(db, {
      name: 'Fake Rentals',
      parentId: category,
    })
    if (!shopping.ok || !rentals.ok) throw new Error('no category')
    const lines = (categoryId: number) => [
      { amountCents: -150_000, categoryId, note: '' },
      { amountCents: -50_000, categoryId: null, note: '' },
    ]
    // A line with no category does not put the split in the schedule's.
    const elsewhere = addTransaction(
      '2026-01-31',
      -200_000,
      null,
      lines(shopping.id),
    )
    const rented = addTransaction(
      '2026-02-28',
      -200_000,
      null,
      lines(rentals.id),
    )
    const id = schedule({ times: 2 })
    expect(postSchedules(db, '2026-02-28')).toEqual({ added: 1, taken: 1 })
    expect(handled(id)[1]!.transactionId).toBe(rented)

    // A schedule with no category takes it.
    const uncategorized = schedule({ categoryId: null, times: 1 })
    postSchedules(db, '2026-01-31')
    expect(handled(uncategorized)[0]!.transactionId).toBe(elsewhere)
  })

  it('is taken in a subcategory of the schedule’s category, or its parent', () => {
    const subcategory = (name: string) => {
      const result = createCategory(db, { name, parentId: category })
      if (!result.ok) throw new Error('no category')
      return result.id
    }
    const rentals = subcategory('Fake Rentals')
    const utilities = subcategory('Fake Utilities')
    const sub = addTransaction('2026-01-31', -200_000, rentals)
    const parent = addTransaction('2026-04-30', -200_000, category)
    // A category beside the schedule's is another expense.
    const beside = addTransaction('2026-07-31', -200_000, utilities)
    const housing = schedule({ times: 1 })
    const rented = schedule({ categoryId: rentals, firstDate: '2026-04-30' })
    expect(postSchedules(db, '2026-07-31', true)).toEqual({
      added: 3,
      taken: 2,
    })
    expect(handled(housing)[0]!.transactionId).toBe(sub)
    expect(handled(rented)[0]!.transactionId).toBe(parent)
    expect(handled(rented).map((r) => r.transactionId)).not.toContain(beside)
  })
})

describe('saving a schedule', () => {
  it('handles the dates due at once, and lists the schedule with the last one', () => {
    addTransaction('2026-01-30', -200_000)
    const result = createSchedule(
      db,
      { ...RENT, accountId: account, categoryId: category },
      '2026-03-01',
    )
    expect(result).toEqual({
      ok: true,
      id: expect.any(Number),
      added: 1,
      taken: 1,
    })
    expect(listSchedules(db)).toEqual([
      {
        ...RENT,
        id: (result as { id: number }).id,
        accountId: account,
        categoryId: category,
        currency: 'AUD',
        archived: false,
        lastDate: '2026-02-28',
      },
    ])
  })

  it('saves nothing when the account or category is gone', () => {
    for (const fields of [{ accountId: 999 }, { categoryId: 999 }]) {
      expect(
        createSchedule(
          db,
          { ...RENT, accountId: account, ...fields },
          '2026-03-01',
        ),
      ).toEqual({ ok: false, reason: 'not-found' })
    }
    expect(listSchedules(db)).toEqual([])
    expect(ledger()).toEqual([])
  })

  it('changes only the dates after the last one handled', () => {
    const id = schedule({}, '2026-02-28')
    const result = updateSchedule(
      db,
      {
        ...RENT,
        id,
        accountId: account,
        amountCents: -210_000,
        firstDate: '2025-12-31',
      },
      '2026-03-31',
    )
    expect(result).toEqual({ ok: true, added: 1, taken: 0 })
    expect(ledger()).toEqual([
      ...rent('2026-01-31', '2026-02-28'),
      { date: '2026-03-31', amountCents: -210_000, description: 'Fake Rent' },
    ])
    expect(
      updateSchedule(
        db,
        { ...RENT, id: 999, accountId: account },
        '2026-03-31',
      ),
    ).toEqual({ ok: false, reason: 'not-found' })
  })

  it('can be deleted, leaving the transactions it added', () => {
    const id = schedule({}, '2026-02-28')
    expect(deleteSchedule(db, id)).toEqual({ ok: true })
    expect(deleteSchedule(db, id)).toEqual({ ok: false, reason: 'not-found' })
    expect(listSchedules(db)).toEqual([])
    expect(ledger()).toEqual(rent('2026-01-31', '2026-02-28'))
  })
})

describe('the schedules of an account or category', () => {
  it('are counted, a category’s with its subcategories', () => {
    const rentals = createCategory(db, {
      name: 'Fake Rentals',
      parentId: category,
    })
    if (!rentals.ok) throw new Error('no category')
    schedule()
    schedule({ categoryId: rentals.id })
    schedule({ categoryId: null })
    expect(listAccounts(db)).toMatchObject([{ scheduleCount: 3 }])
    expect(listCategories(db)).toMatchObject([
      { id: category, scheduleCount: 2 },
      { id: rentals.id, scheduleCount: 1 },
    ])
  })
})
