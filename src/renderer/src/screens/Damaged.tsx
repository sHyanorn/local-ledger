import { useState } from 'react'
import { useRecovery } from '../recovery-key'
import { RecoverDialog } from './RecoverDialog'
import { RestoreDialog } from './RestoreDialog'

export function Damaged() {
  const [restoring, setRestoring] = useState(false)
  const [recovering, setRecovering] = useState(false)
  // A whole record still opens a vault whose password seal is damaged.
  const recovery = useRecovery()
  // A dialog closes with a new page, which keeps nothing of what was typed.
  const replacePage = () => void window.ledger.page.replace('damaged')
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
        <RestoreDialog replacing={false} issueKey onClose={replacePage} />
      )}
      {recovering && <RecoverDialog onClose={replacePage} />}
    </main>
  )
}
