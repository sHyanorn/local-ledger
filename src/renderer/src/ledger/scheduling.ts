// What the Scheduled page and the schedule dialog say about a schedule (D064).
import {
  datesThrough,
  nextDate,
  type Posted,
  type Recurrence,
  type Schedule,
  type Waiting,
} from '../../../shared/schedules'
import type { AccountCheck } from '../../../shared/ledger'
import { balanceText, count, formatDate } from './format'

/**
 * What adding a schedule's transactions due did, with the difference of each
 * balance in `checks` it moved off the bank's (D066); null when it did nothing.
 */
export function postedText({
  added,
  taken,
  checks = [],
}: Posted & { checks?: AccountCheck[] }): string | null {
  const already = `${taken === 1 ? 'was' : 'were'} already in the ledger.`
  if (added > 0) {
    return [
      `Added ${count(added, 'scheduled transaction')}.`,
      ...(taken > 0 ? [`${taken.toLocaleString('en-AU')} ${already}`] : []),
      ...checks.map((check) =>
        balanceText(check, check.currency, check.account),
      ),
    ].join(' ')
  }
  if (taken > 0) return `${count(taken, 'scheduled transaction')} ${already}`
  return null
}

/** Asks before many scheduled transactions, or ones far ahead, are added (D083). */
export const waitingText = ({ count: n, from, to }: Waiting) => ({
  title: `Add ${count(n, 'scheduled transaction')}?`,
  message: [
    `${n === 1 ? 'It is' : 'They are'} dated ${from === to ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`}.`,
    'Any that the account already has is not added again.',
    'If the dates look wrong, choose Cancel and check the clock of this computer.',
    'After Cancel, the app asks again when the vault next opens.',
  ].join(' '),
})

/** "Every month", "Every 2 weeks". */
export const repeatsText = ({
  unit,
  every,
}: Pick<Recurrence, 'unit' | 'every'>) =>
  `Every ${every === 1 ? unit : count(every, unit)}`

/** Its next date, or why it has none. */
export function nextText(schedule: Schedule): string {
  if (schedule.archived) return 'Account archived'
  const next = nextDate(schedule, schedule.lastDate)
  return next === null ? 'Ended' : formatDate(next)
}

/**
 * Whether some of its dates fall on the last day of a shorter month: from
 * the 29th or later each month, or from 29 February each year.
 */
export const fallsShort = ({
  unit,
  firstDate,
}: Pick<Recurrence, 'unit' | 'firstDate'>) =>
  (unit === 'month' && Number(firstDate.slice(8)) >= 29) ||
  (unit === 'year' && firstDate.slice(5) === '02-29')

/** How many of its dates after the last handled fall by `today`, if any. */
export function dueText(
  rule: Recurrence,
  lastDate: string | null,
  today: string,
): string | null {
  const due = datesThrough(rule, lastDate, today).length
  if (due === 0) return null
  return due === 1
    ? '1 transaction falls on or before today. Saving adds it unless the account already has it.'
    : `${count(due, 'transaction')} fall on or before today. Saving adds those the account does not already have.`
}
