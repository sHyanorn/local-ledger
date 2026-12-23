// The balance a bank file states for each account at the end of its last
// day, to compare with the ledger's after an import (D054).
import type { ImportPreview, Mapping, RowError } from '../../shared/imports'
import type { BalanceCheck } from '../../shared/ledger'
import type { Row } from './csv'
import { applyMapping, statesOf, type ParsedRow } from './mapping'
import { parseBankAmount } from './values'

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
 * The rows of a table to import, and whether the balance in the column moves
 * with them (`balanceSign`). A row the bank gives as not posted is left out,
 * unless the balance after it is off by its amount from the one before; one
 * given as reversed only where the balance stays the same (D078). A fee in a
 * column of its own is taken off the amounts when only then every balance
 * follows (D076).
 */
export function readRows(
  table: readonly Row[],
  mapping: Mapping,
  delimiter: string,
  balance: number | null,
): {
  rows: ParsedRow[]
  errors: RowError[]
  left: { line: number; state: string }[]
  sign: 1 | -1 | null
  /** Whether the balance shows that a fee beside the amounts is in them or not. */
  feesProved: boolean
} {
  const amounts = (column: number | null) =>
    new Map(
      table.map(({ line, cells }) => [
        line,
        parseBankAmount(cells[column ?? -1] ?? '', mapping.decimalComma),
      ]),
    )
  const balances = amounts(balance)
  const withBalance = (read: readonly ParsedRow[]) =>
    read.map((row) => ({ ...row, balance: balances.get(row.line) ?? null }))

  const states = statesOf(table, mapping.header)
  if (states.size > 0) {
    const all = withBalance(applyMapping(table, mapping, delimiter).rows)
    const cents = new Map(all.map((row) => [row.line, row.cents]))
    let before: number | null = null
    for (const { line } of newestFirst(all) ? table.toReversed() : table) {
      const state = states.get(line)
      const after = balances.get(line) ?? null
      const moved = before === null || after === null ? null : after - before
      const booked = moved && Math.abs(moved) === Math.abs(cents.get(line) ?? 0)
      if (booked || (state === 'reversed' && moved !== 0)) states.delete(line)
      if (after !== null || state === undefined) before = after
    }
  }
  const left = [...states].map(([line, state]) => ({ line, state }))
  const kept = table.filter(({ line }) => !states.has(line))

  const { rows, errors } = applyMapping(kept, mapping, delimiter)
  const signOf = (read: readonly ParsedRow[]) => {
    const steps = new Map(withBalance(read).map((row) => [row.line, row]))
    return balanceSign(kept.map(({ line }) => steps.get(line) ?? null))
  }
  const fees = amounts(mapping.header ? feeColumn(table[0]?.cells ?? []) : null)
  const less = rows.map((row) => ({
    ...row,
    // Some banks write a fee below zero.
    cents: row.cents - Math.abs(fees.get(row.line) ?? 0),
    beforeFee: row.cents,
  }))
  const sign = signOf(rows)
  // Both follow when only the earliest row has a fee.
  const lessFollows = signOf(less) === 1
  return sign === null && lessFollows
    ? { rows: less, errors, left, sign: 1, feesProved: true }
    : { rows, errors, left, sign, feesProved: sign !== null && !lessFollows }
}

/** The column of fees by its name, or -1. */
const feeColumn = (names: readonly string[]) =>
  names.findIndex((name) => /\bfees?\b/i.test(name))

/**
 * The column of fees and how many rows have one, for amounts that no
 * balance proves; null for none, and for a net amount or a total, which has
 * the fee in it.
 */
export function feesLeft(
  names: readonly string[],
  rows: readonly Row[],
  { amount, decimalComma }: Mapping,
): ImportPreview['fees'] {
  const fee = feeColumn(names)
  const read = amount.kind === 'signed' ? amount.column : -1
  if (fee === -1 || fee === read || /\bnet\b|^total/i.test(names[read] ?? ''))
    return null
  const count = rows.filter(({ cells }) =>
    parseBankAmount(cells[fee] ?? '', decimalComma),
  ).length
  return count > 0 ? { column: names[fee] ?? '', rows: count } : null
}

/**
 * Whether the rows run from the latest: by their dates, or within one day
 * by the balance, which each row moves by its amount.
 */
function newestFirst(
  rows: readonly Omit<StatedRow, 'accountId' | 'key'>[],
): boolean {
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
