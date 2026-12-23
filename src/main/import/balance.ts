// The balance a bank file states for each account at the end of its last
// day, to compare with the ledger's after an import (D054).
import type { ImportPreview, Mapping, RowError } from '../../shared/imports'
import type { BalanceCheck } from '../../shared/ledger'
import type { Row } from './csv'
import { applyMapping, posted, type ParsedRow } from './mapping'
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

/** A row as the balance is tested against it; null for one that cannot be read. */
type Step = Pick<StatedRow, 'cents' | 'balance'> | null

/**
 * Whether each row's balance is the one of the row before it plus the
 * amount, in either order of the file, or less the amount, and on which side
 * of each row the older one stands; null when neither holds between all
 * neighbours, or none of them moves.
 */
function balanceRun(
  rows: readonly Step[],
): { sign: 1 | -1; older: 1 | -1 } | null {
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
    if (pairs.every(({ moved, after }) => moved === sign * after))
      return { sign, older: -1 }
    if (pairs.every(({ moved, before }) => moved === -sign * before))
      return { sign, older: 1 }
  }
  return null
}

/** 1 when the balance moves with the amounts, -1 when against them, null when neither. */
export const balanceSign = (rows: readonly Step[]) =>
  balanceRun(rows)?.sign ?? null

/**
 * The rows read, and how the balance in this column moves with them. A fee
 * in a column of its own is taken off them when only then every balance
 * follows (D076).
 */
function follow(
  table: readonly Row[],
  mapping: Mapping,
  delimiter: string,
  balance: number,
) {
  const { rows, errors } = applyMapping(table, mapping, delimiter)
  const cellsOf = new Map(table.map(({ line, cells }) => [line, cells]))
  const amountIn = (line: number, column: number) =>
    parseBankAmount(cellsOf.get(line)?.[column] ?? '', mapping.decimalComma)
  const through = (read: ParsedRow[]) => {
    const cents = new Map(read.map((row) => [row.line, row.cents]))
    const steps = table.map(({ line }): Step => {
      const own = cents.get(line)
      return own === undefined
        ? null
        : { cents: own, balance: amountIn(line, balance) }
    })
    return { rows: read, errors, steps, run: balanceRun(steps) }
  }
  const plain = through(rows)
  const fee = mapping.header ? feeColumn(table[0]?.cells ?? []) : -1
  if (fee === -1) return { ...plain, feesProved: false }
  const less = through(
    rows.map((row) => ({
      ...row,
      // Some banks write a fee below zero.
      cents: row.cents - Math.abs(amountIn(row.line, fee) ?? 0),
      beforeFee: row.cents,
    })),
  )
  // Both follow when only the earliest row has a fee.
  const lessFollows = less.run?.sign === 1
  return plain.run === null && lessFollows
    ? { ...less, feesProved: true }
    : { ...plain, feesProved: plain.run !== null && !lessFollows }
}

/**
 * The rows of a table to import, and whether the balance in the column moves
 * with them (`balanceSign`). A row the bank gives as not posted is left out,
 * unless the balance after it shows that it moved the account (D078).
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
  const { rows: sure, left } = posted(table, mapping.header)
  if (balance === null)
    return {
      ...applyMapping(sure, mapping, delimiter),
      left,
      sign: null,
      feesProved: false,
    }
  if (left.length > 0) {
    const lines = new Set(left.map(({ line }) => line))
    const stated = table.filter(
      ({ line, cells }) =>
        !lines.has(line) ||
        parseBankAmount(cells[balance] ?? '', mapping.decimalComma) !== null,
    )
    const { rows, errors, steps, run, feesProved } = follow(
      stated,
      mapping,
      delimiter,
      balance,
    )
    if (run) {
      // Its own amount shows only against the balance of the row before it.
      stated.forEach(({ line }, at) => {
        if (
          steps[at]?.balance != null &&
          steps[at + run.older]?.balance != null
        )
          lines.delete(line)
      })
      const kept = ({ line }: { line: number }) => !lines.has(line)
      return {
        rows: rows.filter(kept),
        errors: errors.filter(kept),
        left: left.filter((row) => !kept(row)),
        sign: run.sign,
        feesProved,
      }
    }
  }
  const { rows, errors, run, feesProved } = follow(
    sure,
    mapping,
    delimiter,
    balance,
  )
  return { rows, errors, left, sign: run?.sign ?? null, feesProved }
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
