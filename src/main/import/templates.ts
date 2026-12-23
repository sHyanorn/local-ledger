// The layouts of the four banks' CSV exports, and a guess at any other file.
// The banks do not publish their layouts; these follow open-source parsers
// written against real exports (D024). A bank's own category column is never
// read: the ledger's categories are the user's.
import type { DateOrder, Mapping, TemplateId } from '../../shared/imports'
import type { Currency } from '../../shared/money'
import { balanceSign, readRows } from './balance'
import { below, type Row } from './csv'
import { ACCOUNT_SIDE, inCurrency, statesOf } from './mapping'
import {
  dateOrders,
  directionOf,
  fittingOrders,
  parseBankAmount,
  parseDate,
} from './values'

export interface Layout {
  /** The bank whose layout this is, or null for a guess. */
  template: TemplateId | null
  mapping: Mapping
  /** The column naming the bank account, when one file holds several. */
  accountColumn: number | null
  /** The column of the balance after each row, in the banks that write one. */
  balanceColumn: number | null
  /** The date orders the dates fit; more than one means the user chooses. */
  dateOrders: DateOrder[]
}

const SAMPLE = 50

/** Names a number of something, such as an account, a card or a receipt. */
const NUMBER = /\b(number|no|id|card|ref|reference)\b|#/i

/**
 * Most rows pass: all but a tenth, or all but one in a short file, so a
 * stray summary line or a mistyped date does not hide the layout.
 */
function mostly<T>(rows: readonly T[], test: (row: T) => boolean): boolean {
  const passing = rows.filter(test).length
  return passing > 0 && rows.length - passing <= Math.max(1, rows.length / 10)
}

const isAmount = (cell: string | undefined) =>
  cell !== undefined && cell.trim() !== '' && parseBankAmount(cell) !== null

const startsWith = (cells: readonly string[], names: readonly string[]) =>
  names.every((name, index) => cells[index]?.trim().toLowerCase() === name)

export const NAB_HEADER = [
  'date',
  'amount',
  'account number',
  '',
  'transaction type',
  'transaction details',
  'balance',
  'category',
  'merchant name',
]
export const WESTPAC_HEADER = [
  'bank account',
  'date',
  'narrative',
  'debit amount',
  'credit amount',
  'balance',
  'categories',
  'serial',
]

/**
 * Strips empty trailing cells, which some exports add; unlike the width
 * that reading uses, a cell of spaces in quotes counts as empty here too.
 */
const width = (cells: readonly string[]) => {
  let end = cells.length
  while (end > 0 && cells[end - 1]?.trim() === '') end--
  return end
}

/** The cells of the date column that hold something. */
export const datesOf = (
  rows: readonly Row[],
  { header, date, skip }: Pick<Mapping, 'header' | 'date' | 'skip'>,
): string[] =>
  below(rows, skip)
    .slice(header ? 1 : 0)
    .map((row) => row.cells[date] ?? '')
    .filter((cell) => cell.trim() !== '')

/**
 * The layout, with the date order that reads the most of the file's dates.
 * When several read them all, as when no day is past the 12th, they are all
 * listed for the user to choose from.
 */
function layout(
  template: TemplateId | null,
  mapping: Omit<Mapping, 'dateOrder'>,
  rows: readonly Row[],
  {
    accountColumn = null,
    balanceColumn = null,
  }: Partial<Pick<Layout, 'accountColumn' | 'balanceColumn'>> = {},
): Layout {
  const dates = datesOf(rows, mapping)
  const fitting = fittingOrders(dates)
  // Orders that read every date alike, as a month name makes them, are one.
  const differ = (order: DateOrder) =>
    dates.some(
      (date) => parseDate(date, order) !== parseDate(date, fitting[0] ?? order),
    )
  const best = fitting.filter((order, index) => index === 0 || differ(order))
  return {
    template,
    mapping: { ...mapping, dateOrder: best[0] ?? 'dmy' },
    accountColumn,
    balanceColumn,
    dateOrders: best,
  }
}

