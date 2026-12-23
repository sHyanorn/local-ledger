import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { Confirm } from '../components/Dialog'
import { DismissButton, NoticeBar } from '../components/NoticeBar'
import type { Waiting } from '../../../shared/schedules'
import { lastBackupText } from './format'
import { dropImportFile } from './importing'
import { BudgetsView } from './BudgetsView'
import { OverviewView } from './OverviewView'
import { ReportsView } from './ReportsView'
import { ScheduledView } from './ScheduledView'
import { postedText, waitingText } from './scheduling'
import { ImportView } from './ImportView'
import { Settings } from './Settings'
import { Sidebar } from './Sidebar'
import { useLedger } from './store'
import { Transactions } from './Transactions'
import { TransfersView } from './TransfersView'

/** The unlocked vault: accounts in a sidebar, the selected view beside it. */
export function Ledger() {
  const view = useLedger((store) => store.view)
  const refresh = useLedger((store) => store.refresh)
  const show = useLedger((store) => store.show)
  const setNotice = useLedger((store) => store.setNotice)
  const budgetNotice = useLedger((store) => store.budgetNotice)
  const setBudgetNotice = useLedger((store) => store.setBudgetNotice)
  const scheduleNotice = useLedger((store) => store.scheduleNotice)
  const setScheduleNotice = useLedger((store) => store.setScheduleNotice)
  const reloadFailed = useLedger((store) => store.reloadFailed)
  const setReloadFailed = useLedger((store) => store.setReloadFailed)
  const [dragging, setDragging] = useState(false)
  // Enter and leave fire for every child; count them to know when it left.
  const depth = useRef(0)

  const passwordForm = useLedger((store) => store.passwordForm)
  const carriesFile = (event: DragEvent) =>
    !passwordForm && event.dataTransfer.types.includes('Files')
  const dragEnter = (event: DragEvent) => {
    if (!carriesFile(event)) return
    depth.current++
    setDragging(true)
  }
  const dragLeave = (event: DragEvent) => {
    if (!carriesFile(event)) return
    depth.current = Math.max(0, depth.current - 1)
    if (depth.current === 0) setDragging(false)
  }
  const dragOver = (event: DragEvent) => {
    if (!carriesFile(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }
  const drop = async (event: DragEvent) => {
    if (!carriesFile(event)) return
    event.preventDefault()
    depth.current = 0
    setDragging(false)
    const file = event.dataTransfer.files[0]
    if (!file) return
    const accountId = view.name === 'transactions' ? view.accountId : null
    try {
      const dropped = await dropImportFile(file)
      if ('file' in dropped) {
        show({ name: 'import', file: dropped.file, accountId })
        return
      }
      setNotice(dropped.problem)
    } catch {
      setNotice('The file could not be opened.')
    }
    show({ name: 'transactions', accountId })
  }

  useEffect(() => {
    void refresh()
  }, [refresh])

  // The vault has just opened: add the scheduled transactions due (D064).
  // Run twice, as React does while developing, the second call finds none,
  // so only an answer with something to say replaces the notice.
  const [waiting, setWaiting] = useState<Waiting | null>(null)
  const post = useCallback(
    (confirmed: boolean) => {
      window.ledger.schedules.post(confirmed).then(
        (posted) => {
          const text = postedText(posted)
          if (text) setScheduleNotice(text)
          if (posted.added > 0) void refresh()
          setWaiting(posted.waiting ?? null)
        },
        () =>
          setScheduleNotice('The scheduled transactions could not be added.'),
      )
    },
    [refresh, setScheduleNotice],
  )
  useEffect(() => post(false), [post])

  const [passwordChanged, setPasswordChanged] = useState(false)
  const [recordDamaged, setRecordDamaged] = useState(false)
  const [backupFailed, setBackupFailed] = useState<string | null>(null)
  const [backupOffered, setBackupOffered] = useState(false)
  useEffect(() => {
    void window.ledger.vault.takeNotice().then(async (notice) => {
      if (notice === 'password-changed') setPasswordChanged(true)
      if (notice === 'recovery-record-damaged') setRecordDamaged(true)
      if (notice === 'recovery-key-changed') show({ name: 'settings' })
      if (notice === 'auto-backup-offer') setBackupOffered(true)
      if (notice === 'auto-backup-failed')
        setBackupFailed(lastBackupText(await window.ledger.backup.auto()))
    })
  }, [show])

  const ask = useLedger((store) => store.ask)
  // The menu's commands and their shortcuts.
  useEffect(
    () =>
      window.ledger.commands.on((command) => {
        const { view: current, passwordForm } = useLedger.getState()
        if (passwordForm) return
        switch (command) {
          case 'overview':
          case 'budgets':
          case 'reports':
          case 'transfers':
          case 'scheduled':
          case 'settings':
            return show({ name: command })
          case 'transactions':
            return show({ name: 'transactions', accountId: null })
          case 'new-transaction':
          case 'find':
            if (current.name !== 'transactions')
              show({ name: 'transactions', accountId: null })
            return ask(command)
        }
      }),
    [show, ask],
  )

  return (
    <div
      className="ledger"
      onDragEnter={dragEnter}
      onDragLeave={dragLeave}
      onDragOver={dragOver}
      onDrop={(event) => void drop(event)}
    >
      <Sidebar />
      <main className="main">
        <div className="view" key={view.name}>
          {view.name === 'settings' ? (
            <Settings />
          ) : view.name === 'overview' ? (
            <OverviewView />
          ) : view.name === 'reports' ? (
            <ReportsView />
          ) : view.name === 'budgets' ? (
            <BudgetsView />
          ) : view.name === 'transfers' ? (
            <TransfersView />
          ) : view.name === 'scheduled' ? (
            <ScheduledView />
          ) : view.name === 'import' ? (
            <ImportView
              key={view.file.id}
              file={view.file}
              accountId={view.accountId}
            />
          ) : (
            <Transactions accountId={view.accountId} />
          )}
        </div>
        <div aria-live="polite">
          <NoticeBar
            label="Password notice"
            message={
              passwordChanged
                ? 'Master password changed. Backups made before now still open only with the old password.'
                : null
            }
            onDismiss={() => setPasswordChanged(false)}
          />
          <NoticeBar
            label="Backup notice"
            message={backupFailed}
            onDismiss={() => setBackupFailed(null)}
          />
          {backupOffered && (
            <div
              className="suggestion"
              role="region"
              aria-label="Backup suggestion"
            >
              <p>Save a backup to a folder each time the vault locks?</p>
              <button
                type="button"
                onClick={() => {
                  setBackupOffered(false)
                  show({ name: 'settings' })
                }}
              >
                Turn On…
              </button>
              <DismissButton onClick={() => setBackupOffered(false)} />
            </div>
          )}
          <NoticeBar
            label="Recovery key notice"
            message={
              recordDamaged
                ? 'The recovery key record in this vault is damaged. Make a new recovery key in Settings.'
                : null
            }
            onDismiss={() => setRecordDamaged(false)}
          />
          <NoticeBar
            label="Reload notice"
            message={
              reloadFailed
                ? 'The ledger could not be reloaded. Some figures may be out of date.'
                : null
            }
            onDismiss={() => setReloadFailed(false)}
          />
          <NoticeBar
            label="Budget notice"
            message={budgetNotice}
            onDismiss={() => setBudgetNotice(null)}
          />
          <NoticeBar
            label="Schedule notice"
            message={scheduleNotice}
            onDismiss={() => setScheduleNotice(null)}
          />
        </div>
      </main>
      {waiting && (
        <Confirm
          {...waitingText(waiting)}
          action="Add"
          onConfirm={() => {
            setWaiting(null)
            post(true)
          }}
          onCancel={() => setWaiting(null)}
        />
      )}
      {dragging && (
        <div className="drop-target" aria-hidden="true">
          <p>Drop a bank file to import it</p>
        </div>
      )}
    </div>
  )
}
