import { useRef, useState, type FormEvent } from 'react'
import { PASSWORD_MAX, passwordLength } from '../../../shared/password'
import { Dialog } from '../components/Dialog'
import { ErrorText } from '../components/ErrorText'
import { RecoveryKey } from '../components/RecoveryKey'
import { usePasswordForm } from '../password-form'
import { useIssuedKey } from '../recovery-key'

export type KeyChange = 'create' | 'new' | 'remove'

const TITLES = {
  create: 'Create Recovery Key',
  new: 'New Recovery Key',
  remove: 'Remove Recovery Key',
} as const

const WRONG_PASSWORD = 'Wrong password.'
const FAILED = 'The recovery key could not be changed.'

/**
 * Gives the vault a recovery key, a new one, or none, under the master
 * password. On success the main process replaces this page, and the new one
 * opens Settings.
 */
export function RecoveryKeyDialog({
  change,
  onClose,
}: {
  change: KeyChange
  onClose: () => void
}) {
  const removing = change === 'remove'
  const recoveryKey = useIssuedKey(!removing)
  const [saved, setSaved] = useState(false)
  const [password, setPassword] = useState('')
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const ready = password !== '' && (removing || (recoveryKey !== null && saved))
  const field = useRef<HTMLInputElement>(null)
  const flush = usePasswordForm()

  const close = async () => {
    if (working) return
    if (await flush(field.current, setPassword)) onClose()
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!ready) return
    const sent = password
    if (!(await flush(field.current, setPassword))) return
    // No password that long was ever accepted.
    if (passwordLength(sent) > PASSWORD_MAX) return setProblem(WRONG_PASSWORD)
    setWorking(true)
    setProblem(null)
    try {
      const result = await window.ledger.vault.setRecoveryKey(
        sent,
        removing ? null : recoveryKey,
      )
      // A lock replaces this page too.
      if (result.ok || result.reason === 'locked') return
      setProblem(result.reason === 'wrong-password' ? WRONG_PASSWORD : FAILED)
    } catch {
      setProblem(FAILED)
    }
    setWorking(false)
  }

  return (
    <Dialog title={TITLES[change]} onClose={() => void close()}>
      <form className="form" onSubmit={(event) => void submit(event)}>
        {change === 'new' && (
          <p className="consequence">
            The recovery key you have now stops opening this vault.
          </p>
        )}
        {removing ? (
          <p className="consequence">
            Without a recovery key, a forgotten password cannot be recovered.
          </p>
        ) : (
          <RecoveryKey
            value={recoveryKey}
            saved={saved}
            onSaved={setSaved}
            disabled={working}
          />
        )}
        <label>
          Master password
          <input
            ref={field}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={working}
            autoFocus
          />
        </label>
        <ErrorText message={problem} />
        <div className="actions">
          <button
            type="button"
            className="secondary"
            onClick={() => void close()}
            disabled={working}
          >
            Cancel
          </button>
          <button
            type="submit"
            className={removing ? 'danger' : undefined}
            disabled={working || !ready}
          >
            {removing ? 'Remove Key' : 'Create Key'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
