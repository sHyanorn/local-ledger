import { useRef, useState, type FormEvent } from 'react'
import type { Results } from '../../../shared/ipc'
import { Dialog } from '../components/Dialog'
import { ErrorText } from '../components/ErrorText'
import { usePasswordForm } from '../password-form'
import { newPasswordProblem } from '../password-rules'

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
  /** The key, once the host has checked it. */
  const [opened, setOpened] = useState<string | null>(null)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [working, setWorking] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const keyField = useRef<HTMLInputElement>(null)
  const passwordField = useRef<HTMLInputElement>(null)
  const flush = usePasswordForm()

  const problem = newPasswordProblem(password, confirm)
  const message = refused ?? (submitted ? problem : null)
  /** Empties the password fields, or shows text in the first; empty fields are not a problem to report. */
  const showPassword = (text: string) => {
    setPassword(text)
    setConfirm('')
    setSubmitted(false)
  }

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
      return void window.ledger.page.replace('damaged')
    }
    setRefused(PROBLEMS[reason])
  }

  const check = async (event: FormEvent) => {
    event.preventDefault()
    if (!recoveryKey) return
    const sent = recoveryKey
    if (!(await flush(keyField.current, setRecoveryKey))) return
    // The channel takes no more; no key is that long.
    if (sent.length > 256) return setRefused(WRONG_KEY)
    await run(async () => {
      const result = await window.ledger.vault.checkRecoveryKey(sent)
      if (result.ok) return setOpened(sent)
      refuse(result)
    })
  }

  const recover = async (event: FormEvent) => {
    event.preventDefault()
    setSubmitted(true)
    setRefused(null)
    if (problem || opened === null) return
    const sent = password
    if (!(await flush(passwordField.current, showPassword))) return
    await run(async () => {
      // On success the main process replaces this page.
      const result = await window.ledger.vault.recover(opened, sent)
      if (!result.ok) refuse(result)
    })
  }

  const close = async () => {
    if (working) return
    const flushed =
      opened === null
        ? await flush(keyField.current, setRecoveryKey)
        : await flush(passwordField.current, showPassword)
    if (flushed) onClose()
  }

  const actions = (label: string, enabled: boolean) => (
    <div className="actions">
      <button
        type="button"
        className="secondary"
        onClick={() => void close()}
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
    <Dialog title="Use Recovery Key" onClose={() => void close()}>
      {opened === null ? (
        <form className="form" onSubmit={(event) => void check(event)}>
          <label>
            Recovery key
            <input
              ref={keyField}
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
        <form
          className="form"
          onSubmit={(event) => void recover(event)}
          noValidate
        >
          <label>
            New master password
            <input
              ref={passwordField}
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
