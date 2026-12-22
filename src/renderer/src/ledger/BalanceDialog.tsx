import { useState } from 'react'
import type { FormEvent } from 'react'
import { Dialog } from '../components/Dialog'
import { ErrorText } from '../components/ErrorText'
import { isIsoDate, isoDate } from '../../../shared/dates'
import type { Account } from '../../../shared/ledger'
import { parseAmount } from '../../../shared/money'
import { balanceText } from './format'

/** Compares the ledger's balance with one the bank gives for a day (D054). */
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
      onClose()
    } catch {
      setProblem('The balance could not be checked.')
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
