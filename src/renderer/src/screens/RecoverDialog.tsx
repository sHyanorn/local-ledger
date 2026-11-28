import { useState, type FormEvent } from 'react'
import type { Results } from '../../../shared/ipc'
import { Dialog } from '../components/Dialog'
import { ErrorText } from '../components/ErrorText'
import { newPasswordProblem } from '../password-rules'
import { useVault } from '../store'

const WRONG_KEY = 'Wrong recovery key.'
const FAILED = 'The password could not be changed.'

const PROBLEMS = {
  'wrong-recovery-key': WRONG_KEY,
  'record-damaged': 'The recovery key record in this vault is damaged.',
  newer: 'This vault needs a newer version of Local Ledger.',
} as const

type Refusal = Extract<Results['vault:recover'], { ok: false }>

/**
 * Sets a new master password with the recovery key, from the locked or the
 * damaged page: the key first, then the password. On success the main
 * process shows the opened vault in a new page.
 */
export function RecoverDialog({ onClose }: { onClose: () => void }) {
  const [recoveryKey, setRecoveryKey] = useState('')
  const [opened, setOpened] = useState(false)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [working, setWorking] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)

  const problem = newPasswordProblem(password, confirm)
  const message = refused ?? (submitted ? problem : null)

  const run = async (step: () => Promise<void>) => {
    setWorking(true)
    setRefused(null)
    try {
      await step()
    } catch {
      setRefused(FAILED)
    } finally {
      setWorking(false)
    }
  }

  // A damaged vault has a page of its own, which says it cannot be opened,
  // and a lock, or a vault that is already open, replaces this one.
  const refuse = ({ reason }: Refusal) => {
    if (reason === 'locked') return
    if (reason === 'damaged') {
      onClose()
      return useVault.setState({ state: 'damaged' })
    }
    setRefused(PROBLEMS[reason])
  }

  const check = (event: FormEvent) => {
    event.preventDefault()
    if (!recoveryKey) return
    // The channel takes no more; no key is that long.
    if (recoveryKey.length > 256) {
      setRecoveryKey('')
      return setRefused(WRONG_KEY)
    }
    void run(async () => {
      const result = await window.ledger.vault.checkRecoveryKey(recoveryKey)
      if (result.ok) return setOpened(true)
      setRecoveryKey('')
      refuse(result)
    })
  }

  const recover = (event: FormEvent) => {
    event.preventDefault()
    setSubmitted(true)
    setRefused(null)
    if (problem) return
    void run(async () => {
      // On success the main process replaces this page.
      const result = await window.ledger.vault.recover(recoveryKey, password)
      if (result.ok) return
      setPassword('')
      setConfirm('')
      setSubmitted(false)
      refuse(result)
    })
  }

  const close = () => {
    if (!working) onClose()
  }

  const actions = (label: string, enabled: boolean) => (
    <div className="actions">
      <button
        type="button"
        className="secondary"
        onClick={close}
        disabled={working}
      >
        Cancel
      </button>
      <button type="submit" disabled={working || !enabled}>
        {label}
      </button>
    </div>
  )

  return (
    <Dialog title="Use Recovery Key" onClose={close}>
      {!opened ? (
        <form className="form" onSubmit={check}>
          <label>
            Recovery key
            <input
              type="password"
              autoComplete="off"
              value={recoveryKey}
              onChange={(event) => setRecoveryKey(event.target.value)}
              disabled={working}
              autoFocus
            />
          </label>
          <ErrorText message={message} />
          {actions('Continue', recoveryKey !== '')}
        </form>
      ) : (
        <form className="form" onSubmit={recover} noValidate>
          <label>
            New master password
            <input
              type="password"
              autoComplete="new-password"
              placeholder="A sentence only you would know"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={working}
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
              disabled={working}
            />
          </label>
          <ErrorText message={message} />
          {actions('Set Password', true)}
        </form>
      )}
    </Dialog>
  )
}
