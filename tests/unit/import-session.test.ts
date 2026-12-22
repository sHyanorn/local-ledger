import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listBatches, undoBatch } from '../../src/main/import/batches'
import { classify, fingerprints, similarity } from '../../src/main/import/dedup'
import { ImportSession } from '../../src/main/import/session'
import {
  archiveAccount,
  createAccount,
  updateAccount,
} from '../../src/main/ledger/accounts'
import {
  createTransaction,
  deleteTransaction,
  setTransactionCategory,
  updateTransaction,
} from '../../src/main/ledger/transactions'
import { createCategory } from '../../src/main/ledger/categories'
import { askFirst, balanceOn } from '../../src/main/ledger/checks'
import type { Db } from '../../src/main/vault/database'
import type { ImportFile, Mapping } from '../../src/shared/imports'
import { centsToDecimal } from '../../src/shared/money'
import { tempDatabase, type TempDatabase } from '../support/temp-database'
import { previewAndCommit } from '../support/import'
import {
  balancesAfter,
  unmatchedAfter,
} from '../../src/renderer/src/ledger/importing'

let temp: TempDatabase
let db: Db
beforeEach(() => {
  temp = tempDatabase('ledger-import-')
  db = temp.db
})
afterEach(() => temp.dispose())

const account = (name = 'Fake Everyday') => {
  const result = createAccount(db, {
    name,
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  if (!result.ok) throw new Error('no account')
  return result.id
}
const manual = (
  accountId: number,
  date: string,
  amountCents: number,
  description: string,
) => {
  const result = createTransaction(db, {
    accountId,
    date,
    amountCents,
    description,
    categoryId: null,
    notes: '',
    lines: [],
  })
  if (!result.ok) throw new Error('no transaction')
  return result.id
}
const bytes = (text: string) => new TextEncoder().encode(text)
const sample = (name: string) =>
  readFileSync(join(__dirname, '../fixtures/csv', name))
const rows = () =>
  db
    .prepare(
      'SELECT account_id AS accountId, date, amount_cents AS cents, description, import_batch_id AS batch FROM transactions ORDER BY id',
    )
    .all()

function opened(
  session: ImportSession,
  data: Uint8Array,
  name = 'file.csv',
): ImportFile {
  const result = session.open(db, name, data)
  if (!result.ok) throw new Error(result.reason)
  return result.file
}
const request = (file: ImportFile, accountId: number, mapping?: Mapping) => ({
  id: file.id,
  encoding: file.encoding,
  mapping: mapping ?? file.mapping!,
  targets: [{ key: '', accountId }],
})
const everything = (
  session: ImportSession,
  file: ImportFile,
  accountId: number,
) => {
  const preview = session.preview(db, request(file, accountId))
  if (!preview.ok) throw new Error(preview.reason)
  return preview.preview.rows.map((row) => row.index)
}
/** Imports a file as the page proposes, its new rows only; gives every row's status. */
const importAsProposed = (text: string, accountId: number) => {
  const session = new ImportSession()
  const file = opened(session, bytes(text))
  const preview = session.preview(db, request(file, accountId))
  if (!preview.ok) throw new Error(preview.reason)
  const statuses = preview.preview.rows.map((row) => row.status)
  const selected = preview.preview.rows
    .filter((row) => row.status === 'new')
    .map((row) => row.index)
  const done = session.commit(db, {
    ...request(file, accountId),
    selected,
    openings: [],
  })
  if (!done.ok) throw new Error(done.reason)
  return statuses
}

it('takes a transfer reworded with another number for a likely duplicate, though rules tell them apart', () => {
  const everyday = account()
  importAsProposed(
    '01/05/2026,-20.00,Transfer to xx1234 CommBank app',
    everyday,
  )
  expect(
    importAsProposed(
      '02/05/2026,-20.00,Transfer to 99001 CommBank app\n03/05/2026,-1.00,Fake',
      everyday,
    ),
  ).toEqual(['possible', 'new'])
})

describe('fingerprints', () => {
  const row = {
    index: 0,
    accountId: 1,
    date: '2026-05-03',
    cents: -450,
    description: 'Fake Cafe',
  }

  it('counts identical rows instead of merging them', () => {
    const [first, second, other] = fingerprints([
      row,
      { ...row, index: 1 },
      { ...row, index: 2, cents: -451 },
    ])
    expect(first).not.toBe(second)
    expect(other).not.toBe(first)
    expect(fingerprints([row, row])).toEqual([first, second])
  })

  it('ignores case and spacing in the description', () => {
    expect(fingerprints([{ ...row, description: 'FAKE  cafe' }])).toEqual(
      fingerprints([row]),
    )
  })

  it('counts each account separately', () => {
    const prints = fingerprints([row, { ...row, accountId: 2 }])
    expect(prints[0]).toBe(prints[1])
  })
})

describe('similarity', () => {
  it('is the share of words in common', () => {
    const words = (text: string) =>
      new Set(text.toLowerCase().split(' ').filter(Boolean))
    expect(
      similarity(words('Fake Cafe Newtown'), words('fake cafe')),
    ).toBeCloseTo(2 / 3)
    expect(similarity(words('Fake Cafe'), words('Other Shop'))).toBe(0)
    expect(similarity(new Set(), new Set())).toBe(0)
  })
})

describe('classify', () => {
  it('flags a hand-entered transaction once, leaving the other alike row new', () => {
    const everyday = account()
    const existing = manual(everyday, '2026-05-02', -450, 'Fake Cafe')
    const incoming = [0, 1].map((index) => ({
      index,
      accountId: everyday,
      date: '2026-05-03',
      cents: -450,
      description: 'FAKE CAFE NEWTOWN',
    }))
    const result = classify(db, incoming)
    expect(result.map((entry) => entry.status)).toEqual(['possible', 'new'])
    expect(result[0]?.match).toEqual({
      id: existing,
      date: '2026-05-02',
      amountCents: -450,
      description: 'Fake Cafe',
    })
  })

  it('matches the closest date first, then the most alike description', () => {
    const everyday = account()
    manual(everyday, '2026-05-07', -450, 'Fake Cafe')
    manual(everyday, '2026-05-04', -450, 'Something Else')
    const alike = manual(everyday, '2026-05-02', -450, 'Fake Cafe')
    const result = classify(db, [
      {
        index: 0,
        accountId: everyday,
        date: '2026-05-03',
        cents: -450,
        description: 'Fake Cafe',
      },
    ])
    expect(result[0]?.match?.id).toBe(alike)
  })

  it('prefers a nearer date over a more alike description', () => {
    const everyday = account()
    manual(everyday, '2026-05-06', -450, 'Fake Cafe')
    const nearer = manual(everyday, '2026-05-02', -450, 'Other Words')
    const result = classify(db, [
      {
        index: 0,
        accountId: everyday,
        date: '2026-05-03',
        cents: -450,
        description: 'Fake Cafe',
      },
    ])
    expect(result[0]?.match?.id).toBe(nearer)
  })

  it('ranks by date, then wording, whatever order the ledger holds them in', () => {
    const everyday = account()
    // Inserted farthest first, so the table's own order is the wrong one.
    manual(everyday, '2026-05-06', -450, 'Fake Cafe')
    const reworded = manual(everyday, '2026-05-03', -450, 'Other Words')
    const alike = manual(everyday, '2026-05-03', -450, 'Fake Cafe')
    const result = classify(db, [
      {
        index: 0,
        accountId: everyday,
        date: '2026-05-03',
        cents: -450,
        description: 'Fake Cafe',
      },
      {
        index: 1,
        accountId: everyday,
        date: '2026-05-03',
        cents: -450,
        description: 'Other Words',
      },
    ])
    expect(result.map((entry) => entry.match?.id)).toEqual([alike, reworded])
  })

  it('looks at the nearest few candidates only, so many alike rows stay fast', () => {
    const everyday = account()
    const alike = 500
    const insert = db.prepare(
      "INSERT INTO transactions (account_id, date, amount_cents, description) VALUES (?, '2026-05-03', -100, 'Fake Same')",
    )
    db.transaction(() => {
      for (let i = 0; i < alike; i++) insert.run(everyday)
    })()
    const incoming = Array.from({ length: alike }, (_, index) => ({
      index,
      accountId: everyday,
      date: '2026-05-03',
      cents: -100,
      description: `Fake Same ${index}`,
    }))
    // Counts the candidates the query of nearby transactions gives classify.
    let candidates = 0
    const counted = new Proxy(db, {
      get(target, key) {
        if (key !== 'prepare') {
          const value: unknown = Reflect.get(target, key)
          return typeof value === 'function' ? value.bind(target) : value
        }
        return (sql: string) => {
          const statement = target.prepare(sql)
          if (!sql.includes('OFFSET')) return statement
          const all = statement.all.bind(statement)
          statement.all = (...args: unknown[]) => {
            const rows = all(...args)
            candidates += rows.length
            return rows
          }
          return statement
        }
      },
    })
    const result = classify(counted, incoming)
    // Ten for each row; comparing every pair would be 125,000.
    expect(candidates).toBeGreaterThan(0)
    expect(candidates).toBeLessThanOrEqual(alike * 10)
    expect(
      result.filter((entry) => entry.status === 'possible').length,
    ).toBeGreaterThan(0)
  })

  it('finds a hand-entered match past ten rows matched exactly', () => {
    const everyday = account()
    const session = new ImportSession()
    const text = Array.from(
      { length: 10 },
      (_, index) => `03/05/2026,-4.50,Fake Same ${index},1`,
    ).join('\n')
    const first = opened(session, bytes(text))
    previewAndCommit(db, session, {
      ...request(first, everyday),
      selected: [...Array(10).keys()],
    })
    const hand = manual(everyday, '2026-05-05', -450, 'Fake Typed By Hand')
    const result = classify(db, [
      ...Array.from({ length: 10 }, (_, index) => ({
        index,
        accountId: everyday,
        date: '2026-05-03',
        cents: -450,
        description: `Fake Same ${index}`,
      })),
      {
        index: 10,
        accountId: everyday,
        date: '2026-05-03',
        cents: -450,
        description: 'Fake New Wording',
      },
    ])
    expect(result[10]).toMatchObject({
      status: 'possible',
      match: { id: hand },
    })
  })

  it('offers every alike row a candidate when there are more than ten', () => {
    const everyday = account()
    for (let i = 0; i < 14; i++)
      manual(everyday, '2026-05-03', -450, 'Fake Old Wording')
    const result = classify(
      db,
      Array.from({ length: 14 }, (_, index) => ({
        index,
        accountId: everyday,
        date: '2026-05-03',
        cents: -450,
        description: 'Fake New Wording',
      })),
    )
    expect(result.every((entry) => entry.status === 'possible')).toBe(true)
  })

  const bus = {
    index: 0,
    date: '2026-01-09',
    cents: -500,
    description: 'Fake Bus Fare',
  }
  const meal = {
    index: 1,
    date: '2026-01-09',
    cents: -2000,
    description: 'Fake Meal',
  }

  it('leaves a row new when an imported row of its amount names another payee', () => {
    const everyday = account()
    const session = new ImportSession()
    const first = opened(session, bytes('08/01/2026,-5.00,Fake Coffee,1'))
    previewAndCommit(db, session, {
      ...request(first, everyday),
      selected: [0],
    })
    const rows = [bus, meal].map((row) => ({ ...row, accountId: everyday }))
    expect(classify(db, rows).map((entry) => entry.status)).toEqual([
      'new',
      'new',
    ])
    const coffee = {
      index: 0,
      accountId: everyday,
      date: '2026-01-08',
      cents: -500,
      description: 'Fake Coffee',
    }
    expect(
      classify(db, [
        coffee,
        ...rows.map((row) => ({ ...row, index: row.index + 1 })),
      ]).map((entry) => entry.status),
    ).toEqual(['duplicate', 'new', 'new'])
  })

  it('flags a row against a hand-entered row of its amount, whatever its words', () => {
    const everyday = account()
    const coffee = manual(everyday, '2026-01-08', -500, 'Fake Coffee')
    const result = classify(
      db,
      [bus, meal].map((row) => ({ ...row, accountId: everyday })),
    )
    expect(result.map((entry) => entry.status)).toEqual(['possible', 'new'])
    expect(result[0]?.match?.id).toBe(coffee)

    const typed = manual(everyday, '2026-05-02', -450, 'Coffee')
    expect(
      classify(db, [
        {
          index: 0,
          accountId: everyday,
          date: '2026-05-03',
          cents: -450,
          description: 'FAKE CAFE NEWTOWN',
        },
      ])[0],
    ).toMatchObject({ status: 'possible', match: { id: typed } })
  })

  it('catches a duplicate the bank reformatted', () => {
    const everyday = account()
    const session = new ImportSession()
    const first = opened(session, bytes('02/05/2026,-4.50,Fake Cafe Newtown,1'))
    previewAndCommit(db, session, {
      ...request(first, everyday),
      selected: [0],
    })
    const result = classify(db, [
      {
        index: 0,
        accountId: everyday,
        date: '2026-05-03',
        cents: -450,
        description: 'EFTPOS  fake cafe NEWTOWN AU Card xx0000',
      },
    ])
    expect(result[0]).toMatchObject({
      status: 'possible',
      match: { description: 'Fake Cafe Newtown' },
    })
  })

  it('finds a payee past ten nearer imported rows of the same amount', () => {
    const everyday = account()
    const session = new ImportSession()
    const first = opened(
      session,
      bytes(
        `${'03/05/2026,-4.50,Fake Bus Fare,1\n'.repeat(10)}06/05/2026,-4.50,Fake Cafe,1\n`,
      ),
    )
    previewAndCommit(db, session, {
      ...request(first, everyday),
      selected: [...Array(11).keys()],
    })
    const result = classify(db, [
      {
        index: 0,
        accountId: everyday,
        date: '2026-05-03',
        cents: -450,
        description: 'FAKE CAFE AU',
      },
    ])
    expect(result[0]).toMatchObject({
      status: 'possible',
      match: { date: '2026-05-06', description: 'Fake Cafe' },
    })
  })

  it('ignores other amounts, other accounts, and dates more than four days apart', () => {
    const everyday = account()
    const savings = account('Fake Savings')
    manual(everyday, '2026-05-03', -451, 'Fake Cafe')
    manual(savings, '2026-05-03', -450, 'Fake Cafe')
    manual(everyday, '2026-04-28', -450, 'Fake Cafe')
    manual(everyday, '2026-05-08', -450, 'Fake Cafe')
    const result = classify(db, [
      {
        index: 0,
        accountId: everyday,
        date: '2026-05-03',
        cents: -450,
        description: 'Fake Cafe',
      },
    ])
    expect(result[0]?.status).toBe('new')
    const edge = manual(everyday, '2026-05-07', -450, 'Fake Cafe')
    expect(
      classify(db, [
        {
          index: 0,
          accountId: everyday,
          date: '2026-05-03',
          cents: -450,
          description: 'Fake Cafe',
        },
      ])[0]?.match?.id,
    ).toBe(edge)
  })
})

describe('ImportSession', () => {
  it('imports a bank file, then finds every row already there', () => {
    const everyday = account()
    const session = new ImportSession()
    const file = opened(session, sample('commbank.csv'), 'commbank.csv')
    expect(file).toMatchObject({
      template: 'commbank',
      encoding: 'utf-8',
      columns: 4,
      groups: null,
    })
    expect(file.sample).toHaveLength(6)

    const committed = previewAndCommit(db, session, {
      ...request(file, everyday),
      selected: everything(session, file, everyday),
    })
    expect(committed).toEqual({
      ok: true,
      id: 1,
      count: 6,
      paired: 0,
      balances: [
        {
          accountId: everyday,
          date: '2026-05-29',
          bankCents: 123456,
          ledgerCents: 72124,
        },
      ],
    })
    expect(rows()).toHaveLength(6)
    // Two alike purchases on 3 May are both kept.
    expect(
      rows().filter((row) => (row as { date: string }).date === '2026-05-03'),
    ).toHaveLength(2)

    const again = opened(session, sample('commbank.csv'))
    const preview = session.preview(db, request(again, everyday))
    expect(preview.ok && preview.preview.rows.map((row) => row.status)).toEqual(
      Array(6).fill('duplicate'),
    )
    expect(
      previewAndCommit(db, session, {
        ...request(again, everyday),
        selected: [0, 1, 2, 3, 4, 5],
      }),
    ).toEqual({
      ok: false,
      reason: 'nothing',
    })
  })

  it('imports a third alike row from a later, overlapping file', () => {
    const everyday = account()
    const session = new ImportSession()
    const line = '03/05/2026,"-4.50","Fake Cafe","+1.00"\n'
    const first = opened(session, bytes(line.repeat(2)))
    previewAndCommit(db, session, {
      ...request(first, everyday),
      selected: [0, 1],
    })
    const second = opened(session, bytes(line.repeat(3)))
    const preview = session.preview(db, request(second, everyday))
    expect(preview.ok && preview.preview.rows.map((row) => row.status)).toEqual(
      ['duplicate', 'duplicate', 'new'],
    )
  })

  it('imports only the selected rows, and lists the errors', () => {
    const everyday = account()
    const session = new ImportSession()
    const file = opened(
      session,
      bytes(
        '01/05/2026,-1.00,Fake A,1\n31/02/2026,-2.00,Fake B,1\n02/05/2026,-3.00,Fake C,1\n',
      ),
    )
    const preview = session.preview(db, request(file, everyday))
    expect(preview.ok && preview.preview.errors).toEqual([
      { line: 2, problem: 'date', value: '31/02/2026' },
    ])
    expect(preview.ok && preview.preview.rows.map((row) => row.index)).toEqual([
      0, 1,
    ])
    previewAndCommit(db, session, { ...request(file, everyday), selected: [1] })
    expect(rows()).toMatchObject([{ description: 'Fake C' }])
  })

  it('gives a row that spans lines the line it starts on, counting a quoted CRLF as one', () => {
    const everyday = account()
    const session = new ImportSession()
    const file = opened(
      session,
      bytes(
        [
          '01/05/2026,"-4.50","FAKE CAFE\nSYDNEY","+995.50"',
          '02/05/2026,"-1,500.00","FAKE RENT ""MAY""\r\nREF 123456","-504.50"',
          '03/05/2026,"+3,000.00","FAKE SALARY","+2,495.50"',
          '04/05/2026,"abc","FAKE BAD\nAMOUNT","+2,495.50"',
          '05/05/2026,"-10.00","FAKE SHOP, CITY\n\nLINE3","+2,485.50"',
          '06/05/2026,"-4.50","FAKE CAFE SYDNEY","+2,481.00"',
          '',
        ].join('\r\n'),
      ),
    )
    expect(file.template).toBe('commbank')
    const shown = session.preview(db, request(file, everyday))
    if (!shown.ok) throw new Error(shown.reason)
    expect(shown.preview.errors).toEqual([
      { line: 6, problem: 'amount', value: 'abc' },
    ])
    expect(shown.preview.rows.map((row) => row.line)).toEqual([1, 3, 5, 8, 11])
  })

  it('takes a header and 50,000 rows, and refuses 50,001 rows with a header or without', () => {
    const everyday = account()
    const header = 'Date,Description,Amount\n'
    const body = (count: number) => '01/05/2026,Fake Cafe,-4.50\n'.repeat(count)

    const session = new ImportSession()
    const file = opened(session, bytes(header + body(50_000)))
    expect(file.mapping?.header).toBe(true)
    // Skipping the account leaves out the duplicate checks, which take
    // seconds for 50,000 rows on a busy machine, and not the row limit.
    const skipped = { ...request(file, everyday), targets: [] }
    expect(session.preview(db, skipped)).toEqual({
      ok: true,
      preview: { rows: [], errors: [], balances: [], unmatched: [] },
    })
    // The same records with the first one read as a row.
    expect(
      session.preview(db, {
        ...request(file, everyday),
        mapping: { ...file.mapping!, header: false },
      }),
    ).toEqual({ ok: false, reason: 'too-many-rows' })

    expect(session.open(db, 'file.csv', bytes(header + body(50_001)))).toEqual({
      ok: false,
      reason: 'too-many-rows',
    })
    const bare = opened(session, bytes(body(50_001)))
    expect(bare.mapping?.header).toBe(false)
    expect(session.preview(db, request(bare, everyday))).toEqual({
      ok: false,
      reason: 'too-many-rows',
    })
  }, 30_000)

  it('imports a semicolon file whose descriptions hold unquoted semicolons', () => {
    const everyday = account()
    const session = new ImportSession()
    const file = opened(
      session,
      bytes(
        'Date;Description;Amount\n01/05/2026;Fake Shop;-1.00\n02/05/2026;Fake Cafe; Table 4;-2.50\n03/05/2026;Fake Bar;-3.00\n',
      ),
    )
    const mapping: Mapping = {
      header: true,
      date: 0,
      dateOrder: 'dmy',
      description: [1],
      amount: { kind: 'signed', column: 2, negate: false },
    }
    previewAndCommit(db, session, {
      ...request(file, everyday, mapping),
      selected: [0, 1, 2],
    })
    expect(rows()).toMatchObject([
      { description: 'Fake Shop', cents: -100 },
      { description: 'Fake Cafe; Table 4', cents: -250 },
      { description: 'Fake Bar', cents: -300 },
    ])
  })

  it('refuses a commit whose settings changed since the preview', () => {
    const everyday = account()
    const savings = account('Fake Savings')
    manual(everyday, '2026-05-03', -450, 'Fake Cafe')
    const session = new ImportSession()
    const file = opened(
      session,
      bytes('03/05/2026,-4.50,Fake Cafe,1\n13/05/2026,-1.00,Fake Two,1\n'),
    )
    session.preview(db, request(file, savings))
    // Previewed for one account, sent for another: the indexes no longer
    // name what the user saw.
    expect(
      session.commit(db, {
        ...request(file, everyday),
        selected: [0],
        openings: [],
      }),
    ).toEqual({ ok: false, reason: 'changed' })
    const swapped: Mapping = { ...file.mapping!, dateOrder: 'mdy' }
    expect(
      session.commit(db, {
        ...request(file, savings, swapped),
        selected: [0],
        openings: [],
      }),
    ).toEqual({ ok: false, reason: 'changed' })
    expect(rows()).toHaveLength(1)
    expect(
      session.commit(db, {
        ...request(file, savings),
        selected: [0],
        openings: [],
      }),
    ).toMatchObject({ ok: true, count: 1 })
  })

  it('imports a possible duplicate only when selected', () => {
    const everyday = account()
    manual(everyday, '2026-05-03', -450, 'Fake Cafe')
    const session = new ImportSession()
    const file = opened(session, bytes('03/05/2026,-4.50,FAKE CAFE,1\n'))
    const preview = session.preview(db, request(file, everyday))
    expect(preview.ok && preview.preview.rows[0]?.status).toBe('possible')
    previewAndCommit(db, session, { ...request(file, everyday), selected: [0] })
    expect(rows()).toHaveLength(2)
  })

  it('flags a transaction the next statement dates up to four days later', () => {
    const everyday = account()
    importAsProposed(
      '12/05/2026,-4.50,Fake Cafe Newtown,1\n14/05/2026,-12.00,Fake Bakery,1',
      everyday,
    )
    expect(
      importAsProposed(
        '16/05/2026,-4.50,Fake Cafe Newtown,1\n17/05/2026,-3.00,Fake Bus,1',
        everyday,
      ),
    ).toEqual(['possible', 'new'])
  })

  it('flags it again in the statement after an import that left it out', () => {
    const everyday = account()
    importAsProposed(
      '01/05/2026,-12.00,Fake Bakery,1\n13/05/2026,-4.50,Fake Cafe Newtown,1',
      everyday,
    )
    expect(
      importAsProposed(
        '01/05/2026,-12.00,Fake Bakery,1\n14/05/2026,-7.00,Fake Shop,1\n' +
          '15/05/2026,-4.50,EFTPOS Fake Cafe Newtown AU,1',
        everyday,
      ),
    ).toEqual(['duplicate', 'new', 'possible'])
    expect(
      importAsProposed(
        '15/05/2026,-4.50,EFTPOS Fake Cafe Newtown AU,1\n16/05/2026,-3.00,Fake Bus,1',
        everyday,
      ),
    ).toEqual(['possible', 'new'])
    expect(
      db
        .prepare('SELECT date FROM transactions WHERE amount_cents = -450')
        .pluck()
        .all(),
    ).toEqual(['2026-05-13'])
  })

  it('lists no errors from an account that is skipped', () => {
    const everyday = account()
    const session = new ImportSession()
    const text =
      'Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial\n' +
      '1111,29/05/2026,Fake Kept,1.00,,1,OTHER,\n' +
      '2222,31/02/2026,Fake Skipped Bad Date,1.00,,1,OTHER,\n'
    const file = opened(session, bytes(text))
    const preview = session.preview(db, {
      ...request(file, everyday),
      targets: [
        { key: '1111', accountId: everyday },
        { key: '2222', accountId: null },
      ],
    })
    expect(preview.ok && preview.preview).toMatchObject({
      rows: [{ description: 'Fake Kept' }],
      errors: [],
    })
  })

  it('splits a file of several accounts, and skips an account given none', () => {
    const everyday = account()
    const session = new ImportSession()
    const file = opened(session, sample('westpac.csv'))
    expect(file.groups).toEqual([
      { key: '000000000001', rows: 2 },
      { key: '0000', rows: 2 },
    ])
    const targets = [
      { key: '000000000001', accountId: everyday },
      { key: '0000', accountId: null },
    ]
    const preview = session.preview(db, { ...request(file, everyday), targets })
    expect(
      preview.ok && preview.preview.rows.map((row) => row.description),
    ).toEqual(['FAKE MARKET STALL SYDNEY AU', 'DEPOSIT FAKE EMPLOYER PTY LTD'])
  })

  it('rereads the file in another encoding', () => {
    const everyday = account()
    const session = new ImportSession()
    const file = opened(session, bytes('01/05/2026,-1.00,Café,1\n'))
    const preview = session.preview(db, {
      ...request(file, everyday),
      encoding: 'windows-1252',
    })
    expect(preview.ok && preview.preview.rows[0]?.description).toBe('CafÃ©')
  })

  it('refuses a request for another file or a missing account', () => {
    const everyday = account()
    const session = new ImportSession()
    const file = opened(session, sample('anz.csv'))
    expect(
      session.preview(db, {
        ...request(file, everyday),
        id: crypto.randomUUID(),
      }),
    ).toEqual({
      ok: false,
      reason: 'not-found',
    })
    expect(session.preview(db, request(file, everyday + 1))).toEqual({
      ok: false,
      reason: 'not-found',
    })
  })

  it('refuses an archived account, in the preview and at the commit', () => {
    const everyday = account()
    const session = new ImportSession()
    const file = opened(session, sample('anz.csv'))
    const selected = everything(session, file, everyday)
    archiveAccount(db, everyday, true)
    expect(
      session.commit(db, {
        ...request(file, everyday),
        selected,
        openings: [],
      }),
    ).toEqual({ ok: false, reason: 'not-found' })
    expect(session.preview(db, request(file, everyday))).toEqual({
      ok: false,
      reason: 'not-found',
    })
    expect(rows()).toHaveLength(0)
  })

  it('reports a file it cannot read, and zeroes its bytes', () => {
    const session = new ImportSession()
    const data = bytes('a,"b\n')
    expect(session.open(db, 'bad.csv', data)).toEqual({
      ok: false,
      reason: 'not-csv',
    })
    expect(data.every((byte) => byte === 0)).toBe(true)
  })

  it('drops the waiting file and zeroes its bytes when cleared or replaced', () => {
    const everyday = account()
    const session = new ImportSession()
    const data = Uint8Array.from(sample('anz.csv'))
    const file = opened(session, data)
    const currentData = Uint8Array.from(sample('nab.csv'))
    const current = opened(session, currentData)
    expect(data.every((byte) => byte === 0)).toBe(true)
    expect(session.preview(db, request(file, everyday)).ok).toBe(false)
    session.clear()
    expect(currentData.every((byte) => byte === 0)).toBe(true)
    expect(
      previewAndCommit(db, session, {
        ...request(current, everyday),
        selected: [0],
      }),
    ).toEqual({
      ok: false,
      reason: 'not-found',
    })
  })

  it('remembers changed columns for files with the same header, and forgets them on return', () => {
    const everyday = account()
    const session = new ImportSession()
    const text =
      'Posted,Details,Money Out,Money In,Balance\n2026-05-29,Fake Market Stall,15.26,,1234.56\n'
    const file = opened(session, bytes(text))
    const changed: Mapping = { ...file.mapping!, description: [1, 4] }
    previewAndCommit(db, session, {
      ...request(file, everyday, changed),
      selected: [0],
    })
    expect(opened(session, bytes(text)).mapping).toEqual(changed)

    const later = text.replace('2026-05-29', '2026-05-30')
    const reopened = opened(session, bytes(later))
    const detected: Mapping = { ...changed, description: [1] }
    previewAndCommit(db, session, {
      ...request(reopened, everyday, detected),
      selected: [0],
    })
    expect(opened(session, bytes(text)).mapping?.description).toEqual([1])
    expect(
      db.prepare('SELECT count(*) AS n FROM import_mappings').get(),
    ).toEqual({ n: 0 })
  })

  it('ignores a remembered mapping that no longer validates', () => {
    const session = new ImportSession()
    const text =
      'Posted,Details,Money Out,Money In,Balance\n2026-05-29,Fake,15.26,,1\n'
    db.prepare('INSERT INTO import_mappings VALUES (?, ?)').run(
      'posted\u001fdetails\u001fmoney out\u001fmoney in\u001fbalance',
      '{"header":true,"date":99}',
    )
    expect(opened(session, bytes(text)).mapping?.date).toBe(0)
  })

  it('imports amounts with a decimal comma when the mapping says so, and remembers it', () => {
    const everyday = account()
    const session = new ImportSession()
    const text =
      'Date;Amount;Details\n03/05/2026;-12,50;Fake Bakery\n04/05/2026;1.250,00;Fake Pay\n'
    const file = opened(session, bytes(text))
    const columns: Mapping = {
      header: true,
      date: 0,
      dateOrder: 'dmy',
      description: [2],
      amount: { kind: 'signed', column: 1, negate: false },
    }
    const plain = session.preview(db, request(file, everyday, columns))
    if (!plain.ok) throw new Error(plain.reason)
    expect(plain.preview.errors.map((error) => error.value)).toEqual([
      '-12,50',
      '1.250,00',
    ])

    const comma: Mapping = { ...columns, decimalComma: true }
    previewAndCommit(db, session, {
      ...request(file, everyday, comma),
      selected: [0, 1],
    })
    expect(rows()).toMatchObject([{ cents: -1250 }, { cents: 125000 }])
    expect(opened(session, bytes(text)).mapping?.decimalComma).toBe(true)
  })
})

describe('the balance check', () => {
  /** CommBank rows, oldest first, each with the balance after it from `opening`. */
  const statement = (opening: number, entries: [string, number, string][]) => {
    let balance = opening
    return bytes(
      entries
        .map(([date, cents, description]) => {
          balance += cents
          return `${date},${centsToDecimal(cents)},${description},${centsToDecimal(balance)}`
        })
        .join('\n'),
    )
  }
  const first: [string, number, string][] = [
    ['01/05/2026', -450, 'Fake Cafe'],
    ['02/05/2026', 200000, 'Fake Employer'],
    ['03/05/2026', -6000, 'Fake Grocer'],
  ]
  const second: [string, number, string][] = [
    ['16/05/2026', -1200, 'Fake Bakery'],
    ['17/05/2026', -2500, 'Fake Fuel'],
  ]
  const opening = (openingBalanceCents: number, name = 'Fake Everyday') => {
    const result = createAccount(db, {
      name,
      type: 'bank',
      currency: 'AUD',
      openingBalanceCents,
    })
    if (!result.ok) throw new Error('no account')
    return result.id
  }
  /** Imports every row of the file; gives the balance checks. */
  const imported = (data: Uint8Array, accountId: number) => {
    const session = new ImportSession()
    const file = opened(session, data)
    const committed = previewAndCommit(db, session, {
      ...request(file, accountId),
      selected: everything(session, file, accountId),
    })
    if (!committed.ok) throw new Error(committed.reason)
    return committed.balances
  }
  const check = (
    accountId: number,
    date: string,
    bankCents: number,
    ledgerCents = bankCents,
  ) => ({ accountId, date, bankCents, ledgerCents })

  it('finds the ledger at the bank’s balance after each statement', () => {
    const everyday = opening(10000)
    expect(imported(statement(10000, first), everyday)).toEqual([
      check(everyday, '2026-05-03', 203550),
    ])
    expect(imported(statement(203550, second), everyday)).toEqual([
      check(everyday, '2026-05-17', 199850),
    ])
  })

  it('differs by the amount of a transaction missing from the ledger', () => {
    const everyday = opening(10000)
    imported(statement(10000, first), everyday)
    const grocer = db
      .prepare("SELECT id FROM transactions WHERE description = 'Fake Grocer'")
      .pluck()
      .get() as number
    deleteTransaction(db, grocer)
    const [after] = imported(statement(203550, second), everyday)
    expect(after).toEqual(check(everyday, '2026-05-17', 199850, 205850))
    expect(after!.bankCents - after!.ledgerCents).toBe(-6000)
    // The first statement imported again brings it back.
    expect(imported(statement(10000, first), everyday)).toEqual([
      check(everyday, '2026-05-03', 203550),
    ])
  })

  it('reads a file listed newest first', () => {
    const everyday = opening(51332)
    expect(imported(sample('commbank.csv'), everyday)).toEqual([
      check(everyday, '2026-05-29', 123456),
    ])
  })

  it.each([
    ['newest', '03/05/2026,-2.00,Fake B,97.00\n03/05/2026,-1.00,Fake A,99.00'],
    ['oldest', '03/05/2026,-1.00,Fake A,99.00\n03/05/2026,-2.00,Fake B,97.00'],
  ])(
    'tells by the running balance that a file of one day lists its %s row first',
    (_, text) => {
      const everyday = opening(10000)
      expect(imported(bytes(text), everyday)).toEqual([
        check(everyday, '2026-05-03', 9700),
      ])
    },
  )

  it('adds the rows after the last balance stated, and checks nothing when none is', () => {
    const header =
      'Date,Amount,Account Number,,Transaction Type,Transaction Details,Balance,Category,Merchant Name'
    const everyday = opening(10000)
    expect(
      imported(
        bytes(
          [
            header,
            '02 May 26,-3.00,0000,,DEBIT,FAKE C,,,',
            '02 May 26,-2.00,0000,,DEBIT,FAKE B,,,',
            '01 May 26,-1.00,0000,,DEBIT,FAKE A,99.00,,',
          ].join('\n'),
        ),
        everyday,
      ),
    ).toEqual([check(everyday, '2026-05-02', 9400)])
    expect(
      imported(
        bytes([header, '04 May 26,-4.00,0000,,DEBIT,FAKE D,,,'].join('\n')),
        everyday,
      ),
    ).toEqual([])
  })

  it('counts the opening balance and earlier transactions, and none after the last day', () => {
    const everyday = opening(5000)
    manual(everyday, '2026-04-20', -2000, 'Fake Earlier')
    manual(everyday, '2026-06-01', 50000, 'Fake Later')
    expect(imported(statement(3000, first), everyday)).toEqual([
      check(everyday, '2026-05-03', 196550),
    ])
  })

  it('checks each account of a file apart, and none for an account given two', () => {
    const everyday = opening(-75018)
    const card = opening(0, 'Fake Card')
    const session = new ImportSession()
    const file = opened(session, sample('westpac.csv'))
    const committed = previewAndCommit(db, session, {
      ...request(file, everyday),
      targets: [
        { key: '000000000001', accountId: everyday },
        { key: '0000', accountId: card },
      ],
      selected: [0, 1, 2, 3],
    })
    expect(committed.ok && committed.balances).toEqual([
      check(everyday, '2026-05-29', 123456),
      check(card, '2026-05-27', 0, 9550),
    ])

    const joint = opening(0, 'Fake Joint')
    const again = opened(session, sample('westpac.csv'))
    expect(
      previewAndCommit(db, session, {
        ...request(again, joint),
        targets: [
          { key: '000000000001', accountId: joint },
          { key: '0000', accountId: joint },
        ],
        selected: [0, 1, 2, 3],
      }),
    ).toMatchObject({ ok: true, count: 4, balances: [] })
  })

  it('checks nothing in a file without a balance column', () => {
    expect(imported(sample('anz.csv'), opening(0))).toEqual([])
  })

  /** A file opened and previewed, as the import page receives it. */
  const previewed = (
    session: ImportSession,
    data: Uint8Array,
    accountId: number,
  ) => {
    const file = opened(session, data)
    const shown = session.preview(db, request(file, accountId))
    if (!shown.ok) throw new Error(shown.reason)
    return { file, preview: shown.preview }
  }
  const openingOf = (id: number) =>
    db
      .prepare('SELECT opening_balance_cents FROM accounts WHERE id = ?')
      .pluck()
      .get(id)
  // A fare on 16 May is a likely duplicate of the one on 14 May (D053).
  const fares: [string, number, string][] = [
    ['14/05/2026', -450, 'Fake Transit'],
    ['15/05/2026', -1200, 'Fake Bakery'],
  ]
  const nextFares: [string, number, string][] = [
    ['16/05/2026', -450, 'Fake Transit'],
    ['17/05/2026', -2500, 'Fake Fuel'],
  ]

  it('shows before the import the amount of a likely duplicate left out, and a match with it', () => {
    const everyday = opening(10000)
    imported(statement(10000, fares), everyday)
    const { preview } = previewed(
      new ImportSession(),
      statement(8350, nextFares),
      everyday,
    )
    expect(preview.balances).toEqual([
      { ...check(everyday, '2026-05-17', 5400, 8350), openingCents: null },
    ])
    expect(preview.rows.map((row) => row.status)).toEqual(['possible', 'new'])
    // The page selects the new row only.
    expect(balancesAfter(preview, new Set([1]), new Set())).toEqual([
      check(everyday, '2026-05-17', 5400, 5850),
    ])
    expect(balancesAfter(preview, new Set([0, 1]), new Set())).toEqual([
      check(everyday, '2026-05-17', 5400),
    ])
  })

  it.each([
    ['every row', [0, 1], 5400],
    ['the likely duplicate left out', [1], 5850],
  ])(
    'gives before the import what the notice gives after it, with %s',
    (_, selected, ledgerCents) => {
      const everyday = opening(10000)
      imported(statement(10000, fares), everyday)
      const session = new ImportSession()
      const { file, preview } = previewed(
        session,
        statement(8350, nextFares),
        everyday,
      )
      const page = balancesAfter(preview, new Set(selected), new Set())
      expect(page).toEqual([check(everyday, '2026-05-17', 5400, ledgerCents)])
      const committed = session.commit(db, {
        ...request(file, everyday),
        selected,
        openings: [],
      })
      expect(committed.ok && committed.balances).toEqual(page)
    },
  )

  it.each([
    ['oldest', statement(10000, first), '2026-05-03', 203550, 10000],
    ['newest', sample('commbank.csv'), '2026-05-29', 123456, 51332],
  ])(
    'offers an empty account the bank’s balance before a file listed %s first as its opening balance',
    (_, data, date, bankCents, openingCents) => {
      const everyday = opening(0)
      const session = new ImportSession()
      const { file, preview } = previewed(session, data, everyday)
      expect(preview.balances).toEqual([
        { ...check(everyday, date, bankCents, 0), openingCents },
      ])
      const selected = preview.rows.map((row) => row.index)
      expect(
        balancesAfter(preview, new Set(selected), new Set([everyday])),
      ).toEqual([check(everyday, date, bankCents)])
      const committed = session.commit(db, {
        ...request(file, everyday),
        selected,
        openings: [everyday],
      })
      expect(committed.ok && committed.balances).toEqual([
        check(everyday, date, bankCents),
      ])
      expect(openingOf(everyday)).toBe(openingCents)
    },
  )

  it('offers no opening balance to an account with a row that does not read', () => {
    const everyday = opening(0)
    // Newest first; the oldest row's amount does not read.
    const data = bytes(
      [
        '29/05/2026,"-15.26","FAKE MARKET","+934.74"',
        '28/05/2026,"+2000.00","Salary FAKE EMPLOYER","+950.00"',
        '27/05/2026,"-50.00 X","FAKE SHOP","-1050.00"',
      ].join('\r\n'),
    )
    const session = new ImportSession()
    const { file, preview } = previewed(session, data, everyday)
    expect(preview.errors).toHaveLength(1)
    expect(preview.balances).toEqual([
      { ...check(everyday, '2026-05-29', 93474, 0), openingCents: null },
    ])
    // The vault host sets only an opening balance it offers.
    expect(
      session.commit(db, {
        ...request(file, everyday),
        selected: preview.rows.map((row) => row.index),
        openings: [everyday],
      }),
    ).toMatchObject({
      ok: true,
      balances: [check(everyday, '2026-05-29', 93474, 198474)],
    })
    expect(openingOf(everyday)).toBe(0)
  })

  describe('names the transactions no row of the file matches', () => {
    const may: [string, number, string][] = [
      ['14/05/2026', -7585, 'Fake Grocer'],
      ['15/05/2026', -1200, 'Fake Bakery'],
      ['17/05/2026', -2500, 'Fake Fuel'],
    ]
    const file = () => statement(20000, may)
    /** What the page lists for the account with these rows selected. */
    const listed = (accountId: number, selected?: number[]) => {
      const { preview } = previewed(new ImportSession(), file(), accountId)
      const chosen = new Set(
        selected ??
          preview.rows
            .filter((row) => row.status === 'new')
            .map((row) => row.index),
      )
      const [after] = balancesAfter(preview, chosen, new Set())
      return {
        off: after!.ledgerCents - after!.bankCents,
        rows: unmatchedAfter(preview, after!, chosen).map(
          ({ id, date, amountCents }) => ({ id, date, amountCents }),
        ),
      }
    }
    const idOf = (description: string) =>
      db
        .prepare('SELECT id FROM transactions WHERE description = ?')
        .pluck()
        .get(description) as number

    it('with one row missing and one doubled, lists the double alone, and nothing once it is gone', () => {
      const everyday = opening(20000)
      imported(file(), everyday)
      deleteTransaction(db, idOf('Fake Bakery'))
      const double = manual(everyday, '2026-05-14', -7585, 'Fake Grocer')
      expect(listed(everyday)).toEqual({
        off: -7585,
        rows: [{ id: double, date: '2026-05-14', amountCents: -7585 }],
      })
      deleteTransaction(db, double)
      expect(listed(everyday)).toEqual({ off: 0, rows: [] })
      // The missing row left out: the file lacks nothing the ledger has.
      expect(listed(everyday, [])).toEqual({ off: 1200, rows: [] })
    })

    it('lists none outside the file’s days or of another account', () => {
      const everyday = opening(20000)
      manual(everyday, '2026-05-13', -100, 'Fake Before')
      manual(everyday, '2026-05-18', -100, 'Fake After')
      manual(opening(0, 'Fake Other'), '2026-05-15', -100, 'Fake Elsewhere')
      expect(listed(everyday)).toEqual({ off: -100, rows: [] })
    })

    it('lists nothing while the balance agrees, though two transactions match no row', () => {
      const everyday = opening(20000)
      manual(everyday, '2026-05-15', -100, 'Fake Extra')
      manual(everyday, '2026-05-15', 100, 'Fake Extra back')
      expect(listed(everyday)).toEqual({ off: 0, rows: [] })
      expect(listed(everyday, [0, 1]).rows).toHaveLength(2)
    })

    it('lists the match of a likely duplicate only while that row is selected', () => {
      const everyday = opening(20000)
      const typed = manual(everyday, '2026-05-14', -7585, 'Fake typed')
      expect(listed(everyday)).toEqual({ off: 0, rows: [] })
      expect(listed(everyday, [0, 1, 2])).toEqual({
        off: -7585,
        rows: [{ id: typed, date: '2026-05-14', amountCents: -7585 }],
      })
    })

    it('lists an imported transaction whose amount the user changed', () => {
      const everyday = opening(20000)
      imported(file(), everyday)
      const id = idOf('Fake Fuel')
      updateTransaction(db, {
        id,
        accountId: everyday,
        date: '2026-05-17',
        amountCents: -5200,
        description: 'Fake Fuel',
        categoryId: null,
        notes: '',
        lines: [],
      })
      expect(listed(everyday)).toEqual({
        off: -2700,
        rows: [{ id, date: '2026-05-17', amountCents: -5200 }],
      })
    })

    it('lists none for an account the file gives a row that does not read', () => {
      const everyday = opening(20000)
      imported(file(), everyday)
      // The fuel's own row does not read, so nothing matches it.
      const damaged = bytes(
        [
          '14/05/2026,-75.85,Fake Grocer,124.15',
          '15/05/2026,-12.00,Fake Bakery,112.15',
          '17/05/2026,x25.00,Fake Fuel,87.15',
          '18/05/2026,-1.00,Fake Kiosk,86.15',
        ].join('\n'),
      )
      const { preview } = previewed(new ImportSession(), damaged, everyday)
      expect(preview.errors).toHaveLength(1)
      expect(preview.balances).toHaveLength(1)
      expect(preview.unmatched).toEqual([])
    })

    it('lists none for a file that states no balance', () => {
      const everyday = opening(0)
      manual(everyday, '2026-05-14', -100, 'Fake Extra')
      const { preview } = previewed(
        new ImportSession(),
        sample('anz.csv'),
        everyday,
      )
      expect(preview.unmatched).toEqual([])
    })
  })

  it('keeps an empty account’s opening balance unless asked', () => {
    const everyday = opening(0)
    expect(imported(statement(10000, first), everyday)).toEqual([
      check(everyday, '2026-05-03', 203550, 193550),
    ])
    expect(openingOf(everyday)).toBe(0)
  })

  it('offers no opening balance to an account with transactions or one of its own, nor one of zero', () => {
    const own = opening(5000, 'Fake Own')
    const used = opening(0, 'Fake Used')
    manual(used, '2026-06-01', -100, 'Fake Later')
    const fresh = opening(0, 'Fake Fresh')
    for (const [accountId, data] of [
      [own, statement(10000, first)],
      [used, statement(10000, first)],
      [fresh, statement(0, first)],
    ] as const) {
      const { preview } = previewed(new ImportSession(), data, accountId)
      expect(preview.balances).toMatchObject([
        { accountId, openingCents: null },
      ])
    }
    // The vault host sets only an opening balance it offers.
    const session = new ImportSession()
    const { file } = previewed(session, statement(10000, first), own)
    expect(
      session.commit(db, {
        ...request(file, own),
        selected: [0, 1, 2],
        openings: [own],
      }),
    ).toMatchObject({ ok: true, count: 3 })
    expect(openingOf(own)).toBe(5000)
  })

  /** Imports every row, setting the opening balance offered; gives the import. */
  const importedWithOpening = (
    data: Uint8Array,
    accountId: number,
    confirmed = false,
  ) => {
    const session = new ImportSession()
    const { file, preview } = previewed(session, data, accountId)
    const committed = session.commit(db, {
      ...request(file, accountId),
      selected: preview.rows.map((row) => row.index),
      openings: [accountId],
      confirmed,
    })
    if (!committed.ok) throw new Error(committed.reason)
    return committed.id
  }

  it('puts back on undo the opening balance the import set, and offers it again', () => {
    const everyday = opening(0)
    const id = importedWithOpening(statement(10000, first), everyday)
    expect(openingOf(everyday)).toBe(10000)
    expect(undoBatch(db, id)).toEqual({ ok: true, count: 3, kept: 0 })
    expect(openingOf(everyday)).toBe(0)
    const { preview } = previewed(
      new ImportSession(),
      statement(10000, first),
      everyday,
    )
    expect(preview.balances).toMatchObject([
      { accountId: everyday, openingCents: 10000 },
    ])
  })

  it('keeps on undo an opening balance the user changed after the import', () => {
    const everyday = opening(0)
    const id = importedWithOpening(statement(10000, first), everyday)
    expect(
      updateAccount(db, {
        id: everyday,
        name: 'Fake Everyday',
        type: 'bank',
        currency: 'AUD',
        openingBalanceCents: 12000,
      }),
    ).toEqual({ ok: true })
    expect(undoBatch(db, id)).toEqual({ ok: true, count: 3, kept: 0 })
    expect(openingOf(everyday)).toBe(12000)
  })

  describe('of an older file imported after a newer one', () => {
    const lastDay = '2026-05-17'
    // An import zeroes the bytes it was given, so each is made anew.
    const older = () => statement(10000, first)
    const newer = () => statement(203550, second)
    // A statement that ends with the newer one's first row.
    const overlapping = () => statement(10000, [...first, second[0]!])
    const setOpening = (id: number, openingBalanceCents: number) =>
      expect(
        updateAccount(db, {
          id,
          name: 'Fake Everyday',
          type: 'bank',
          currency: 'AUD',
          openingBalanceCents,
        }),
      ).toEqual({ ok: true })
    /** Undoes an import as the page does, without the user confirming a question. */
    const undo = (id: number) => askFirst(db, false, () => undoBatch(db, id)).ok
    const offered = (data: Uint8Array, accountId: number) =>
      previewed(new ImportSession(), data, accountId).preview.balances[0]!

    it.each([
      ['older first', older, newer],
      ['newer first', newer, older],
      ['older first, overlapping', overlapping, newer],
      ['newer first, overlapping', newer, overlapping],
    ])(
      'gives the same opening balance and balance, %s',
      (_, firstFile, secondFile) => {
        const everyday = opening(0)
        importedWithOpening(firstFile(), everyday)
        importedWithOpening(secondFile(), everyday)
        expect(openingOf(everyday)).toBe(10000)
        expect(balanceOn(db, everyday, '2026-05-03')).toBe(203550)
        expect(balanceOn(db, everyday, lastDay)).toBe(199850)
        expect(rows()).toHaveLength(5)
      },
    )

    it('offers it with the one it replaces, and the page counts the difference', () => {
      const everyday = opening(0)
      importedWithOpening(newer(), everyday)
      const { preview } = previewed(new ImportSession(), older(), everyday)
      expect(preview.balances).toEqual([
        {
          ...check(everyday, '2026-05-03', 203550, 203550),
          openingCents: 10000,
          replacesCents: 203550,
        },
      ])
      const every = new Set([0, 1, 2])
      expect(balancesAfter(preview, every, new Set())).toEqual([
        check(everyday, '2026-05-03', 203550, 397100),
      ])
      expect(balancesAfter(preview, every, new Set([everyday]))).toEqual([
        check(everyday, '2026-05-03', 203550),
      ])
    })

    it('offers zero when the older file starts from it', () => {
      const everyday = opening(0)
      importedWithOpening(newer(), everyday)
      const fromZero = () =>
        statement(0, [['30/04/2026', 10000, 'Fake Deposit'], ...first])
      expect(offered(fromZero(), everyday).openingCents).toBe(0)
      importedWithOpening(fromZero(), everyday)
      expect(openingOf(everyday)).toBe(0)
      expect(balanceOn(db, everyday, lastDay)).toBe(199850)
    })

    it('undoing the older import puts back the first opening balance, and undoing both leaves none', () => {
      const everyday = opening(0)
      const a = importedWithOpening(newer(), everyday)
      const b = importedWithOpening(older(), everyday)
      expect(undo(b)).toBe(true)
      expect(openingOf(everyday)).toBe(203550)
      expect(balanceOn(db, everyday, lastDay)).toBe(199850)
      // The older file is offered its opening balance again.
      expect(offered(older(), everyday).openingCents).toBe(10000)
      expect(undo(a)).toBe(true)
      expect(openingOf(everyday)).toBe(0)
      expect(rows()).toEqual([])
    })

    it('undoing the newer import first keeps the older file’s opening balance, and undoing both leaves none', () => {
      const everyday = opening(0)
      const a = importedWithOpening(newer(), everyday)
      const b = importedWithOpening(older(), everyday)
      expect(undo(a)).toBe(true)
      expect(openingOf(everyday)).toBe(10000)
      expect(balanceOn(db, everyday, lastDay)).toBe(203550)
      expect(undo(b)).toBe(true)
      expect(openingOf(everyday)).toBe(0)
      expect(rows()).toEqual([])
    })

    it('undoing the middle of three leaves the oldest’s, whose undo puts back the newest’s', () => {
      const everyday = opening(0)
      const a = importedWithOpening(newer(), everyday)
      const b = importedWithOpening(older(), everyday)
      const oldest = statement(12000, [['20/04/2026', -2000, 'Fake Books']])
      const c = importedWithOpening(oldest, everyday)
      expect(openingOf(everyday)).toBe(12000)
      undoBatch(db, b)
      expect(openingOf(everyday)).toBe(12000)
      undoBatch(db, c)
      expect(openingOf(everyday)).toBe(203550)
      undoBatch(db, a)
      expect(openingOf(everyday)).toBe(0)
    })

    it('undoing an earlier import never puts back its value over a later one of the same amount', () => {
      const everyday = opening(0)
      const a = importedWithOpening(newer(), everyday)
      importedWithOpening(older(), everyday)
      importedWithOpening(
        statement(203550, [['20/04/2026', -193550, 'Fake Car']]),
        everyday,
      )
      expect(openingOf(everyday)).toBe(203550)
      undoBatch(db, a)
      expect(openingOf(everyday)).toBe(203550)
    })

    it('imported in order, undoing the older one asks first, then leaves no opening balance', () => {
      const everyday = opening(0)
      const a = importedWithOpening(older(), everyday)
      const b = importedWithOpening(newer(), everyday)
      expect(undo(a)).toBe(false)
      expect(openingOf(everyday)).toBe(10000)
      undoBatch(db, a)
      expect(openingOf(everyday)).toBe(0)
      expect(undo(b)).toBe(true)
      expect(openingOf(everyday)).toBe(0)
      expect(rows()).toEqual([])
    })

    it('offers none in place of one the user typed, even the same amount typed again', () => {
      const typed = opening(203550, 'Fake Typed')
      imported(newer(), typed)
      expect(offered(older(), typed).openingCents).toBeNull()

      const everyday = opening(0)
      const id = importedWithOpening(newer(), everyday)
      setOpening(everyday, 12000)
      expect(offered(older(), everyday).openingCents).toBeNull()
      setOpening(everyday, 203550)
      expect(offered(older(), everyday).openingCents).toBeNull()
      // Without it the import moves the balance checked, and asks.
      importedWithOpening(older(), everyday, true)
      expect(openingOf(everyday)).toBe(203550)
      undoBatch(db, id)
      expect(openingOf(everyday)).toBe(203550)
    })

    it('offers it still after a change of the account’s name', () => {
      const everyday = opening(0)
      importedWithOpening(newer(), everyday)
      setOpening(everyday, 203550)
      expect(offered(older(), everyday).openingCents).toBe(10000)
    })

    it('offers none for a file that starts on or after the account’s first transaction, nor with a row that does not read', () => {
      const everyday = opening(0)
      importedWithOpening(newer(), everyday)
      const sameDay = statement(205000, [
        ['16/05/2026', -1450, 'Fake Kiosk'],
        ...second,
      ])
      expect(offered(sameDay, everyday).openingCents).toBeNull()
      const damaged = bytes(
        [
          '01/05/2026,x,Fake Cafe,95.50',
          '02/05/2026,2000.00,Fake Employer,2095.50',
        ].join('\n'),
      )
      expect(offered(damaged, everyday).openingCents).toBeNull()
    })
  })
})

describe('import history', () => {
  it('counts edited transactions and undoes an import', () => {
    const everyday = account()
    const groceries = createCategory(db, {
      name: 'Fake Groceries',
      parentId: null,
    })
    if (!groceries.ok) throw new Error('no category')
    const session = new ImportSession()
    const file = opened(session, sample('anz.csv'), 'anz.csv')
    previewAndCommit(db, session, {
      ...request(file, everyday),
      selected: everything(session, file, everyday),
    })
    manual(everyday, '2026-05-01', -100, 'Fake Kept')

    const ids = (
      db
        .prepare(
          'SELECT id FROM transactions WHERE import_batch_id = 1 ORDER BY id',
        )
        .all() as { id: number }[]
    ).map((row) => row.id)
    setTransactionCategory(db, ids[0]!, groceries.id)
    // Saving unchanged fields is not an edit.
    const second = db
      .prepare(
        'SELECT account_id AS accountId, date, amount_cents AS amountCents, description FROM transactions WHERE id = ?',
      )
      .get(ids[1]) as {
      accountId: number
      date: string
      amountCents: number
      description: string
    }
    updateTransaction(db, {
      id: ids[1]!,
      ...second,
      categoryId: null,
      notes: '',
      lines: [],
    })
    setTransactionCategory(db, ids[2]!, null)
    // A note alone is a change.
    const third = db
      .prepare(
        'SELECT account_id AS accountId, date, amount_cents AS amountCents, description FROM transactions WHERE id = ?',
      )
      .get(ids[2]) as typeof second
    updateTransaction(db, {
      id: ids[2]!,
      ...third,
      categoryId: null,
      notes: 'Fake note',
      lines: [],
    })

    expect(listBatches(db)).toMatchObject([
      { id: 1, fileName: 'anz.csv', count: 3, edited: 2 },
    ])
    expect(undoBatch(db, 1)).toEqual({ ok: true, count: 3, kept: 0 })
    expect(rows()).toMatchObject([{ description: 'Fake Kept' }])
    expect(listBatches(db)).toEqual([])
    expect(undoBatch(db, 1)).toEqual({ ok: false, reason: 'not-found' })
  })

  it('lets a deleted import be imported again', () => {
    const everyday = account()
    const session = new ImportSession()
    const file = opened(session, sample('anz.csv'))
    previewAndCommit(db, session, {
      ...request(file, everyday),
      selected: everything(session, file, everyday),
    })
    undoBatch(db, 1)
    const again = opened(session, sample('anz.csv'))
    const preview = session.preview(db, request(again, everyday))
    expect(
      preview.ok && preview.preview.rows.every((row) => row.status === 'new'),
    ).toBe(true)
  })
})
