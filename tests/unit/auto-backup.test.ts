// Automatic backups (D057): each lock saves the vault to the folder the user
// chose, as a backup made by hand, sealed under the key its password derived
// at the open. A lock with no change saves none; the folder keeps the newest
// 20 of the vault's own files; a failure deletes no earlier one and the next
// open says why.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Handle } from '../../src/main/dispatch'
import { createAccount } from '../../src/main/ledger/accounts'
import { createTransaction } from '../../src/main/ledger/transactions'
import { handlePasswordChange } from '../../src/main/password-change'
import { deriveHere } from '../../src/main/vault/kdf'
import { newRecoveryKey } from '../../src/main/vault/recovery'
import { Vault } from '../../src/main/vault/vault'
import type { AutoBackupFailure } from '../../src/shared/backup'
import type { Channel, Payload, Results } from '../../src/shared/ipc'
import { mainServices } from '../support/services'
import { tempDirs } from '../support/temp-dir'
import { FAST, NEW, OLD } from '../support/vault'

/**
 * Writes fail as on a full drive, or keep other bytes than were written;
 * removals fail as Windows fails them while another program holds a file.
 */
const injected = vi.hoisted(() => ({
  full: false,
  altered: false,
  held: false,
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args)
      if (injected.full) {
        Object.assign(handle, {
          writeFile: () =>
            Promise.reject(
              Object.assign(new Error('no space left'), { code: 'ENOSPC' }),
            ),
        })
      }
      if (injected.altered) {
        const writeFile = handle.writeFile.bind(handle)
        Object.assign(handle, {
          writeFile: (bytes: Uint8Array) => {
            const kept = Buffer.from(bytes)
            kept[kept.length - 1]! ^= 1
            return writeFile(kept)
          },
        })
      }
      return handle
    },
    rm: (...args: Parameters<typeof actual.rm>) =>
      injected.held
        ? Promise.reject(
            Object.assign(new Error('resource busy'), { code: 'EBUSY' }),
          )
        : actual.rm(...args),
  }
})

const newDir = tempDirs('ledger-auto-')
const vaults: Vault[] = []
// Vitest runs this before the hook that removes the directories, which
// Windows refuses while a vault holds its database open.
afterEach(async () => {
  for (const vault of vaults.splice(0)) await lock(vault)
  Object.assign(injected, { full: false, altered: false, held: false })
  vi.useRealTimers()
})

function vaultAt(root: string, checkpoint?: (step: string) => void) {
  const vault = new Vault(root, { derive: deriveHere, kdf: FAST, checkpoint })
  vaults.push(vault)
  return vault
}

/** An open vault made under OLD, and an empty folder. */
async function setUp(
  recoveryKey: string | null = null,
  checkpoint?: (step: string) => void,
) {
  const vault = vaultAt(newDir(), checkpoint)
  expect(await vault.create(OLD, recoveryKey)).toEqual({ ok: true })
  return { vault, folder: newDir() }
}

/** Turns automatic backups on in the folder, as Choose Folder does. */
async function turnOn(vault: Vault, folder: string) {
  const { setAutoBackupFolder } =
    await import('../../src/main/vault/auto-backup')
  setAutoBackupFolder(vault.database(), folder)
}

let made = 0
/** A change to the ledger: a new account. */
const change = (vault: Vault) =>
  createAccount(vault.database(), {
    name: `Fake ${++made}`,
    type: 'cash',
    currency: 'AUD',
    openingBalanceCents: 0,
  })

/** Locks, and waits for the backup the lock started. */
async function lock(vault: Vault) {
  vault.lock()
  await vault.backedUp()
}

async function unlock(vault: Vault, password = OLD) {
  expect(await vault.unlock(password)).toEqual({ ok: true })
}

const NAME =
  /^Local Ledger ([0-9A-Z]{8}) (\d{6}) \d{4}-\d\d-\d\d \d{4}\.llbackup$/

/** The numbers of the folder's automatic backups, in order. */
const numbers = (folder: string, tag?: string) =>
  readdirSync(folder)
    .map((name) => NAME.exec(name))
    .flatMap((match) => (match && (!tag || match[1] === tag) ? match[2] : []))
    .map(Number)
    .sort((a, b) => a - b)

