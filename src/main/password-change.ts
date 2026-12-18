// Changing the password or the recovery key, recovering with the key, and
// the notice that the page replacing the one that did it takes once; it is
// gone when the vault locks. A damaged recovery record is pointed out to the
// first page that asks after the vault opens, or else what `afterOpen` has
// it say.
import type { Handle } from './dispatch'
import type { Vault } from './vault/vault'
import type { Notice } from '../shared/ipc'

export function handlePasswordChange(
  vault: Vault,
  handle: Handle,
  afterOpen: () => Promise<Notice | null> = async () => null,
): void {
  let notice: Notice | null = null
  /** Whether a page has asked since the vault last opened, locked or changed. */
  let asked = false
  // A change that stands but could not reopen the database leaves the vault
  // locked, and the lock has already been announced.
  const keep = <R extends { ok: boolean }>(result: R, kept: Notice): R => {
    if (result.ok && vault.unlocked) notice = kept
    return result
  }
  handle('vault:change-password', async ({ current, next, recoveryKey }) =>
    keep(
      await vault.changePassword(current, next, recoveryKey),
      'password-changed',
    ),
  )
  handle('vault:recover', async ({ recoveryKey, password }) =>
    keep(await vault.recover(recoveryKey, password), 'password-changed'),
  )
  handle('vault:set-recovery-key', async ({ password, recoveryKey }) =>
    keep(
      await vault.setRecoveryKey(password, recoveryKey),
      'recovery-key-changed',
    ),
  )
  handle('vault:take-notice', async () => {
    // Read when asked, from the file the open vault has now.
    const first = !asked
    const taken =
      notice ??
      (first && vault.recovery === 'damaged' ? 'recovery-record-damaged' : null)
    notice = null
    asked = true
    return taken ?? (first ? afterOpen() : null)
  })
  vault.onChange(() => {
    asked = false
    if (!vault.unlocked) notice = null
  })
}
