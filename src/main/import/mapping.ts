// Which columns hold what, and the rows read through it. Every value is
// checked here, so a row either becomes a transaction or names its problem.
import type {
  AmountColumns,
  ImportPreview,
  Mapping,
  RowError,
} from '../../shared/imports'
import { DESCRIPTION_MAX } from '../../shared/ledger'
import type { Currency } from '../../shared/money'
import { cleanText } from '../clean-text'
import { below, usualWidth, width, type Row } from './csv'
import {
  directionOf,
  markedCurrency,
  parseBankAmount,
  parseDate,
} from './values'

export interface ParsedRow {
  line: number
  date: string
  cents: number
  description: string
  /** The amount in the file, where a fee was taken off it (D076). */
  beforeFee?: number
}

/** A cell that cannot be read, and why. */
type Unread = Pick<RowError, 'problem' | 'value'>

/** What a bank says of a row that moved no money, or none yet; reversed may be either. */
const NOT_POSTED =
  /^(reversed|reverted|pending|processing|on hold|authori[sz]ed|declined|refused|rejected|failed|expired|cancell?ed|void(ed)?)$/

/** The lines that a column named as their state gives as one of these, with the word (D078). */
export function statesOf(
  rows: readonly Row[],
  header: boolean,
): Map<number, string> {
  const column = header
    ? (rows[0]?.cells.findIndex((name) =>
        /(^|\s)(state|status)$/i.test(name.trim()),
      ) ?? -1)
    : -1
  return new Map(
    rows
      .map(
        ({ line, cells }) =>
          [line, (cells[column] ?? '').trim().toLowerCase()] as const,
      )
      .filter(([, state]) => NOT_POSTED.test(state)),
  )
}

/** The separate columns whose amounts are written below zero (D074). */
interface Negative {
  out: boolean
  in: boolean
}

/**
 * Money out is written below zero in some banks, which then holds for every
 * amount in its column other than zero. Citi's cards write only money in so.
 */
function negativeColumns(
  rows: readonly Row[],
  { amount, decimalComma }: Mapping,
): Negative {
  if (amount.kind === 'signed') return { out: false, in: false }
  const allBelowZero = (column: number) => {
    const amounts = rows
      .map(({ cells }) => parseBankAmount(cells[column] ?? '', decimalComma))
      .filter((cents) => cents !== null && cents !== 0)
    return amounts.length > 0 && amounts.every((cents) => cents! < 0)
  }
  const out = allBelowZero(amount.debit)
  return { out, in: !out && allBelowZero(amount.credit) }
}

/**
 * The cents of a row, from one signed column, from one whose sign another
 * column's word gives (D073), or from separate columns of money out and in.
 */
function amountOf(
  cells: readonly string[],
  { amount, decimalComma }: Mapping,
  negative: Negative,
): { cents: number } | Unread {
  let out = ''
  let into = ''
  if (amount.kind === 'split') {
    out = (cells[amount.debit] ?? '').trim()
    into = (cells[amount.credit] ?? '').trim()
  } else {
    const value = (cells[amount.column] ?? '').trim()
    if (amount.direction === undefined) {
      const cents = parseBankAmount(value, decimalComma)
      if (cents === null) return { problem: 'amount', value }
      return { cents: amount.negate && cents !== 0 ? -cents : cents }
    }
    const word = cells[amount.direction] ?? ''
    const direction = directionOf(word)
    if (direction === null) return { problem: 'direction', value: word }
    if (direction === 'out') out = value
    else into = value
  }
  const read = (text: string, below: boolean) => {
    const cents = text === '' ? 0 : parseBankAmount(text, decimalComma)
    return below && cents ? -cents : cents
  }
  const debit = read(out, negative.out)
  const credit = read(into, negative.in)
  if (debit === null || debit < 0) return { problem: 'amount', value: out }
  if (credit === null || credit < 0) return { problem: 'amount', value: into }
  // Exactly one side holds the amount; a zero on the other side is allowed.
  if (out === '' && into === '') return { problem: 'amount', value: '' }
  if (debit !== 0 && credit !== 0)
    return { problem: 'amount', value: `${out} / ${into}` }
  return { cents: credit - debit }
}

