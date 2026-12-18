// Automatic backups (D057): the file a backup made by hand is (D033), saved
// to a folder the user chose, at each lock and at an open whose newest
// backup does not hold the database. The data key is sealed under the key
// the password derived when the vault opened, so the file opens with that
// password. A vault's files share a random tag and are numbered; the newest
// KEEP are kept, and older ones go only once a newer one has been read back.
import { createHash, randomFillSync } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { readdir, readFile, rm, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { AutoBackupFailure, AutoBackupResult } from '../../shared/backup'
import { RECOVERY_ALPHABET } from '../../shared/recovery-key'
import { writeOwnerOnly } from '../owner-only'
import { openBackupKey, readBackup, writeBackup } from './backup'
import type { Db } from './database'
import { open } from './envelope'
import type { Checkpoint } from './files'
import { databaseName } from './layout'
import { associatedData, type VaultFile } from './vault-file'

/** How many backups of a vault the folder keeps. */
export const KEEP = 20

const KEYS = {
  folder: 'auto_backup_folder',
  tag: 'auto_backup_tag',
  offered: 'auto_backup_offered',
} as const
const TAG = /^[0-9A-Z]{8}$/

export interface AutoBackupTarget {
  folder: string
  /** Names the vault's files, so two vaults can share a folder. */
  tag: string
}

const read = (db: Db, key: string) =>
  db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(key) as
    string | undefined

const write = (db: Db, key: string, value: string) =>
  db
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, value)

/** Where the vault's automatic backups go, or null when they are off. */
export function autoBackupTarget(db: Db): AutoBackupTarget | null {
  const folder = read(db, KEYS.folder)
  const tag = read(db, KEYS.tag)
  if (!folder || !isAbsolute(folder) || !tag || !TAG.test(tag)) return null
  return { folder, tag }
}

const drawTag = () =>
  Array.from(
    randomFillSync(Buffer.alloc(8)),
    (byte) => RECOVERY_ALPHABET[byte & 31],
  ).join('')

/**
 * Turns automatic backups on in the folder, or off with null. The vault's
 * tag is drawn the first time and kept, as are the files already saved.
 */
export function setAutoBackupFolder(db: Db, folder: string | null): void {
  db.transaction(() => {
    if (folder === null) {
      db.prepare('DELETE FROM settings WHERE key = ?').run(KEYS.folder)
      return
    }
    if (!TAG.test(read(db, KEYS.tag) ?? '')) write(db, KEYS.tag, drawTag())
    write(db, KEYS.folder, folder)
    write(db, KEYS.offered, '1')
  })()
}

/**
 * Whether the folder is the user data directory or inside it, where the
 * backups would go with the vault.
 */
export function inside(root: string, folder: string): boolean {
  const real = (path: string) => {
    try {
      return realpathSync.native(path)
    } catch {
      return path
    }
  }
  const fold = (path: string) =>
    process.platform === 'linux' ? path : path.toLowerCase()
  const path = relative(fold(real(root)), fold(real(folder)))
  return !isAbsolute(path) && path.split(sep)[0] !== '..'
}

/**
 * Gives a restored database a tag of its own, so that it and the vault its
 * backup came from never remove each other's files from a shared folder,
 * and turns its automatic backups off when its folder is inside `root`,
 * the user data directory, as Choose Folder refuses one.
 */
export function newSeries(db: Db, root: string): void {
  if (read(db, KEYS.tag) !== undefined) write(db, KEYS.tag, drawTag())
  const target = autoBackupTarget(db)
  if (target && inside(root, target.folder)) setAutoBackupFolder(db, null)
}

/**
 * Whether to offer automatic backups: true once, while they are off and
 * have never been offered or turned on.
 */
export function takeOffer(db: Db): boolean {
  if (read(db, KEYS.offered) !== undefined || autoBackupTarget(db)) return false
  write(db, KEYS.offered, '1')
  return true
}

/** A backup file, and the SHA-256 of the database it holds. */
export interface Snapshot {
  file: Buffer
  sha256: Buffer
}

/**
 * The backup of the generation vault.json names, its database read as it
 * is on disk, with the data key sealed under `sealingKey`; null when that
 * key does not unseal vault.json's, so a key that does not match makes no
 * backup that would not open.
 */
