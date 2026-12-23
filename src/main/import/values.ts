// Dates and amounts as banks write them, read into the ledger's forms:
// YYYY-MM-DD and integer cents.
import { isIsoDate } from '../../shared/dates'
import {
  DATE_ORDERS,
  type DateOrder,
  type DateQuestion,
} from '../../shared/imports'
import { parseAmount, type Currency } from '../../shared/money'

const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]

/** Month numbers by full name, three-letter abbreviation, and "sept". */
const MONTHS = new Map<string, number>([
  ...MONTH_NAMES.map((name, index) => [name, index + 1] as const),
  ...MONTH_NAMES.map((name, index) => [name.slice(0, 3), index + 1] as const),
  ['sept', 9],
])

// A time beside the date, as some exports add: "29/05/2026 14:03" or
// "2:03 PM", "2026-05-29T14:03:11+10:00", or before it, "14:03 29-05-26".
const TIME =
  /(?:\s+|T)\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m|Z|[+-]\d{2}:?\d{2})?$|^\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?\s+/i

/**
 * A two-digit year is this century's unless that is past next year, as in
 * a statement from 1999 read in 2026.
 */
function fullYear(year: string): string {
  if (year.length === 4) return year
  const recent = 2000 + Number(year)
  return String(recent > new Date().getFullYear() + 1 ? recent - 100 : recent)
}

function iso(year: string, month: number | string, day: string): string | null {
  if (!/^\d{1,2}$/.test(day) || !/^(\d{2}|\d{4})$/.test(year)) return null
  if (typeof month === 'string' && !/^\d{1,2}$/.test(month)) return null
  const text = `${fullYear(year)}-${String(Number(month)).padStart(2, '0')}-${day.padStart(2, '0')}`
  return isIsoDate(text) ? text : null
}

/** The date as YYYY-MM-DD, or null if the text is not a date in this order. */
export function parseDate(text: string, order: DateOrder): string | null {
  const trimmed = text.trim().replace(TIME, '')
  if (/^\d{8}$/.test(trimmed)) {
    const parts =
      order === 'ymd'
        ? [trimmed.slice(0, 4), trimmed.slice(4, 6), trimmed.slice(6)]
        : [trimmed.slice(0, 2), trimmed.slice(2, 4), trimmed.slice(4)]
    return parseParts(parts, order)
  }
  const parts = trimmed.split(/[/.\- ]+|,\s*/)
  return parts.length === 3 ? parseParts(parts, order) : null
}

function parseParts(parts: string[], order: DateOrder): string | null {
  const [a = '', b = '', c = ''] = parts
  const named = parts.findIndex((part) => /^[a-z]+$/i.test(part))
  if (named !== -1) {
    // A month name settles the order: "29 May 26", "May 29 2026", "2026 May 29".
    const month = MONTHS.get((parts[named] ?? '').toLowerCase())
    if (month === undefined) return null
    if (named === 1) return a.length === 4 ? iso(a, month, c) : iso(c, month, a)
    if (named === 0) return iso(c, month, b)
    return null
  }
  if (!parts.every((part) => /^\d+$/.test(part))) return null
  switch (order) {
    case 'dmy':
      return iso(c, b, a)
    case 'mdy':
      return iso(c, a, b)
    case 'ymd':
      return a.length === 4 ? iso(a, b, c) : null
  }
}

/**
 * The orders in which every value is a date, day first first. Several mean
 * the file cannot tell, as when no day is past the 12th.
 */
export function dateOrders(values: readonly string[]): DateOrder[] {
  const filled = values.filter((value) => value.trim() !== '')
  if (filled.length === 0) return []
  return DATE_ORDERS.filter((order) =>
    filled.every((value) => parseDate(value, order) !== null),
  )
}

/**
 * The orders that read the most of the dates, day first first; none when no
 * order reads any.
 */
export function fittingOrders(dates: readonly string[]): DateOrder[] {
  const counts = DATE_ORDERS.map(
    (order) => dates.filter((date) => parseDate(date, order) !== null).length,
  )
  const most = Math.max(...counts)
  return most === 0 ? [] : DATE_ORDERS.filter((_, at) => counts[at] === most)
}

/** The first date that the orders fitting the dates read as different days. */
export function dateQuestion(dates: readonly string[]): DateQuestion | null {
  const fitting = fittingOrders(dates)
  if (fitting.length < 2) return null
  for (const text of dates) {
    const readings = fitting.flatMap((order) => {
      const date = parseDate(text, order)
      return date === null ? [] : [{ order, date }]
    })
    if (readings.some(({ date }) => date !== readings[0]?.date))
      return { text: text.trim(), readings }
  }
  return null
}

const OUT_WORDS = /^(debits?|dr|withdrawals?|(money|paid) out|out)$/
const IN_WORDS = /^(credits?|cr|deposits?|(money|paid) in|in)$/

/** Whether the cell is a word for money out or for money in; null for any other. */
export function directionOf(text = ''): 'out' | 'in' | null {
  const word = text.trim().toLowerCase()
  if (OUT_WORDS.test(word)) return 'out'
  return IN_WORDS.test(word) ? 'in' : null
}

const MARKS: Record<string, Currency> = {
  A$: 'AUD',
  AUD: 'AUD',
  '€': 'EUR',
  '£': 'GBP',
}

/** The currency an amount is written in; null for none, or a bare $, which several use. */
export const markedCurrency = (text: string): Currency | null =>
  MARKS[/A\$|AUD|€|£/i.exec(text)?.[0].toUpperCase() ?? ''] ?? null

/**
 * Cents from an amount as a bank writes it: "-15.26", "+2,000.00", "$5",
 * "(12.50)", "12.50 CR", with a Unicode minus; with a decimal comma,
 * "-1.250,00", "€12,50" or "12,50 €". Null for anything else.
 */
export function parseBankAmount(
  text: string,
  decimalComma = false,
): number | null {
  let value = text.trim().replace(/−/g, '-')
  let negate = false
  const parenthesized = /^\((.*)\)$/.exec(value)
  if (parenthesized) {
    value = parenthesized[1]?.trim() ?? ''
    negate = true
  }
  const marked = /^(.*?)\s*(CR|DR)$/i.exec(value)
  if (marked) {
    value = marked[1] ?? ''
    if (marked[2]?.toUpperCase() === 'DR') negate = !negate
  }
  // A sign may come before or after the currency: "-$5", "$-5", "AUD 5".
  value = value.replace(/^([+-]?)\s*(?:A?\$|AUD|€|£)\s*/i, '$1')
  value = value.replace(/\s*[€£]$/, '')
  // Parentheses, CR and DR already give the sign; another would contradict.
  if ((parenthesized || marked) && /^[+-]/.test(value)) return null
  const cents = parseAmount(
    decimalComma
      ? value.replace(/[.,]/g, (mark) => (mark === '.' ? ',' : '.'))
      : value,
  )
  if (cents === null) return null
  return negate && cents !== 0 ? -cents : cents
}