/**
 * How many cells a row of the file has: as many as its header, which names
 * every column the export writes, or else as most rows have. A row with a
 * value past them was split where a cell held the delimiter, most often an
 * amount's unquoted thousands separator in a comma-separated file (D024),
 * and every cell after the split has moved: read by position, -1,200.00
 * would be -1.00.
 */
function columnsOf(rows: readonly Row[], header: boolean): number {
  if (header) return rows[0]?.cells.length ?? 0
  return usualWidth(rows.map((row) => row.cells.length)).width
}

const amountColumns = (amount: AmountColumns) =>
  amount.kind === 'signed' ? [amount.column] : [amount.debit, amount.credit]

/** Names the amount in the account's currency, beside that of a purchase in another. */
export const ACCOUNT_SIDE =
  /^(?=.*amount).*\b(bill(ed|ing)|settle(d|ment)|converted|account)\b/i

/**
 * Whether the name gives the amounts of a column in this currency, as "AUD
 * Equivalent" and "Amount (AUD)" do (D082).
 */
export const inCurrency = (name: string, currency: Currency): boolean =>
  (new RegExp(`\\(${currency}\\)`, 'i').test(name) ||
    new RegExp(
      `^(?=.*\\b${currency}\\b).*\\b(equiv(alent)?|amount|value|converted)\\b`,
      'i',
    ).test(name)) &&
  !/balance|\b(fees?|tax|gst|vat)\b|foreign|original|local/i.test(name)

const CODES = new Set(Intl.supportedValuesOf('currency'))

/**
 * Finds the cell that says a row's amount is in another currency than the
 * account's; null for none (D078). It is the amount itself, by its sign, or
 * a code in a column named Currency. That column can be of a purchase
 * abroad, so its code counts for nothing where the amount's own name says it
 * is in the account's currency, where the row holds the amount abroad too, or
 * where a balance follows (`proved`) through rows of both codes.
 */
export function foreignCell(
  table: readonly Row[],
  names: readonly string[],
  { amount, decimalComma }: Mapping,
  proved: boolean,
): (cells: readonly string[], currency: Currency) => string | null {
  const amounts = amountColumns(amount)
  const named = amounts.map((column) => names[column] ?? '')
  const called = (pattern: RegExp) =>
    names.flatMap((name, index) => (pattern.test(name) ? [index] : []))
  const plain = called(/^currency$/i)
  const [column = -1] = [
    ...plain,
    ...called(/^(ccy|currency code|transaction currency)$/i),
  ]
  // Beside another, such as Monzo's Local currency, it is the amount's own.
  const own = plain.length > 0 && called(/\bcurrency\b/i).length > 1
  // Any other amount may be the one in the account's currency.
  const others = called(/foreign|original|local|transaction amount/i).filter(
    (index) =>
      !amounts.includes(index) &&
      !/balance|\b(fees?|tax|gst|vat|net|gross)\b/i.test(names[index] ?? ''),
  )
  const codeIn = (cells: readonly string[]) =>
    cells[column]?.toUpperCase().replace('RMB', 'CNY') ?? ''
  const codes = new Set(table.map(({ cells }) => codeIn(cells)))
  const sizeIn = (cells: readonly string[], index: number) =>
    Math.abs(parseBankAmount(cells[index] ?? '', decimalComma) ?? 0)
  return (cells, currency) => {
    const marked = amounts
      .map((index) => cells[index] ?? '')
      .find((text) => (markedCurrency(text) ?? currency) !== currency)
    if (marked !== undefined) return marked
    const code = codeIn(cells)
    const abroad =
      // As in Up's "Total (AUD)".
      named.some(
        (name) =>
          ACCOUNT_SIDE.test(name) || name.split(/\W+/).includes(currency),
      ) ||
      (proved && codes.has(currency)) ||
      (!own &&
        others.some((other) => {
          const size = sizeIn(cells, other)
          return (
            size > 0 && amounts.every((index) => sizeIn(cells, index) !== size)
          )
        }))
    return CODES.has(code) && code !== currency && !abroad ? code : null
  }
}

/**
 * The column read as the amount and the others named as one, or as in the
 * account's currency, that hold another in some row; null when there are none.
 */
