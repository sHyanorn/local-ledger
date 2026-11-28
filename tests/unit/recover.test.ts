// The recovery key at work: issued at create, replaced with each new data
// key, opening a recovery from the locked or damaged page, and replaced or
// removed from Settings (D050).
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deriveHere, type Derive } from '../../src/main/vault/kdf'
import { newRecoveryKey } from '../../src/main/vault/recovery'
import { Vault } from '../../src/main/vault/vault'
import type { VaultState } from '../../src/shared/ipc'
import { corruptVaultIndex } from '../support/corrupt'
import { FAST, NEW, OLD, recoveryKeyOpens } from '../support/vault'

const KEY = newRecoveryKey()
const OTHER_KEY = newRecoveryKey()
const WRONG_KEY = { ok: false, reason: 'wrong-recovery-key' }
const WRONG_PASSWORD = { ok: false, reason: 'wrong-password' }

let root: string
const open: Vault[] = []
const vaultAt = (dir: string, checkpoint?: (step: string) => void) => {
  const vault = new Vault(dir, { derive: deriveHere, kdf: FAST, checkpoint })
  open.push(vault)
  return vault
}
const files = (vault: Vault) => readdirSync(vault.dir).sort()
const vaultJson = (vault: Vault) =>
  JSON.parse(readFileSync(join(vault.dir, 'vault.json'), 'utf8')) as Record<
    string,
    unknown
  >
const accounts = (vault: Vault) =>
  vault.database().prepare('SELECT name FROM accounts').pluck().all()

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ledger-recover-'))
})
afterEach(() => {
  for (const vault of open.splice(0)) vault.lock()
  rmSync(root, { recursive: true, force: true })
})

/** A locked vault made with OLD and KEY, holding one fake account. */
async function locked(checkpoint?: (step: string) => void): Promise<Vault> {
  const vault = vaultAt(root, checkpoint)
  expect(await vault.create(OLD, KEY)).toEqual({ ok: true })
  vault
    .database()
    .prepare(
      "INSERT INTO accounts (name, type, currency) VALUES ('Fake Bank', 'bank', 'AUD')",
    )
    .run()
  vault.lock()
  return vault
}

describe('a recovery key from create', () => {
  it('opens the record, read in any case and spacing; another key does not', async () => {
    const vault = await locked()
    expect(vault.recovery).toBe('whole')
    expect(await recoveryKeyOpens(vault.dir, KEY)).toBe(true)
    expect(
      await vault.checkRecoveryKey(KEY.toLowerCase().replaceAll('-', ' ')),
    ).toEqual({ ok: true })
    expect(await vault.checkRecoveryKey(OTHER_KEY)).toEqual(WRONG_KEY)
    expect(await vault.checkRecoveryKey('not a key')).toEqual(WRONG_KEY)
  })

  it('is not there when none is given', async () => {
    const vault = vaultAt(root)
    await vault.create(OLD, null)
    expect(vault.recovery).toBe('none')
    expect(vaultJson(vault)).not.toHaveProperty('recovery')
    expect(await vault.checkRecoveryKey(KEY)).toEqual(WRONG_KEY)
  })
})