function bankLayout(
  rows: readonly Row[],
  currency: Currency | null,
): Layout | null {
  const first = rows[0]?.cells ?? []
  const data = (header: boolean) => rows.slice(header ? 1 : 0, SAMPLE + 1)

  if (startsWith(first, NAB_HEADER)) {
    // Transaction Details, else Merchant Name, else Transaction Type.
    return layout(
      'nab',
      {
        header: true,
        date: 0,
        description: [5, 8, 4],
        amount: { kind: 'signed', column: 1, negate: false },
      },
      rows,
      { balanceColumn: 6 },
    )
  }
  if (startsWith(first, WESTPAC_HEADER)) {
    return layout(
      'westpac',
      {
        header: true,
        date: 1,
        description: [2],
        amount: { kind: 'split', debit: 3, credit: 4 },
      },
      rows,
      { accountColumn: 0, balanceColumn: 5 },
    )
  }

  // These banks write no header, but a file someone has opened and saved
  // may have gained one: a first row with neither a date nor an amount.
  const header =
    dateOrders([first[0] ?? '']).length === 0 && !isAmount(first[1])
  const sample = data(header)
  const dated = mostly(
    sample,
    (row) =>
      dateOrders([row.cells[0] ?? '']).includes('dmy') &&
      isAmount(row.cells[1]),
  )
  // Another bank's, whose amount may stand in another column.
  const other =
    header &&
    (!/amount/i.test(first[1] ?? '') ||
      first.filter((name) => /amount/i.test(name)).length > 1 ||
      first.some(
        (name, index) =>
          index !== 1 && currency !== null && inCurrency(name, currency),
      ))
  if (!dated || other) return null
  const mapping = {
    header,
    date: 0,
    description: [2],
    amount: { kind: 'signed', column: 1, negate: false },
  } satisfies Omit<Mapping, 'dateOrder'>
  // CommBank adds a running balance; ANZ has none, and may add five more columns.
  if (
    mostly(sample, (row) => width(row.cells) === 4 && isAmount(row.cells[3]))
  ) {
    return layout('commbank', mapping, rows, { balanceColumn: 3 })
  }
  if (
    mostly(
      sample,
      (row) =>
        (row.cells.length === 3 || row.cells.length === 8) &&
        !isAmount(row.cells[3]),
    )
  ) {
    return layout('anz', mapping, rows)
  }
  return null
}

const OUT = /debit|withdrawal|money out|paid out|spent/i
const IN = /credit|deposit|money in|paid in|received/i

/**
 * The first column that says debit or credit in every row with an amount,
 * unless an amount is negative: then the signs say it already (D073).
 */
function directionColumn(
  rows: readonly Row[],
  { column }: { column: number },
): number | undefined {
  const amounts = rows.flatMap(({ cells }) => {
    const cents = parseBankAmount(cells[column] ?? '')
    return cents === null ? [] : [{ cells, cents }]
  })
  if (amounts.some(({ cents }) => cents < 0)) return undefined
  const columns = [...(amounts[0]?.cells.keys() ?? [])]
  return columns.find((index) =>
    amounts.every(({ cells }) => directionOf(cells[index]) !== null),
  )
}

/**
 * The column whose values are the balance after each row, by the amounts
 * between them (D076). A file of one row posted has nothing between, so
 * there the name says it.
 */
function balanceColumn(
  table: readonly Row[],
  rows: readonly Row[],
  mapping: Mapping,
  columns: readonly number[],
  names: readonly string[],
): number | null {
  const data = mapping.header ? rows.slice(1) : rows
  if (data.length === 1)
    return columns.find((index) => /balance/.test(names[index] ?? '')) ?? null
  return (
    columns.find(
      (balance) => readRows(table, mapping, '', balance).sign !== null,
    ) ?? null
  )
}