export function amountChoice(
  names: readonly string[],
  rows: readonly Row[],
  { amount, decimalComma }: Mapping,
  currency: Currency | null,
): ImportPreview['amounts'] {
  if (amount.kind === 'split') return null
  const read = names[amount.column] ?? ''
  const unsaid = currency !== null && !inCurrency(read, currency)
  const amountIn = ({ cells }: Row, column: number) =>
    parseBankAmount(cells[column] ?? '', decimalComma)
  const others = names.filter(
    (name, index) =>
      index !== amount.column &&
      (/amount|\bnet\b/i.test(name) ||
        (unsaid && inCurrency(name, currency))) &&
      !/balance|\bfees?\b/i.test(name) &&
      rows.some((row) => {
        const other = amountIn(row, index)
        return (
          other !== null &&
          other !== 0 &&
          other !== amountIn(row, amount.column)
        )
      }),
  )
  return others.length > 0 ? { read, others } : null
}

/** The amount's cells and the cells the split added, as a comma-separated file wrote them. */
function splitAmount(
  cells: readonly string[],
  amount: AmountColumns,
  extra: number,
): string {
  const columns = amountColumns(amount)
  return cells
    .slice(Math.min(...columns), Math.max(...columns) + extra + 1)
    .join(',')
}

/**
 * An amount a comma-separated file split at its thousands separators,
 * rejoined: "-1" and "200.00" are "-1,200.00". The row need be no wider than
 * the others, since an empty last cell, or one a shortened row lacks, takes
 * up the shift. Unless amounts have a decimal comma, a zero beside an amount,
 * as on the unused side of debit and credit columns, is not one; and an
 * amount before a cell of two digits, "-12" and "50", is named as perhaps
 * split at a decimal comma, which would otherwise import as -12.00.
 */
function rejoinedAmount(
  cells: readonly string[],
  amount: AmountColumns,
  decimalComma = false,
): Unread | null {
  for (const column of amountColumns(amount)) {
    let text = cells[column] ?? ''
    const after = cells[column + 1] ?? ''
    if (
      !decimalComma &&
      text.trim() !== '' &&
      /^\d{2}(?!\d)/.test(after.trim()) &&
      parseBankAmount(`${text},${after}`, true) !== null
    )
      return { value: `${text},${after}`, problem: 'decimal-comma' }
    if (!decimalComma && parseBankAmount(text) === 0) continue
    let next = column + 1
    while (
      next < cells.length &&
      parseBankAmount(`${text},${cells[next]}`, decimalComma) !== null
    ) {
      text = `${text},${cells[next++]}`
    }
    if (next > column + 1) return { value: text, problem: 'amount' }
  }
  return null
}

/**
 * The rows read through the mapping, and the rows that could not be; the
 * delimiter is the file's.
 */
export function applyMapping(
  file: readonly Row[],
  mapping: Mapping,
  delimiter: string,
): { rows: ParsedRow[]; errors: RowError[] } {
  const parsed: ParsedRow[] = []
  const errors: RowError[] = []
  const rows = below(file, mapping.skip)
  const columns = columnsOf(rows, mapping.header)
  const data = mapping.header ? rows.slice(1) : rows
  const negative = negativeColumns(data, mapping)
  for (const { line, cells } of data) {
    const dateText = cells[mapping.date] ?? ''
    const date = parseDate(dateText, mapping.dateOrder)
    if (date === null) {
      errors.push({ line, problem: 'date', value: dateText })
      continue
    }
    const extra = width(cells) - columns
    const split: Unread | null =
      extra > 0
        ? {
            problem: 'amount',
            value: splitAmount(cells, mapping.amount, extra),
          }
        : delimiter === ','
          ? rejoinedAmount(cells, mapping.amount, mapping.decimalComma)
          : null
    const amount = split ?? amountOf(cells, mapping, negative)
    if ('value' in amount) {
      errors.push({ line, ...amount })
      continue
    }
    const description = cleanText(
      mapping.description
        .map((column) => cells[column] ?? '')
        .find((cell) => cleanText(cell) !== '') ?? '',
    )
    if (description === '') {
      errors.push({ line, problem: 'description', value: '' })
      continue
    }
    if (description.length > DESCRIPTION_MAX) {
      errors.push({
        line,
        problem: 'description-too-long',
        value: `${description.slice(0, 40)}…`,
      })
      continue
    }
    parsed.push({ line, date, cents: amount.cents, description })
  }
  return { rows: parsed, errors }
}
