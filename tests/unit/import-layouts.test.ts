// CSV exports of banks the app has no layout for, each as a small made-up
// file, with what the import page must read from it or ask (D078).
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import {
  dateQuestionText,
  signQuestionText,
} from '../../src/renderer/src/ledger/importing'
import type { Mapping } from '../../src/shared/imports'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
beforeEach(() => {
  temp = tempDatabase('ledger-layouts-')
})
afterEach(() => temp.dispose())

interface Case {
  bank: string
  lines: string[]
  /** Date, cents and description of each row read. */
  rows: [string, number, string][]
  /** The lines that cannot be read. */
  unread?: number[]
  /** What to set under Columns…, where no row reads as the file opens. */
  settings?: Partial<Mapping>
  /** The bank's balance after the last row, where the file carries one. */
  balance?: number
  /** What the page asks about the dates, or says of the direction. */
  dates?: string
  direction?: string
}

const every = 'Every row is money in.'
const most = (n: number, of: number) => `${n} of ${of} rows are money in.`

const CASES: Case[] = [
  {
    bank: 'ING (Australia)',
    balance: 97600,
    lines: [
      'Date,Description,Credit,Debit,Balance',
      '28/05/2026,FAKE CAFE NEWTOWN - Visa Purchase,,-24.00,976.00',
      '27/05/2026,FAKE EMPLOYER - Salary,1000.00,,1000.00',
    ],
    rows: [
      ['2026-05-28', -2400, 'FAKE CAFE NEWTOWN - Visa Purchase'],
      ['2026-05-27', 100000, 'FAKE EMPLOYER - Salary'],
    ],
  },
  {
    bank: 'ING (Australia), days up to the 12th',
    balance: 97600,
    lines: [
      'Date,Description,Credit,Debit,Balance',
      '04/06/2026,FAKE CAFE,,-24.00,976.00',
    ],
    rows: [['2026-06-04', -2400, 'FAKE CAFE']],
    dates: '04/06/2026: 4 June or 6 April?',
  },
  {
    bank: 'Macquarie',
    balance: 98750,
    lines: [
      'Transaction Date,Description,Account,Category,Subcategory,Notes,Debit,Credit,Balance,Original Description',
      '4 Jun 2026,Fake Cafe,Fake Transaction Account 000000000,Eating out and takeaway,Cafes and coffee,,12.50,,987.50,FAKE CAFE PTY LTD NEWTOWN NSW AUS',
      '3 Jun 2026,Fake Employer,Fake Transaction Account 000000000,Income and earnings,Salary and wages,,,1000.00,1000.00,FAKE EMPLOYER PTY LTD SALARY',
    ],
    rows: [
      ['2026-06-04', -1250, 'Fake Cafe'],
      ['2026-06-03', 100000, 'Fake Employer'],
    ],
  },
  {
    bank: 'Bendigo Bank',
    lines: ['04/06/2026,-12.50,FAKE CAFE', '03/06/2026,1000.00,FAKE PAY'],
    rows: [
      ['2026-06-04', -1250, 'FAKE CAFE'],
      ['2026-06-03', 100000, 'FAKE PAY'],
    ],
  },
  {
    bank: 'Bankwest',
    balance: 98750,
    lines: [
      'BSB Number,Account Number,Transaction Date,Narration,Cheque Number,Debit,Credit,Balance,Transaction Type',
      '000-000,0000000,28/05/2026,FAKE CAFE NEWTOWN,,12.50,,987.50,WDL',
      '000-000,0000000,27/05/2026,FAKE EMPLOYER SALARY,,,1000.00,1000.00,PAY',
    ],
    rows: [
      ['2026-05-28', -1250, 'FAKE CAFE NEWTOWN'],
      ['2026-05-27', 100000, 'FAKE EMPLOYER SALARY'],
    ],
  },
  {
    bank: 'St.George',
    balance: 98750,
    lines: [
      'Date,Description,Debit,Credit,Balance',
      '28/05/2026,Visa Purchase 26May Fake Cafe,12.50,,987.50',
      '27/05/2026,Fake Employer Salary,,1000.00,1000.00',
    ],
    rows: [
      ['2026-05-28', -1250, 'Visa Purchase 26May Fake Cafe'],
      ['2026-05-27', 100000, 'Fake Employer Salary'],
    ],
  },
  {
    bank: 'UBank',
    lines: [
      'Date and time,Description,Debit,Credit,From account,To account,Payment type,Category,Receipt number,Transaction ID',
      '14:03 28-05-26,Fake Cafe,$12.50,,Fake Spend 000000 00000000,,Visa,Eating out and takeaway food,,00000000-0000-0000-0000-000000000001',
      '09:30 27-05-26,Fake Employer,,"$1,000.00",,Fake Spend 000000 00000000,Direct Credit,Income,,00000000-0000-0000-0000-000000000002',
    ],
    rows: [
      ['2026-05-28', -1250, 'Fake Cafe'],
      ['2026-05-27', 100000, 'Fake Employer'],
    ],
  },
  {
    bank: 'Up',
    lines: [
      'Time,BSB / Account Number,Transaction Type,Payee,Description,Category,Tags,Subtotal (AUD),Currency,Subtotal (Transaction Currency),Fee (AUD),Round Up (AUD),Total (AUD),Payment Method,Settled Date',
      '2026-06-04T14:03:11+10:00,000-000 / 000000000,Purchase,Fake Cafe,"FAKE CAFE PTY LTD, NEWTOWN",Restaurants & Cafes,,-12.50,AUD,-12.50,0.00,-0.50,-13.00,Card,2026-06-05',
      '2026-06-03T09:30:00+10:00,000-000 / 000000000,Salary,Fake Employer,,,,1000.00,AUD,1000.00,0.00,0.00,1000.00,,2026-06-03',
    ],
    rows: [
      ['2026-06-04', -1300, 'Fake Cafe'],
      ['2026-06-03', 100000, 'Fake Employer'],
    ],
  },
  {
    bank: 'American Express, purchases only',
    lines: [
      'Date,Description,Card Member,Account #,Amount',
      '28/05/2026,FAKE CAFE NEWTOWN,FAKE PERSON,-00001,12.50',
      '27/05/2026,FAKE GROCER NEWTOWN,FAKE PERSON,-00001,80.00',
    ],
    rows: [
      ['2026-05-28', 1250, 'FAKE CAFE NEWTOWN'],
      ['2026-05-27', 8000, 'FAKE GROCER NEWTOWN'],
    ],
    direction: every,
  },
  {
    bank: 'American Express, with all details',
    lines: [
      'Date,Description,Card Member,Account #,Amount,Extended Details,Appears On Your Statement As,Address,City/State,Zip Code,Country,Reference,Category',
      `05/28/2026,FAKE CAFE,FAKE PERSON,-00001,12.50,"FAKE CAFE AND A LONG LINE OF DETAILS",FAKE CAFE NY,1 FAKE STREET,NEW YORK,00000,UNITED STATES,'000000000000000001',Restaurant-Restaurant`,
      `05/27/2026,FAKE GROCER,FAKE PERSON,-00001,80.00,"FAKE GROCER AND A LONG LINE OF DETAILS",FAKE GROCER NY,2 FAKE STREET,NEW YORK,00000,UNITED STATES,'000000000000000002',Merchandise & Supplies-Groceries`,
      `05/20/2026,AUTOPAY PAYMENT - THANK YOU,FAKE PERSON,-00001,-92.50,AUTOPAY PAYMENT,AUTOPAY PAYMENT,,,,,'000000000000000003',`,
    ],
    rows: [
      ['2026-05-28', 1250, 'FAKE CAFE'],
      ['2026-05-27', 8000, 'FAKE GROCER'],
      ['2026-05-20', -9250, 'AUTOPAY PAYMENT - THANK YOU'],
    ],
    direction: most(2, 3),
  },
  {
    bank: 'BOQ',
    lines: [
      'Date,Description,Account,Debit,Credit',
      '28/05/2026,FAKE CAFE,Fake Everyday,12.50,',
      '27/05/2026,FAKE PAY,Fake Everyday,,1000.00',
    ],
    rows: [
      ['2026-05-28', -1250, 'FAKE CAFE'],
      ['2026-05-27', 100000, 'FAKE PAY'],
    ],
  },
  {
    bank: 'Suncorp',
    balance: 98750,
    lines: [
      'Date,Summary,Amount,Balance',
      '28/05/2026,FAKE CAFE,-12.50,987.50',
      '27/05/2026,FAKE PAY,1000.00,1000.00',
    ],
    rows: [
      ['2026-05-28', -1250, 'FAKE CAFE'],
      ['2026-05-27', 100000, 'FAKE PAY'],
    ],
  },
  {
    bank: 'Chase, bank account',
    balance: 98750,
    lines: [
      'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #',
      'DEBIT,05/28/2026,FAKE CAFE,-12.50,DEBIT_CARD,987.50,,',
      'CREDIT,05/27/2026,FAKE PAY,1000.00,ACH_CREDIT,1000.00,,',
    ],
    rows: [
      ['2026-05-28', -1250, 'FAKE CAFE'],
      ['2026-05-27', 100000, 'FAKE PAY'],
    ],
  },
  {
    bank: 'Chase, card',
    lines: [
      'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
      '05/28/2026,05/29/2026,FAKE CAFE,Food & Drink,Sale,-12.50,',
      '05/27/2026,05/27/2026,Payment Thank You-Mobile,,Payment,80.00,',
    ],
    rows: [
      ['2026-05-28', -1250, 'FAKE CAFE'],
      ['2026-05-27', 8000, 'Payment Thank You-Mobile'],
    ],
  },
  {
    bank: 'Capital One, card',
    lines: [
      'Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit',
      '2026-06-04,2026-06-05,0001,FAKE CAFE,Dining,12.50,',
      '2026-06-03,2026-06-03,0001,CAPITAL ONE MOBILE PYMT,Payment/Credit,,80.00',
    ],
    rows: [
      ['2026-06-04', -1250, 'FAKE CAFE'],
      ['2026-06-03', 8000, 'CAPITAL ONE MOBILE PYMT'],
    ],
  },
  {
    bank: 'Capital One 360',
    balance: 98750,
    lines: [
      'Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance',
      '0001,Debit Card Purchase - FAKE CAFE,05/28/26,Debit,12.50,987.50',
      '0001,Deposit from FAKE EMPLOYER,05/27/26,Credit,1000.00,1000.00',
    ],
    rows: [
      ['2026-05-28', -1250, 'Debit Card Purchase - FAKE CAFE'],
      ['2026-05-27', 100000, 'Deposit from FAKE EMPLOYER'],
    ],
  },
  {
    bank: 'Discover',
    lines: [
      'Trans. Date,Post Date,Description,Amount,Category',
      '06/04/2026,06/05/2026,FAKE CAFE,12.50,Restaurants',
      '06/03/2026,06/03/2026,FAKE GROCER,80.00,Supermarkets',
      '06/02/2026,06/02/2026,INTERNET PAYMENT - THANK YOU,-92.50,Payments and Credits',
    ],
    rows: [
      ['2026-04-06', 1250, 'FAKE CAFE'],
      ['2026-03-06', 8000, 'FAKE GROCER'],
      ['2026-02-06', -9250, 'INTERNET PAYMENT - THANK YOU'],
    ],
    dates: '06/04/2026: 6 April or 4 June?',
    direction: most(2, 3),
  },
  {
    bank: 'Citi, card',
    lines: [
      'Status,Date,Description,Debit,Credit',
      'Cleared,05/28/2026,FAKE CAFE,12.50,',
      'Cleared,05/27/2026,ONLINE PAYMENT THANK YOU,,-80.00',
    ],
    rows: [
      ['2026-05-28', -1250, 'FAKE CAFE'],
      ['2026-05-27', 8000, 'ONLINE PAYMENT THANK YOU'],
    ],
  },
  {
    bank: 'Bank of America, with its summary above the header',
    lines: [
      'Description,,Summary Amt.',
      'Beginning balance as of 05/01/2026,,"1,000.00"',
      'Total credits,,"500.00"',
      'Total debits,,"-22.50"',
      'Ending balance as of 05/31/2026,,"1,477.50"',
      '',
      'Date,Description,Amount,Running Bal.',
      '05/01/2026,Beginning balance as of 05/01/2026,,"1,000.00"',
      ...Array.from(
        { length: 60 },
        (_, at) =>
          `05/28/2026,"FAKE CAFE ${at}","-12.50","${1000 - 12.5 * (at + 1)}"`,
      ),
    ],
    rows: Array.from({ length: 60 }, (_, at) => [
      '2026-05-28',
      -1250,
      `FAKE CAFE ${at}`,
    ]),
    unread: [1, 2, 3, 4, 5, 7, 8],
    settings: { header: false },
  },
  {
    bank: 'Wells Fargo',
    lines: [
      '"06/04/2026","-12.50","*","","FAKE CAFE"',
      '"06/03/2026","1000.00","*","","FAKE PAY"',
    ],
    rows: [
      ['2026-04-06', -1250, 'FAKE CAFE'],
      ['2026-03-06', 100000, 'FAKE PAY'],
    ],
    dates: '06/04/2026: 6 April or 4 June?',
  },
  {
    bank: 'Monzo',
    lines: [
      'Transaction ID,Date,Time,Type,Name,Emoji,Category,Amount,Currency,Local amount,Local currency,Notes and #tags,Address,Receipt,Description,Category split,Money Out,Money In',
      'tx_0000000000000000000001,28/05/2026,14:03:11,Card payment,Fake Cafe,,Eating out,-12.50,GBP,-14.90,EUR,,1 Fake Street in a long line of address,,FAKE CAFE,,-12.50,',
      'tx_0000000000000000000002,27/05/2026,09:30:00,Faster payment,Fake Employer,,Income,1000.00,GBP,1000.00,GBP,,,,FAKE PAY,,,1000.00',
    ],
    rows: [
      ['2026-05-28', -1250, 'Fake Cafe'],
      ['2026-05-27', 100000, 'Fake Employer'],
    ],
  },
  {
    bank: 'Revolut',
    balance: 98750,
    lines: [
      'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
      'CARD_PAYMENT,Current,2026-06-04 14:03:11,2026-06-05 08:00:00,Fake Cafe,-12.50,0.00,GBP,COMPLETED,987.50',
      'TOPUP,Current,2026-06-03 09:30:00,2026-06-03 09:30:01,Top-up by Fake Person,1000.00,0.00,GBP,COMPLETED,1000.00',
    ],
    rows: [
      ['2026-06-04', -1250, 'Fake Cafe'],
      ['2026-06-03', 100000, 'Top-up by Fake Person'],
    ],
  },
  {
    bank: 'HSBC (UK)',
    balance: 98750,
    lines: [
      'Date,Type,Description,Amount,Balance',
      '28 May 2026,VIS,FAKE CAFE,-12.50,987.50',
      '27 May 2026,CR,FAKE PAY,"1,000.00","1,000.00"',
    ],
    rows: [
      ['2026-05-28', -1250, 'FAKE CAFE'],
      ['2026-05-27', 100000, 'FAKE PAY'],
    ],
  },
]

it.each(CASES)(
  '$bank',
  ({ lines, rows, unread = [], settings, balance, dates, direction }) => {
    const account = createAccount(temp.db, {
      name: 'Fake',
      type: 'bank',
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
    const { id, encoding, mapping, template } = opened.file
    if (!mapping) throw new Error('no columns')
    const through = (columns: Mapping) => {
      const shown = session.preview(temp.db, {
        id,
        encoding,
        mapping: columns,
        targets: [{ key: '', accountId: account.id }],
      })
      if (!shown.ok) throw new Error(shown.reason)
      return shown.preview
    }
    if (settings) expect(through(mapping).rows).toEqual([])
    const preview = through({ ...mapping, ...settings })
    expect({
      rows: preview.rows.map((row) => [
        row.date,
        row.amountCents,
        row.description,
      ]),
      unread: preview.errors.map((error) => error.line),
      balance: preview.balances[0]?.bankCents ?? null,
      dates: preview.dateQuestion && dateQuestionText(preview.dateQuestion),
      direction: signQuestionText(preview, mapping, template, 'bank'),
    }).toEqual({
      rows,
      unread,
      balance: balance ?? null,
      dates: dates ?? null,
      direction: direction ?? null,
    })
  },
)