/** The name of the automatic backup with this number. */
const named = (folder: string, number: number) =>
  readdirSync(folder).find((name) => Number(NAME.exec(name)?.[2]) === number)!

const newest = (folder: string) =>
  readFileSync(join(folder, named(folder, Math.max(...numbers(folder)))))

/** Copies backup 1 as numbers 2 to 20, so the folder keeps no more. */
function fill(folder: string) {
  const first = named(folder, 1)
  for (let number = 2; number <= 20; number++)
    copyFileSync(
      join(folder, first),
      join(
        folder,
        first.replace(' 000001 ', ` ${String(number).padStart(6, '0')} `),
      ),
    )
}

/**
 * What a backup holds, checked as a restore checks it with the password,
 * or why it does not open.
 */
async function opened(file: Buffer, password: string) {
  const checker = vaultAt(newDir())
  const checked = await checker.checkBackup(file, password)
  if (!checked.ok) return checked.reason
  checker.discardBackup(checked.staged)
  return checked.staged.summary
}

it('a lock saves a backup that opens with the password and holds the ledger', async () => {
  const { vault, folder } = await setUp()
  await turnOn(vault, folder)
  const { id } = change(vault) as { id: number }
  createTransaction(vault.database(), {
    accountId: id,
    date: '2026-05-01',
    amountCents: -1250,
    description: 'Fake Groceries',
    categoryId: null,
    notes: '',
    lines: [],
  })
  expect(vault.lock()).toBe(true)
  // Nothing is written before lock() returns.
  expect(readdirSync(folder)).toEqual([])
  await vault.backedUp()
  expect(readdirSync(folder)).toEqual([expect.stringMatching(NAME)])
  expect(numbers(folder)).toEqual([1])
  expect(await opened(newest(folder), OLD)).toEqual({
    accounts: 1,
    transactions: 1,
    lastDate: '2026-05-01',
  })
  if (process.platform !== 'win32') {
    const [name] = readdirSync(folder)
    expect(statSync(join(folder, name!)).mode & 0o777).toBe(0o600)
  }
})

it('a lock with no change since the newest backup saves none', async () => {
  const { vault, folder } = await setUp()
  await turnOn(vault, folder)
  change(vault)
  await lock(vault)
  await unlock(vault)
  expect(await vault.lastBackup).toMatchObject({ ok: true })
  await lock(vault)
  expect(numbers(folder)).toEqual([1])
  await unlock(vault)
  change(vault)
  await lock(vault)
  expect(numbers(folder)).toEqual([1, 2])
})

it('keeps the newest 20 of its own backups and touches no other file', async () => {
  const { vault, folder } = await setUp()
  await turnOn(vault, folder)
  change(vault)
  await lock(vault)
  const tag = NAME.exec(named(folder, 1))![1]!
  // Copies the user made, as Finder, Explorer and GNOME Files name them, or
  // renamed by hand.
  const copies = [' copy', ' - Copy', ' (copy)', ' keep before tax'].map(
    (suffix) => named(folder, 1).replace('.llbackup', `${suffix}.llbackup`),
  )
  const others = [
    `Local Ledger ${tag === 'ZZZZZZZZ' ? 'YYYYYYYY' : 'ZZZZZZZZ'} 000001 2026-01-01 0900.llbackup`,
    'Local Ledger 2026-12-18.llbackup',
    'notes.txt',
    ...copies,
    `${copies[0]}.0123456789ab.tmp`,
  ]
  for (const name of others) writeFileSync(join(folder, name), 'fake')
  for (let lock_ = 2; lock_ <= 23; lock_++) {
    await unlock(vault)
    change(vault)
    await lock(vault)
  }
  expect(numbers(folder, tag)).toEqual(
    Array.from({ length: 20 }, (_, index) => index + 4),
  )
  for (const name of others)
    expect(readFileSync(join(folder, name), 'utf8')).toBe('fake')
  expect(await opened(newest(folder), OLD)).toMatchObject({ accounts: 23 })
}, 30_000)

