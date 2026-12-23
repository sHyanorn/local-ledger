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
 * Whether each row's balance is the one of the row before it plus the
 * amount, in either order of the file, or less the amount; null when neither
 * holds between all neighbours, or none of them moves. Null stands for a row
 * that cannot be read.
 */
export function balanceSign(
  rows: readonly (Pick<StatedRow, 'cents' | 'balance'> | null)[],
): 1 | -1 | null {
  const pairs = rows.flatMap((row, index) => {
    const next = rows[index + 1]
    if (row?.balance == null || next?.balance == null) return []
    const moved = next.balance - row.balance
    return moved === 0 && row.cents === 0 && next.cents === 0
      ? []
      : [{ moved, before: row.cents, after: next.cents }]
  })
  if (pairs.length === 0) return null
  for (const sign of [1, -1] as const) {
    if (
      pairs.every(({ moved, after }) => moved === sign * after) ||
      pairs.every(({ moved, before }) => moved === -sign * before)
    )
      return sign
  }
  return null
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
 * date of the last row; and the first, less its row and the rows before
 * it. Null when no row states one.
 */
function ends(
  rows: readonly StatedRow[],
): { date: string; bankCents: number; openingCents: number } | null {
  const ordered = newestFirst(rows) ? rows.toReversed() : rows
  const first = ordered.findIndex((row) => row.balance !== null)
  const last = ordered.findLastIndex((row) => row.balance !== null)
  const start = ordered[first]?.balance
  const balance = ordered[last]?.balance
  const date = ordered.at(-1)?.date
  if (start == null || balance == null || date === undefined) return null
  const after = ordered.slice(last + 1)
  const before = ordered.slice(0, first + 1)
  return {
    date,
    bankCents: after.reduce((sum, row) => sum + row.cents, balance),
    openingCents: before.reduce((sum, row) => sum - row.cents, start),
  }
}

/** The bank's balance at the end of the file's last day, and before its first row. */
export type StatedBalance = Omit<BalanceCheck, 'ledgerCents'> & {
  openingCents: number
}

/**
 * Each account's balance at the end of its last day in the file, and
 * before its first row, rows in the file's order. An account given the
 * rows of more than one bank account has no one balance to compare.
 */
export function bankBalances(rows: readonly StatedRow[]): StatedBalance[] {
  return [...Map.groupBy(rows, (row) => row.accountId)].flatMap(
    ([accountId, own]) => {
      if (new Set(own.map((row) => row.key)).size > 1) return []
      const end = ends(own)
      return end ? [{ accountId, ...end }] : []
    },
  )
}
