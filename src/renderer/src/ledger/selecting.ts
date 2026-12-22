// Which transactions of the list are selected (D071): some, by id, or all
// that match the filter but some, so that rows not loaded yet count too.
import type {
  CurrencyTotal,
  TransactionFilter,
  TransactionSelection,
} from '../../../shared/ledger'
import { count } from './format'

export type Selection =
  | { all: false; ids: ReadonlySet<number> }
  | { all: true; except: ReadonlySet<number> }

export const NONE: Selection = { all: false, ids: new Set() }
export const ALL: Selection = { all: true, except: new Set() }

export const isSelected = (selection: Selection, id: number): boolean =>
  selection.all ? !selection.except.has(id) : selection.ids.has(id)

/** The selection with these rows in it, or out of it. */
export function select(
  selection: Selection,
  ids: readonly number[],
  on: boolean,
): Selection {
  // Of all, the set holds those out; of some, those in.
  const next = new Set(selection.all ? selection.except : selection.ids)
  for (const id of ids) {
    if (on === selection.all) next.delete(id)
    else next.add(id)
  }
  return selection.all ? { all: true, except: next } : { all: false, ids: next }
}

/** How many are selected, given how many match the filter. */
export const selectedCount = (
  selection: Selection,
  matching: number,
): number =>
  selection.all ? matching - selection.except.size : selection.ids.size

/** How many transactions the totals count, over all currencies. */
export const matchingCount = (totals: readonly CurrencyTotal[]): number =>
  totals.reduce((sum, total) => sum + total.count, 0)

/** The rows from one to the other, whichever comes first; the second alone without the first. */
export function between(
  ids: readonly number[],
  from: number | null,
  to: number,
): number[] {
  const start = from === null ? -1 : ids.indexOf(from)
  const end = ids.indexOf(to)
  if (start === -1 || end === -1) return [to]
  return ids.slice(Math.min(start, end), Math.max(start, end) + 1)
}

/** The selection as the vault host takes it. */
export const toRequest = (
  selection: Selection,
  filter: TransactionFilter,
): TransactionSelection =>
  selection.all
    ? { filter, except: [...selection.except] }
    : { ids: [...selection.ids] }

/** "37 transactions set to Groceries. 2 were already set to Groceries. 1 split or transfer left as it was." */
export const changedText = (
  {
    changed,
    already,
    left,
  }: { changed: number; already: number; left: number },
  category: string,
): string =>
  [
    changed === 0
      ? 'No transactions changed.'
      : `${count(changed, 'transaction')} set to ${category}.`,
    already > 0 &&
      `${already.toLocaleString('en-AU')} ${already === 1 ? 'was' : 'were'} already set to ${category}.`,
    left > 0 &&
      `${count(left, 'split or transfer', 'splits or transfers')} left as ${left === 1 ? 'it was' : 'they were'}.`,
  ]
    .filter(Boolean)
    .join(' ')

/** "36 transactions put back. 1 changed since and was kept." */
export const undoneText = ({
  restored,
  kept,
}: {
  restored: number
  kept: number
}): string =>
  [
    restored === 0
      ? 'No transactions put back.'
      : `${count(restored, 'transaction')} put back.`,
    kept > 0 &&
      `${kept.toLocaleString('en-AU')} changed since and ${kept === 1 ? 'was' : 'were'} kept.`,
  ]
    .filter(Boolean)
    .join(' ')
