// The dates of a schedule (D064): each from the first date, never from the
// one before, on local calendar dates with no time of day.
import { afterEach, describe, expect, it } from 'vitest'
import {
  datesThrough,
  nextDate,
  occurrenceDate,
  type Recurrence,
  type ScheduleUnit,
} from '../../src/shared/schedules'

const rule = (
  unit: ScheduleUnit,
  every: number,
  firstDate: string,
  ends: Partial<Pick<Recurrence, 'endDate' | 'times'>> = {},
): Recurrence => ({
  unit,
  every,
  firstDate,
  endDate: null,
  times: null,
  ...ends,
})

/** The first `count` dates, the first date included. */
const first = (recurrence: Recurrence, count: number) =>
  Array.from({ length: count }, (_, index) => occurrenceDate(recurrence, index))

describe('the dates of a schedule', () => {
  it.each([
    ['month', 1, '2026-01-31', ['2026-02-28', '2026-03-31', '2026-04-30']],
    ['month', 1, '2028-01-31', ['2028-02-29', '2028-03-31']],
    ['month', 1, '2026-01-29', ['2026-02-28', '2026-03-29']],
    ['month', 1, '2026-11-15', ['2026-12-15', '2027-01-15']],
    ['month', 2, '2026-12-31', ['2027-02-28', '2027-04-30', '2027-06-30']],
    ['month', 3, '2026-11-30', ['2027-02-28', '2027-05-30']],
    [
      'year',
      1,
      '2024-02-29',
      ['2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29'],
    ],
    ['year', 4, '2096-02-29', ['2100-02-28', '2104-02-29']],
    ['week', 1, '2026-12-21', ['2026-12-28', '2027-01-04']],
    ['week', 2, '2026-12-31', ['2027-01-14', '2027-01-28']],
    ['day', 1, '2028-02-28', ['2028-02-29', '2028-03-01']],
    ['day', 1, '2026-12-31', ['2027-01-01', '2027-01-02']],
  ] as const)(
    'every %s × %i from %s falls next on %j',
    (unit, every, start, next) => {
      expect(first(rule(unit, every, start), next.length + 1)).toEqual([
        start,
        ...next,
      ])
    },
  )

  describe('in a time zone that moves its clocks', () => {
    const zone = process.env.TZ
    afterEach(() => {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    })

    // Sydney leaves daylight saving on 5 April 2026 and starts it on 4 October.
    it.each([
      ['2026-03-28', ['2026-04-07', '2026-04-17']],
      ['2026-09-28', ['2026-10-08', '2026-10-18']],
    ])('counts whole days from %s', (start, next) => {
      process.env.TZ = 'Australia/Sydney'
      expect(first(rule('day', 10, start), 3)).toEqual([start, ...next])
    })
  })

  it('ends on its end date, which it may fall on', () => {
    const monthly = rule('month', 1, '2026-01-15', { endDate: '2026-04-15' })
    expect(first(monthly, 5)).toEqual([
      '2026-01-15',
      '2026-02-15',
      '2026-03-15',
      '2026-04-15',
      null,
    ])
  })

  it('ends after its number of times', () => {
    expect(first(rule('week', 1, '2026-12-21', { times: 3 }), 4)).toEqual([
      '2026-12-21',
      '2026-12-28',
      '2027-01-04',
      null,
    ])
  })

  it('ends with the last year a date can have', () => {
    expect(first(rule('year', 1, '2998-06-01'), 3)).toEqual([
      '2998-06-01',
      '2999-06-01',
      null,
    ])
  })
})

describe('the dates due', () => {
  const monthly = rule('month', 1, '2026-01-31')

  it('runs from the first date to the day given', () => {
    expect(datesThrough(monthly, null, '2026-04-29')).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ])
  })

  it('starts after the last date handled', () => {
    expect(datesThrough(monthly, '2026-02-28', '2026-04-30')).toEqual([
      '2026-03-31',
      '2026-04-30',
    ])
    expect(datesThrough(monthly, '2026-03-01', '2026-03-31')).toEqual([
      '2026-03-31',
    ])
  })

  it('is none before the first date, or after its end', () => {
    expect(datesThrough(monthly, null, '2026-01-30')).toEqual([])
    expect(datesThrough(monthly, '2026-04-30', '2026-04-30')).toEqual([])
    // A clock set back finds nothing after the last date handled.
    expect(datesThrough(monthly, '2026-04-30', '2026-02-01')).toEqual([])
  })

  it('finds the dates after one far from the first, missing none', () => {
    expect(
      datesThrough(rule('day', 3, '1990-01-01'), '2026-12-20', '2026-12-27'),
    ).toEqual(['2026-12-21', '2026-12-24', '2026-12-27'])
    // 1 January 1990 was a Monday, as 21 December 2026 is.
    expect(
      datesThrough(rule('week', 1, '1990-01-01'), '2026-12-14', '2026-12-27'),
    ).toEqual(['2026-12-21'])
    expect(
      datesThrough(rule('month', 1, '1990-01-31'), '2026-11-29', '2026-12-31'),
    ).toEqual(['2026-11-30', '2026-12-31'])
  })

  it('names the next date after one handled', () => {
    expect(nextDate(monthly, null)).toBe('2026-01-31')
    expect(nextDate(monthly, '2026-01-31')).toBe('2026-02-28')
    expect(
      nextDate(rule('week', 1, '2026-12-21', { times: 2 }), '2026-12-28'),
    ).toBe(null)
  })
})
