import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Dialog } from '../components/Dialog'
import { ErrorText } from '../components/ErrorText'
import { isIsoDate, isoDate } from '../../../shared/dates'
import type { Account } from '../../../shared/ledger'
import { formatAmount, parseAmount } from '../../../shared/money'
import { balanceText, formatDate } from './format'
import { useLedger } from './store'

/**
 * Compares the ledger's balance with one the bank gives for a day (D054);
 * one that matches is kept, and the last kept can be removed (D066).
 */
export function BalanceDialog({
  account,
  onChecked,
  onClose,
}: {
  account: Account
  /** Given what the check found, to show on the page. */
  onChecked: (text: string) => void
  onClose: () => void
}) {
  const refresh = useLedger((store) => store.refresh)
  const balanceField = useRef<HTMLInputElement>(null)
  const [balance, setBalance] = useState('')
  const [date, setDate] = useState(() => isoDate(new Date()))
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const check = async (event: FormEvent) => {
    event.preventDefault()
    const bankCents = parseAmount(balance)
    if (bankCents === null) {
      return setProblem('Enter the balance as an amount, such as 1250.00.')
    }
    if (!isIsoDate(date)) return setProblem('Enter a date from 1900 to 2999.')
    setBusy(true)
    try {
      const result = await window.ledger.accounts.check(
        account.id,
        date,
        bankCents,
      )
      if (!result.ok) return setProblem('This account no longer exists.')
      onChecked(
        balanceText(
          { accountId: account.id, date, bankCents, ledgerCents: result.cents },
          account.currency,
        ),
      )
      void refresh()
      onClose()
    } catch {
      setProblem('The balance could not be checked.')
    } finally {
      setBusy(false)
    }
  }

  const last = account.latestCheck
  const remove = async (day: string) => {
    setProblem(null)
    setBusy(true)
    try {
      await window.ledger.accounts.removeCheck(account.id, day)
      await refresh()
      balanceField.current?.focus()
    } catch {
      setProblem('The check could not be removed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog title="Check Balance" onClose={onClose}>
      <form className="form" onSubmit={check} noValidate>
        <div className="row">
          <label>
            Bank balance
            <input
              ref={balanceField}
              inputMode="decimal"
              placeholder="0.00"
              value={balance}
              onChange={(event) => setBalance(event.target.value)}
              autoFocus
            />
          </label>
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
        </div>
        {last && (
          <div className="last-check">
            <span className="muted">
              {`Last check: ${formatDate(last.date)}, ${formatAmount(last.bankCents, account.currency)}.`}
            </span>
            <button
              type="button"
              className="secondary"
              aria-label={`Remove check of ${formatDate(last.date)}`}
              disabled={busy}
              onClick={() => void remove(last.date)}
            >
              Remove
            </button>
          </div>
        )}
        <ErrorText message={problem} />
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={busy}>
            Check
          </button>
        </div>
      </form>
    </Dialog>
  )
}
