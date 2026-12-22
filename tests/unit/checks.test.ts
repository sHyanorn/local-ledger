// Balance checks (D066): a bank balance the ledger matches is kept with its
// day, by hand or by an import, and every read says whether the ledger still
// matches it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { undoBatch } from '../../src/main/import/batches'
import { ImportSession } from '../../src/main/import/session'
import {
  createAccount,
  deleteAccount,
  listAccounts,
  updateAccount,
} from '../../src/main/ledger/accounts'
import {
  checkBalance,
  listChecks,
  removeCheck,
} from '../../src/main/ledger/checks'
import {
  createTransaction,
  deleteTransaction,
  updateTransaction,
} from '../../src/main/ledger/transactions'
import type { Db } from '../../src/main/vault/database'
import type { AccountFields } from '../../src/shared/ledger'
import { centsToDecimal } from '../../src/shared/money'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

const TODAY = '2026-07-15'

let temp: TempDatabase
let db: Db
let everyday: number
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${TODAY}T12:00:00`))
  temp = tempDatabase('ledger-checks-')
  db = temp.db
  everyday = account()
})
afterEach(() => {
  temp.dispose()
  vi.useRealTimers()
})

function account(fields: Partial<AccountFields> = {}): number {
  const result = createAccount(db, {
    name: 'Fake Everyday',
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
    ...fields,
  })
  if (!result.ok) throw new Error(result.reason)
  return result.id
}

const fields = (date: string, amountCents: number, accountId = everyday) => ({
  accountId,
  date,
  amountCents,
  description: 'Fake Cafe',
  categoryId: null,
  notes: '',
  lines: [],
})
function transaction(...args: Parameters<typeof fields>): number {
  const result = createTransaction(db, fields(...args))
  if (!result.ok) throw new Error(result.reason)
  return result.id
}

const check = (date: string, bankCents: number, id = everyday) =>
  checkBalance(db, { id, date, bankCents }, TODAY)
/** Each check kept: its day, the bank's balance, and the ledger's. */
const kept = () =>
  listChecks(db).map(({ date, bankCents, ledgerCents }) => [
    date,
    bankCents,
    ledgerCents,
  ])
const shown = (id = everyday) => {
  const { checkedTo, latestCheck } = listAccounts(db).find((a) => a.id === id)!
  return { checkedTo, latest: latestCheck?.date ?? null }
}

/** Imports every new row of a CommBank file, each row with the balance after it, from `balance`. */
function importStatement(balance: number, rows: [string, number][]) {
  const text = rows
    .map(([date, cents], index) => {
      balance += cents
      const day = date.split('-').toReversed().join('/')
      return `${day},${centsToDecimal(cents)},FAKE SHOP ${index},${centsToDecimal(balance)}`
    })
    .join('\n')
  const session = new ImportSession()
  const opened = session.open(db, 'fake.csv', new TextEncoder().encode(text))
  if (!opened.ok) throw new Error(opened.reason)
  const request = {
    id: opened.file.id,
    encoding: opened.file.encoding,
    mapping: opened.file.mapping!,
    targets: [{ key: '', accountId: everyday }],
  }
  const preview = session.preview(db, request)
  if (!preview.ok) throw new Error(preview.reason)
  return (confirmed = false) => {
    const done = session.commit(db, {
      ...request,
      confirmed,
      selected: preview.preview.rows
        .filter((row) => row.status === 'new')
        .map((row) => row.index),
      openings: [],
    })
    if (!done.ok) throw new Error(done.reason)
    return done
  }
}

describe('a balance the user types', () => {
  it('is kept with its day when the ledger’s matches it', () => {
    transaction('2026-05-30', -450)
    transaction('2026-06-01', -1000)
    expect(check('2026-05-31', -450)).toEqual({ ok: true, cents: -450 })
    expect(listChecks(db)).toEqual([
      {
        accountId: everyday,
        account: 'Fake Everyday',
        currency: 'AUD',
        date: '2026-05-31',
        bankCents: -450,
        ledgerCents: -450,
      },
    ])
    expect(shown()).toEqual({ checkedTo: '2026-05-31', latest: '2026-05-31' })
  })

  it('is not kept when the ledger’s differs, nor without the account', () => {
    transaction('2026-05-30', -450)
    expect(check('2026-05-31', -451)).toEqual({ ok: true, cents: -450 })
    expect(check('2026-05-31', 0, everyday + 1)).toEqual({
      ok: false,
      reason: 'not-found',
    })
    expect(kept()).toEqual([])
    expect(shown()).toEqual({ checkedTo: null, latest: null })
  })

  it.each([TODAY, '2026-08-01'])(
    'on %s, a day not over, is kept as of yesterday, less the transactions since',
    (date) => {
      transaction('2026-07-14', -450)
      transaction(TODAY, -1000)
      expect(check(date, -1450)).toEqual({ ok: true, cents: -1450 })
      expect(kept()).toEqual([['2026-07-14', -450, -450]])
    },
  )

  it('takes the place of an earlier one for its day', () => {
    const id = transaction('2026-05-30', -450)
    check('2026-05-31', -450)
    updateTransaction(db, { id, ...fields('2026-05-30', -500) })
    check('2026-05-31', -500)
    expect(kept()).toEqual([['2026-05-31', -500, -500]])
  })

  it('goes when the user removes it, and the one before it is the latest again', () => {
    transaction('2026-05-30', -450)
    check('2026-05-31', -450)
    check('2026-06-30', -450)
    const remove = () => removeCheck(db, { id: everyday, date: '2026-06-30' })
    expect(remove()).toEqual({ ok: true })
    expect(shown()).toEqual({ checkedTo: '2026-05-31', latest: '2026-05-31' })
    expect(remove()).toEqual({ ok: false, reason: 'not-found' })
  })
})

describe('an account’s checks', () => {
  it('follow the ledger: a change shows, and so does putting it right', () => {
    transaction('2026-04-10', -100)
    const may = transaction('2026-05-10', -200)
    check('2026-04-30', -100)
    check('2026-05-31', -300)
    updateTransaction(db, { id: may, ...fields('2026-05-10', -250) })
    expect(kept()).toEqual([
      ['2026-04-30', -100, -100],
      ['2026-05-31', -300, -350],
    ])
    expect(shown()).toEqual({ checkedTo: '2026-04-30', latest: '2026-05-31' })
    updateTransaction(db, { id: may, ...fields('2026-05-10', -200) })
    expect(shown()).toEqual({ checkedTo: '2026-05-31', latest: '2026-05-31' })
  })

  it('count the transactions of the checked day itself, and none of the day after', () => {
    transaction('2026-05-31', -100)
    check('2026-05-31', -100)
    transaction('2026-06-01', -5)
    expect(kept()).toEqual([['2026-05-31', -100, -100]])
    transaction('2026-05-31', -7)
    expect(kept()).toEqual([['2026-05-31', -100, -107]])
  })

  it('are each account’s own, from its own opening balance', () => {
    const savings = account({ name: 'Fake Savings', openingBalanceCents: 5000 })
    transaction('2026-05-10', -100)
    transaction('2026-05-10', 300, savings)
    check('2026-05-31', -100)
    check('2026-04-30', 5000, savings)
    check('2026-05-31', 5300, savings)
    expect(kept()).toEqual([
      ['2026-05-31', -100, -100],
      ['2026-04-30', 5000, 5000],
      ['2026-05-31', 5300, 5300],
    ])
  })

  it('go with the account, and when an account without transactions changes its currency', () => {
    check('2026-05-31', 0)
    const named = {
      id: everyday,
      name: 'Fake Everyday',
      type: 'bank',
      openingBalanceCents: 0,
    } as const
    account({ name: 'Fake Other' })
    // A name already taken changes nothing, so the check stays.
    updateAccount(db, { ...named, name: 'Fake Other', currency: 'CNY' })
    expect(kept()).toHaveLength(1)
    updateAccount(db, { ...named, currency: 'CNY' })
    expect(kept()).toEqual([])

    check('2026-05-31', 0)
    expect(deleteAccount(db, everyday)).toEqual({ ok: true })
    expect(kept()).toEqual([])
  })
})

describe('an import', () => {
  it('keeps the balance its file states when the ledger’s matches it', () => {
    importStatement(0, [
      ['2026-05-02', -450],
      ['2026-05-30', -1000],
    ])()
    expect(kept()).toEqual([['2026-05-30', -1450, -1450]])
  })

  it('keeps none when they differ', () => {
    importStatement(700, [['2026-05-02', -450]])()
    expect(kept()).toEqual([])
  })

  it('of a file that ends today keeps yesterday’s', () => {
    importStatement(0, [
      ['2026-07-14', -450],
      [TODAY, -1000],
    ])()
    expect(kept()).toEqual([['2026-07-14', -450, -450]])
  })

  it('leaves neither rows nor a check when keeping the check fails', () => {
    const commit = importStatement(0, [['2026-05-02', -450]])
    db.exec(`CREATE TEMP TRIGGER fake_crash BEFORE INSERT ON balance_checks
      BEGIN SELECT RAISE(ABORT, 'fake crash'); END`)
    expect(commit).toThrow('fake crash')
    const rows = (table: string) =>
      db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()
    expect(['transactions', 'import_batches'].map(rows)).toEqual([0, 0])
    db.exec('DROP TRIGGER fake_crash')
    // The file still waits, so the same import goes through.
    expect(commit()).toMatchObject({ ok: true, count: 1 })
    expect(kept()).toEqual([['2026-05-02', -450, -450]])
  })

  it('takes its check with it when undone, and leaves one made by hand', () => {
    const first = importStatement(0, [['2026-05-31', -450]])()
    const second = importStatement(-450, [['2026-06-30', -1000]])()
    expect(kept()).toHaveLength(2)
    undoBatch(db, second.id)
    expect(kept()).toEqual([['2026-05-31', -450, -450]])
    // The same balance typed by hand no longer goes with the import.
    check('2026-05-31', -450)
    undoBatch(db, first.id)
    expect(kept()).toEqual([['2026-05-31', -450, 0]])
  })

  it('leaves a check of its day by hand, unless the bank now states another balance', () => {
    transaction('2026-05-31', -450)
    check('2026-05-31', -450)
    // Two rows of the day that come to nothing.
    const same = importStatement(-450, [
      ['2026-05-31', -20],
      ['2026-05-31', 20],
    ])()
    undoBatch(db, same.id)
    expect(kept()).toEqual([['2026-05-31', -450, -450]])

    const other = importStatement(-450, [['2026-05-31', -30]])(true)
    expect(kept()).toEqual([['2026-05-31', -480, -480]])
    undoBatch(db, other.id)
    expect(kept()).toEqual([])
  })
})

it('a deleted transaction shows in every check from its day on', () => {
  transaction('2026-04-10', -100)
  const may = transaction('2026-05-10', -200)
  check('2026-04-30', -100)
  check('2026-05-31', -300)
  check('2026-06-30', -300)
  deleteTransaction(db, may)
  expect(kept()).toEqual([
    ['2026-04-30', -100, -100],
    ['2026-05-31', -300, -100],
    ['2026-06-30', -300, -100],
  ])
})
