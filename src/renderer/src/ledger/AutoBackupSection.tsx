import { useState } from 'react'
import { ErrorText } from '../components/ErrorText'
import { lastBackupText } from './format'
import { useLoaded } from './useLoaded'

/**
 * Where a backup goes at each lock and how the last one went, or, while
 * automatic backups are off, that changes are only on this computer.
 */
export function AutoBackupSection() {
  const { value: state, reload } = useLoaded(
    () => window.ledger.backup.auto(),
    [],
  )
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true)
    setProblem(null)
    try {
      setProblem(await action())
    } catch {
      setProblem('The setting could not be saved.')
    } finally {
      setBusy(false)
      reload()
    }
  }
  const choose = () =>
    run(async () => {
      const chosen = await window.ledger.backup.chooseFolder()
      return !chosen.ok && chosen.reason === 'inside'
        ? 'That folder is inside Local Ledger’s own data folder. Choose another.'
        : null
    })
  const turnOff = () =>
    run(async () => {
      await window.ledger.backup.turnOff()
      return null
    })

  if (!state) return null
  return (
    <section aria-labelledby="auto-backup-heading">
      <h2 id="auto-backup-heading">Automatic Backups</h2>
      <p className="muted">
        {state.folder
          ? `A backup is saved to ${state.folder} each time the vault locks; the newest 20 are kept.`
          : 'Off. Each time the vault locks, a backup can be saved to a folder you choose.'}
      </p>
      <div className="actions start">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void choose()}
        >
          Choose Folder…
        </button>
        {state.folder && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void turnOff()}
          >
            Turn Off
          </button>
        )}
      </div>
      <p className={state.folder ? 'muted' : undefined} role="status">
        {state.folder
          ? lastBackupText(state)
          : 'Changes since your last backup are only on this computer.'}
      </p>
      <ErrorText message={problem} />
    </section>
  )
}
