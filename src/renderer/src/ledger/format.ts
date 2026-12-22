import type { AutoBackupState } from '../../../shared/backup'
import { isoDate } from '../../../shared/dates'
import type {
  Account,
  AccountCheck,
  BalanceCheck,
  OpeningChange,
} from '../../../shared/ledger'
import { formatAmount, type Currency } from '../../../shared/money'

const DATE = new Intl.DateTimeFormat('en-AU', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

/** "8 Nov 2026" from "2026-11-08". */
export function formatDate(iso: string): string {
  return DATE.format(new Date(`${iso}T00:00:00Z`))
}

const DATE_TIME = new Intl.DateTimeFormat('en-AU', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

const NOT_SAVED = {
  missing: (folder: string) => `the folder ${folder} is not there.`,
  unwritable: (folder: string) => `the folder ${folder} cannot be written to.`,
  full: (folder: string) => `the drive that holds ${folder} is full.`,
  failed: () => 'the backup did not finish.',
}

/** When the last automatic backup was saved, in local time, or why it was not. */
export function lastBackupText({ folder, last }: AutoBackupState) {
  if (!folder || !last) return null
  if (last.ok)
    return `Last automatic backup: ${DATE_TIME.format(new Date(last.date))}`
  return `Automatic backup not saved: ${NOT_SAVED[last.reason](folder)}`
}

/**
 * What the overview says while automatic backups are off (D057), or null;
 * a failed one has its own notice.
 */
export function backupReminder({ folder }: AutoBackupState): string | null {
  return folder ? null : 'Automatic backups are off.'
}

export const PERIODS = {
  all: 'All Time',
  'this-month': 'This Month',
  'last-month': 'Last Month',
  'this-year': 'This Year',
  custom: 'Custom…',
} as const
export type Period = keyof typeof PERIODS

/** The first and last day of a preset period, counted from today. */
export function periodRange(
  period: Exclude<Period, 'custom'>,
  today = new Date(),
): { from?: string; to?: string } {
  const year = today.getFullYear()
  const month = today.getMonth()
  const day = (y: number, m: number, d: number) => isoDate(new Date(y, m, d))
  switch (period) {
    case 'all':
      return {}
    case 'this-month':
      return { from: day(year, month, 1), to: day(year, month + 1, 0) }
    case 'last-month':
      return { from: day(year, month - 1, 1), to: day(year, month, 0) }
    case 'this-year':
      return { from: day(year, 0, 1), to: day(year, 11, 31) }
  }
}

/** The month of a date, as YYYY-MM, by the local calendar. */
export function monthOf(): string {
  return isoDate(new Date()).slice(0, 7)
}

export { formatMonth, shiftMonth } from '../../../shared/months'

/** "1 transaction", "1,204 transactions". */
export function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${n.toLocaleString('en-AU')} ${n === 1 ? noun : plural}`
}

/** The ledger's balance on a day against the bank's (D054), naming the account if given. */
export function balanceText(
  { date, bankCents, ledgerCents }: BalanceCheck,
  currency: Currency,
  account?: string,
): string {
  const subject = `The balance${account ? ` of ${account}` : ''} on ${formatDate(date)}`
  if (ledgerCents === bankCents) {
    return `${subject} matches the bank’s: ${formatAmount(bankCents, currency)}.`
  }
  const difference = formatAmount(Math.abs(ledgerCents - bankCents), currency)
  const side = ledgerCents > bankCents ? 'more' : 'less'
  return `${subject} is ${formatAmount(ledgerCents, currency)}, ${difference} ${side} than the bank’s.`
}

/** To which day the account is checked, and how far its latest check is off; null when neither says anything (D066). */
export function checkedText({
  checkedTo,
  latestCheck,
  currency,
}: Pick<Account, 'checkedTo' | 'latestCheck' | 'currency'>): string | null {
  const parts = [
    checkedTo !== null && `Checked to ${formatDate(checkedTo)}.`,
    latestCheck &&
      latestCheck.ledgerCents !== latestCheck.bankCents &&
      balanceText(latestCheck, currency),
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' ') : null
}

/**
 * What an undo does to the accounts whose opening balance it puts back
 * (D068). An account named in `checks` has the change of its balance there.
 */
export const openingText = (
  openings: OpeningChange[],
  checks: AccountCheck[] = [],
): string =>
  openings
    .flatMap((opening) => {
      const { accountId, account, date } = opening
      const amount = (cents: number) => formatAmount(cents, opening.currency)
      return [
        opening.fromCents !== opening.toCents &&
          `The opening balance of ${account} goes back from ${amount(opening.fromCents)} to ${amount(opening.toCents)}.`,
        !checks.some((check) => check.accountId === accountId) &&
          `The balance of ${account} on ${formatDate(date)} changes from ${amount(opening.balanceFromCents)} to ${amount(opening.balanceToCents)}.`,
      ]
    })
    .filter(Boolean)
    .join(' ')

/** What a change would do to each balance that matches the bank's (D066). */
export const changeText = (checks: AccountCheck[]): string =>
  checks
    .map((check) => {
      const { bankCents, ledgerCents, currency, account } = check
      const matching = balanceText(
        { ...check, ledgerCents: bankCents },
        currency,
        account,
      )
      const difference = formatAmount(
        Math.abs(ledgerCents - bankCents),
        currency,
      )
      const side = ledgerCents > bankCents ? 'more' : 'less'
      return `${matching} This change makes it ${difference} ${side}.`
    })
    .join(' ')
