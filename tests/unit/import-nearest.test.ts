// The nearest rows and transactions are matched first over a whole file, so
// its order changes nothing (D075).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import { createTransaction } from '../../src/main/ledger/transactions'
import type { Db } from '../../src/main/vault/database'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let db: Db
beforeEach(() => {
  temp = tempDatabase('ledger-nearest-')
  db = temp.db
})
afterEach(() => temp.dispose())

const account = (name = 'Fake Everyday') => {
  const made = createAccount(db, {
    name,
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  if (!made.ok) throw new Error('no account')
  return made.id
}
const typed = (accountId: number, date: string, amountCents: number) =>
  createTransaction(db, {
    accountId,
    date,
    amountCents,
    description: 'Fake Typed',
    categoryId: null,
    notes: '',
    lines: [],
  })

/** Imports the rows the page proposes, and gives each new or possible row. */
function bring(accountId: number, name: string, text: string) {
  const session = new ImportSession()
  const opened = session.open(db, name, new TextEncoder().encode(text))
  if (!opened.ok) throw new Error(opened.reason)
  const { id, encoding, mapping } = opened.file
  const request = {
    id,
    encoding,
    mapping: mapping ?? {
      header: false,
      date: 0,
      dateOrder: 'dmy' as const,
      description: [0],
      amount: { kind: 'signed' as const, column: 0, negate: false },
    },
    targets: [{ key: '', accountId }],
  }
  const shown = session.preview(db, request)
  if (!shown.ok) throw new Error(shown.reason)
  const { rows } = shown.preview
  session.commit(db, {
    ...request,
    selected: rows.flatMap((row) => (row.status === 'new' ? [row.index] : [])),
    openings: [],
  })
  return Object.fromEntries(
    rows.map((row) => [`${row.date} ${row.amountCents}`, row.status]),
  )
}
const ledger = (accountId: number) =>
  db
    .prepare<[number], string>(
      `SELECT date || ' ' || amount_cents || ' ' || description
       FROM transactions WHERE account_id = ? ORDER BY 1`,
    )
    .pluck()
    .all(accountId)

const ofx = (rows: [string, string][]) => `OFXHEADER:100
DATA:OFXSGML

<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>AUD<BANKACCTFROM><ACCTID>1</BANKACCTFROM><BANKTRANLIST>
${rows.map(([date, amount], at) => `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${date}<TRNAMT>${amount}<FITID>F${date}${at}<NAME>FAKE SMALL BAR</STMTTRN>`).join('\n')}
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`

describe.each([
  ['newest first', <T>(rows: T[]) => rows],
  ['oldest first', <T>(rows: T[]) => rows.toReversed()],
])('a file %s', (_, order) => {
  it('leaves an OFX row of the same day to the transaction of a CSV file', () => {
    const everyday = account()
    bring(
      everyday,
      'first.csv',
      '29/11/2026,-4.50,THE SMALL BAR,100.00\n30/11/2026,-20.00,FAKE SHOP,80.00',
    )
    const rows = order<[string, string]>([
      ['20261202', '-4.50'],
      ['20261130', '-20.00'],
      ['20261129', '-4.50'],
    ])
    expect(bring(everyday, 'next.ofx', ofx(rows))).toEqual({
      '2026-12-02 -450': 'new',
      '2026-11-30 -2000': 'possible',
      '2026-11-29 -450': 'possible',
    })
  })

  it('leaves a CSV row of the same day to a transaction typed by hand', () => {
    const everyday = account()
    typed(everyday, '2026-11-29', -450)
    const rows = order([
      '02/12/2026,-4.50,THE SMALL BAR,71.00',
      '29/11/2026,-4.50,THE SMALL BAR,75.50',
    ])
    expect(bring(everyday, 'next.csv', rows.join('\n'))).toEqual({
      '2026-12-02 -450': 'new',
      '2026-11-29 -450': 'possible',
    })
  })
})

it('gives the same ledger from a file turned round', () => {
  // A fixed sequence, so a failure comes again.
  let seed = 7
  const any = (n: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % n
  }
  for (let round = 0; round < 25; round++) {
    const [one, other] = [
      account(`Fake ${round}`),
      account(`Fake ${round} too`),
    ]
    for (let n = 0; n < 6; n++) {
      const date = `2026-05-${String(1 + any(14)).padStart(2, '0')}`
      const cents = -100 * (1 + any(2))
      typed(one, date, cents)
      typed(other, date, cents)
    }
    const rows = Array.from(
      { length: 10 },
      () =>
        `${String(1 + any(14)).padStart(2, '0')}/05/2026,-${1 + any(2)}.00,Fake ${['Cafe', 'Typed Cafe', 'Bus'][any(3)]}`,
    )
    bring(one, 'file.csv', rows.join('\n'))
    bring(other, 'file.csv', rows.toReversed().join('\n'))
    expect(ledger(other)).toEqual(ledger(one))
  }
})
