import { useState, type KeyboardEvent } from 'react'
import { DismissButton } from '../components/NoticeBar'
import { CategoryOptions } from './CategoryOptions'

/**
 * How many transactions are selected, and the category to give them. A
 * button makes the change: moving through a closed select with the keyboard
 * changes its value at each step.
 */
export function SelectionBar({
  count,
  ready,
  problem,
  onSet,
  onClear,
  onKeyDown,
}: {
  count: number
  /** False while the count may still change. */
  ready: boolean
  problem: string
  onSet: (categoryId: number | null) => void
  onClear: () => void
  onKeyDown: (event: KeyboardEvent) => void
}) {
  const [value, setValue] = useState('')
  return (
    <div
      className="suggestion selection"
      role="region"
      aria-label="Selection"
      onKeyDown={onKeyDown}
    >
      <p>
        <span role="status">{`${count.toLocaleString('en-AU')} selected`}</span>
        {problem && (
          <span className="error" role="alert">{` · ${problem}`}</span>
        )}
      </p>
      <select
        aria-label="Category for the selection"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      >
        <option value="" disabled>
          Choose…
        </option>
        <option value="none">Uncategorized</option>
        <CategoryOptions />
      </select>
      <button
        type="button"
        disabled={!ready || value === ''}
        onClick={() => onSet(value === 'none' ? null : Number(value))}
      >
        Set Category
      </button>
      <button type="button" className="secondary" onClick={onClear}>
        Clear Selection
      </button>
    </div>
  )
}

/** What a change of many did, with Undo while it can be undone. */
export function ChangeBar({
  message,
  onUndo,
  onDismiss,
}: {
  message: string
  onUndo: (() => void) | null
  onDismiss: () => void
}) {
  return (
    <div className="suggestion" role="region" aria-label="Category change">
      <p>{message}</p>
      {onUndo && (
        // The button pressed to get here is gone with its bar.
        <button type="button" className="secondary" autoFocus onClick={onUndo}>
          Undo
        </button>
      )}
      <DismissButton onClick={onDismiss} />
    </div>
  )
}
