import { parse } from 'csv-parse/sync'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ledgerCsv } from '../../src/main/export/csv'
import {
  archiveAccount,
  createAccount,
  listAccounts,
} from '../../src/main/ledger/accounts'
import { createCategory } from '../../src/main/ledger/categories'
import { createTransaction } from '../../src/main/ledger/transactions'
import { linkTransfer } from '../../src/main/ledger/transfers'
import type { Db } from '../../src/main/vault/database'
import type { Currency } from '../../src/shared/money'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

const HEADER = [
  'Date',
  'Account',
  'Currency',
  'Description',
  'Amount',
  'Category',
  'Transfer account',
  'Notes',
  'Split',
  'Line note',
]

/** The file as a CSV parser reads it: the header, then the records. */
function read(text: string) {
  const [header, ...rows] = parse(text, { bom: true }) as string[][]
  return { header, rows }
}

describe('ledger CSV', () => {
  let temp: TempDatabase
  let db: Db
  const ids: Record<string, number> = {}
  beforeEach(() => {
    temp = tempDatabase('ledger-csv-')
    db = temp.db
  })
  afterEach(() => temp.dispose())

  const account = (
    name: string,
    currency: Currency,
    openingBalanceCents: number,
  ) => {
    const result = createAccount(db, {
      name,
      type: 'bank',
      currency,
      openingBalanceCents,
    })
    if (!result.ok) throw new Error('no account')
    ids[name] = result.id
  }
  const category = (name: string, parent: string | null = null) => {
    const result = createCategory(db, {
      name,
      parentId: parent ? ids[parent]! : null,
    })
    if (!result.ok) throw new Error('no category')
    ids[name] = result.id
  }
  const add = (
    accountName: string,
    date: string,
    amountCents: number,
    description: string,
    categoryName: string | null = null,
    notes = '',
  ) => {
    const result = createTransaction(db, {
      accountId: ids[accountName]!,
      date,
      amountCents,
      description,
      categoryId: categoryName ? ids[categoryName]! : null,
      notes,
      lines: [],
    })
    if (!result.ok) throw new Error('no transaction')
    return result.id
  }

  it('holds every transaction, and each account balance follows from the file alone', () => {
    account('Fake Everyday', 'AUD', 123456)
    account('Fake Savings', 'AUD', 0)
    account('Fake Travel', 'CNY', -5000)
    account('Fake Unused', 'AUD', 0)
    category('Fake Food')
    category('Fake Coffee', 'Fake Food')
    add('Fake Everyday', '2026-11-02', -450, 'Fake Cafe', 'Fake Coffee', 'x')
    const out = add('Fake Everyday', '2026-11-03', -10000, 'Fake transfer out')
    const into = add('Fake Savings', '2026-11-05', 10000, 'Fake transfer in')
    add('Fake Everyday', '2025-01-31', 250000, 'Fake salary')
    add('Fake Travel', '2026-11-04', -2005, 'Fake noodles', 'Fake Food')
    expect(linkTransfer(db, out, into)).toEqual({ ok: true })

    const text = ledgerCsv(db)
    expect(text.startsWith('\uFEFF"Date","Account",')).toBe(true)
    const { header, rows } = read(text)
    expect(header).toEqual(HEADER)
    // Opening balances have no date and come first; zero ones are left out.
    expect(rows).toEqual([
      [
        '',
        'Fake Everyday',
        'AUD',
        'Opening balance',
        '1234.56',
        '',
        '',
        '',
        '',
        '',
      ],
      [
        '',
        'Fake Travel',
        'CNY',
        'Opening balance',
        '-50.00',
        '',
        '',
        '',
        '',
        '',
      ],
      [
        '2025-01-31',
        'Fake Everyday',
        'AUD',
        'Fake salary',
        '2500.00',
        '',
        '',
        '',
        '',
        '',
      ],
      [
        '2026-11-02',
        'Fake Everyday',
        'AUD',
        'Fake Cafe',
        '-4.50',
        'Fake Food › Fake Coffee',
        '',
        'x',
        '',
        '',
      ],
      [
        '2026-11-03',
        'Fake Everyday',
        'AUD',
        'Fake transfer out',
        '-100.00',
        '',
        'Fake Savings',
        '',
        '',
        '',
      ],
      [
        '2026-11-04',
        'Fake Travel',
        'CNY',
        'Fake noodles',
        '-20.05',
        'Fake Food',
        '',
        '',
        '',
        '',
      ],
      [
        '2026-11-05',
        'Fake Savings',
        'AUD',
        'Fake transfer in',
        '100.00',
        '',
        'Fake Everyday',
        '',
        '',
        '',
      ],
    ])

    const transactions = rows.filter((row) => row[0] !== '')
    expect(transactions).toHaveLength(
      (
        db.prepare('SELECT count(*) AS n FROM transactions').get() as {
          n: number
        }
      ).n,
    )
    const totals = new Map<string, number>()
    for (const row of rows) {
      const cents = Math.round(Number(row[4]) * 100)
      totals.set(row[1]!, (totals.get(row[1]!) ?? 0) + cents)
    }
    for (const { name, balanceCents } of listAccounts(db)) {
      expect(totals.get(name) ?? 0, name).toBe(balanceCents)
    }
  })

  it('prefixes text that starts like a formula, and leaves amounts as numbers', () => {
    account('=Fake Account', 'AUD', -100)
    category('+Fake Category')
    const starts = [
      '=1+1',
      '+1+1',
      '-1+1',
      '@SUM(A1)',
      '\tTab',
      '\rReturn',
      '\nLine',
      '＝1+1',
    ]
    for (const description of starts) {
      add(
        '=Fake Account',
        '2026-11-02',
        -450,
        description,
        '+Fake Category',
        '@note',
      )
    }
    add('=Fake Account', '2026-11-03', 450, '-Fake refund')

    const text = ledgerCsv(db)
    const { rows } = read(text)
    expect(rows.map((row) => row[3])).toEqual([
      'Opening balance',
      ...starts.map((start) => `'${start}`),
      "'-Fake refund",
    ])
    for (const row of rows) expect(row[1]).toBe("'=Fake Account")
    expect(rows.slice(1, -1).map((row) => [row[5], row[7]])).toEqual(
      starts.map(() => ["'+Fake Category", "'@note"]),
    )
    // Amounts, negative ones included, are numbers as written.
    expect(rows.map((row) => row[4])).toEqual([
      '-1.00',
      ...starts.map(() => '-4.50'),
      '4.50',
    ])
    expect(text).toContain('"\'=Fake Account","AUD","Opening balance","-1.00"')
  })

  it('gives back text with commas, quotes and line breaks as it was', () => {
    account('Fake, "Joint"', 'AUD', 0)
    const description = 'Fake "Cafe", Newtown\nline two\r\nline three'
    add('Fake, "Joint"', '2026-11-02', -450, description, null, 'a,b\n"c"')
    const { rows } = read(ledgerCsv(db))
    expect(rows).toEqual([
      [
        '2026-11-02',
        'Fake, "Joint"',
        'AUD',
        description,
        '-4.50',
        '',
        '',
        'a,b\n"c"',
        '',
        '',
      ],
    ])
  })

  it('includes archived accounts, with their opening balance and transfers', () => {
    account('Fake Everyday', 'AUD', 0)
    account('Fake Closed', 'AUD', 5000)
    const out = add('Fake Closed', '2026-11-03', -5000, 'Fake closing')
    const into = add('Fake Everyday', '2026-11-03', 5000, 'Fake from closed')
    expect(linkTransfer(db, out, into)).toEqual({ ok: true })
    expect(archiveAccount(db, ids['Fake Closed']!, true)).toEqual({ ok: true })
    expect(
      read(ledgerCsv(db)).rows.map((row) => [
        row[0],
        row[1],
        row[3],
        row[4],
        row[6],
      ]),
    ).toEqual([
      ['', 'Fake Closed', 'Opening balance', '50.00', ''],
      ['2026-11-03', 'Fake Closed', 'Fake closing', '-50.00', 'Fake Everyday'],
      [
        '2026-11-03',
        'Fake Everyday',
        'Fake from closed',
        '50.00',
        'Fake Closed',
      ],
    ])
  })

  it('is the header alone for an empty ledger', () => {
    const text = ledgerCsv(db)
    expect(read(text)).toEqual({ header: HEADER, rows: [] })
    expect(text).toBe(
      `\uFEFF${HEADER.map((name) => `"${name}"`).join(',')}\r\n`,
    )
  })
})