it('numbers backups in order whatever the clock says, and removes the oldest', async () => {
  const { vault, folder } = await setUp()
  await turnOn(vault, folder)
  change(vault)
  await lock(vault)
  // Nineteen more that a later clock wrote.
  for (let number = 2; number <= 20; number++)
    copyFileSync(
      join(folder, named(folder, 1)),
      join(
        folder,
        named(folder, 1).replace(
          / 000001 .*$/,
          ` ${String(number).padStart(6, '0')} 2099-01-01 0900.llbackup`,
        ),
      ),
    )
  await unlock(vault)
  change(vault)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.now() - 60 * 60 * 1000)
  await lock(vault)
  expect(numbers(folder)).toEqual(
    Array.from({ length: 20 }, (_, index) => index + 2),
  )
  expect(named(folder, 21)).not.toContain('2099')
  expect(await opened(newest(folder), OLD)).toMatchObject({ accounts: 2 })
})

it('a backup cut off before the old ones go leaves 21 that open, and the next lock 20', async () => {
  let crash = false
  const { vault, folder } = await setUp(null, (step) => {
    if (crash && step === 'automatic backup written') throw new Error('crash')
  })
  await turnOn(vault, folder)
  change(vault)
  await lock(vault)
  fill(folder)
  await unlock(vault)
  change(vault)
  crash = true
  await lock(vault)
  expect(numbers(folder)).toHaveLength(21)
  for (const number of numbers(folder)) {
    const file = readFileSync(join(folder, named(folder, number)))
    expect(await opened(file, OLD)).toMatchObject({ transactions: 0 })
  }
  crash = false
  await unlock(vault)
  change(vault)
  await lock(vault)
  expect(numbers(folder)).toEqual(
    Array.from({ length: 20 }, (_, index) => index + 3),
  )
}, 30_000)

// A read-only folder refuses writes, but not to root, and Windows has none.
const failures: AutoBackupFailure[] = ['missing', 'full']
if (process.platform !== 'win32' && process.getuid?.() !== 0)
  failures.push('unwritable')
it.each(failures)(
  'a backup that cannot be saved (%s) deletes nothing, leaves no temporary file, and the unlock says why',
  async (reason) => {
    const { vault, folder } = await setUp()
    await turnOn(vault, folder)
    change(vault)
    await lock(vault)
    // A save that went on would remove the oldest.
    fill(folder)
    await unlock(vault)
    change(vault)
    const kept = join(newDir(), 'kept')
    if (reason === 'missing') renameSync(folder, kept)
    if (reason === 'unwritable') chmodSync(folder, 0o555)
    if (reason === 'full') injected.full = true
    const shown = reason === 'missing' ? kept : folder
    const before = readdirSync(shown)
    try {
      expect(vault.lock()).toBe(true)
      expect(vault.state).toBe('locked')
      await vault.backedUp()
      expect(readdirSync(shown)).toEqual(before)
      expect(existsSync(folder)).toBe(reason !== 'missing')
      await unlock(vault)
      expect(await vault.lastBackup).toEqual({ ok: false, reason })
      expect(readdirSync(shown)).toEqual(before)
    } finally {
      if (reason === 'unwritable') chmodSync(folder, 0o755)
    }
  },
)

it('a backup saved while an old one cannot be removed counts as saved, and the next save removes it', async () => {
  const { vault, folder } = await setUp()
  await turnOn(vault, folder)
  change(vault)
  await lock(vault)
  fill(folder)
  await unlock(vault)
  change(vault)
  injected.held = true
  expect(await vault.backUp()).toEqual({ ok: true, date: expect.any(String) })
  expect(numbers(folder)).toEqual(
    Array.from({ length: 21 }, (_, index) => index + 1),
  )
  injected.held = false
  change(vault)
  await lock(vault)
  expect(numbers(folder)).toEqual(
    Array.from({ length: 20 }, (_, index) => index + 3),
  )
})

it('a newest backup that cannot be read does not stop the next one', async () => {
  const { vault, folder } = await setUp()
  await turnOn(vault, folder)
  change(vault)
  await lock(vault)
  // A folder in its place reads as an offline cloud file does: not at all.
  mkdirSync(join(folder, named(folder, 1).replace(' 000001 ', ' 000002 ')))
  await unlock(vault)
  expect(await vault.lastBackup).toEqual({ ok: true, date: expect.any(String) })
  expect(numbers(folder)).toEqual([1, 2, 3])
  expect(await opened(newest(folder), OLD)).toMatchObject({ accounts: 1 })
})

