import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import type { Transaction } from '../../../shared/ledger'
import { formatAmount } from '../../../shared/money'
import { CategoryOptions } from './CategoryOptions'
import { formatDate } from './format'
import { isSelected, type Selection } from './selecting'
import { categoryName, useLedger } from './store'

export function TransactionTable({
  rows,
  showAccount,
  names,
  more,
  failed,
  onMore,
  onRetry,
  onEdit,
  onCategory,
  selection,
  whole,
  selectable,
  selectAll,
  onSelect,
  onSelectAll,
  onKeyDown,
}: {
  rows: Transaction[]
  showAccount: boolean
  names: Map<number, string>
  more: boolean
  /** Loading the next page failed. */
  failed: boolean
  onMore: () => void
  onRetry: () => void
  onEdit: (row: Transaction) => void
  onCategory: (row: Transaction, value: string) => void
  selection: Selection
  /** Whether all that match are selected. */
  whole: boolean
  /** False while the rows are not yet those of the filter. */
  selectable: boolean
  selectAll: RefObject<HTMLInputElement | null>
  /** With `range`, also the rows from the last one selected to this. */
  onSelect: (id: number, on: boolean, range: boolean) => void
  onSelectAll: () => void
  onKeyDown: (event: KeyboardEvent) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const more$ = useRef(onMore)
  useEffect(() => {
    more$.current = onMore
  })

  // The same functions at every render, so that selecting a row draws only
  // that row again, however many are loaded.
  const latest = useRef({ onEdit, onCategory, onSelect })
  useEffect(() => {
    latest.current = { onEdit, onCategory, onSelect }
  })
  const edit = useCallback((row: Transaction) => latest.current.onEdit(row), [])
  const setCategory = useCallback(
    (row: Transaction, value: string) => latest.current.onCategory(row, value),
    [],
  )
  const select = useCallback(
    (id: number, on: boolean, range: boolean) =>
      latest.current.onSelect(id, on, range),
    [],
  )

  // The next page loads as the end of the list comes within 400 pixels of
  // view. The list scrolls, so it is the root that margin applies to. The
  // observer is set up again after each page, and after a retry.
  useEffect(() => {
    const sentinel = end.current
    if (!sentinel || !more || failed) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) more$.current()
      },
      { root: list.current, rootMargin: '400px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [more, failed, rows.length])

  return (
    <div
      className="table transactions"
      role="table"
      aria-label="Transactions"
      onKeyDown={onKeyDown}
    >
      <div
        className={`tr head${showAccount ? ' with-account' : ''}`}
        role="row"
      >
        <span role="columnheader">
          <input
            ref={selectAll}
            type="checkbox"
            aria-label="Select all matching transactions"
            checked={whole}
            disabled={!selectable}
            onChange={onSelectAll}
          />
        </span>
        <span role="columnheader">Date</span>
        <span role="columnheader">Description</span>
        <span role="columnheader" className="category">
          Category
        </span>
        {showAccount && (
          <span role="columnheader" className="account">
            Account
          </span>
        )}
        <span role="columnheader" className="amount">
          Amount
        </span>
      </div>
      <div ref={list} role="rowgroup" className="rows">
        {rows.map((row) => (
          <TransactionRow
            key={row.id}
            row={row}
            account={showAccount ? names.get(row.accountId) : undefined}
            showAccount={showAccount}
            selected={isSelected(selection, row.id)}
            selectable={selectable}
            onSelect={select}
            onEdit={edit}
            onCategory={setCategory}
          />
        ))}
        {failed && rows.length > 0 && (
          <p className="load-failed" role="alert">
            More transactions could not be loaded.{' '}
            <button type="button" className="secondary" onClick={onRetry}>
              Try Again
            </button>
          </p>
        )}
        <div ref={end} aria-hidden="true" />
      </div>
    </div>
  )
}

const TransactionRow = memo(function TransactionRow({
  row,
  account,
  showAccount,
  selected,
  selectable,
  onSelect,
  onEdit,
  onCategory,
}: {
  row: Transaction
  account: string | undefined
  showAccount: boolean
  selected: boolean
  selectable: boolean
  onSelect: (id: number, on: boolean, range: boolean) => void
  onEdit: (row: Transaction) => void
  onCategory: (row: Transaction, value: string) => void
}) {
  // With a category filter, a split row shows its part there.
  const cents = row.categoryCents ?? row.amountCents
  const amount = formatAmount(cents, row.currency)
  return (
    <div
      role="row"
      className={`tr${showAccount ? ' with-account' : ''}${selected ? ' selected' : ''}`}
      onDoubleClick={() => onEdit(row)}
    >
      <span role="cell" onDoubleClick={(event) => event.stopPropagation()}>
        <input
          type="checkbox"
          aria-label={`Select ${row.description}, ${formatDate(row.date)}, ${amount}`}
          checked={selected}
          disabled={!selectable}
          onChange={(event) =>
            onSelect(
              row.id,
              event.target.checked,
              (event.nativeEvent as MouseEvent).shiftKey,
            )
          }
        />
      </span>
      <span role="cell" className="date">
        {formatDate(row.date)}
      </span>
      <span role="cell" className="description">
        <button
          type="button"
          className="link"
          title={row.notes || undefined}
          onClick={() => onEdit(row)}
        >
          {row.description}
        </button>
      </span>
      <span role="cell" className="category">
        <CategoryCell row={row} onChange={onCategory} onOpen={onEdit} />
      </span>
      {showAccount && (
        <span role="cell" className="account muted">
          {account}
        </span>
      )}
      <span role="cell" className={`amount${cents > 0 ? ' positive' : ''}`}>
        {amount}
      </span>
    </div>
  )
})

/**
 * The row's category as text; a click turns it into a picker. A select in
 * every row would put every category in the page thousands of times over.
 */
function CategoryCell({
  row,
  onChange,
  onOpen,
}: {
  row: Transaction
  onChange: (row: Transaction, value: string) => void
  /**
   * A transfer has no category, and a split transaction has its lines'; the
   * cell opens the transaction instead.
   */
  onOpen: (row: Transaction) => void
}) {
  const categories = useLedger((store) => store.categories)
  const accounts = useLedger((store) => store.accounts)
  const [picking, setPicking] = useState(false)
  const select = useRef<HTMLSelectElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  // After a choice or Escape, focus returns to the cell, so a keyboard user
  // can go on down the list.
  const refocus = useRef(false)

  useEffect(() => {
    if (!picking) {
      if (refocus.current) button.current?.focus()
      refocus.current = false
      return
    }
    select.current?.focus()
    // Opens straight away; the click that asked for it allows that.
    try {
      select.current?.showPicker()
    } catch {
      // Without the click's activation the select stays focused, closed.
    }
  }, [picking])

  const close = () => {
    refocus.current = true
    setPicking(false)
  }

  if (row.transferAccountId !== null) {
    const other = accounts.find(
      (account) => account.id === row.transferAccountId,
    )
    // The name starts with the text shown, as speech input expects.
    const shown = `Transfer · ${other?.name ?? 'another account'}`
    return (
      <button
        type="button"
        className="inline muted"
        aria-label={`${shown}: ${row.description}`}
        onClick={() => onOpen(row)}
      >
        {shown}
      </button>
    )
  }

  if (row.lines.length > 0) {
    // Under a category filter the row's amount is its part there (D061).
    const shown =
      row.categoryCents === undefined
        ? `Split · ${row.lines.length} lines`
        : `Split · part of ${formatAmount(row.amountCents, row.currency)}`
    return (
      <button
        type="button"
        className="inline"
        aria-label={`${shown}: ${row.description}`}
        onClick={() => onOpen(row)}
      >
        {shown}
      </button>
    )
  }

  if (!picking) {
    const known = categoryName(categories, row.categoryId)
    const name = known ?? 'Uncategorized'
    return (
      <button
        ref={button}
        type="button"
        className={`inline${known ? '' : ' muted'}`}
        aria-label={`Category of ${row.description}: ${name}`}
        onClick={() => setPicking(true)}
      >
        {name}
      </button>
    )
  }

  return (
    <select
      ref={select}
      aria-label={`Category of ${row.description}`}
      className="inline"
      value={row.categoryId ?? ''}
      onChange={(event) => {
        close()
        onChange(row, event.target.value)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        close()
      }}
      onBlur={() => setPicking(false)}
    >
      <option value="">Uncategorized</option>
      <CategoryOptions />
    </select>
  )
}
