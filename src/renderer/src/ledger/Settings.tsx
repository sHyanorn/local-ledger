import { useId, useState } from 'react'
import type { Category } from '../../../shared/ledger'
import type { SettingsPlace } from '../../../shared/places'
import { useRecovery } from '../recovery-key'
import { ChangePassword } from '../screens/ChangePassword'
import { RestoreDialog } from '../screens/RestoreDialog'
import { AutoBackupSection } from './AutoBackupSection'
import { BackupDialog } from './BackupDialog'
import { CategoryDialog } from './CategoryDialog'
import { GeneralSection } from './GeneralSection'
import { ImportHistory } from './ImportHistory'
import { RecoveryKeyDialog, type KeyChange } from './RecoveryKeyDialog'
import { RulesSection } from './RulesSection'
import { categoryTree, useLedger } from './store'

type Editing = { category?: Category } | null

export function Settings() {
  const categories = useLedger((store) => store.categories)
  const place = useLedger((store) => store.place)
  const [editing, setEditing] = useState<Editing>(null)
  const [changingPassword, setChangingPassword] = useState(false)
  const [backingUp, setBackingUp] = useState(false)
  const [backedUp, setBackedUp] = useState(place === 'backed-up')
  const backupStatus = useId()
  const [restoring, setRestoring] = useState(false)
  const [changingKey, setChangingKey] = useState<KeyChange | null>(null)
  // A damaged record counts as a key, so it can be replaced or removed.
  const recovery = useRecovery()
  const keyed = recovery !== null && recovery !== 'none'

  // A form that takes passwords closes with a new page, which keeps nothing
  // of what was typed, and opens here.
  const replaceAt = (place: SettingsPlace) => () =>
    void window.ledger.page.replace(place)
  /** Focuses the button that opened the form the last page closed. */
  const returnTo =
    (...names: SettingsPlace[]) =>
    (button: HTMLButtonElement | null) => {
      if (!button || !place || !names.includes(place)) return
      button.focus()
      useLedger.setState({ place: null })
    }

  if (changingPassword) {
    return <ChangePassword onCancel={replaceAt('change-password')} />
  }

  // A top-level category counts its subcategories' transactions too, as
  // filtering by it does.
  const row = (category: Category, transactions: number, child = false) => (
    <li key={category.id} className={child ? 'child' : undefined}>
      <button
        type="button"
        className="list-item"
        onClick={() => setEditing({ category })}
      >
        <span className="name">{category.name}</span>
        <span className="muted">{transactions.toLocaleString('en-AU')}</span>
      </button>
    </li>
  )

  return (
    <div className="content">
      <header className="toolbar">
        <h1>Settings</h1>
      </header>
      <div className="scroll">
        <div className="settings">
          <GeneralSection />
          <section aria-labelledby="categories-heading">
            <div className="section-heading">
              <h2 id="categories-heading">Categories</h2>
              <button
                type="button"
                className="secondary"
                onClick={() => setEditing({})}
              >
                Add Category…
              </button>
            </div>
            <ul className="list">
              {categoryTree(categories).flatMap(({ category, children }) => [
                row(
                  category,
                  children.reduce(
                    (sum, child) => sum + child.transactionCount,
                    category.transactionCount,
                  ),
                ),
                ...children.map((child) =>
                  row(child, child.transactionCount, true),
                ),
              ])}
            </ul>
          </section>
          <RulesSection />
          <ImportHistory />
          <section aria-labelledby="security-heading">
            <h2 id="security-heading">Security</h2>
            <div className="actions start">
              <button
                ref={returnTo('back-up', 'backed-up')}
                type="button"
                className="secondary"
                // Read with the focus a new page gives it after a backup.
                aria-describedby={backupStatus}
                onClick={() => {
                  setBackedUp(false)
                  setBackingUp(true)
                }}
              >
                Back Up…
              </button>
              <button
                ref={returnTo('restore')}
                type="button"
                className="secondary"
                onClick={() => setRestoring(true)}
              >
                Restore from Backup…
              </button>
              <button
                ref={returnTo('change-password')}
                type="button"
                className="secondary"
                onClick={() => setChangingPassword(true)}
              >
                Change Master Password…
              </button>
            </div>
            <p id={backupStatus} className="muted" role="status">
              {backedUp ? 'Backup saved.' : ''}
            </p>
          </section>
          <AutoBackupSection />
          {recovery && (
            <section aria-labelledby="recovery-heading">
              <h2 id="recovery-heading">Recovery Key</h2>
              <div className="actions start">
                {keyed ? (
                  <>
                    <button
                      ref={returnTo('new-recovery-key')}
                      type="button"
                      className="secondary"
                      onClick={() => setChangingKey('new')}
                    >
                      New Recovery Key…
                    </button>
                    <button
                      ref={returnTo('remove-recovery-key')}
                      type="button"
                      className="secondary"
                      onClick={() => setChangingKey('remove')}
                    >
                      Remove Recovery Key…
                    </button>
                  </>
                ) : (
                  <button
                    ref={returnTo('create-recovery-key')}
                    type="button"
                    className="secondary"
                    onClick={() => setChangingKey('create')}
                  >
                    Create Recovery Key…
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
      {restoring && (
        <RestoreDialog
          replacing
          issueKey={keyed}
          onClose={replaceAt('restore')}
        />
      )}
      {changingKey && (
        <RecoveryKeyDialog
          change={changingKey}
          onClose={replaceAt(`${changingKey}-recovery-key`)}
        />
      )}
      {backingUp && (
        <BackupDialog
          onDone={(saved) =>
            void window.ledger.page.replace(saved ? 'backed-up' : 'back-up')
          }
        />
      )}
      {editing && (
        <CategoryDialog {...editing} onClose={() => setEditing(null)} />
      )}
    </div>
  )
}
