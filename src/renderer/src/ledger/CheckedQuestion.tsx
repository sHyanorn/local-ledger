import type { AccountCheck } from '../../../shared/ledger'
import { Confirm } from '../components/Dialog'
import { changeText } from './format'

/** A change the vault host asks about, and the call that makes it. */
export interface Question {
  /** The balances that would no longer match the bank's. */
  checks: AccountCheck[]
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
  action,
  confirm,
  onClose,
}: Question & { onClose: () => void }) {
  return (
    <Confirm
      title="Change a Checked Balance?"
      message={changeText(checks)}
      action={action}
      onConfirm={() => {
        onClose()
        confirm()
      }}
      onCancel={onClose}
    />
  )
}
