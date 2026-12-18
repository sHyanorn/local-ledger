// The balance a bank file states for each account at the end of its last
// day, to compare with the ledger's after an import (D054).
import type { BalanceCheck } from '../../shared/ledger'

export interface StatedRow {
  accountId: number
  /** The bank account the row names, or '' in a file of one account. */
  key: string
  date: string
  cents: number
  /** The balance after the row, as the file states it; null where it states none. */
  balance: number | null
}

/**
 * Whether the rows run from the latest: by their dates, or within one day
 * by the balance, which each row moves by its amount.
 */
function newestFirst(rows: readonly StatedRow[]): boolean {
  const first = rows[0]?.date ?? ''
  const last = rows.at(-1)?.date ?? ''
  if (first !== last) return first > last
  for (const [index, row] of rows.entries()) {
    const next = rows[index + 1]
    if (row.balance === null || next?.balance == null) continue
    const down = next.balance - row.balance === next.cents
    const up = row.balance - next.balance === row.cents
    if (down !== up) return up
  }
  return false
}

/**
 * The last balance an account's rows state, plus the rows after it, at the
 * date of the last row; null when no row states one.
 */
function closing(
  rows: readonly StatedRow[],
): { date: string; cents: number } | null {
  const ordered = newestFirst(rows) ? rows.toReversed() : rows
  const last = ordered.findLastIndex((row) => row.balance !== null)
  const balance = ordered[last]?.balance
  const date = ordered.at(-1)?.date
  if (balance == null || date === undefined) return null
  const after = ordered.slice(last + 1)
  return { date, cents: after.reduce((sum, row) => sum + row.cents, balance) }
}

/**
 * Each account's balance at the end of its last day in the file, rows in
 * the file's order. An account given the rows of more than one bank
 * account has no one balance to compare.
 */
export function bankBalances(
  rows: readonly StatedRow[],
): Omit<BalanceCheck, 'ledgerCents'>[] {
  return [...Map.groupBy(rows, (row) => row.accountId)].flatMap(
    ([accountId, own]) => {
      if (new Set(own.map((row) => row.key)).size > 1) return []
      const end = closing(own)
      return end ? [{ accountId, date: end.date, bankCents: end.cents }] : []
    },
  )
}
