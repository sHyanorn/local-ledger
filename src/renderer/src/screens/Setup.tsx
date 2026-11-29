import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { usePasswordForm } from '../password-form'
import { newPasswordProblem } from '../password-rules'
import { useVault, type Reason } from '../store'
import { RestoreDialog } from './RestoreDialog'
import { ErrorText } from '../components/ErrorText'
import { RecoveryKey } from '../components/RecoveryKey'
import { useIssuedKey } from '../recovery-key'

const MESSAGES: Record<Reason<'vault:create'> | 'failed', string | null> = {
  exists: 'A vault already exists here.',
  failed: 'The vault could not be created. Try again.',
  // A lock replaces this page.
  locked: null,
}

export function Setup() {
  const create = useVault((store) => store.create)
  const busy = useVault((store) => store.busy)
  // This page only creates, so its notices are create's.
  const notice = useVault((store) => store.notice) as
    keyof typeof MESSAGES | null
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const recoveryKey = useIssuedKey(true)
  const [saved, setSaved] = useState(false)

  const problem = newPasswordProblem(password, confirm)
  const message = submitted && problem ? problem : notice && MESSAGES[notice]
  const field = useRef<HTMLInputElement>(null)
  const flush = usePasswordForm()

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSubmitted(true)
    if (problem || !recoveryKey || !saved) return
    const sent = password
    const flushed = await flush(field.current, (text) => {
      setPassword(text)
      setConfirm('')
      setSubmitted(false)
    })
    if (flushed) await create(sent, recoveryKey)
  }

  return (
    <main className="gate">
      <form
        className="panel"
        onSubmit={(event) => void submit(event)}
        noValidate
      >
        <h1>Create a master password</h1>
        <label>
          Master password
          <input
            ref={field}
            type="password"
            autoComplete="new-password"
            placeholder="A sentence only you would know"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={busy}
            autoFocus
          />
        </label>
        <label>
          Confirm password
          <input
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            disabled={busy}
          />
        </label>
        <ErrorText message={message} />
        <RecoveryKey
          value={recoveryKey}
          saved={saved}
          onSaved={setSaved}
          disabled={busy}
        />
        <p className="consequence">
          If you forget this password and lose your recovery key, your data
          cannot be recovered.
        </p>
        <button type="submit" disabled={busy || !recoveryKey || !saved}>
          {busy ? 'Creating…' : 'Create Vault'}
        </button>
        <button
          type="button"
          className="link"
          onClick={() => setRestoring(true)}
          disabled={busy}
        >
          Restore from Backup…
        </button>
      </form>
      {/* Closing it keeps this page: a new one would show a new recovery key. */}
      {restoring && (
        <RestoreDialog
          replacing={false}
          issueKey
          pageKey={recoveryKey}
          onClose={() => setRestoring(false)}
        />
      )}
    </main>
  )
}
