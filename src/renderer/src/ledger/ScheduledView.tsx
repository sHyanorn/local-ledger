import { useState } from 'react'
import { formatAmount } from '../../../shared/money'
import type { Schedule } from '../../../shared/schedules'
import { ScheduleDialog } from './ScheduleDialog'
import { nextText, postedText, repeatsText } from './scheduling'
import { useLedger } from './store'
import { useLoaded } from './useLoaded'

/** The schedules, each with when it repeats and its next date (D064). */
export function ScheduledView() {
  const accounts = useLedger((store) => store.accounts)
  const refresh = useLedger((store) => store.refresh)
  const setScheduleNotice = useLedger((store) => store.setScheduleNotice)
  const { value: schedules, failed } = useLoaded(
    () => window.ledger.schedules.list(),
    [],
  )
  const [editing, setEditing] = useState<{ schedule?: Schedule } | null>(null)
  const hasActive = accounts.some((account) => !account.archived)
  const names = new Map(accounts.map((account) => [account.id, account.name]))

  return (
    <div className="content">
      <header className="toolbar">
        <h1>Scheduled</h1>
        <div className="actions">
          <button
            type="button"
            disabled={!hasActive}
            onClick={() => setEditing({})}
          >
            Add Schedule…
          </button>
        </div>
      </header>
      {failed && <p className="empty">The schedules could not be loaded.</p>}
      {schedules && schedules.length === 0 && (
        <p className="empty">No schedules</p>
      )}
      {schedules && schedules.length > 0 && (
        <div className="table" role="table" aria-label="Schedules">
          <div className="tr head schedule" role="row">
            <span role="columnheader">Description</span>
            <span role="columnheader" className="account">
              Account
            </span>
            <span role="columnheader" className="repeats">
              Repeats
            </span>
            <span role="columnheader">Next</span>
            <span role="columnheader" className="amount">
              Amount
            </span>
          </div>
          <div role="rowgroup" className="rows">
            {schedules.map((schedule) => (
              <div
                key={schedule.id}
                role="row"
                className="tr schedule"
                onDoubleClick={() => setEditing({ schedule })}
              >
                <span role="cell">
                  <button
                    type="button"
                    className="link"
                    title={schedule.notes || undefined}
                    onClick={() => setEditing({ schedule })}
                  >
                    {schedule.description}
                  </button>
                </span>
                <span role="cell" className="account muted">
                  {names.get(schedule.accountId)}
                </span>
                <span role="cell" className="repeats">
                  {repeatsText(schedule)}
                </span>
                <span role="cell" className="date">
                  {nextText(schedule)}
                </span>
                <span
                  role="cell"
                  className={`amount${schedule.amountCents > 0 ? ' positive' : ''}`}
                >
                  {formatAmount(schedule.amountCents, schedule.currency)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {editing && (
        <ScheduleDialog
          {...editing}
          onSaved={(posted) => {
            const text = posted && postedText(posted)
            if (text) setScheduleNotice(text)
            // Reloading the ledger loads the schedules again.
            void refresh()
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  )
}