/** The columns of a layout no template knows, as far as they can be told. */
function guessLayout(
  table: readonly Row[],
  currency: Currency | null,
): Layout | null {
  const isDate = (cell: string | undefined) =>
    cell !== undefined && dateOrders([cell]).length > 0
  const firstCells = table[0]?.cells ?? []
  const header = !firstCells.some(isDate) && !firstCells.some(isAmount)
  const names = header ? firstCells.map((cell) => cell.toLowerCase()) : []
  // Rows not posted say little, unless there are no others.
  const states = statesOf(table, header)
  const kept = table.filter(({ line }) => !states.has(line))
  const rows = kept.length > 1 ? kept : table
  const sample = rows.slice(header ? 1 : 0, SAMPLE + 1)
  if (sample.length === 0) return null
  const columns = Math.max(...sample.map((row) => row.cells.length))
  const fits = (index: number, test: (cell: string | undefined) => boolean) =>
    mostly(sample, (row) => test(row.cells[index]))
  const indexes = [...Array(columns).keys()]

  const date = indexes.find((index) => fits(index, isDate))
  if (date === undefined) return null

  const named = (pattern: RegExp) =>
    indexes.find(
      (index) =>
        index !== date &&
        pattern.test(names[index] ?? '') &&
        !NUMBER.test(names[index] ?? ''),
    )
  const debit = named(OUT)
  const credit = named(IN)
  let amount: Mapping['amount'] | undefined
  if (debit !== undefined && credit !== undefined && debit !== credit) {
    amount = { kind: 'split', debit, credit }
  } else {
    const amounts = indexes.filter(
      (index) =>
        index !== date &&
        !/balance/i.test(names[index] ?? '') &&
        fits(index, isAmount),
    )
    // An account number can read as an amount too, so the names go first. A
    // total takes in what stands beside it, unless it runs from row to row.
    const follows = (balance: number, index: number) =>
      index !== balance &&
      balanceSign(
        sample.map(({ cells }) => ({
          cents: parseBankAmount(cells[index] ?? '') ?? 0,
          balance: parseBankAmount(cells[balance] ?? ''),
        })),
      ) !== null
    const running = (total: number) =>
      amounts.some((index) => follows(total, index))
    const call = (from: readonly number[], pattern: RegExp) =>
      from.filter((index) => pattern.test(names[index] ?? ''))
    const own = amounts.filter((index) => !/\bfees?\b/.test(names[index] ?? ''))
    // Tax is a part of the amount, and a foreign one is in another currency.
    const other = call(own, /\b(tax|gst|vat)\b|foreign|original|local/)
    const main = own.filter((index) => !other.includes(index))
    const numbers = [...call(main, NUMBER), ...call(main, /account/)]
    // Beside a column in the account's currency by its name, one that says
    // none can hold the amounts abroad. It is read in its place when it has
    // each of them, with the sign, and no balance follows the other (D082).
    const inAccountCurrency = (column: number) => {
      const name = names[column] ?? ''
      if (
        currency === null ||
        ACCOUNT_SIDE.test(name) ||
        inCurrency(name, currency) ||
        indexes.some((balance) => follows(balance, column))
      )
        return undefined
      const sign = (cells: readonly string[], index: number) =>
        Math.sign(parseBankAmount(cells[index] ?? '') ?? 0)
      return main.find(
        (index) =>
          inCurrency(names[index] ?? '', currency) &&
          rows
            .slice(1)
            .every(
              ({ cells }) =>
                sign(cells, column) === 0 ||
                sign(cells, column) === sign(cells, index),
            ),
      )
    }
    const [column] = [
      ...call(main, ACCOUNT_SIDE),
      ...call(main, /^amount$/),
      ...call(main, /\bnet\b/),
      ...call(main, /amount/),
      ...call(main, /^total/).filter((index) => !running(index)),
      ...main.filter((index) => !numbers.includes(index)),
      ...call(other, /amount/),
      ...own,
    ]
    if (column !== undefined)
      amount = {
        kind: 'signed',
        column: inAccountCurrency(column) ?? column,
        negate: false,
      }
  }
  if (amount === undefined) return null

  if (amount.kind === 'signed') {
    const direction = directionColumn(header ? rows.slice(1) : rows, amount)
    if (direction !== undefined) amount = { ...amount, direction }
  }

  const used = new Set(
    amount.kind === 'split'
      ? [date, amount.debit, amount.credit]
      : [date, amount.column, amount.direction],
  )
  const textLength = (index: number) =>
    sample.reduce((sum, row) => {
      const cell = row.cells[index] ?? ''
      return isAmount(cell) || isDate(cell) ? sum : sum + cell.trim().length
    }, 0)
  // The columns named for it, else the one with the most text; a reference
  // stands in where these are empty.
  const texts = indexes.filter(
    (index) => !used.has(index) && textLength(index) > 0,
  )
  const called = (pattern: RegExp) =>
    texts.filter((index) => pattern.test(names[index] ?? ''))
  const described = [
    ...called(/descri|narrat|payee|^name$/),
    ...called(/memo|details|^merchant( name)?$|counter ?party|partner name/),
  ]
  if (described.length === 0) {
    const longest = texts.toSorted((a, b) => textLength(b) - textLength(a))[0]
    if (longest === undefined) return null
    described.push(longest)
  }
  const description = [
    ...new Set([...described, ...called(/reference/)]),
  ].slice(0, 3)

  const guess = layout(null, { header, date, description, amount }, rows)
  return {
    ...guess,
    balanceColumn: balanceColumn(
      table,
      rows,
      guess.mapping,
      indexes.filter((index) => !used.has(index) && fits(index, isAmount)),
      names,
    ),
  }
}

/**
 * The four banks write the day first. CommBank and ANZ write no header, so a
 * file of their shape that has one may be another bank's.
 */
export const writesDayFirst = ({ template, mapping }: Layout): boolean =>
  template === 'nab' ||
  template === 'westpac' ||
  (template !== null && !mapping.header)

/** Rows looked through for the start of the table. */
export const HEAD_ROWS = 20

/**
 * How many lines stand above the table, such as an account's name and a
 * period (D077). The table starts at the first row with a date and an
 * amount, or at the names above it, and is wider than any line before it.
 */
function linesAbove(rows: readonly Row[]): number {
  const isDate = (cell: string) => dateOrders([cell]).length > 0
  const first = rows
    .slice(0, HEAD_ROWS)
    .findIndex(
      ({ cells }) =>
        cells.some(isDate) &&
        cells.some((cell) => isAmount(cell) && !isDate(cell)),
    )
  const named = rows[first - 1]?.cells ?? []
  const start =
    width(named) > 1 && !named.some((cell) => isDate(cell) || isAmount(cell))
      ? first - 1
      : first
  const table = rows[start]
  return table !== undefined &&
    start > 0 &&
    rows.slice(0, start).every((row) => width(row.cells) < width(table.cells))
    ? table.line - 1
    : 0
}

/**
 * The bank layout the rows are in, else a guess, else null; `currency` is
 * that of the account they are for, where it is known.
 */
export function detectLayout(
  file: readonly Row[],
  currency: Currency | null = null,
): Layout | null {
  const skip = linesAbove(file)
  const rows = below(file, skip)
  const found = bankLayout(rows, currency) ?? guessLayout(rows, currency)
  return found && skip > 0
    ? { ...found, mapping: { ...found.mapping, skip } }
    : found
}
