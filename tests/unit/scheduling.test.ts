// What the Scheduled page and the schedule dialog say (D064).
import { describe, expect, it } from 'vitest'
import {
  dueText,
  fallsShort,
  nextText,
  postedText,
  repeatsText,
  waitingText,
} from '../../src/renderer/src/ledger/scheduling'
import type { Schedule } from '../../src/shared/schedules'

const RENT: Schedule = {
  id: 1,
  accountId: 1,
  description: 'Fake Rent',
  amountCents: -200_000,
  categoryId: null,
  notes: '',
  unit: 'month',
  every: 1,
  firstDate: '2026-01-31',
  endDate: null,
  times: null,
  currency: 'AUD',
  archived: false,
  lastDate: null,
}

it('asks before many are added, with their number and dates', () => {
  const rest =
    'Any that the account already has is not added again. If the dates look wrong, choose Cancel and check the clock of this computer. After Cancel, the app asks again when the vault next opens.'
  expect(
    waitingText({ count: 120, from: '2027-01-31', to: '2036-12-31' }),
  ).toEqual({
    title: 'Add 120 scheduled transactions?',
    message: `They are dated 31 Jan 2027 to 31 Dec 2036. ${rest}`,
  })
  expect(
    waitingText({ count: 1, from: '2036-12-31', to: '2036-12-31' }),
  ).toEqual({
    title: 'Add 1 scheduled transaction?',
    message: `It is dated 31 Dec 2036. ${rest}`,
  })
})

describe('the notice after posting', () => {
  it.each([
    [0, 0, null],
    [1, 0, 'Added 1 scheduled transaction.'],
    [3, 0, 'Added 3 scheduled transactions.'],
    [3, 1, 'Added 3 scheduled transactions. 1 was already in the ledger.'],
    [1, 2, 'Added 1 scheduled transaction. 2 were already in the ledger.'],
    [0, 1, '1 scheduled transaction was already in the ledger.'],
    [0, 2, '2 scheduled transactions were already in the ledger.'],
  ])('for %i added and %i taken is %j', (added, taken, text) => {
    expect(postedText({ added, taken })).toBe(text)
  })

  it('gives the difference of a balance checked before', () => {
    expect(
      postedText({
        added: 1,
        taken: 0,
        checks: [
          {
            accountId: 1,
            account: 'Fake Everyday',
            currency: 'AUD',
            date: '2026-07-22',
            bankCents: 0,
            ledgerCents: -5000,
          },
        ],
      }),
    ).toBe(
      'Added 1 scheduled transaction. The balance of Fake Everyday on 22 July 2026 is -$50.00, $50.00 less than the bank’s.',
    )
  })
})

describe('the schedule list', () => {
  it.each([
    ['day', 1, 'Every day'],
    ['day', 2, 'Every 2 days'],
    ['week', 1, 'Every week'],
    ['week', 2, 'Every 2 weeks'],
    ['month', 1, 'Every month'],
    ['month', 3, 'Every 3 months'],
    ['year', 1, 'Every year'],
    ['year', 99, 'Every 99 years'],
  ] as const)('says a %s schedule every %i repeats %j', (unit, every, text) => {
    expect(repeatsText({ unit, every })).toBe(text)
  })

  it('gives the next date, or says it has ended or its account is archived', () => {
    expect(nextText(RENT)).toBe('31 Jan 2026')
    expect(nextText({ ...RENT, lastDate: '2026-01-31' })).toBe('28 Feb 2026')
    expect(nextText({ ...RENT, times: 1, lastDate: '2026-01-31' })).toBe(
      'Ended',
    )
    expect(nextText({ ...RENT, archived: true })).toBe('Account archived')
  })
})

describe('the schedule dialog', () => {
  it('warns of shorter months from the 29th, and of 28 February from 29 February', () => {
    expect(fallsShort({ unit: 'month', firstDate: '2026-01-29' })).toBe(true)
    expect(fallsShort({ unit: 'month', firstDate: '2026-01-28' })).toBe(false)
    expect(fallsShort({ unit: 'year', firstDate: '2028-02-29' })).toBe(true)
    expect(fallsShort({ unit: 'year', firstDate: '2026-01-31' })).toBe(false)
    expect(fallsShort({ unit: 'week', firstDate: '2026-01-31' })).toBe(false)
  })

  it('counts the dates due after the last one handled', () => {
    expect(dueText(RENT, null, '2026-01-30')).toBe(null)
    expect(dueText(RENT, null, '2026-01-31')).toBe(
      '1 transaction falls on or before today. Saving adds it unless the account already has it.',
    )
    expect(dueText(RENT, '2026-01-31', '2026-03-31')).toBe(
      '2 transactions fall on or before today. Saving adds those the account does not already have.',
    )
  })
})
