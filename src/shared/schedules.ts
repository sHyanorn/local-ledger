// Scheduled transactions (D064), shared by the vault host and the page: no
// zod here, as the page imports it. A schedule repeats one account's
// transaction on calendar dates, local and with no time of day. Each date
// is reckoned from the first, never from the one before, so a schedule from
// the 31st falls on the last day of shorter months and on the 31st again
// after them, and one from 29 February on 28 February in other years.
import type { Currency } from './money'
import type { ScheduleFields } from './schemas'

export type { ScheduleFields } from './schemas'

export const SCHEDULE_UNITS = ['day', 'week', 'month', 'year'] as const
export type ScheduleUnit = (typeof SCHEDULE_UNITS)[number]
/** A schedule repeats every 1 to EVERY_MAX units. */
export const EVERY_MAX = 99
/** A schedule that ends after a number of times has at most TIMES_MAX. */
export const TIMES_MAX = 999

/** When a schedule's dates fall. */
export interface Recurrence {
  unit: ScheduleUnit
  /** Every this many units. */
  every: number
  firstDate: string
  /** The last date it may fall on, or null. */
  endDate: string | null
  /** How many dates it has, or null. */
  times: number | null
}

export interface Schedule extends ScheduleFields {
  id: number
  /** The account's currency. */
  currency: Currency
  /** Whether its account is archived, so it adds nothing. */
  archived: boolean
  /** The last date it has handled, or null before its first. */
  lastDate: string | null
}

/** What handling the dates due did: transactions added, and ones already in the ledger taken. */
export interface Posted {
  added: number
  taken: number
}

/** The dates left for the user to confirm: how many, the first and the last (D083). */
export interface Waiting {
  count: number
  from: string
  to: string
}

/** Dates run to the end of 2999, as everywhere in the ledger. */
const LAST_DATE = '2999-12-31'
const DAY = 86_400_000

const parts = (date: string) =>
  date.split('-').map(Number) as [number, number, number]
const pad = (value: number, width = 2) => String(value).padStart(width, '0')
const write = (year: number, month: number, day: number) =>
  `${pad(year, 4)}-${pad(month)}-${pad(day)}`

/** Days since 1970-01-01, counted in UTC so no clock change moves them. */
const dayNumber = (date: string) => {
  const [year, month, day] = parts(date)
  return Date.UTC(year, month - 1, day) / DAY
}
const fromDayNumber = (days: number) => {
  const date = new Date(days * DAY)
  return write(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
}

/** The date `days` days from this one. */
export const shiftDays = (date: string, days: number) =>
  fromDayNumber(dayNumber(date) + days)

/** A month's number counted from year 0, January being 0. */
const monthNumber = (date: string) => {
  const [year, month] = parts(date)
  return year * 12 + month - 1
}

const monthsPer = (unit: ScheduleUnit) =>
  unit === 'year' ? 12 : unit === 'month' ? 1 : 0
const daysPer = (unit: ScheduleUnit) =>
  unit === 'week' ? 7 : unit === 'day' ? 1 : 0

/** The date of occurrence `index`, the first being 0, or null past the end. */
export function occurrenceDate(rule: Recurrence, index: number): string | null {
  if (rule.times !== null && index >= rule.times) return null
  let date: string
  const months = monthsPer(rule.unit)
  if (months > 0) {
    const [, , day] = parts(rule.firstDate)
    const total = monthNumber(rule.firstDate) + months * rule.every * index
    const year = Math.floor(total / 12)
    const month = (total % 12) + 1
    const length = new Date(Date.UTC(year, month, 0)).getUTCDate()
    date = write(year, month, Math.min(day, length))
  } else {
    date = shiftDays(rule.firstDate, daysPer(rule.unit) * rule.every * index)
  }
  if (date > LAST_DATE) return null
  if (rule.endDate !== null && date > rule.endDate) return null
  return date
}

/** The index of the first occurrence after `after`, or 0 with none. */
function indexAfter(rule: Recurrence, after: string | null): number {
  if (after === null || after < rule.firstDate) return 0
  // An index at or before the one wanted; the loop steps on from it.
  const months = monthsPer(rule.unit)
  const step =
    months > 0 ? months * rule.every : daysPer(rule.unit) * rule.every
  const distance =
    months > 0
      ? monthNumber(after) - monthNumber(rule.firstDate)
      : dayNumber(after) - dayNumber(rule.firstDate)
  let index = Math.floor(distance / step)
  for (;;) {
    const date = occurrenceDate(rule, index)
    if (date === null || date > after) return index
    index++
  }
}

/** The dates after `after`, or from the first, to `through`, in order. */
export function datesThrough(
  rule: Recurrence,
  after: string | null,
  through: string,
): string[] {
  const dates: string[] = []
  for (let index = indexAfter(rule, after); ; index++) {
    const date = occurrenceDate(rule, index)
    if (date === null || date > through) return dates
    dates.push(date)
  }
}

/** The first date after `after`, or the first date, or null once it has ended. */
export const nextDate = (rule: Recurrence, after: string | null) =>
  occurrenceDate(rule, indexAfter(rule, after))
