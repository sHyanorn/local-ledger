import {
  MAX_FILE_BYTES,
  type DateOrder,
  type DateQuestion,
  type Encoding,
  type FileProblem,
  type ImportFile,
  type ImportPreview,
  type Mapping,
  type RowError,
  type TemplateId,
  type Unmatched,
} from '../../../shared/imports'
import type { AccountType, BalanceCheck } from '../../../shared/ledger'
import { count } from './format'

export const FILE_PROBLEMS: Record<FileProblem, string> = {
  'too-large': 'The file is larger than 10 MB.',
  'too-many-rows': 'The file has more than 50,000 rows.',
  'too-many-columns': 'The file has more than 64 columns.',
  'record-too-long': 'A row in the file is longer than 64 KB.',
  'not-csv': 'The file could not be read as CSV.',
  'not-ofx': 'The file could not be read as OFX.',
  empty: 'The file has no rows.',
  'investments-only':
    'The file has no cash transactions, and its investment transactions are not imported.',
  unreadable: 'The file could not be opened.',
}

export const TEMPLATE_NAMES: Record<TemplateId, string> = {
  commbank: 'CommBank',
  nab: 'NAB',
  anz: 'ANZ',
  westpac: 'Westpac',
}

export const DATE_ORDER_NAMES: Record<DateOrder, string> = {
  dmy: 'Day/Month/Year',
  mdy: 'Month/Day/Year',
  ymd: 'Year/Month/Day',
}

export const ENCODING_NAMES: Record<Encoding, string> = {
  'utf-8': 'UTF-8',
  'utf-16le': 'UTF-16 LE',
  'utf-16be': 'UTF-16 BE',
  'windows-1252': 'Windows (Western)',
}

const DAY_AND_MONTH = new Intl.DateTimeFormat('en-AU', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
})

/** "4 June". */
export const dayAndMonth = (iso: string) =>
  DAY_AND_MONTH.format(new Date(`${iso}T00:00:00Z`))

/** "04/06/2026: 4 June or 6 April?" */
export const dateQuestionText = ({ text, readings }: DateQuestion) =>
  `${text}: ${readings.map(({ date }) => dayAndMonth(date)).join(' or ')}?`

/**
 * Says that the rows of an amount column that is read by its sign are all
 * money in, or for a bank the app does not know mostly money in, as a card's
 * statement that writes purchases positive is; null otherwise (D073). With
 * Money out is positive ticked, the same rows are money out.
 */
export function signQuestionText(
  { rows, balanceSign }: ImportPreview,
  { amount }: Mapping,
  template: TemplateId | null,
  accountType: AccountType | undefined,
): string | null {
  // On a card what is owed rises with purchases, as it should. A balance that
  // moves with the amounts proves the signs only of a bank the app knows: a
  // card's file can write both purchases and what is owed above zero (D076).
  if (accountType !== 'credit') {
    if (balanceSign === -1)
      return 'The balance rises with money out, as an amount owed does.'
    if (balanceSign === 1 && template !== null) return null
  }
  if (amount.kind === 'split' || amount.direction !== undefined) return null
  const up = rows.filter((row) => row.amountCents > 0).length
  const down = rows.filter((row) => row.amountCents < 0).length
  const [most, others] = amount.negate ? [down, up] : [up, down]
  if (most <= others || (template !== null && others > 0)) return null
  const side = amount.negate ? 'money out' : 'money in'
  return others === 0
    ? `Every row is ${side}.`
    : `${most.toLocaleString('en-AU')} of ${count(rows.length, 'row')} are ${side}.`
}

/** The transactions of an investment statement left out, and why. */
export const investmentsLeftOut = (n: number) =>
  `${count(n, 'investment transaction')} left out: only cash transactions are imported`

/** The rows left out because the bank has not posted them, and what it says of them; null for none (D078). */
export const notPosted = (states: readonly string[]) =>
  states.length === 0
    ? null
    : `${count(states.length, 'row')} left out, not posted: ${[...new Set(states)].join(', ')}`

const LIST = new Intl.ListFormat('en-AU')

