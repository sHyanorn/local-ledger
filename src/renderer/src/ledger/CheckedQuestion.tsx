import type { AccountCheck, OpeningChange } from '../../../shared/ledger'
import { Confirm } from '../components/Dialog'
import { changeText, openingText } from './format'

/** A change the vault host asks about, and the call that makes it. */
export interface Question {
  /** The balances that would no longer match the bank's. */
  checks: AccountCheck[]
  /** The opening balances put back under transactions that stay (D068). */
  openings?: OpeningChange[] | undefined
  /** The label of the button that asked for the change. */
  action: string
  confirm: () => void
}

/**
 * Asks before a change moves a balance off the bank's (D066). Cancel goes
 * back to what was being changed, as it was.
 */
export function CheckedQuestion({
  checks,
  openings = [],
  action,
  confirm,
  onClose,
}: Question & { onClose: () => void }) {
  return (
    <Confirm
      title={
        checks.length > 0
          ? 'Change a Checked Balance?'
          : openings.some(({ fromCents, toCents }) => fromCents !== toCents)
            ? 'Change the Opening Balance?'
            : 'Change the Balance?'
      }
      message={[changeText(checks), openingText(openings, checks)]
        .filter(Boolean)
        .join(' ')}
      action={action}
      onConfirm={() => {
        onClose()
        confirm()
      }}
      onCancel={onClose}
    />
  )
}
