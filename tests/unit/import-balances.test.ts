// The balance after each row in the files of banks the app does not know
// (D076): found by the amounts between the rows, and compared as a known
// bank's is.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { balanceSign } from '../../src/main/import/balance'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import {
  feesText,
  notPosted,
  signQuestionText,
} from '../../src/renderer/src/ledger/importing'
import type { Mapping } from '../../src/shared/imports'
import type { AccountType } from '../../src/shared/ledger'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
beforeEach(() => {
  temp = tempDatabase('ledger-balances-')
})
afterEach(() => temp.dispose())

function read(
  lines: string[],
  change: Partial<Mapping> = {},
  type: AccountType = 'savings',
) {
  const account = createAccount(temp.db, {
    name: `Fake ${type}`,
    type,
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  if (!account.ok) throw new Error('no account')
  const session = new ImportSession()
  const opened = session.open(
    temp.db,
    'file.csv',
    new TextEncoder().encode(lines.join('\n')),
  )
  if (!opened.ok) throw new Error(opened.reason)
  const { id, encoding, balanceColumn, template } = opened.file
  const mapping = { ...opened.file.mapping!, ...change }
  const shown = session.preview(temp.db, {
    id,
    encoding,
    mapping,
    targets: [{ key: '', accountId: account.id }],
  })
  if (!shown.ok) throw new Error(shown.reason)
  const { preview } = shown
  const { bankCents, openingCents } = preview.balances[0] ?? {}
  return {
    balanceColumn,
    sign: preview.balanceSign,
    bankCents,
    openingCents,
    cents: preview.rows.map((row) => row.amountCents),
    unposted: notPosted(preview.unposted),
    fees: preview.fees && feesText(preview.fees),
    says: signQuestionText(preview, mapping, template, type),
  }
}

const HEADER = 'Date,Description,Amount,Reference,Running Total'
const SAVINGS = [
  '13/05/2026,Fake Interest,1.44,7,12501.44',
  '14/05/2026,Fake Transfer,9500.00,8,22001.44',
  '15/05/2026,Fake Transfer,-250.00,9,21751.44',
]

describe('the balance after each row', () => {
  it.each([
    ['oldest first', SAVINGS],
    ['newest first', SAVINGS.toReversed()],
  ])('is found by the amounts, whatever its name: %s', (_, rows) => {
    expect(read([HEADER, ...rows])).toMatchObject({
      balanceColumn: 4,
      sign: 1,
      bankCents: 2175144,
      openingCents: 1250000,
      // A card's file can move its balance so with purchases above zero.
      says: '2 of 3 rows are money in.',
    })
  })

  it('is no column whose values do not follow from the amounts', () => {
    const rows = [...SAVINGS, '16/05/2026,Fake Fee,-5.00,10,99.00']
    expect(read([HEADER, ...rows])).toMatchObject({
      balanceColumn: null,
      bankCents: undefined,
    })
    // The user can still name it, or name none.
    expect(read([HEADER, ...rows], { balance: 4 }, 'bank')).toMatchObject({
      sign: null,
      bankCents: 9900,
    })
  })

  it('is left out when the user names none', () => {
    expect(read([HEADER, ...SAVINGS], { balance: null })).toMatchObject({
      balanceColumn: 4,
      sign: null,
      bankCents: undefined,
    })
  })

  it('goes by the name in a file of one row', () => {
    expect(
      read([
        'Date,Description,Amount,Reference,Balance',
        '13/05/2026,Fake Interest,1.44,7,12501.44',
      ]),
    ).toMatchObject({ balanceColumn: 4, bankCents: 1250144 })
  })
})

describe('a balance that moves against the amounts', () => {
  // Purchases positive, beside what the bank holds.
  const reversed = [
    'Date,Description,Amount,Balance',
    '13/05/2026,Fake Cafe,12.50,87.50',
    '14/05/2026,Fake Pay,-50.00,137.50',
    '15/05/2026,Fake Shop,20.00,117.50',
  ]
  const signed = (negate: boolean) => ({
    amount: { kind: 'signed' as const, column: 2, negate },
  })

  it('says so, until the amounts are turned', () => {
    expect(read(reversed)).toMatchObject({
      sign: -1,
      bankCents: -11750,
      says: 'The balance rises with money out, as an amount owed does.',
    })
    expect(read(reversed, signed(true), 'bank')).toMatchObject({
      sign: 1,
      bankCents: 11750,
      openingCents: 10000,
      says: '2 of 3 rows are money out.',
    })
  })

  it('asks about a card in an account of the type Bank, though its balance follows', () => {
    const owed = [
      'Date,Description,Amount,Balance',
      '13/05/2026,Fake Cafe,20.00,120.00',
      '14/05/2026,Fake Shop,60.00,180.00',
      '15/05/2026,Fake Books,30.00,210.00',
      '16/05/2026,Fake Payment,-100.00,110.00',
    ]
    expect(read(owed, {}, 'bank')).toMatchObject({
      sign: 1,
      says: '3 of 4 rows are money in.',
    })
    temp.db.exec('DELETE FROM accounts')
    expect(read(owed, signed(true), 'bank')).toMatchObject({
      sign: -1,
      bankCents: -11000,
      says: 'The balance rises with money out, as an amount owed does.',
    })
  })

  it('is no question in the file of a bank the app knows', () => {
    expect(
      read(
        [
          '14/05/2026,9500.00,Fake Transfer,22001.44',
          '13/05/2026,1.44,Fake Interest,12501.44',
        ],
        {},
        'savings',
      ),
    ).toMatchObject({ sign: 1, says: null })
  })

  it('is an amount owed on a card, which the ledger holds below zero', () => {
    const card = [
      'Date,Description,Amount,Balance',
      '13/05/2026,Fake Cafe,12.50,112.50',
      '14/05/2026,Fake Shop,20.00,132.50',
      '15/05/2026,Fake Payment,-100.00,32.50',
    ]
    // Read by the sign, purchases are money in and the balance agrees.
    expect(read(card, {}, 'credit')).toMatchObject({
      sign: 1,
      says: '2 of 3 rows are money in.',
    })
    temp.db.exec('DELETE FROM accounts')
    expect(read(card, signed(true), 'credit')).toMatchObject({
      sign: -1,
      bankCents: -3250,
      openingCents: -10000,
      says: '2 of 3 rows are money out.',
    })
  })
})

describe('a fee in a column of its own', () => {
  const charged = (...rows: string[]) =>
    ['Date,Description,Amount,Fee,Balance', ...rows].map((row, at) =>
      at === 0 ? row : `${String(at + 12)}/05/2026,Fake Row ${at},${row}`,
    )

  it.each(['2.00', '-2.00'])(
    'is taken off by its size where the balance proves it: %s',
    (fee) => {
      expect(
        read(
          charged(
            '-50.00,0.00,950.00',
            `-100.00,${fee},848.00`,
            '-80.00,0.00,768.00',
          ),
        ),
      ).toMatchObject({
        cents: [-5000, -10200, -8000],
        bankCents: 76800,
        fees: null,
      })
    },
  )

  it('is named where no balance proves it', () => {
    // The balance breaks in one place.
    expect(
      read(
        charged(
          '-50.00,1.00,949.00',
          '-100.00,-2.00,847.00',
          '-80.00,3.00,700.00',
        ),
      ),
    ).toMatchObject({
      cents: [-5000, -10000, -8000],
      fees: '3 rows have a fee in the column Fee, which is not taken off.',
    })
    temp.db.exec('DELETE FROM accounts')
    const one = '1 row has a fee in the column Fee, which is not taken off.'
    expect(read(charged('-50.00,1.00,', '-80.00,0.00,')).fees).toBe(one)
    temp.db.exec('DELETE FROM accounts')
    // No balance stands before the earliest row.
    expect(
      read(charged('-50.00,1.00,949.00', '-80.00,0.00,869.00')),
    ).toMatchObject({ cents: [-5000, -8000], sign: 1, fees: one })
  })

  it.each([
    ['none is charged', charged('-50.00,0.00,', '-80.00,,')],
    [
      'the amount is net of it',
      ['Date,Description,Fee,Net', '13/05/2026,Fake Buyer,-3.20,96.80'],
    ],
    [
      'the amounts have it in them already',
      charged('-52.00,2.00,948.00', '-101.00,1.00,847.00'),
    ],
  ])('is not named where %s', (_, lines) => {
    expect(read(lines).fees).toBeNull()
  })
})

describe('rows the bank gives as not posted', () => {
  const stated = (...rows: string[]) =>
    ['Date,Description,Amount,Status,Balance', ...rows].map((row, at) =>
      at === 0 ? row : `${String(at + 12)}/05/2026,Fake Row ${at},${row}`,
    )

  it.each([
    ['oldest first', false],
    ['newest first', true],
  ])('are imported where the balance moved with them: %s', (_, newest) => {
    for (const state of ['Reversed', 'Cancelled']) {
      const [header = '', ...rows] = stated(
        '1000.00,Posted,1000.00',
        `-300.00,${state},700.00`,
        '-12.50,Posted,687.50',
        '300.00,Posted,987.50',
      )
      const { cents, ...rest } = read([
        header,
        ...(newest ? rows.toReversed() : rows),
      ])
      expect(newest ? cents.toReversed() : cents).toEqual([
        100000, -30000, -1250, 30000,
      ])
      expect(rest).toMatchObject({
        balanceColumn: 4,
        bankCents: 98750,
        unposted: null,
      })
      temp.db.exec('DELETE FROM accounts')
    }
  })

  it('are left out one by one where it did not, or where nothing shows it', () => {
    expect(
      read(
        stated(
          // No balance before the first row shows whether it moved.
          '-20.00,Declined,1000.00',
          '-300.00,Cancelled,700.00',
          '300.00,Posted,1000.00',
          '-12.50,Pending,',
        ),
      ),
    ).toMatchObject({
      cents: [-30000, 30000],
      bankCents: 100000,
      unposted: '2 rows left out, not posted: declined, pending',
    })
    expect(
      read(
        stated(
          '1000.00,Posted,1000.00',
          '-20.00,Declined,1000.00',
          '-12.50,Posted,987.50',
        ),
        {},
        'bank',
      ),
    ).toMatchObject({
      cents: [100000, -1250],
      bankCents: 98750,
      unposted: '1 row left out, not posted: declined',
    })
  })

  it.each([
    ['oldest first', false],
    ['newest first', true],
  ])('are told apart in one file by their own balances: %s', (_, newest) => {
    const [header = '', ...rows] = stated(
      '1000.00,Posted,1000.00',
      '-300.00,Cancelled,700.00',
      '300.00,Posted,1000.00',
      '-50.00,Reversed,1000.00',
      '-20.00,Pending,1000.00',
      '-12.50,Posted,987.50',
    )
    const file = [header, ...(newest ? rows.toReversed() : rows)]
    const { cents, ...rest } = read(file)
    expect(newest ? cents.toReversed() : cents).toEqual([
      100000, -30000, 30000, -1250,
    ])
    expect(rest).toMatchObject({
      balanceColumn: 4,
      sign: 1,
      bankCents: 98750,
      unposted: newest
        ? '2 rows left out, not posted: pending, reversed'
        : '2 rows left out, not posted: reversed, pending',
    })
  })

  it('are told apart on one day by the order the balances run in', () => {
    const day = (row: string) => `13/05/2026,Fake Shop,${row}`
    expect(
      read([
        'Date,Description,Amount,Status,Balance',
        day('-20.00,Pending,1000.00'),
        day('300.00,Posted,1000.00'),
        day('-300.00,Cancelled,700.00'),
        day('1000.00,Posted,1000.00'),
      ]),
    ).toMatchObject({
      cents: [30000, -30000, 100000],
      unposted: '1 row left out, not posted: pending',
    })
  })

  it.each([
    'refused',
    'Processing',
    'authorised',
    'Authorized',
    'expired',
    'On Hold',
  ])('are told by the word: %s', (state) => {
    expect(
      read(stated('-5.00,Posted,', `-20.00,${state},`, '-12.50,Posted,')),
    ).toMatchObject({
      cents: [-500, -1250],
      unposted: `1 row left out, not posted: ${state.toLowerCase()}`,
    })
  })

  it('do not take in a payment reversed, which the bank has booked with its reversal', () => {
    expect(read(stated('-300.00,Reversed,', '300.00,Posted,'))).toMatchObject({
      cents: [-30000, 30000],
      unposted: null,
    })
  })
})

describe('balanceSign', () => {
  const row = (cents: number, balance: number | null) => ({ cents, balance })

  it('passes over a row that cannot be read', () => {
    expect(
      balanceSign([row(-5, 95), row(-5, 90), null, row(-1, 80), row(-2, 78)]),
    ).toBe(1)
  })

  it('says nothing without a neighbour, a balance or a movement', () => {
    expect(balanceSign([row(-5, 95)])).toBeNull()
    expect(balanceSign([row(-5, null), row(-5, null)])).toBeNull()
    expect(balanceSign([row(0, 95), row(0, 95)])).toBeNull()
  })
})