/** Says which of several columns named as amounts is read, where they differ (D078). */
export const amountsText = ({
  read,
  others,
}: NonNullable<ImportPreview['amounts']>) =>
  `Amounts are read from ${read}; the file also has ${LIST.format(others)}.`

/** Says that a file's fees are not in the amounts read (D076). */
export const feesText = ({
  column,
  rows,
}: NonNullable<ImportPreview['fees']>) =>
  `${count(rows, 'row')} ${rows === 1 ? 'has' : 'have'} a fee in the column ${column}, which is not taken off.`

/** How many transactions no row of the file matches, naming the account if given. */
export const unmatchedText = (n: number, account = 'the ledger') =>
  `${count(n, 'transaction')} in ${account} ${n === 1 ? 'matches' : 'match'} no row of the file`

/** "3 rows could not be read and were left out." */
export const leftUnread = ({ length }: readonly RowError[]) =>
  `${count(length, 'row')} could not be read and ${length === 1 ? 'was' : 'were'} left out.`

/** Why a row was left out, with the cell at fault. */
export function rowProblem({ problem, value }: RowError): string {
  switch (problem) {
    case 'date':
      return value === '' ? 'no date' : `“${value}” is not a date`
    case 'amount':
      return value === '' ? 'no amount' : `“${value}” is not an amount`
    case 'decimal-comma':
      return `“${value}” is not an amount; if the file uses a decimal comma, tick Amounts use a decimal comma under Columns…`
    case 'direction':
      return value === ''
        ? 'no debit or credit'
        : `“${value}” is not debit or credit`
    case 'sign':
      // Only a CREDIT is listed with a negative amount, a DEBIT with a positive.
      return value.startsWith('-')
        ? `“${value}” is negative for a credit`
        : `“${value}” is positive for a debit`
    case 'currency':
      return value === ''
        ? 'no currency'
        : `“${value}” is not the account’s currency`
    case 'description':
      return 'no description'
    case 'description-too-long':
      return 'description longer than 500 characters'
  }
}

/**
 * Each account's balance check as if the selected rows were imported, with
 * the opening balances chosen (D055).
 */
export function balancesAfter(
  { rows, balances }: ImportPreview,
  selected: ReadonlySet<number>,
  openings: ReadonlySet<number>,
): BalanceCheck[] {
  return balances.map(({ openingCents, replacesCents = 0, ...check }) => ({
    ...check,
    ledgerCents: rows.reduce(
      (cents, row) =>
        row.accountId === check.accountId &&
        row.date <= check.date &&
        selected.has(row.index)
          ? cents + row.amountCents
          : cents,
      check.ledgerCents +
        (openings.has(check.accountId)
          ? (openingCents ?? 0) - replacesCents
          : 0),
    ),
  }))
}

/**
 * The account's transactions that no row of the file matches, while its
 * balance differs from the bank's with these rows selected (D069).
 */
export const unmatchedAfter = (
  { unmatched }: ImportPreview,
  { accountId, bankCents, ledgerCents }: BalanceCheck,
  selected: ReadonlySet<number>,
): Unmatched[] =>
  ledgerCents === bankCents
    ? []
    : unmatched.filter(
        (found) =>
          found.accountId === accountId &&
          (found.row === null || selected.has(found.row)),
      )

/**
 * Reads a file dropped on the window and hands its bytes to the main
 * process, which reads them as it reads a chosen file.
 */
export async function dropImportFile(
  file: File,
): Promise<{ file: ImportFile } | { problem: string }> {
  if (file.size > MAX_FILE_BYTES) return { problem: FILE_PROBLEMS['too-large'] }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const result = await window.ledger.imports.drop(file.name, bytes)
  bytes.fill(0)
  if (result.ok) return { file: result.file }
  return { problem: FILE_PROBLEMS[result.reason] }
}

/**
 * Asks for a file and reads it; returns the file, or why not. Cancelling
 * the dialog returns null.
 */
export async function chooseImportFile(): Promise<
  { file: ImportFile } | { problem: string } | null
> {
  const result = await window.ledger.imports.open()
  if (result.ok) return { file: result.file }
  if (result.reason === 'cancelled') return null
  return { problem: FILE_PROBLEMS[result.reason] }
}
