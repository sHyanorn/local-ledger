// The notice after a password change, a recovery or a recovery key change:
// kept for the page that replaces the one that made it, and only while the
// vault that change left is open. A damaged recovery record is pointed out
// once after each unlock.
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Handle } from '../../src/main/dispatch'
import { handlePasswordChange } from '../../src/main/password-change'
import { deriveHere } from '../../src/main/vault/kdf'
import { newRecoveryKey } from '../../src/main/vault/recovery'
import { Vault } from '../../src/main/vault/vault'
import type { Channel, Payload, Results } from '../../src/shared/ipc'
import { FAST, NEW, OLD } from '../support/vault'
import { tempDirs } from '../support/temp-dir'

const newDir = tempDirs('ledger-notice-')
let root: string
beforeEach(() => {
  root = newDir()
})

/** A vault under OLD and its handlers, called as the page calls them. */
async function opened({
  checkpoint,
  recoveryKey = null,
}: {
  checkpoint?: (step: string) => void
  recoveryKey?: string | null
} = {}) {
  const vault = new Vault(root, { derive: deriveHere, kdf: FAST, checkpoint })
  await vault.create(OLD, recoveryKey)
  const handlers = new Map<Channel, (payload: never) => unknown>()
  const handle: Handle = (channel, handler) =>
    handlers.set(channel, handler as (payload: never) => unknown)
  handlePasswordChange(vault, handle)
  const call = <C extends Channel>(channel: C, payload: Payload<C>) =>
    handlers.get(channel)!(payload as never) as Promise<Results[C]>
  return { vault, call }
}
const change = { current: OLD, next: NEW, recoveryKey: null }

it('is taken once after a change', async () => {
  const { vault, call } = await opened()
  expect(await call('vault:take-notice', undefined)).toBeNull()
  expect(await call('vault:change-password', change)).toEqual({ ok: true })
  expect(await call('vault:take-notice', undefined)).toBe('password-changed')
  expect(await call('vault:take-notice', undefined)).toBeNull()
  vault.lock()
})

it('is not kept for a change that was refused', async () => {
  const { vault, call } = await opened()
  expect(
    await call('vault:change-password', {
      current: NEW,
      next: NEW,
      recoveryKey: null,
    }),
  ).toEqual({ ok: false, reason: 'wrong-password' })
  expect(await call('vault:take-notice', undefined)).toBeNull()
  vault.lock()
})

it('is gone once the vault locks', async () => {
  const { vault, call } = await opened()
  await call('vault:change-password', change)
  vault.lock()
  expect(await vault.unlock(NEW)).toEqual({ ok: true })
  expect(await call('vault:take-notice', undefined)).toBeNull()
  vault.lock()
})

it('is not kept when the change stands but left the vault locked', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const kept = join(root, 'kept.db')
  const database = join(root, 'vault', 'ledger-2.db')
  // The new database cannot be reopened right after the commit.
  const { vault, call } = await opened({
    checkpoint: (step) => {
      if (step !== 'committed') return
      cpSync(database, kept)
      rmSync(database)
    },
  })
  expect(await call('vault:change-password', change)).toEqual({ ok: true })
  log.mockRestore()
  expect(vault.unlocked).toBe(false)

  cpSync(kept, database)
  expect(await vault.unlock(NEW)).toEqual({ ok: true })
  expect(await call('vault:take-notice', undefined)).toBeNull()
  vault.lock()
})

it('is taken once after a recovery', async () => {
  const recoveryKey = newRecoveryKey()
  const { vault, call } = await opened({ recoveryKey })
  vault.lock()
  expect(await call('vault:recover', { recoveryKey, password: NEW })).toEqual({
    ok: true,
  })
  expect(await call('vault:take-notice', undefined)).toBe('password-changed')
  expect(await call('vault:take-notice', undefined)).toBeNull()
  vault.lock()
})

it('is not kept for a recovery asked by a page out of date', async () => {
  const recoveryKey = newRecoveryKey()
  const { vault, call } = await opened({ recoveryKey })
  const changes = vi.fn()
  vault.onChange(changes)
  expect(await call('vault:recover', { recoveryKey, password: NEW })).toEqual({
    ok: false,
    reason: 'locked',
  })
  expect(changes).toHaveBeenCalledWith('unlocked')
  expect(await call('vault:take-notice', undefined)).toBeNull()
  vault.lock()
  expect(await vault.unlock(OLD)).toEqual({ ok: true })
  vault.lock()
})

it('opens Settings once after a recovery key change', async () => {
  const { vault, call } = await opened()
  expect(
    await call('vault:set-recovery-key', {
      password: OLD,
      recoveryKey: newRecoveryKey(),
    }),
  ).toEqual({ ok: true })
  expect(await call('vault:take-notice', undefined)).toBe(
    'recovery-key-changed',
  )
  expect(await call('vault:take-notice', undefined)).toBeNull()
  vault.lock()
})

it('points out a damaged recovery record once after each unlock', async () => {
  const { vault, call } = await opened({ recoveryKey: newRecoveryKey() })
  expect(await call('vault:take-notice', undefined)).toBeNull()
  vault.lock()
  const path = join(root, 'vault', 'vault.json')
  const json = JSON.parse(readFileSync(path, 'utf8')) as {
    recovery: { check: string }
  }
  writeFileSync(
    path,
    JSON.stringify({ ...json, recovery: { ...json.recovery, check: 'AAAA' } }),
  )
  for (let unlock = 0; unlock < 2; unlock++) {
    expect(await vault.unlock(OLD)).toEqual({ ok: true })
    expect(await call('vault:take-notice', undefined)).toBe(
      'recovery-record-damaged',
    )
    expect(await call('vault:take-notice', undefined)).toBeNull()
    vault.lock()
  }
})