it('a backup that does not read back is removed, and is not saved', async () => {
  const { vault, folder } = await setUp()
  await turnOn(vault, folder)
  change(vault)
  await lock(vault)
  await unlock(vault)
  change(vault)
  injected.altered = true
  expect(await vault.backUp()).toEqual({ ok: false, reason: 'failed' })
  expect(readdirSync(folder)).toEqual([named(folder, 1)])
  injected.altered = false
  await lock(vault)
  expect(numbers(folder)).toEqual([1, 2])
  expect(await opened(newest(folder), OLD)).toMatchObject({ accounts: 2 })
})

it.each([
  [
    'an unlock',
    OLD,
    async (vault: Vault) => {
      await lock(vault)
      await unlock(vault)
    },
  ],
  ['a create', OLD, async () => {}],
  [
    'a password change',
    NEW,
    async (vault: Vault) => {
      expect(await vault.changePassword(OLD, NEW, newRecoveryKey())).toEqual({
        ok: true,
      })
    },
  ],
  [
    'a recovery',
    NEW,
    async (vault: Vault, key: string) => {
      await lock(vault)
      expect(await vault.recover(key, NEW)).toEqual({ ok: true })
    },
  ],
  [
    'a new recovery key',
    OLD,
    async (vault: Vault) => {
      expect(await vault.setRecoveryKey(OLD, newRecoveryKey())).toEqual({
        ok: true,
      })
    },
  ],
  [
    'a restore from Settings',
    OLD,
    async (vault: Vault, _key: string, backup: Buffer) => {
      const checked = await vault.checkBackup(backup, NEW)
      if (!checked.ok) throw new Error(checked.reason)
      expect(await vault.restore(checked.staged, OLD, null)).toEqual({
        ok: true,
      })
    },
  ],
  [
    'a restore from the locked page',
    NEW,
    async (vault: Vault, _key: string, backup: Buffer) => {
      await lock(vault)
      const checked = await vault.checkBackup(backup, NEW)
      if (!checked.ok) throw new Error(checked.reason)
      expect(await vault.restore(checked.staged, null, null)).toEqual({
        ok: true,
      })
    },
  ],
] as const)(
  'after %s, the lock saves a backup that opens with the password it set',
  async (_path, password, path) => {
    // A backup under NEW, for the restores.
    const source = vaultAt(newDir())
    await source.create(NEW, null)
    const backup = await source.backup(NEW)
    if (!backup.ok) throw new Error(backup.reason)
    source.lock()

    const key = newRecoveryKey()
    const { vault, folder } = await setUp(key)
    await path(vault, key, backup.file)
    expect(vault.state).toBe('unlocked')
    await turnOn(vault, folder)
    change(vault)
    await lock(vault)
    expect(numbers(folder)).toEqual([1])
    expect(await opened(newest(folder), password)).toMatchObject({
      accounts: 1,
    })
    if (password !== OLD)
      expect(await opened(newest(folder), OLD)).toBe('wrong-password')
  },
  // Several key derivations each, which a busy machine slows past 5 s.
  30_000,
)

it('a restored vault saves a series of its own and never removes the files of the vault it came from', async () => {
  const { vault: original, folder } = await setUp()
  await turnOn(original, folder)
  change(original)
  const backup = await original.backup(OLD)
  if (!backup.ok) throw new Error(backup.reason)
  const restored = vaultAt(newDir())
  const checked = await restored.checkBackup(backup.file, OLD)
  if (!checked.ok) throw new Error(checked.reason)
  expect(await restored.restore(checked.staged, null, null)).toEqual({
    ok: true,
  })
  await restored.backedUp()

  // Both vaults save to the one folder, each past what the folder keeps.
  const saved = new Map<Vault, string[]>([
    [original, []],
    [restored, []],
  ])
  for (let round = 0; round <= 20; round++) {
    for (const [vault, names] of saved) {
      if (vault.state === 'locked') await unlock(vault)
      await vault.backedUp()
      change(vault)
      const before = new Set(readdirSync(folder))
      await lock(vault)
      names.push(...readdirSync(folder).filter((name) => !before.has(name)))
    }
  }
  for (const names of saved.values()) {
    const kept = names.slice(-20)
    expect(kept.filter((name) => !existsSync(join(folder, name)))).toEqual([])
  }
  const tags = [...saved.values()].map((names) => NAME.exec(names[0]!)![1])
  expect(new Set(tags).size).toBe(2)
}, 30_000)

