// Money out and money in, in the CSV files of banks the app does not know:
// by a column of words (D073) or by separate columns (D074).
import { describe, expect, it } from 'vitest'
import { readTable } from '../../src/main/import/csv'
import { applyMapping } from '../../src/main/import/mapping'
import { detectLayout } from '../../src/main/import/templates'
import {
  moneyInText,
  rowProblem,
} from '../../src/renderer/src/ledger/importing'
import type { AmountColumns, ImportPreview } from '../../src/shared/imports'

function read(text: string, amount?: AmountColumns) {
  const table = readTable(new TextEncoder().encode(text))
  const layout = detectLayout(table.rows)
  if (!layout) throw new Error('no layout')
  const mapping = { ...layout.mapping, amount: amount ?? layout.mapping.amount }
  const { rows, errors } = applyMapping(table.rows, mapping, table.delimiter)
  return {
    amount: mapping.amount,
    cents: rows.map((row) => row.cents),
    errors: errors.map((error) => `${error.line}: ${rowProblem(error)}`),
    says: moneyInText(
      {
        rows: rows.map((row) => ({ amountCents: row.cents })),
      } as ImportPreview,
      mapping,
      layout.template,
    ),
  }
}

const typed = (...rows: string[]) =>
  ['Date,Description,Type,Amount', ...rows].join('\n')

describe('a column of words for the direction', () => {
  it.each([
    ['Debit', 'Credit'],
    ['DR', 'CR'],
    ['WITHDRAWAL', 'DEPOSIT'],
    ['Money out', 'Money in'],
    ['Paid out', 'Paid in'],
  ])('gives the sign: %s and %s', (out, into) => {
    expect(
      read(
        typed(
          `13/05/2026,Fake Cafe,${out},12.50`,
          `14/05/2026,Fake Rent,${out},900.00`,
          `15/05/2026,Fake Pay,${into},2000.00`,
          '16/05/2026,Fake Note,,',
        ),
      ),
    ).toEqual({
      amount: { kind: 'signed', column: 3, negate: false, direction: 2 },
      cents: [-1250, -90000, 200000],
      errors: ['5: no debit or credit'],
      says: null,
    })
  })

  it('stays out of it beside signed amounts, as Chase writes them', () => {
    expect(
      read(
        [
          'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #',
          'DEBIT,05/28/2026,FAKE CAFE,-12.50,DEBIT_CARD,987.50,,',
          'CREDIT,05/27/2026,FAKE PAY,1000.00,ACH_CREDIT,1000.00,,',
        ].join('\n'),
      ),
    ).toMatchObject({
      amount: { kind: 'signed', column: 3, negate: false },
      cents: [-1250, 100000],
      errors: [],
    })
  })

  it('is not taken when a row says something else, and the page says how it reads', () => {
    expect(
      read(
        typed(
          '13/05/2026,Fake Cafe,Debit,12.50',
          '14/05/2026,Fake Charge,Fee,3.00',
        ),
      ),
    ).toMatchObject({
      amount: { kind: 'signed', column: 3, negate: false },
      says: 'Every row is money in. If that is wrong, tick Money out is positive under Columns…',
    })
  })

  it('leaves a row with an unknown word, or a sign against it, unread once chosen', () => {
    expect(
      read(
        typed(
          '13/05/2026,Fake Cafe,Debit,12.50',
          '14/05/2026,Fake Charge,Fee,3.00',
          '15/05/2026,Fake Gap,,4.00',
          '16/05/2026,Fake Reversal,Credit,-5.00',
        ),
        { kind: 'signed', column: 3, negate: false, direction: 2 },
      ),
    ).toMatchObject({
      cents: [-1250],
      errors: [
        '3: “Fee” is not debit or credit',
        '4: no debit or credit',
        '5: “-5.00” is not an amount',
      ],
    })
  })
})

describe('what the page says of one amount column', () => {
  const card = (...amounts: string[]) =>
    [
      'Date,Description,Amount',
      ...amounts.map((amount) => `13/05/2026,Fake Shop,${amount}`),
    ].join('\n')

  it('names the setting when no amount is negative, or most are not', () => {
    expect(read(card('12.50', '8.00')).says).toMatch(/^Every row is money in\./)
    expect(read(card('12.50', '8.00', '-20.50')).says).toBe(
      '2 of 3 rows are money in. If that is wrong, tick Money out is positive under Columns…',
    )
  })

  it('is nothing for an account with more money out, once ticked, or for a known bank with both', () => {
    expect(read(card('-12.50', '-8.00', '100.00')).says).toBeNull()
    expect(
      read(card('12.50'), { kind: 'signed', column: 2, negate: true }).says,
    ).toBeNull()
    expect(
      read(
        '13/05/2026,5.00,Fake A,5.00\n14/05/2026,5.00,Fake B,10.00\n15/05/2026,-1.00,Fake C,9.00',
      ).says,
    ).toBeNull()
  })
})

describe('separate columns of money out and in', () => {
  const split = (...rows: string[]) =>
    ['Date,Description,Credit,Debit', ...rows].join('\n')

  it('takes a column of money out written below zero as money out', () => {
    expect(
      read(
        split(
          '13/05/2026,Fake Cafe,,-24.00',
          '14/05/2026,Fake Pay,1000.00,0.00',
          '15/05/2026,Fake Rent,0.00,"-1,200.50"',
        ),
      ),
    ).toMatchObject({ cents: [-2400, 100000, -120050], errors: [] })
  })

  it('leaves a refund below zero unread in a column of money out', () => {
    expect(
      read(
        split(
          '13/05/2026,Fake Cafe,,24.00',
          '14/05/2026,Fake Refund,,-5.00',
          '15/05/2026,Fake Pay,1000.00,',
        ),
      ),
    ).toMatchObject({
      cents: [-2400, 100000],
      errors: ['3: “-5.00” is not an amount'],
    })
  })

  it('takes money in written below zero beside money out that is not, as Citi’s cards do', () => {
    expect(
      read(
        split(
          '13/05/2026,Fake Cafe,,24.00',
          '14/05/2026,Fake Payment,-100.00,',
        ),
      ).cents,
    ).toEqual([-2400, 10000])
    // Below zero in both columns, money in is against its column's sign.
    expect(
      read(
        split(
          '13/05/2026,Fake Cafe,,-24.00',
          '14/05/2026,Fake Reversal,-100.00,',
        ),
      ),
    ).toMatchObject({
      cents: [-2400],
      errors: ['3: “-100.00” is not an amount'],
    })
  })
})
