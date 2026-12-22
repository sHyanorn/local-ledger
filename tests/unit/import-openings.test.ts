// The opening balance an import sets, over imports and undos that overlap
// (D055, D068). Dates are of March 2026 unless they say otherwise.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoBatch } from '../../src/main/import/batches'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import { askFirst, balanceOn } from '../../src/main/ledger/checks'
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

describe('undoing an import whose transactions a later one also held', () => {
  /** Undoes it as the page does, without the user confirming a question. */
  const undo = (id: number) => askFirst(db, false, () => undoBatch(db, id)).ok
  /** The bank's balance after a day of March that costs a dollar a day more than the one before. */
  const after = (day: number) => 100000 - 50 * day * (day + 1)
  const file = (from: number, to: number) =>
    csv(
      after(from - 1),
      Array.from({ length: to - from + 1 }, (_, at): Row => [
        from + at,
        -100 * (from + at),
      ]),
    )
  const last = () => balanceOn(db, everyday, '2026-03-31')

  it('keeps the opening balance it set, for the later import to put back', () => {
    const first = imported(
      ofx(
        [
          [8, -5000],
          [10, -1450],
        ],
        93550,
        10,
      ),
    )
    expect(opening()).toBe(100000)
    const second = imported(
      csv(100000, [
        [8, -5000],
        [10, -1450],
        [12, -100],
      ]),
    )
    expect(undo(first)).toBe(true)
    expect(opening()).toBe(100000)
    expect(last()).toBe(93450)
    expect(undo(second)).toBe(true)
    expect(opening()).toBe(0)
    expect(last()).toBe(0)
  })

  it('takes in the transactions removed before the first that stays', () => {
    const first = imported(file(1, 15))
    const second = imported(file(10, 31))
    expect(undo(first)).toBe(true)
    expect(opening()).toBe(after(9))
    expect(last()).toBe(after(31))
    // The one that stays can be replaced by an older file's again.
    expect(offer(file(1, 9))).toBe(100000)
    expect(undo(second)).toBe(true)
    expect(opening()).toBe(0)
  })

  it('keeps an older import’s, and undoing that one puts back the balance before those that stay', () => {
    const first = imported(file(10, 20))
    imported(file(1, 9))
    const third = imported(file(15, 31))
    expect(opening()).toBe(100000)
    undoBatch(db, first)
    // The older import's opening balance is the account's, as before.
    expect(opening()).toBe(100000)
    undoBatch(db, first + 1)
    expect(opening()).toBe(after(14))
    expect(last()).toBe(after(31))
    undoBatch(db, third)
    expect(opening()).toBe(0)
  })

  it('hands on both opening balances to one import that takes over two', () => {
    const newer = imported(file(10, 20))
    const older = imported(file(1, 9))
    const whole = imported(file(1, 31))
    expect(undo(newer)).toBe(true)
    expect(undo(older)).toBe(true)
    expect(opening()).toBe(100000)
    expect(last()).toBe(after(31))
    expect(undo(whole)).toBe(true)
    expect(opening()).toBe(0)
  })

  it('leaves an opening balance the user typed since', () => {
    const first = imported(file(1, 15))
    imported(file(10, 31))
    db.prepare(
      'UPDATE accounts SET opening_balance_cents = 5 WHERE id = ?',
    ).run(everyday)
    undoBatch(db, first)
    expect(opening()).toBe(5)
  })
})