describe('recover', () => {
  it('sets a new password, and the key goes on working', async () => {
    const vault = await locked()
    const seen: VaultState[] = []
    vault.onChange((state) => seen.push(state))
    expect(await vault.recover(OTHER_KEY, NEW)).toEqual(WRONG_KEY)
    expect(files(vault)).toEqual(['ledger-1.db', 'vault.json'])

    expect(await vault.recover(KEY, NEW)).toEqual({ ok: true })
    expect(seen).toEqual(['unlocked'])
    expect(accounts(vault)).toEqual(['Fake Bank'])
    expect(files(vault)).toEqual(['ledger-2.db', 'vault.json'])
    vault.lock()
    expect(await vault.unlock(OLD)).toEqual(WRONG_PASSWORD)
    expect(await recoveryKeyOpens(vault.dir, KEY)).toBe(true)
    expect(await vault.unlock(NEW)).toEqual({ ok: true })
  })

  it('reports a damaged record, and the password still opens the vault', async () => {
    const vault = await locked()
    const json = vaultJson(vault)
    writeFileSync(
      join(vault.dir, 'vault.json'),
      JSON.stringify({ ...json, recovery: { kdf: 1 } }),
    )
    expect(vault.recovery).toBe('damaged')
    expect(vault.state).toBe('locked')
    expect(await vault.checkRecoveryKey(KEY)).toEqual({
      ok: false,
      reason: 'record-damaged',
    })
    expect(await vault.recover(KEY, NEW)).toEqual({
      ok: false,
      reason: 'record-damaged',
    })
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
  })

  it('opens a vault whose password seal is damaged and whose record is whole', async () => {
    const vault = await locked()
    const json = vaultJson(vault) as { key: { sealed: string } }
    const sealed = Buffer.from(json.key.sealed, 'base64')
    sealed[4]! ^= 1
    json.key.sealed = sealed.toString('base64')
    writeFileSync(join(vault.dir, 'vault.json'), JSON.stringify(json))
    expect(await vault.unlock(OLD)).toEqual({ ok: false, reason: 'damaged' })
    expect(await vault.recover(KEY, NEW)).toEqual({ ok: true })
    vault.lock()
    expect(await vault.unlock(NEW)).toEqual({ ok: true })
  })

  it('reports a vault without its database as damaged at both steps', async () => {
    const vault = await locked()
    rmSync(join(vault.dir, 'ledger-1.db'))
    const damaged = { ok: false, reason: 'damaged' }
    expect(await vault.checkRecoveryKey(KEY)).toEqual(damaged)
    expect(await vault.recover(KEY, NEW)).toEqual(damaged)
    expect(files(vault)).toEqual(['vault.json'])
  })

  it('reports a newer schema, and changes nothing', async () => {
    const vault = vaultAt(root)
    await vault.create(OLD, KEY)
    vault.database().pragma('user_version = 999')
    vault.lock()
    expect(await vault.recover(KEY, NEW)).toEqual({
      ok: false,
      reason: 'newer',
    })
    expect(files(vault)).toEqual(['ledger-1.db', 'vault.json'])
  })

  it('takes a ledger that fails integrity_check but passes quick_check', async () => {
    const vault = await locked()
    await corruptVaultIndex(vault, OLD)
    expect(await vault.recover(KEY, NEW)).toEqual({ ok: true })
    expect(accounts(vault)).toEqual(['Fake Bank'])
  })

  it('that fails before its commit leaves the vault locked, the page in place and the old secrets working', async () => {
    let armed = true
    const vault = await locked((step) => {
      if (armed && step === 'renamed') {
        armed = false
        throw new Error('disk error')
      }
    })
    const seen: VaultState[] = []
    vault.onChange((state) => seen.push(state))
    await expect(vault.recover(KEY, NEW)).rejects.toThrow('disk error')
    expect(vault.state).toBe('locked')
    expect(vault.unlocked).toBe(false)
    expect(seen).toEqual([])
    expect(await recoveryKeyOpens(vault.dir, KEY)).toBe(true)
    expect(await vault.unlock(NEW)).toEqual(WRONG_PASSWORD)
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
    expect(files(vault)).toEqual(['ledger-1.db', 'vault.json'])
  })

  it('is cancelled by a lock', async () => {
    const vault = await locked()
    const recovering = vault.recover(KEY, NEW)
    vault.lock()
    expect(await recovering).toEqual({ ok: false, reason: 'locked' })
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
  })
})

describe('a lock while the recovery key seals the new data key', () => {
  let vault: Vault
  let derivations = 0
  let lockAt = 0
  // The derivation numbered `lockAt` locks the vault first, as a lock that
  // comes while it runs; the recovery key's is the last of each operation.
  const derive: Derive = async (...args) => {
    if (++derivations === lockAt) vault.lock()
    return deriveHere(...args)
  }
  const lockOn = (derivation: number) => {
    derivations = 0
    lockAt = derivation
  }
  const locked = { ok: false, reason: 'locked' }

  beforeEach(async () => {
    vault = new Vault(root, { derive, kdf: FAST })
    open.push(vault)
    lockOn(0)
  })

  it('cancels a create, which leaves no vault', async () => {
    lockOn(2)
    expect(await vault.create(OLD, KEY)).toEqual(locked)
    expect(vault.state).toBe('new')
  })

  it.each([
    ['a password change', () => vault.changePassword(OLD, NEW, OTHER_KEY)],
    ['a new key', () => vault.setRecoveryKey(OLD, OTHER_KEY)],
    ['a recovery', () => vault.recover(KEY, NEW)],
  ])('cancels %s; the old secrets go on working', async (name, run) => {
    expect(await vault.create(OLD, KEY)).toEqual({ ok: true })
    if (name === 'a recovery') vault.lock()
    lockOn(3)
    expect(await run()).toEqual(locked)
    lockOn(0)
    expect(files(vault)).toEqual(['ledger-1.db', 'vault.json'])
    expect(await recoveryKeyOpens(vault.dir, KEY)).toBe(true)
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
  })
})

