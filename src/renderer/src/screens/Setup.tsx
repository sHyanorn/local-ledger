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
  /** Shows text in the first field and empties the second. */
  const show = (text: string) => {
    setPassword(text)
    setConfirm('')
    setSubmitted(false)
  }
  // A restore that succeeds replaces this page, and Restore makes the fields
  // unreachable, so they are emptied first.
  const restore = async () => {
    if (await flush(field.current, show)) setRestoring(true)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSubmitted(true)
    if (problem || !recoveryKey || !saved) return
    const sent = password
    if (await flush(field.current, show)) await create(sent, recoveryKey)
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
          cannot be recovered. A backup opens only with the password it was made
          under; the recovery key opens the vault on this computer or a copy of
          its folder.
        </p>
        <button type="submit" disabled={busy || !recoveryKey || !saved}>
          {busy ? 'Creating…' : 'Create Vault'}
        </button>
        <button
          type="button"
          className="link"
          onClick={() => void restore()}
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
