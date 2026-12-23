// CSV exports of banks the app has no layout for, each as a small made-up
// file, with what the import page must read from it or ask (D078).
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import {
  amountsText,
  dateQuestionText,
  feesText,
  notPosted,
  signQuestionText,
} from '../../src/renderer/src/ledger/importing'
import type { Currency } from '../../src/shared/money'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
beforeEach(() => {
  temp = tempDatabase('ledger-layouts-')
})
afterEach(() => temp.dispose())

interface Case {
  bank: string
  /** The currency of the account it is of, if not AUD. */
  currency?: Currency
  lines: string[]
  /** Date, cents and description of each row read. */
  rows: [string, number, string][]
  /** The lines that cannot be read. */
  unread?: number[]
  /** The bank's balance after the last row, where the file carries one. */
  balance?: number
  /** What the page says of the rows the bank has not posted. */
  unposted?: string
  /** What the page asks about the dates, or says of the direction. */
  dates?: string
  direction?: string
  /** What the page says of other columns named as amounts. */
  amounts?: string
  /** What it says of fees that are not in the amounts. */
  fees?: string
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
    balance: 25000,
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
    unread: [8],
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
    currency: 'GBP',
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
    currency: 'GBP',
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
  {
    bank: 'Revolut, with fees and rows that were not posted',
    currency: 'GBP',
    balance: 81800,
    unposted: '2 rows left out, not posted: reverted, pending',
    lines: [
      'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
      'TOPUP,Current,2026-06-03 09:30:00,2026-06-03 09:30:01,Top-up by Fake Person,1000.00,0.00,GBP,COMPLETED,1000.00',
      'CARD_PAYMENT,Current,2026-06-04 10:00:00,,Fake Hotel,-300.00,0.00,GBP,REVERTED,',
      'ATM,Current,2026-06-04 14:03:11,2026-06-05 08:00:00,Cash at Fake Bank,-100.00,2.00,GBP,COMPLETED,898.00',
      'CARD_PAYMENT,Current,2026-06-06 14:03:11,2026-06-07 08:00:00,Fake Shop,-80.00,0.00,GBP,COMPLETED,818.00',
      'CARD_PAYMENT,Current,2026-06-08 14:03:11,,Fake Cafe,-12.50,0.00,GBP,PENDING,',
    ],
    rows: [
      ['2026-06-03', 100000, 'Top-up by Fake Person'],
      ['2026-06-04', -10200, 'Cash at Fake Bank'],
      ['2026-06-06', -8000, 'Fake Shop'],
    ],
  },
  {
    bank: 'Wise, whose fees are in the amount',
    currency: 'GBP',
    // Only the earliest row has one, which no balance before it shows.
    fees: '1 row has a fee in the column Total fees, which is not taken off.',
    balance: 97600,
    lines: [
      'TransferWise ID,Date,Amount,Currency,Description,Payment Reference,Running Balance,Exchange From,Exchange To,Exchange Rate,Payer Name,Payee Name,Payee Account Number,Merchant,Card Last Four Digits,Card Holder Full Name,Attachment,Note,Total fees',
      'CARD-000000001,28-05-2026,-24.00,GBP,Card transaction issued by Fake Cafe,,976.00,,,,,,,Fake Cafe,0000,Fake Person,,,0.00',
      'TRANSFER-000000002,27-05-2026,1000.00,GBP,Received money from Fake Employer,PAY,1000.00,,,,Fake Employer,,,,,,,,0.50',
    ],
    rows: [
      ['2026-05-28', -2400, 'Card transaction issued by Fake Cafe'],
      ['2026-05-27', 100000, 'Received money from Fake Employer'],
    ],
  },
  {
    bank: 'a running balance named Total',
    balance: 98750,
    lines: [
      'Date,Description,Amount,Total',
      '27/05/2026,FAKE PAY,1000.00,1000.00',
      '28/05/2026,FAKE CAFE,-12.50,987.50',
    ],
    rows: [
      ['2026-05-27', 100000, 'FAKE PAY'],
      ['2026-05-28', -1250, 'FAKE CAFE'],
    ],
  },
  {
    bank: 'a running balance named Total beside an amount of another name',
    balance: 98750,
    lines: [
      'Date,Description,Value,Total',
      '27/05/2026,FAKE PAY,1000.00,1000.00',
      '28/05/2026,FAKE CAFE,-12.50,987.50',
    ],
    rows: [
      ['2026-05-27', 100000, 'FAKE PAY'],
      ['2026-05-28', -1250, 'FAKE CAFE'],
    ],
  },
  {
    bank: 'a foreign amount before the account’s own',
    amounts: 'Amounts are read from Amount; the file also has Original Amount.',
    lines: [
      'Date,Description,Original Amount,Amount',
      '28/05/2026,FAKE CAFE,-14.00,-12.50',
    ],
    rows: [['2026-05-28', -1250, 'FAKE CAFE']],
  },
  {
    bank: 'Charles Schwab, bank account',
    balance: 98750,
    unposted: '1 row left out, not posted: pending',
    lines: [
      'Date,Status,Type,CheckNumber,Description,Withdrawal,Deposit,RunningBalance',
      '05/29/2026,Pending,VISA,,FAKE SHOP,$8.00,,',
      '05/28/2026,Posted,VISA,,FAKE CAFE,$12.50,,$987.50',
      '05/27/2026,Posted,ACH,,FAKE PAY,,"$1,000.00","$1,000.00"',
    ],
    rows: [
      ['2026-05-28', -1250, 'FAKE CAFE'],
      ['2026-05-27', 100000, 'FAKE PAY'],
    ],
  },
  {
    bank: 'Nationwide (UK)',
    currency: 'GBP',
    balance: 97600,
    lines: [
      '"Account Name:","Fake FlexAccount ****00000"',
      '"Account Balance:","£976.00"',
      '"Available Balance:","£976.00"',
      '',
      '"Date","Transaction type","Description","Paid out","Paid in","Balance"',
      '"27 May 2026","Bank credit","Fake Employer","","£1,000.00","£1,000.00"',
      '"28 May 2026","Visa purchase","Fake Cafe","£24.00","","£976.00"',
    ],
    rows: [
      ['2026-05-27', 100000, 'Fake Employer'],
      ['2026-05-28', -2400, 'Fake Cafe'],
    ],
  },
  {
    bank: 'Barclays',
    lines: [
      'Number,Date,Account,Amount,Subcategory,Memo',
      ' ,28/05/2026,00-00-00 00000000,-24.00,Debit,FAKE CAFE',
      ' ,27/05/2026,00-00-00 00000000,1000.00,Counter Credit,FAKE PAY',
    ],
    rows: [
      ['2026-05-28', -2400, 'FAKE CAFE'],
      ['2026-05-27', 100000, 'FAKE PAY'],
    ],
  },
  {
    bank: 'Starling',
    currency: 'GBP',
    balance: 97600,
    lines: [
      'Date,Counter Party,Reference,Type,Amount (GBP),Balance (GBP),Spending Category,Notes',
      '27/05/2026,Fake Employer,PAY,FASTER PAYMENT,1000.00,1000.00,INCOME,',
      '28/05/2026,Fake Cafe,CAFE,CONTACTLESS,-24.00,976.00,EATING_OUT,',
    ],
    rows: [
      ['2026-05-27', 100000, 'Fake Employer'],
      ['2026-05-28', -2400, 'Fake Cafe'],
    ],
  },
  {
    bank: 'N26',
    currency: 'EUR',
    amounts:
      'Amounts are read from Amount (EUR); the file also has Original Amount.',
    lines: [
      '"Booking Date","Value Date","Partner Name","Partner Iban",Type,"Payment Reference","Account Name","Amount (EUR)","Original Amount","Original Currency","Exchange Rate"',
      '2026-06-04,2026-06-04,"Fake Cafe",,Presentment,,"Main Account",-24.00,-26.00,USD,0.923',
      '2026-06-03,2026-06-03,"Fake Employer",XX00000000000000000000,"Credit Transfer",Pay,"Main Account",1000.00,,,',
    ],
    rows: [
      ['2026-06-04', -2400, 'Fake Cafe'],
      ['2026-06-03', 100000, 'Fake Employer'],
    ],
  },
  {
    bank: 'a card with the amount of a purchase abroad before the one billed',
    lines: [
      'Date,Description,Transaction Amount,Currency,GST Amount,Billing Amount',
      '28/05/2026,FAKE HOTEL TOKYO,"-15,000.00",JPY,0.00,-150.00',
      '27/05/2026,FAKE CAFE,-12.50,AUD,-1.14,-12.50',
    ],
    rows: [
      ['2026-05-28', -15000, 'FAKE HOTEL TOKYO'],
      ['2026-05-27', -1250, 'FAKE CAFE'],
    ],
    amounts:
      'Amounts are read from Billing Amount; the file also has Transaction Amount and GST Amount.',
  },
  {
    bank: 'another amount before the one named Amount',
    lines: [
      'Date,Description,Transaction Amount,Amount',
      '28/05/2026,FAKE CAFE,-14.00,-12.50',
    ],
    rows: [['2026-05-28', -1250, 'FAKE CAFE']],
    amounts:
      'Amounts are read from Amount; the file also has Transaction Amount.',
  },
  {
    bank: 'the tax before the amount',
    lines: [
      'Date,GST Amount,Description,Amount',
      '28/05/2026,-1.14,FAKE CAFE,-12.50',
      '27/05/2026,-2.00,FAKE SHOP,-22.00',
    ],
    rows: [
      ['2026-05-28', -1250, 'FAKE CAFE'],
      ['2026-05-27', -2200, 'FAKE SHOP'],
    ],
    amounts: 'Amounts are read from Amount; the file also has GST Amount.',
  },
  {
    bank: 'the tax before an amount of another name',
    lines: [
      'Date,Description,Account Number,GST,Value',
      '28/05/2026,FAKE CAFE,00001,-1.14,-12.50',
    ],
    rows: [['2026-05-28', -1250, 'FAKE CAFE']],
  },
  ...['Card', 'Credit Card', 'Card ending', 'Reference', 'Cheque'].map(
    (name): Case => ({
      bank: `a number named ${name} before money out and in`,
      lines: [
        `Date,${name},Description,Debit,Credit`,
        '28/05/2026,1188,FAKE CAFE,12.50,',
        '27/05/2026,1188,FAKE SHOP,22.00,',
        '26/05/2026,1188,FAKE PAYMENT,,80.00',
      ],
      rows: [
        ['2026-05-28', -1250, 'FAKE CAFE'],
        ['2026-05-27', -2200, 'FAKE SHOP'],
        ['2026-05-26', 8000, 'FAKE PAYMENT'],
      ],
    }),
  ),
  {
    bank: 'the number of a card before an amount of another name',
    lines: ['Date,Card,Description,Value', '28/05/2026,1188,FAKE CAFE,-12.50'],
    rows: [['2026-05-28', -1250, 'FAKE CAFE']],
  },
  {
    bank: 'the number of a credit card before money out and in',
    lines: [
      'Date,Credit Card No,Description,Debit,Credit',
      '28/05/2026,0001,FAKE CAFE,12.50,',
      '27/05/2026,0001,FAKE PAYMENT,,80.00',
    ],
    rows: [
      ['2026-05-28', -1250, 'FAKE CAFE'],
      ['2026-05-27', 8000, 'FAKE PAYMENT'],
    ],
  },
  {
    bank: 'an account number before a local amount',
    lines: [
      'Date,Description,Account Number,Local Amount',
      '28/05/2026,FAKE CAFE,00001,-12.50',
    ],
    rows: [['2026-05-28', -1250, 'FAKE CAFE']],
  },
  {
    bank: 'PayPal, with a row in another currency',
    unread: [4],
    direction: most(2, 3),
    lines: [
      'Date,Name,Type,Status,Currency,Gross,Fee,Net,Balance',
      '27/05/2026,Fake Buyer,Website Payment,Completed,AUD,100.00,-3.20,96.80,96.80',
      '28/05/2026,Fake Shop,Express Checkout Payment,Completed,AUD,-20.00,0.00,-20.00,76.80',
      '28/05/2026,Fake Shop Abroad,Express Checkout Payment,Completed,USD,-14.00,0.00,-14.00,-14.00',
      '29/05/2026,Fake Refund,Refund,Completed,AUD,20.00,0.00,20.00,96.80',
    ],
    rows: [
      ['2026-05-27', 9680, 'Fake Buyer'],
      ['2026-05-28', -2000, 'Fake Shop'],
      ['2026-05-29', 2000, 'Fake Refund'],
    ],
  },
]

