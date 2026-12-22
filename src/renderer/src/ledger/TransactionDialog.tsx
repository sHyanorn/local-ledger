import { useEffect, useRef, useState } from 'react'
import { Confirm, Dialog } from '../components/Dialog'
import { ErrorText } from '../components/ErrorText'
import { isIsoDate, isoDate } from '../../../shared/dates'
import {
  DESCRIPTION_MAX,
  NOTES_MAX,
  SPLIT_LINES_MAX,
} from '../../../shared/ledger'
import type { SplitLine, Transaction } from '../../../shared/ledger'
import {
  centsToDecimal,
  formatAmount,
  parseAmount,
} from '../../../shared/money'
import { formatDate } from './format'
import { CategoryOptions } from './CategoryOptions'
import { CheckedQuestion, type Question } from './CheckedQuestion'
import { drafts, splitLines, splitStatus, type LineDraft } from './splitting'
import { useLedger } from './store'
import { TransferField } from './TransferField'

/**
 * Adds a transaction, or with `transaction`, edits or deletes it. Amounts
 * are entered as positive numbers, with the direction chosen separately.
 * Split, the transaction's category gives way to lines (D061).
 */
export function TransactionDialog({
  transaction,
  accountId,
  onSaved,
  onClose,
}: {
  transaction?: Transaction
  /** The account a new transaction starts in. */
  accountId?: number
  /** Given the transaction's id when the user set its category here. */
  onSaved: (categorized?: number) => void
  onClose: () => void
}) {
  const accounts = useLedger((store) => store.accounts)
  // An archived account takes no new transactions; those it has keep it.
  const options = accounts.filter(
    (option) => !option.archived || option.id === transaction?.accountId,
  )
  const [account, setAccount] = useState(
    transaction?.accountId ??
      options.find((option) => option.id === accountId)?.id ??
      options[0]?.id ??
      0,
  )
  const [date, setDate] = useState(
    () => transaction?.date ?? isoDate(new Date()),
  )
  const [description, setDescription] = useState(transaction?.description ?? '')
  const [moneyIn, setMoneyIn] = useState((transaction?.amountCents ?? -1) > 0)
  const [amount, setAmount] = useState(
    transaction ? centsToDecimal(Math.abs(transaction.amountCents)) : '',
  )
  const [categoryId, setCategoryId] = useState(transaction?.categoryId ?? null)
  const [notes, setNotes] = useState(transaction?.notes ?? '')
  const [lines, setLines] = useState(() => drafts(transaction?.lines ?? []))
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [question, setQuestion] = useState<Question | null>(null)
  const currency =
    accounts.find((option) => option.id === account)?.currency ?? 'AUD'

  // Adding or removing lines moves focus to where the user goes next, once
  // the lines are on the page.
  const targets = useRef(new Map<string, HTMLElement | null>())
  const target = (key: string) => (element: HTMLElement | null) => {
    targets.current.set(key, element)
  }
  const focusNext = useRef<string | null>(null)
  useEffect(() => {
    if (focusNext.current === null) return
    targets.current.get(focusNext.current)?.focus()
    focusNext.current = null
  })
  const editLines = (next: LineDraft[], focus: string) => {
    setLines(next)
    focusNext.current = focus
  }
  const setLine = (index: number, change: Partial<LineDraft>) =>
    setLines(
      lines.map((line, at) => (at === index ? { ...line, ...change } : line)),
    )
  const blank = { categoryId: null, amount: '', note: '' }
  const total = parseAmount(amount)

  const action = transaction ? 'Save' : 'Add Transaction'
  const save = async (confirmed = false) => {
    const cents = parseAmount(amount)
    if (!description.trim()) return setProblem('Enter a description.')
    if (!isIsoDate(date)) {
      return setProblem('Enter a date from 1900 to 2999.')
    }
    // The direction carries the sign.
    if (cents === null || cents < 0) {
      return setProblem('Enter the amount without a sign, such as 12.50.')
    }
    let split: SplitLine[] = []
    if (lines.length > 0) {
      const result = splitLines(lines, cents, moneyIn)
      if ('problem' in result) return setProblem(result.problem)
      split = result.lines
    }
    setBusy(true)
    try {
      const fields = {
        accountId: account,
        date,
        amountCents: moneyIn ? cents : -cents,
        description,
        categoryId: split.length > 0 ? null : categoryId,
        notes,
        lines: split,
      }
      const result = transaction
        ? {
            id: transaction.id,
            ...(await window.ledger.transactions.update(
              { id: transaction.id, ...fields },
              confirmed,
            )),
          }
        : await window.ledger.transactions.create(fields, confirmed)
      if (!result.ok) {
        if (result.reason === 'checked') {
          const { checks } = result
          return setQuestion({ checks, action, confirm: () => void save(true) })
        }
        return setProblem('The account or category no longer exists.')
      }
      const categorized =
        split.length === 0 &&
        categoryId !== null &&
        categoryId !== (transaction?.categoryId ?? null)
      onSaved(categorized ? result.id : undefined)
      onClose()
    } catch {
      setProblem('The transaction could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (confirmed = false) => {
    if (!transaction) return
    try {
      const result = await window.ledger.transactions.delete(
        transaction.id,
        confirmed,
      )
      if (!result.ok && result.reason === 'checked') {
        const { checks } = result
        setDeleting(false)
        return setQuestion({
          checks,
          action: 'Delete',
          confirm: () => void remove(true),
        })
      }
      onSaved()
      onClose()
    } catch {
      setDeleting(false)
      setProblem('The transaction could not be deleted.')
    }
  }

  if (deleting && transaction) {
    return (
      <Confirm
        title="Delete transaction?"
        message={`“${transaction.description}” on ${formatDate(transaction.date)}, ${formatAmount(transaction.amountCents, transaction.currency)}, will be deleted. This cannot be undone.`}
        action="Delete"
        onConfirm={() => void remove()}
        onCancel={() => setDeleting(false)}
      />
    )
  }

  if (question) {
    return <CheckedQuestion {...question} onClose={() => setQuestion(null)} />
  }

  return (
    <Dialog
      title={transaction ? 'Edit Transaction' : 'New Transaction'}
      onClose={onClose}
    >
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
        noValidate
      >
        <label>
          Description
          <input
            value={description}
            maxLength={DESCRIPTION_MAX}
            onChange={(event) => setDescription(event.target.value)}
            autoFocus
          />
        </label>
        <div className="row">
          <label>
            Date
            <input
              type="date"
              min="1900-01-01"
              max="2999-12-31"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          <label>
            Account
            <select
              value={account}
              onChange={(event) => setAccount(Number(event.target.value))}
            >
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="row">
          <fieldset className="segmented">
            <legend>Direction</legend>
            <label>
              <input
                type="radio"
                name="direction"
                checked={!moneyIn}
                onChange={() => setMoneyIn(false)}
              />
              Money out
            </label>
            <label>
              <input
                type="radio"
                name="direction"
                checked={moneyIn}
                onChange={() => setMoneyIn(true)}
              />
              Money in
            </label>
          </fieldset>
          <label>
            Amount
            <input
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
        </div>
        {/* A transfer's category plays no part in reports, so it is not offered. */}
        {transaction?.transferAccountId == null && lines.length === 0 && (
          <div className="row category-row">
            <label>
              Category
              <select
                ref={target('category')}
                value={categoryId ?? ''}
                onChange={(event) =>
                  setCategoryId(
                    event.target.value === ''
                      ? null
                      : Number(event.target.value),
                  )
                }
              >
                <option value="">Uncategorized</option>
                <CategoryOptions />
              </select>
            </label>
            <button
              type="button"
              className="secondary"
              onClick={() =>
                editLines([{ ...blank, categoryId }, blank], 'amount-0')
              }
            >
              Split
            </button>
          </div>
        )}
        {lines.length > 0 && (
          <fieldset className="split">
            <legend>Split</legend>
            <div className="split-line split-head" aria-hidden="true">
              <span>Category</span>
              <span>Amount</span>
              <span>Note</span>
            </div>
            {lines.map((line, index) => {
              const n = index + 1
              return (
                <div className="split-line" key={index}>
                  <select
                    ref={target(`category-${index}`)}
                    aria-label={`Category, line ${n}`}
                    value={line.categoryId ?? ''}
                    onChange={(event) =>
                      setLine(index, {
                        categoryId:
                          event.target.value === ''
                            ? null
                            : Number(event.target.value),
                      })
                    }
                  >
                    <option value="">Uncategorized</option>
                    <CategoryOptions />
                  </select>
                  <input
                    ref={target(`amount-${index}`)}
                    aria-label={`Amount, line ${n}`}
                    inputMode="decimal"
                    placeholder="0.00"
                    value={line.amount}
                    onChange={(event) =>
                      setLine(index, { amount: event.target.value })
                    }
                  />
                  <input
                    aria-label={`Note, line ${n}`}
                    maxLength={DESCRIPTION_MAX}
                    value={line.note}
                    onChange={(event) =>
                      setLine(index, { note: event.target.value })
                    }
                  />
                  {/* A split has two lines at least. */}
                  {index >= 2 && (
                    <button
                      ref={target(`remove-${index}`)}
                      type="button"
                      className="secondary"
                      aria-label={`Remove line ${n}`}
                      onClick={() =>
                        editLines(
                          lines.filter((_, at) => at !== index),
                          index < lines.length - 1
                            ? `remove-${index}`
                            : 'add-line',
                        )
                      }
                    >
                      Remove
                    </button>
                  )}
                </div>
              )
            })}
            <div className="split-actions">
              {lines.length < SPLIT_LINES_MAX ? (
                <button
                  ref={target('add-line')}
                  type="button"
                  className="secondary"
                  onClick={() =>
                    editLines([...lines, blank], `category-${lines.length}`)
                  }
                >
                  Add Line
                </button>
              ) : (
                <span className="muted">
                  A split has at most {SPLIT_LINES_MAX} lines.
                </span>
              )}
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setCategoryId(lines[0]!.categoryId)
                  editLines([], 'category')
                }}
              >
                Remove Split
              </button>
            </div>
            <p role="status" className="muted">
              {total === null ? '' : splitStatus(total, lines, currency)}
            </p>
          </fieldset>
        )}
        {/* A split transaction is never a transfer. */}
        {transaction &&
          transaction.lines.length === 0 &&
          lines.length === 0 && (
            <TransferField
              transaction={transaction}
              onChanged={() => {
                onSaved()
                onClose()
              }}
            />
          )}
        <label>
          Notes
          <textarea
            rows={2}
            value={notes}
            maxLength={NOTES_MAX}
            onChange={(event) => setNotes(event.target.value)}
          />
        </label>
        <ErrorText message={problem} />
        <div className="actions">
          {transaction && (
            <button
              type="button"
              className="secondary destructive"
              onClick={() => setDeleting(true)}
            >
              Delete…
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy}>
            {action}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
