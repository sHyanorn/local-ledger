// Turning automatic backups on and off, and how the last one went (D057).
// The main process shows the folder dialog, so the page never names a path.
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import type { AutoBackupState } from '../../shared/backup'
import type { Notice } from '../../shared/ipc'
import { cleanText } from '../clean-text'
import type { Handle } from '../dispatch'
import type { MainServices } from '../services'
import {
  autoBackupTarget,
  setAutoBackupFolder,
  takeOffer,
} from '../vault/auto-backup'
import { LockedError, signalUntilChange, type Vault } from '../vault/vault'

/**
 * Registers the channels, and returns what the first page after an open
 * says: that the backup at the open failed, or, once, the offer to turn
 * automatic backups on.
 */
export function handleAutoBackup(
  vault: Vault,
  main: MainServices,
  handle: Handle,
): () => Promise<Notice | null> {
  const currentSignal = signalUntilChange(vault)
  const state = async (): Promise<AutoBackupState> => {
    const target = autoBackupTarget(vault.database())
    if (!target) return { folder: null, last: null }
    return { folder: cleanText(target.folder), last: await vault.lastBackup }
  }

  handle('backup:auto', () => state())
  handle('backup:auto-choose', async () => {
    // Throws while locked, before any dialog.
    vault.database()
    const signal = currentSignal()
    const folder = await main.openFolder()
    if (folder === null) return { ok: false, reason: 'cancelled' }
    const refused = await inside(vault.root, folder)
    if (signal.aborted) throw new LockedError()
    if (refused) return { ok: false, reason: 'inside' }
    setAutoBackupFolder(vault.database(), folder)
    await vault.backUp()
    return { ok: true }
  })
  handle('backup:auto-off', () => {
    setAutoBackupFolder(vault.database(), null)
  })

  return async () => {
    const last = await vault.lastBackup
    if (last && !last.ok) return 'auto-backup-failed'
    return vault.unlocked && takeOffer(vault.database())
      ? 'auto-backup-offer'
      : null
  }
}

/**
 * Whether the folder is the user data directory or inside it, where the
 * backups would go with the vault.
 */
async function inside(root: string, folder: string): Promise<boolean> {
  const real = (path: string) => realpath(path).catch(() => path)
  const fold = (path: string) =>
    process.platform === 'linux' ? path : path.toLowerCase()
  const path = relative(fold(await real(root)), fold(await real(folder)))
  return !path.startsWith('..') && !isAbsolute(path)
}
