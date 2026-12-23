// A file that an earlier version imported by other columns, read again: its
// rows are likely duplicates of what is there, not new (D058).
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import type { Mapping } from '../../src/shared/imports'
import { previewAndCommit } from '../support/import'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let accountId: number
beforeEach(() => {
  temp = tempDatabase('ledger-earlier-')
  const made = createAccount(temp.db, {
    name: 'Fake Everyday',
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  if (!made.ok) throw new Error('no account')
  accountId = made.id
})
afterEach(() => temp.dispose())

/** Reads the file by today's columns, or by those an earlier version guessed, and can import it. */
function read(lines: string[], earlier: Partial<Mapping> = {}) {
  const { db } = temp
  const session = new ImportSession()
  const opened = session.open(
    db,
    'file.csv',
    new TextEncoder().encode(lines.join('\n')),
  )
  if (!opened.ok) throw new Error(opened.reason)
  const { id, encoding } = opened.file
  const request = {
    id,
    encoding,
    mapping: { ...opened.file.mapping!, ...earlier },
    targets: [{ key: '', accountId }],
  }
  const shown = session.preview(db, request)
  if (!shown.ok) throw new Error(shown.reason)
  const { rows } = shown.preview
  return {
    rows: rows.map((row) => [
      row.description,
      row.status,
      row.match?.description ?? null,
    ]),
    import: () => {
      const selected = rows.map((row) => row.index)
      previewAndCommit(db, session, { ...request, selected })
      // Earlier versions took these columns by themselves.
      db.exec('DELETE FROM import_mappings')
    },
  }
}

const HEADER = 'Date,Payee,Memo,Amount'
const FILE = [
  HEADER,
  '13/05/2026,Fake Coffee,Card purchase at the corner of Fake Street,-4.50',
  '13/05/2026,Fake Bus,Ticket from Fake Harbour to the airport,-4.50',
  '14/05/2026,Fake Rent,Direct debit of the month of May,-900.00',
]

it('finds each row by the column its description came from', () => {
  // 0.5.0 took the column with the most text.
  read(FILE, { description: [2] }).import()
  expect(read(FILE).rows).toEqual([
    ['Fake Coffee', 'possible', 'Card purchase at the corner of Fake Street'],
    ['Fake Bus', 'possible', 'Ticket from Fake Harbour to the airport'],
    ['Fake Rent', 'possible', 'Direct debit of the month of May'],
  ])
})

it('finds a transaction whose description the user has changed since', () => {
  read(FILE, { description: [2] }).import()
  temp.db.exec(
    "UPDATE transactions SET description = 'Trip to Kiama', edited = 1 WHERE description LIKE 'Ticket%'",
  )
  expect(read(FILE).rows).toMatchObject([
    ['Fake Coffee', 'possible', expect.any(String)],
    ['Fake Bus', 'possible', 'Trip to Kiama'],
    ['Fake Rent', 'possible', expect.any(String)],
  ])
})

it('leaves a purchase new though a transaction is named as its category', () => {
  const header = 'Date,Description,Category,Amount'
  read([header, '30/11/2026,PARKING,Car,-3.00']).import()
  expect(
    read([header, '02/12/2026,WILSON CARPARKS,Parking,-3.00']).rows,
  ).toEqual([['WILSON CARPARKS', 'new', null]])
})

it('counts rows alike in the earlier column, of which one is there', () => {
  const alike = [
    HEADER,
    '13/05/2026,Fake Coffee,Card purchase of a long description,-4.50',
    '13/05/2026,Fake Bus,Card purchase of a long description,-4.50',
  ]
  read(alike.slice(0, 2), { description: [2] }).import()
  expect(read(alike).rows.map(([, status]) => status)).toEqual([
    'possible',
    'new',
  ])
})

it('leaves a purchase of the same amount and day new', () => {
  const [header = '', coffee = '', bus = ''] = FILE
  for (const earlier of [{ description: [2] }, {}]) {
    temp.db.exec('DELETE FROM transactions')
    read([header, coffee], earlier).import()
    expect(read([header, bus]).rows).toEqual([['Fake Bus', 'new', null]])
  }
})

it('finds a row whose fee was not taken off', () => {
  const fees = [
    'Date,Description,Amount,Fee,Balance',
    '13/05/2026,Fake Pay,1000.00,0.00,1000.00',
    '14/05/2026,Fake Cash,-100.00,2.00,898.00',
    '15/05/2026,Fake Shop,-80.00,0.00,818.00',
  ]
  read(fees, { balance: null }).import()
  expect(read(fees).rows).toEqual([
    ['Fake Pay', 'duplicate', null],
    ['Fake Cash', 'possible', 'Fake Cash'],
    ['Fake Shop', 'duplicate', null],
  ])
})
