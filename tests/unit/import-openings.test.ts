// The opening balance an import sets, over imports and undos that overlap
// (D055, D068). Dates are of March 2026 unless they say otherwise.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import type { Db } from '../../src/main/vault/database'
import type { Mapping } from '../../src/shared/imports'
import { centsToDecimal } from '../../src/shared/money'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let db: Db
let everyday: number
beforeEach(() => {
  temp = tempDatabase('ledger-openings-')
  db = temp.db
  const created = createAccount(db, {
    name: 'Fake Everyday',
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  if (!created.ok) throw new Error('no account')
  everyday = created.id
})
afterEach(() => temp.dispose())

/** A day of March, or a date, and the cents of one transaction then. */
type Row = [day: number | string, cents: number]
const dateOf = (day: number | string) =>
  typeof day === 'string' ? day : `2026-03-${String(day).padStart(2, '0')}`

/** CommBank rows, oldest first, with the balance after each from `opening`. */
function csv(opening: number, rows: Row[]): string {
  let balance = opening
  return rows
    .map(([day, cents]) => {
      balance += cents
      const date = dateOf(day).split('-').reverse().join('/')
      return `${date},${centsToDecimal(cents)},Fake Shop ${day},${centsToDecimal(balance)}`
    })
    .join('\n')
}

/** An OFX statement with a FITID for each row, and the bank's balance on a day. */
const ofx = (rows: Row[], balance: number, asOf: number | string) =>
  [
    'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nENCODING:USASCII\nCHARSET:1252\n',
    '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>AUD',
    '<BANKACCTFROM><BANKID>000000<ACCTID>0000<ACCTTYPE>CHECKING</BANKACCTFROM>',
    '<BANKTRANLIST>',
    ...rows.map(
      ([day, cents]) =>
        `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${dateOf(day).replaceAll('-', '')}<TRNAMT>${centsToDecimal(cents)}<FITID>${day}<NAME>Fake Shop ${day}</STMTTRN>`,
    ),
    '</BANKTRANLIST>',
    `<LEDGERBAL><BALAMT>${centsToDecimal(balance)}<DTASOF>${dateOf(asOf).replaceAll('-', '')}</LEDGERBAL>`,
    '</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
  ].join('\n')

const NO_COLUMNS: Mapping = {
  header: false,
  date: 0,
  dateOrder: 'dmy',
  description: [0],
  amount: { kind: 'signed', column: 0, negate: false },
}

function preview(text: string) {
  const session = new ImportSession()
  const opened = session.open(db, 'file', new TextEncoder().encode(text))
  if (!opened.ok) throw new Error(opened.reason)
  const request = {
    id: opened.file.id,
    encoding: opened.file.encoding,
    mapping: opened.file.mapping ?? NO_COLUMNS,
    targets: [{ key: '', accountId: everyday }],
  }
  const shown = session.preview(db, request)
  if (!shown.ok) throw new Error(shown.reason)
  return { session, request, preview: shown.preview }
}

/** Imports as the page does: the new rows, and the opening balance if offered and wanted. */
function commit(text: string, takeOpening = true, confirmed = false) {
  const { session, request, preview: shown } = preview(text)
  return session.commit(db, {
    ...request,
    selected: shown.rows
      .filter((row) => row.status === 'new')
      .map((row) => row.index),
    openings: takeOpening ? [everyday] : [],
    confirmed,
  })
}
const imported = (text: string, takeOpening = true) => {
  const done = commit(text, takeOpening)
  if (!done.ok) throw new Error(done.reason)
  return done.id
}
const offer = (text: string) =>
  preview(text).preview.balances[0]?.openingCents ?? null
const opening = () =>
  db
    .prepare('SELECT opening_balance_cents FROM accounts WHERE id = ?')
    .pluck()
    .get(everyday)

describe('an import that replaces the opening balance', () => {
  it('asks when a checked balance no longer matches, though a later day does', () => {
    imported(
      csv(90000, [
        [20, -5000],
        [21, -1000],
      ]),
    )
    expect(opening()).toBe(90000)
    // 2,000.00 came on 2 April, which the statement's balance has and its
    // rows do not.
    const march = ofx(
      [
        [5, -10000],
        [20, -5000],
        [21, -1000],
      ],
      284000,
      '2026-04-03',
    )
    expect(offer(march)).toBe(300000)
    expect(commit(march)).toMatchObject({
      ok: false,
      reason: 'checked',
      checks: [{ date: '2026-03-21', bankCents: 84000, ledgerCents: 284000 }],
    })
    expect(opening()).toBe(90000)
    // Confirmed, it is the user's choice.
    expect(commit(march, true, true)).toMatchObject({ ok: true, count: 1 })
    expect(opening()).toBe(300000)
  })

  it('is not offered when the ledger has transactions between the file’s last row and its balance', () => {
    // Both statements give the balance of the day they were downloaded.
    const april = ofx(
      [
        ['2026-04-05', 200000],
        ['2026-04-20', -30000],
      ],
      254000,
      '2026-05-01',
    )
    imported(april)
    expect(opening()).toBe(84000)
    const march = ofx(
      [
        [5, -10000],
        [20, -6000],
      ],
      254000,
      '2026-05-01',
    )
    expect(offer(march)).toBeNull()
    expect(preview(march).preview.balances).toMatchObject([
      { bankCents: 254000, ledgerCents: 254000 },
    ])
    // With the balance of its own last day, it is.
    expect(
      offer(
        ofx(
          [
            [5, -10000],
            [20, -6000],
          ],
          84000,
          20,
        ),
      ),
    ).toBe(100000)
  })
})
