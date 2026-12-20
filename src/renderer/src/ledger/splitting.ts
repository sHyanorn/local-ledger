// The lines of a split transaction as the dialog edits them (D061): each
// amount entered without a sign, as the transaction's is, and signed in its
// direction when saved.
import type { SplitLine } from '../../../shared/ledger'
import {
  centsToDecimal,
  formatAmount,
  parseAmount,
  type Currency,
} from '../../../shared/money'

export interface LineDraft {
  categoryId: number | null
  /** As typed, without a sign. */
  amount: string
  note: string
}

export const drafts = (lines: readonly SplitLine[]): LineDraft[] =>
  lines.map(({ amountCents, categoryId, note }) => ({
    categoryId,
    amount: centsToDecimal(Math.abs(amountCents)),
    note,
  }))

/** Cents of a line's amount, or 0 while it does not read as one. */
const centsOf = (line: LineDraft) => Math.max(parseAmount(line.amount) ?? 0, 0)

/** What the lines leave of the amount: below zero when they go over. */
export const leftToAssign = (cents: number, lines: readonly LineDraft[]) =>
  lines.reduce((left, line) => left - centsOf(line), cents)

/** The lines to save, or what is wrong with them. */
export function splitLines(
  lines: readonly LineDraft[],
  cents: number,
  moneyIn: boolean,
): { lines: SplitLine[] } | { problem: string } {
  const amounts = lines.map((line) => parseAmount(line.amount))
  if (
    lines.some((line, index) => !line.amount.trim() || amounts[index] === 0)
  ) {
    return { problem: 'Enter an amount for each line.' }
  }
  if (amounts.some((amount) => amount === null || amount < 0)) {
    return {
      problem: 'Enter each line’s amount without a sign, such as 12.50.',
    }
  }
  if (leftToAssign(cents, lines) !== 0) {
    return { problem: 'The lines must add up to the amount.' }
  }
  return {
    lines: lines.map((line, index) => ({
      amountCents: moneyIn ? amounts[index]! : -amounts[index]!,
      categoryId: line.categoryId,
      note: line.note,
    })),
  }
}

/** What the lines leave or go over by, what a line lacks, or that they match. */
export function splitStatus(
  cents: number,
  lines: readonly LineDraft[],
  currency: Currency,
) {
  const left = leftToAssign(cents, lines)
  if (left > 0) return `${formatAmount(left, currency)} left to assign.`
  if (left < 0) return `${formatAmount(-left, currency)} over the amount.`
  const ready = splitLines(lines, cents, false)
  return 'problem' in ready ? ready.problem : 'The lines match the amount.'
}
