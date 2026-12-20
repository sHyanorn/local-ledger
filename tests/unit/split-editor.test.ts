// The arithmetic of the dialog's split lines (D061).
import { describe, expect, it } from 'vitest'
import {
  drafts,
  leftToAssign,
  splitLines,
  splitStatus,
  type LineDraft,
} from '../../src/renderer/src/ledger/splitting'

const line = (amount: string, categoryId: number | null = null, note = '') =>
  ({ amount, categoryId, note }) satisfies LineDraft

describe('split lines in the dialog', () => {
  it('shows saved lines as amounts without a sign', () => {
    expect(
      drafts([
        { amountCents: -7000, categoryId: 3, note: '' },
        { amountCents: -3005, categoryId: null, note: 'Fake bin' },
      ]),
    ).toEqual([line('70.00', 3), line('30.05', null, 'Fake bin')])
  })

  it('counts what is left to assign, and what goes over', () => {
    expect(leftToAssign(10000, [line(''), line('')])).toBe(10000)
    expect(leftToAssign(10000, [line('70'), line('')])).toBe(3000)
    expect(leftToAssign(10000, [line('70'), line('30.00')])).toBe(0)
    expect(leftToAssign(10000, [line('70'), line('40')])).toBe(-1000)
    // A line that does not read yet counts as nothing.
    expect(leftToAssign(10000, [line('70'), line('abc'), line('-5')])).toBe(
      3000,
    )
  })

  it('says the lines match the amount only when each has one', () => {
    expect(splitStatus(10000, [line('70'), line('')], 'AUD')).toBe(
      '$30.00 left to assign.',
    )
    expect(splitStatus(10000, [line('70'), line('40')], 'AUD')).toBe(
      '$10.00 over the amount.',
    )
    expect(splitStatus(10000, [line('100'), line('')], 'AUD')).toBe(
      'Enter an amount for each line.',
    )
    expect(splitStatus(10000, [line('100'), line('abc')], 'AUD')).toBe(
      'Enter each line’s amount without a sign, such as 12.50.',
    )
    expect(splitStatus(10000, [line('70'), line('30')], 'AUD')).toBe(
      'The lines match the amount.',
    )
  })

  it('signs the lines in the transaction’s direction', () => {
    expect(
      splitLines([line('70', 3), line('30', null, 'Fake bin')], 10000, false),
    ).toEqual({
      lines: [
        { amountCents: -7000, categoryId: 3, note: '' },
        { amountCents: -3000, categoryId: null, note: 'Fake bin' },
      ],
    })
    expect(splitLines([line('0.01'), line('0.02')], 3, true)).toEqual({
      lines: [
        { amountCents: 1, categoryId: null, note: '' },
        { amountCents: 2, categoryId: null, note: '' },
      ],
    })
  })

  it('says what is wrong with lines that cannot be saved', () => {
    const problem = (lines: LineDraft[]) => {
      const result = splitLines(lines, 10000, false)
      return 'problem' in result ? result.problem : null
    }
    expect(problem([line('100'), line('')])).toBe(
      'Enter an amount for each line.',
    )
    expect(problem([line('100'), line('0.00')])).toBe(
      'Enter an amount for each line.',
    )
    expect(problem([line('100'), line('-5')])).toBe(
      'Enter each line’s amount without a sign, such as 12.50.',
    )
    expect(problem([line('100'), line('1.2.3')])).toBe(
      'Enter each line’s amount without a sign, such as 12.50.',
    )
    expect(problem([line('70'), line('30.01')])).toBe(
      'The lines must add up to the amount.',
    )
    expect(problem([line('70'), line('30')])).toBeNull()
  })
})
