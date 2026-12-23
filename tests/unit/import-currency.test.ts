// Rows of a CSV file in another currency than the account's, which are
// listed as unreadable and not taken as its money (D078).
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import {
  amountsText,
  rowProblem,
} from '../../src/renderer/src/ledger/importing'
import type { Currency } from '../../src/shared/money'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
beforeEach(() => {
  temp = tempDatabase('ledger-currency-')
})
afterEach(() => temp.dispose())

/** The cents read into an account of the currency, why others are not, and which amounts these are. */
function reads(currency: Currency, lines: string[]) {
  const account = createAccount(temp.db, {
    name: `Fake ${currency}`,
    type: 'bank',
    currency,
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
  const { id, encoding, mapping } = opened.file
  const shown = session.preview(temp.db, {
    id,
    encoding,
    mapping: mapping!,
    targets: [{ key: '', accountId: account.id }],
  })
  if (!shown.ok) throw new Error(shown.reason)
  const { amounts } = shown.preview
  return {
    says: amounts && amountsText(amounts),
    cents: shown.preview.rows.map((row) => row.amountCents),
    errors: shown.preview.errors.map(
      (error) => `${error.line}: ${rowProblem(error)}`,
    ),
  }
}

/** The same without which amounts these are. */
const read = (currency: Currency, lines: string[]) => {
  const { cents, errors } = reads(currency, lines)
  return { cents, errors }
}

it('reads a marked amount only into an account of its currency', () => {
  const lines = [
    'Date,Description,Amount',
    '13/05/2026,Fake Hotel,-€30.00',
    '14/05/2026,Fake Rail,-£20.00',
    '15/05/2026,Fake Cafe,-A$4.50',
    '16/05/2026,Fake Shop,AUD 7.25',
    '17/05/2026,Fake Gap,none',
    '18/05/2026,Fake Kiosk,-$3.00',
    '19/05/2026,Fake Bank,-2.00',
  ]
  const other = (line: number, value: string) =>
    `${line}: “${value}” is not the account’s currency`
  const gap = '6: “none” is not an amount'
  expect(read('AUD', lines)).toEqual({
    cents: [-450, 725, -300, -200],
    errors: [other(2, '-€30.00'), other(3, '-£20.00'), gap],
  })
  expect(read('EUR', lines)).toEqual({
    cents: [-3000, -300, -200],
    errors: [
      other(3, '-£20.00'),
      other(4, '-A$4.50'),
      other(5, 'AUD 7.25'),
      gap,
    ],
  })
})

it('looks at the column of money out and that of money in', () => {
  expect(
    read('AUD', [
      'Date,Description,Debit,Credit',
      '13/05/2026,Fake Hotel,€30.00,',
      '14/05/2026,Fake Refund,,€10.00',
      '15/05/2026,Fake Pay,,1000.00',
    ]),
  ).toEqual({
    cents: [100000],
    errors: [
      '2: “€30.00” is not the account’s currency',
      '3: “€10.00” is not the account’s currency',
    ],
  })
})

it('goes by the code in a column named Currency', () => {
  const lines = [
    'Date,Description,Amount,Currency',
    '13/05/2026,Fake Hotel,-30.00,eur',
    '14/05/2026,Fake Cafe,-4.50,AUD',
    '15/05/2026,Fake Gap,-1.00,',
  ]
  expect(read('AUD', lines)).toEqual({
    cents: [-450, -100],
    errors: ['2: “EUR” is not the account’s currency'],
  })
})

it.each(['Billing Amount', 'Amount in account currency', 'Total (AUD)'])(
  'takes an amount named as the account’s own whatever the purchase was in: %s',
  (name) => {
    expect(
      read('AUD', [
        `Date,Description,Currency,${name}`,
        '13/05/2026,Fake Hotel,EUR,-49.10',
        '14/05/2026,Fake Cafe,AUD,-4.50',
      ]),
    ).toEqual({ cents: [-4910, -450], errors: [] })
  },
)

it.each(['Currency', 'Ccy', 'Currency Code', 'Transaction Currency'])(
  'takes the code for that of the amount where the row has no other: %s',
  (name) => {
    expect(
      read('AUD', [
        `Date,Description,Transaction Amount,${name}`,
        '13/05/2026,Fake Hotel,"-15,000.00",JPY',
        '14/05/2026,Fake Cafe,-4.50,AUD',
      ]),
    ).toEqual({
      cents: [-450],
      errors: ['2: “JPY” is not the account’s currency'],
    })
  },
)

it('takes the code for that of a purchase abroad where the row has its amount too', () => {
  expect(
    read('AUD', [
      'Date,Description,Amount,Original Amount,GST Amount,Currency',
      '15/11/2026,FAKE STORE US,-46.10,-30.00,0.00,USD',
      '16/11/2026,FAKE STORE UK,-8.00,8.00,-0.73,GBP',
    ]),
  ).toEqual({
    cents: [-4610],
    // The same amount twice, so nothing was changed into dollars.
    errors: ['3: “GBP” is not the account’s currency'],
  })
})

it.each([
  ['Billing Amount', true],
  ['Settlement Amount', true],
  ['Converted Amount', true],
  ['Amount (AUD)', true],
  ['AUD Equivalent', true],
  ['Fee (AUD)', false],
  ['Payment', false],
])(
  'never takes the amount abroad for one in dollars, beside %s',
  (name, found) => {
    expect(
      read('AUD', [
        `Date,Description,Amount,Currency,${name}`,
        '15/11/2026,FAKE HOTEL TOKYO,-15000.00,JPY,-150.25',
      ]),
    ).toEqual(
      found
        ? {
            cents: [-15025],
            errors: [],
          }
        : {
            cents: [],
            errors: ['2: “JPY” is not the account’s currency'],
          },
    )
  },
)

it.each(['Original Amount', 'Foreign Amount', 'Transaction Amount'])(
  'takes the amount in dollars beside %s',
  (name) => {
    expect(
      read('AUD', [
        `Date,Description,Amount,Currency,${name}`,
        '15/11/2026,FAKE HOTEL TOKYO,-150.25,JPY,-15000.00',
      ]),
    ).toEqual({ cents: [-15025], errors: [] })
  },
)

it('takes it for the amount’s own beside the currency of the purchase', () => {
  expect(
    read('AUD', [
      'Date,Description,Amount,Currency,Local amount,Local currency',
      '13/05/2026,Fake Hotel,-12.50,GBP,-14.90,EUR',
    ]),
  ).toEqual({
    cents: [],
    errors: ['2: “GBP” is not the account’s currency'],
  })
})

it('goes by a balance that follows through rows of both codes', () => {
  const lines = [
    'Date,Description,Amount,Currency,Balance',
    '13/05/2026,Fake Pay,1000.00,AUD,1000.00',
    '14/05/2026,Fake Store US,-46.10,USD,953.90',
    '15/05/2026,Fake Cafe,-4.50,AUD,949.40',
  ]
  expect(read('AUD', lines)).toEqual({
    cents: [100000, -4610, -450],
    errors: [],
  })
  // A balance in another currency follows as well when every row is in it.
  expect(read('GBP', lines).cents).toEqual([])
})

it('reads RMB as CNY, and passes over a word that is no code', () => {
  const lines = [
    'Date,Description,Amount,Currency',
    '13/05/2026,Fake Noodles,-30.00,RMB',
    '14/05/2026,Fake Tea,-8.00,Yuan',
  ]
  expect(read('CNY', lines)).toEqual({ cents: [-3000, -800], errors: [] })
  expect(read('AUD', lines)).toEqual({
    cents: [-800],
    errors: ['2: “CNY” is not the account’s currency'],
  })
})

const abroad = (name: string, second: string) => [
  `Date,Description,Amount,${name}`,
  '15/11/2026,FAKE HOTEL TOKYO,-15000.00,-150.25',
  `16/11/2026,FAKE NOODLES TOKYO,-900.00,${second}`,
  '17/11/2026,FAKE REFUND TOKYO,2000.00,20.10',
]

it.each(['AUD Equivalent', 'Equivalent in AUD', 'Amount (AUD)', '(aud)'])(
  'reads the amount named in the account’s currency where every row has it: %s',
  (name) => {
    expect(reads('AUD', abroad(name, '-9.02'))).toEqual({
      says: `Amounts are read from ${name}; the file also has Amount.`,
      cents: [-15025, -902, 2010],
      errors: [],
    })
  },
)

it.each([
  ['has none', ''],
  ['has a zero', '0.00'],
  ['has it without the sign', '9.02'],
])(
  'says that there is an amount in the account’s currency where a row %s',
  (_, second) => {
    expect(reads('AUD', abroad('AUD Equivalent', second))).toEqual({
      says: 'Amounts are read from Amount; the file also has AUD Equivalent.',
      cents: [-1500000, -90000, 200000],
      errors: [],
    })
  },
)

it('goes by the account’s currency, which an account of another leaves open', () => {
  const lines = abroad('AUD Equivalent', '-9.02')
  const cents = [-1500000, -90000, 200000]
  // A column in another currency says nothing of the account's.
  expect(reads('USD', lines)).toEqual({ says: null, cents, errors: [] })
  expect(reads('AUD', lines)).toEqual({
    says: 'Amounts are read from Amount; the file also has AUD Equivalent.',
    cents,
    errors: [],
  })
})

it('finds it in the columns of a file like CommBank’s', () => {
  expect(
    reads('AUD', [
      'Date,Amount,Description,AUD Equivalent',
      '15/11/2026,-15000.00,FAKE HOTEL TOKYO,-150.25',
      '16/11/2026,-4.50,FAKE CAFE,-4.50',
    ]),
  ).toEqual({
    says: 'Amounts are read from AUD Equivalent; the file also has Amount.',
    cents: [-15025, -450],
    errors: [],
  })
})

it('keeps the amount that a balance follows', () => {
  expect(
    reads('AUD', [
      'Date,Description,Amount,AUD Equivalent,Balance',
      '15/11/2026,FAKE PAY,1000.00,1500.00,1000.00',
      '16/11/2026,FAKE HOTEL,-150.00,-225.00,850.00',
    ]),
  ).toEqual({ says: null, cents: [100000, -15000], errors: [] })
})

it('takes no other amount for that in the account’s currency, as in Up’s file', () => {
  expect(
    reads('AUD', [
      'Date,Payee,Subtotal (AUD),Fee (AUD),Round Up (AUD),Total (AUD)',
      '15/11/2026,Fake Cafe,-4.50,0.00,-0.50,-5.00',
      '16/11/2026,Fake Shop,-7.00,-1.00,0.00,-8.00',
    ]),
  ).toEqual({ says: null, cents: [-500, -800], errors: [] })
})