/** The automatic backup channels and the notice, as the page calls them. */
async function channelsOf(vault: Vault, folder: () => string) {
  const { handleAutoBackup } = await import('../../src/main/backup/auto')
  const handlers = new Map<Channel, (payload: never) => unknown>()
  const handle: Handle = (channel, handler) =>
    handlers.set(channel, handler as (payload: never) => unknown)
  handlePasswordChange(
    vault,
    handle,
    handleAutoBackup(
      vault,
      mainServices({ openFolder: async () => folder() }),
      handle,
    ),
  )
  return <C extends Channel>(channel: C, payload?: Payload<C>) =>
    handlers.get(channel)!(payload as never) as Promise<Results[C]>
}

it('refuses a folder inside the user data directory', async () => {
  const { vault, folder } = await setUp()
  const inside = join(vault.root, 'backups')
  mkdirSync(inside)
  let chosen = inside
  const call = await channelsOf(vault, () => chosen)
  expect(await call('backup:auto-choose')).toEqual({
    ok: false,
    reason: 'inside',
  })
  // A name that starts with two dots is still inside.
  const dots = join(vault.root, '..backups')
  mkdirSync(dots)
  for (chosen of [vault.root, dots])
    expect(await call('backup:auto-choose')).toEqual({
      ok: false,
      reason: 'inside',
    })
  expect(await call('backup:auto')).toEqual({ folder: null, last: null })
  expect(readdirSync(inside)).toEqual([])
  expect(readdirSync(dots)).toEqual([])

  chosen = folder
  expect(await call('backup:auto-choose')).toEqual({ ok: true })
  expect(await call('backup:auto')).toEqual({
    folder,
    last: { ok: true, date: expect.any(String) },
  })
  expect(numbers(folder)).toEqual([1])
})

it('a restored backup that names a folder inside the user data directory leaves automatic backups off', async () => {
  const { vault } = await setUp()
  const inside = join(vault.root, 'backups')
  mkdirSync(inside)
  // Another vault's backup, whose folder is inside this one's directory.
  const source = vaultAt(newDir())
  await source.create(OLD, null)
  await turnOn(source, inside)
  const backup = await source.backup(OLD)
  if (!backup.ok) throw new Error(backup.reason)
  await lock(source)
  const before = readdirSync(inside)

  await lock(vault)
  const checked = await vault.checkBackup(backup.file, OLD)
  if (!checked.ok) throw new Error(checked.reason)
  expect(await vault.restore(checked.staged, null, null)).toEqual({
    ok: true,
  })
  const call = await channelsOf(vault, () => inside)
  expect(await call('backup:auto')).toEqual({ folder: null, last: null })
  change(vault)
  await lock(vault)
  expect(readdirSync(inside)).toEqual(before)
})

it('the first page after an open hears that its backup failed, and is offered backups once', async () => {
  const { vault, folder } = await setUp()
  const call = await channelsOf(vault, () => folder)
  expect(await call('vault:take-notice')).toBe('auto-backup-offer')
  expect(await call('vault:take-notice')).toBeNull()
  await lock(vault)
  await unlock(vault)
  expect(await call('vault:take-notice')).toBeNull()

  expect(await call('backup:auto-choose')).toEqual({ ok: true })
  change(vault)
  await lock(vault)
  const moved = join(newDir(), 'moved')
  renameSync(folder, moved)
  await unlock(vault)
  expect(await call('vault:take-notice')).toBe('auto-backup-failed')
  expect(await call('backup:auto')).toEqual({
    folder,
    last: { ok: false, reason: 'missing' },
  })
  expect(await call('backup:auto-off')).toBeUndefined()
  expect(await call('backup:auto')).toEqual({ folder: null, last: null })
  expect(numbers(moved)).toEqual([1, 2])
})
