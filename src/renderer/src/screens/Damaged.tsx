import { useState } from 'react'
import { useRecovery } from '../recovery-key'
import { RecoverDialog } from './RecoverDialog'
import { RestoreDialog } from './RestoreDialog'

export function Damaged() {
  const [restoring, setRestoring] = useState(false)
  const [recovering, setRecovering] = useState(false)
  // A whole record still opens a vault whose password seal is damaged.
  const recovery = useRecovery()
  return (
    <main className="gate">
      <section className="panel">
        <h1>This vault cannot be opened</h1>
        <p>
          Its files are missing or damaged. Restore a backup; the damaged files
          are moved aside, not deleted.
        </p>
        <button type="button" onClick={() => setRestoring(true)}>
          Restore from Backup…
        </button>
        {recovery === 'whole' && (
          <button
            type="button"
            className="link"
            onClick={() => setRecovering(true)}
          >
            Use Recovery Key…
          </button>
        )}
      </section>
      {restoring && (
        <RestoreDialog
          replacing={false}
          issueKey
          onClose={() => setRestoring(false)}
        />
      )}
      {recovering && <RecoverDialog onClose={() => setRecovering(false)} />}
    </main>
  )
}