export function snapshot(
  dir: string,
  file: VaultFile,
  schema: number,
  sealingKey: Buffer,
): Snapshot | null {
  const dataKey = open(sealingKey, file.key, associatedData(file))
  if (!dataKey) return null
  try {
    const database = readFileSync(join(dir, databaseName(file.generation)))
    return {
      file: writeBackup(database, schema, dataKey, sealingKey, file.kdf),
      sha256: createHash('sha256').update(database).digest(),
    }
  } finally {
    dataKey.fill(0)
  }
}

const pad = (value: number, width = 2) => String(value).padStart(width, '0')

/** Local Ledger 7K3QX9PA 000042 2026-12-18 1403.llbackup, in local time. */
export function backupName(tag: string, sequence: number, now: Date): string {
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}`
  return `Local Ledger ${tag} ${pad(sequence, 6)} ${date} ${time}.llbackup`
}

/**
 * Saves the snapshot in the folder as the next of the series, unless the
 * newest there holds the same database; one that cannot be read does not
 * hold it. The order comes from the numbers, never the clock. A new file
 * that does not read back with its key opening is removed, and the save
 * fails. Once it does, the series' files beyond the newest KEEP go, and
 * temporary files a save cut short left; one that cannot be removed stays
 * until the next save. A failure deletes no other file.
 */
export async function saveAutoBackup(
  { folder, tag }: AutoBackupTarget,
  { file, sha256 }: Snapshot,
  sealingKey: Uint8Array,
  checkpoint: Checkpoint,
): Promise<AutoBackupResult> {
  try {
    const { backups, temporary } = await series(folder, tag)
    const newest = backups[0]
    if (newest && (await holds(join(folder, newest.name), sha256))) {
      const { mtime } = await stat(join(folder, newest.name))
      return { ok: true, date: mtime.toISOString() }
    }
    const path = join(
      folder,
      backupName(tag, (newest?.sequence ?? 0) + 1, new Date()),
    )
    await writeOwnerOnly(path, file)
    if (!(await opens(path, sealingKey))) {
      // Left in place, it would stand as the newest of the series.
      await rm(path, { force: true }).catch(() => {})
      return { ok: false, reason: 'failed' }
    }
    checkpoint('automatic backup written')
    const old = [
      ...backups.slice(KEEP - 1).map(({ name }) => name),
      ...temporary,
    ]
    for (const name of old) {
      // Held open by another program; tried again at the next save.
      await rm(join(folder, name), { force: true }).catch(() => {})
    }
    return { ok: true, date: new Date().toISOString() }
  } catch (error) {
    return { ok: false, reason: failure(error) }
  }
}

/**
 * The series' backups, newest first, and its temporary files: only names
 * backupName gives, so a copy or a renamed file is never counted or removed.
 */
async function series(folder: string, tag: string) {
  const name = `^Local Ledger ${tag} (\\d{6,}) \\d{4}-\\d{2}-\\d{2} \\d{4}\\.llbackup`
  const backup = new RegExp(`${name}$`)
  const temporary = new RegExp(`${name}\\.[0-9a-f]{12}\\.tmp$`)
  const names = await readdir(folder)
  return {
    backups: names
      .flatMap((name) => {
        const match = backup.exec(name)
        return match ? [{ name, sequence: Number(match[1]) }] : []
      })
      .sort((a, b) => b.sequence - a.sequence),
    temporary: names.filter((name) => temporary.test(name)),
  }
}

/** Whether a backup file holds the database with this SHA-256. */
async function holds(path: string, sha256: Buffer): Promise<boolean> {
  const read = await readFile(path).catch(() => null)
  return (read && readBackup(read)?.header.sha256.equals(sha256)) ?? false
}

/** Whether a backup file reads back and the sealing key opens its key. */
async function opens(path: string, sealingKey: Uint8Array): Promise<boolean> {
  const read = await readFile(path).catch(() => null)
  const written = read && readBackup(read)
  const key = written && openBackupKey(written.header, sealingKey)
  key?.fill(0)
  return Boolean(key)
}

function failure(error: unknown): AutoBackupFailure {
  switch ((error as NodeJS.ErrnoException).code) {
    case 'ENOENT':
    case 'ENOTDIR':
      return 'missing'
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return 'unwritable'
    case 'ENOSPC':
    case 'EDQUOT':
      return 'full'
    default:
      return 'failed'
  }
}
