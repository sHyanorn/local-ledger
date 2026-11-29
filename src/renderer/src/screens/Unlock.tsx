import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useVault, type Reason } from '../store'
import { ErrorText } from '../components/ErrorText'
import { usePasswordForm } from '../password-form'
import { useRecovery } from '../recovery-key'
import { RecoverDialog } from './RecoverDialog'
import { RestoreDialog } from './RestoreDialog'

const MESSAGES: Record<Reason<'vault:unlock'> | 'failed', string | null> = {
  'wrong-password': 'Wrong password.',
  'no-vault': 'There is no vault to unlock.',
  newer: 'This vault needs a newer version of Local Ledger.',
  failed: 'The vault could not be opened. Try again.',
  // A damaged vault has a page of its own, and a lock replaces this one.
  damaged: null,
  locked: null,
}

export function Unlock() {
  const unlock = useVault((store) => store.unlock)
  const busy = useVault((store) => store.busy)
  // This page only unlocks, so its notices are unlock's.
  const notice = useVault((store) => store.notice) as
    keyof typeof MESSAGES | null
  const [password, setPassword] = useState('')
  const [restoring, setRestoring] = useState(false)
  const [recovering, setRecovering] = useState(false)
  // A damaged record counts as a key: it is offered, and says so.
  const recovery = useRecovery()
  const keyed = recovery !== null && recovery !== 'none'
  const field = useRef<HTMLInputElement>(null)
  const flush = usePasswordForm()
  // A dialog closes with a new page, which keeps nothing of what was typed;
  // the field is emptied first, since the dialog makes it unreachable.
  const replacePage = () => void window.ledger.page.replace(null)
  const open = async (dialog: (open: boolean) => void) => {
    if (await flush(field.current, setPassword)) dialog(true)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!password) return
    const sent = password
    if (await flush(field.current, setPassword)) await unlock(sent)
  }

  return (
    <main className="gate">
      <form className="panel" onSubmit={(event) => void submit(event)}>
        <h1>Local Ledger</h1>
        <label>
          Master password
          <input
            ref={field}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={busy}
            autoFocus
          />
        </label>
        <ErrorText message={notice ? MESSAGES[notice] : null} />
        <button type="submit" disabled={busy || !password}>
          {busy ? 'Unlocking…' : 'Unlock'}
        </button>
        {keyed && (
          <button
            type="button"
            className="link"
            onClick={() => void open(setRecovering)}
            disabled={busy}
          >
            Use Recovery Key…
          </button>
        )}
        <button
          type="button"
          className="link"
          onClick={() => void open(setRestoring)}
          disabled={busy}
        >
          Restore from Backup…
        </button>
      </form>
      {restoring && (
        <RestoreDialog
          replacing={false}
          locked
          issueKey={keyed}
          onClose={replacePage}
        />
      )}
      {recovering && <RecoverDialog onClose={replacePage} />}
    </main>
  )
}