describe('a password change of a vault with a recovery key', () => {
  it('replaces the key; the old one still opens a copy of the old files', async () => {
    const vault = await locked()
    const copy = join(root, 'copy')
    cpSync(vault.dir, join(copy, 'vault'), { recursive: true })
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
    expect(await vault.changePassword(OLD, NEW, OTHER_KEY)).toEqual({
      ok: true,
    })
    vault.lock()
    expect(await vault.checkRecoveryKey(KEY)).toEqual(WRONG_KEY)
    expect(await recoveryKeyOpens(vault.dir, OTHER_KEY)).toBe(true)
    expect(await recoveryKeyOpens(vaultAt(copy).dir, KEY)).toBe(true)
  })

  it('needs a new key exactly when the vault has one', async () => {
    const vault = await locked()
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
    await expect(vault.changePassword(OLD, NEW, null)).rejects.toThrow(
      'recovery key',
    )
    const without = vaultAt(mkdtempSync(join(root, 'other-')))
    await without.create(OLD, null)
    await expect(without.changePassword(OLD, NEW, KEY)).rejects.toThrow(
      'recovery key',
    )
  })
})

describe('setRecoveryKey', () => {
  it('replaces the key under the same password', async () => {
    const vault = await locked()
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
    expect(await vault.setRecoveryKey(NEW, OTHER_KEY)).toEqual(WRONG_PASSWORD)
    expect(await vault.setRecoveryKey(OLD, OTHER_KEY)).toEqual({ ok: true })
    expect(files(vault)).toEqual(['ledger-2.db', 'vault.json'])
    vault.lock()
    expect(await vault.checkRecoveryKey(KEY)).toEqual(WRONG_KEY)
    expect(await recoveryKeyOpens(vault.dir, OTHER_KEY)).toBe(true)
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
  })

  it('removes the key, leaving vault.json as a vault without one has it', async () => {
    const vault = await locked()
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
    expect(await vault.setRecoveryKey(OLD, null)).toEqual({ ok: true })
    expect(vaultJson(vault)).not.toHaveProperty('recovery')
    expect(vault.recovery).toBe('none')
    vault.lock()
    expect(await vault.checkRecoveryKey(KEY)).toEqual(WRONG_KEY)
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
  })

  it('makes a key for a vault without one', async () => {
    const vault = vaultAt(root)
    await vault.create(OLD, null)
    expect(await vault.setRecoveryKey(OLD, KEY)).toEqual({ ok: true })
    vault.lock()
    expect(await recoveryKeyOpens(vault.dir, KEY)).toBe(true)
  })
})

describe('a restore with a recovery key', () => {
  async function backupOf(vault: Vault): Promise<Buffer> {
    const made = await vault.backup(OLD)
    if (!made.ok) throw new Error(made.reason)
    return made.file
  }
  async function staged(vault: Vault, backup: Buffer) {
    const checked = await vault.checkBackup(backup, OLD)
    if (!checked.ok) throw new Error(checked.reason)
    return checked.staged
  }

  // A restore sets the old vault aside under a name with the time to the
  // second, so each test restores once.
  it('from Settings seals the restored vault under the key the page showed', async () => {
    const vault = await locked()
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
    const backup = await backupOf(vault)
    expect(
      await vault.restore(await staged(vault, backup), OLD, OTHER_KEY),
    ).toEqual({ ok: true })
    vault.lock()
    expect(await recoveryKeyOpens(vault.dir, OTHER_KEY)).toBe(true)
    expect(await vault.checkRecoveryKey(KEY)).toEqual(WRONG_KEY)
  })

  it('from the locked page seals it under the key given', async () => {
    const vault = await locked()
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
    const backup = await backupOf(vault)
    vault.lock()
    expect(await vault.restore(await staged(vault, backup), null, KEY)).toEqual(
      { ok: true },
    )
    vault.lock()
    expect(await recoveryKeyOpens(vault.dir, KEY)).toBe(true)
  })

  it('without a key leaves the restored vault without one', async () => {
    const vault = await locked()
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
    const backup = await backupOf(vault)
    expect(await vault.restore(await staged(vault, backup), OLD, null)).toEqual(
      { ok: true },
    )
    expect(vault.recovery).toBe('none')
    expect(accounts(vault)).toEqual(['Fake Bank'])
  })
})