it.each(CASES)(
  '$bank',
  ({
    currency = 'AUD',
    lines,
    rows,
    unread = [],
    balance,
    unposted,
    dates,
    direction,
    amounts,
    fees,
  }) => {
    const account = createAccount(temp.db, {
      name: 'Fake',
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
    const { id, encoding, mapping, template } = opened.file
    if (!mapping) throw new Error('no columns')
    const shown = session.preview(temp.db, {
      id,
      encoding,
      mapping,
      targets: [{ key: '', accountId: account.id }],
    })
    if (!shown.ok) throw new Error(shown.reason)
    const { preview } = shown
    expect({
      rows: preview.rows.map((row) => [
        row.date,
        row.amountCents,
        row.description,
      ]),
      unread: preview.errors.map((error) => error.line),
      balance: preview.balances[0]?.bankCents ?? null,
      unposted: notPosted(preview.unposted),
      dates: preview.dateQuestion && dateQuestionText(preview.dateQuestion),
      direction: signQuestionText(preview, mapping, template, 'bank'),
      amounts: preview.amounts && amountsText(preview.amounts),
      fees: preview.fees && feesText(preview.fees),
    }).toEqual({
      rows,
      unread,
      balance: balance ?? null,
      unposted: unposted ?? null,
      dates: dates ?? null,
      direction: direction ?? null,
      amounts: amounts ?? null,
      fees: fees ?? null,
    })
  },
)
