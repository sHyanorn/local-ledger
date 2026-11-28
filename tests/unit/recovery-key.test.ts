// The recovery key's text and its record in vault.json: a record seals the
// data key for one generation, a damaged one is told from a wrong key, and
// it never stops the password from opening the vault.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deriveHere } from '../../src/main/vault/kdf'
import {
  newRecoveryKey,
  openRecovery,
  readRecovery,
  recoveryJson,
  sealRecovery,
} from '../../src/main/vault/recovery'
import { Vault } from '../../src/main/vault/vault'
import {
  readVaultFile,
  serializeVaultFile,
} from '../../src/main/vault/vault-file'
import {
  RECOVERY_ALPHABET,
  isRecoveryKey,
  readRecoveryKey,
} from '../../src/shared/recovery-key'
import { FAST, PASSWORD } from '../support/vault'
import { tempDirs } from '../support/temp-dir'

const KEY = 'ABCDE-FGHJK-MNPQR-STVWX-YZ0129'
const text = (bytes: Uint8Array | null) =>
  bytes && Buffer.from(bytes).toString('ascii')

describe('a recovery key', () => {
  it('is 26 characters of the alphabet in five groups, every character in use', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 200; i++) {
      const key = newRecoveryKey()
      expect(key).toMatch(
        /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}-[0-9A-HJKMNP-TV-Z]{6}$/,
      )
      for (const char of key.replaceAll('-', '')) seen.add(char)
    }
    expect([...seen].sort().join('')).toBe(RECOVERY_ALPHABET)
  })

  it('reads with any case, spacing and hyphens, O as 0 and I and L as 1', () => {
    const canonical = 'ABCDEFGHJKMNPQRSTVWXYZ0129'
    expect(text(readRecoveryKey(KEY))).toBe(canonical)
    expect(text(readRecoveryKey(' abcde fghjk\tmnpqr-stvwx yz0129 '))).toBe(
      canonical,
    )
    expect(text(readRecoveryKey('ABCDE-FGHJK-MNPQR-STVWX-YZOI2L'))).toBe(
      'ABCDEFGHJKMNPQRSTVWXYZ0121',
    )
  })

  it('refuses U, any other character, and any other length', () => {
    for (const refused of [
      'ABCDE-FGHJK-MNPQR-STVWX-YZ012U',
      'ABCDE-FGHJK-MNPQR-STVWX-YZ012!',
      'ABCDE-FGHJK-MNPQR-STVWX-YZ01É9',
      'ABCDE-FGHJK-MNPQR-STVWX-YZ012',
      'ABCDE-FGHJK-MNPQR-STVWX-YZ01299',
      '',
    ]) {
      expect(readRecoveryKey(refused), refused).toBeNull()
      expect(isRecoveryKey(refused)).toBe(false)
    }
    expect(isRecoveryKey(KEY)).toBe(true)
  })
})

describe('a recovery record', () => {
  const dataKey = Buffer.alloc(32, 7)
  const sealed = () =>
    sealRecovery(readRecoveryKey(KEY)!, dataKey, 4, deriveHere, FAST)

  it('opens with its key for its generation, and not with another key', async () => {
    const record = await sealed()
    expect(
      await openRecovery(readRecoveryKey(KEY)!, record, 4, deriveHere),
    ).toEqual(dataKey)
    const other = readRecoveryKey('ABCDE-FGHJK-MNPQR-STVWX-YZ0128')!
    expect(await openRecovery(other, record, 4, deriveHere)).toBeNull()
    expect(
      await openRecovery(readRecoveryKey(KEY)!, record, 5, deriveHere),
    ).toBeNull()
  })

  it('consumes the key bytes it is given', async () => {
    const key = readRecoveryKey(KEY)!
    await sealRecovery(key, dataKey, 4, deriveHere, FAST)
    expect(key.every((byte) => byte === 0)).toBe(true)
  })

  it('reads back whole, and as damaged when its check does not match', async () => {
    const record = await sealed()
    const json = recoveryJson(4, record)
    expect(readRecovery(undefined, 4)).toEqual({ state: 'none' })
    expect(readRecovery(json, 4)).toEqual({ state: 'whole', record })
    // Another generation, a flipped bit, a missing or odd field.
    expect(readRecovery(json, 5)).toEqual({ state: 'damaged' })
    const flipped = Buffer.from(json.key.sealed, 'base64')
    flipped[3]! ^= 1
    for (const damaged of [
      { ...json, key: { ...json.key, sealed: flipped.toString('base64') } },
      { ...json, check: undefined },
      { ...json, extra: 1 },
      'not a record',
      null,
    ]) {
      expect(readRecovery(damaged, 4)).toEqual({ state: 'damaged' })
    }
  })
})

describe('vault.json with a recovery field', () => {
  const newDir = tempDirs('ledger-recovery-')
  let root: string
  let path: string
  beforeEach(() => {
    root = newDir()
    path = join(root, 'vault', 'vault.json')
  })
  const vault = () => new Vault(root, { derive: deriveHere, kdf: FAST })
  /** A new vault, locked, so its database file is closed. */
  async function created(): Promise<void> {
    const made = vault()
    await made.create(PASSWORD, null)
    made.lock()
  }

  /** The current vault.json with its recovery field set and its check removed. */
  function rewrite(recovery: unknown): void {
    const json = JSON.parse(readFileSync(path, 'utf8')) as Record<
      string,
      unknown
    >
    writeFileSync(
      path,
      `${JSON.stringify({ ...json, recovery, check: undefined }, null, 2)}\n`,
    )
  }

  it('without one is byte for byte what earlier versions write', () => {
    // From the serializer at b2391ad, before the field existed.
    const before =
      '{\n  "version": 1,\n  "generation": 3,\n  "kdf": {\n    "algorithm": "argon2id",\n    "memoryKiB": 65536,\n    "iterations": 3,\n    "parallelism": 4,\n    "salt": "AQEBAQEBAQEBAQEBAQEBAQ=="\n  },\n  "key": {\n    "nonce": "AgICAgICAgICAgIC",\n    "sealed": "AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMD"\n  },\n  "check": "WdlHH6Z4LW8DSkegp4vkkjCevUPZbJBdu6HpA07KRtY="\n}\n'
    const file = {
      generation: 3,
      kdf: {
        memoryKiB: 65536,
        iterations: 3,
        parallelism: 4,
        salt: Buffer.alloc(16, 1),
      },
      key: { nonce: Buffer.alloc(12, 2), sealed: Buffer.alloc(48, 3) },
    }
    expect(serializeVaultFile(file)).toBe(before)
    expect(serializeVaultFile(readVaultFile(before)!.file)).toBe(before)
  })

  it('keeps it as it was when unlocking writes the checksum again', async () => {
    await created()
    const record = recoveryJson(
      1,
      await sealRecovery(
        readRecoveryKey(KEY)!,
        Buffer.alloc(32),
        1,
        deriveHere,
        FAST,
      ),
    )
    for (const recovery of [record, { damaged: [1, 'two', null] }]) {
      rewrite(recovery)
      const opened = vault()
      expect(await opened.unlock(PASSWORD)).toEqual({ ok: true })
      opened.lock()
      const after = readVaultFile(readFileSync(path, 'utf8'))!
      expect(after.check).toBe('matches')
      expect(after.file.recovery).toEqual(recovery)
    }
  })

  it('that is damaged leaves the password working and the vault not damaged', async () => {
    await created()
    rewrite('not a record')
    const opened = vault()
    expect(opened.state).toBe('locked')
    expect(await opened.unlock(PASSWORD)).toEqual({ ok: true })
    opened.lock()
  })

  it('nested deeper than a schema can walk is a damaged record, not a damaged vault', async () => {
    await created()
    // JSON.parse reads any depth; a recursive walk of this one throws.
    // Without a check, unlocking tries to write the file back and cannot.
    const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`
    const text = readFileSync(path, 'utf8').replace(
      /\n {2}"check": ".*"/,
      `\n  "recovery": ${deep}`,
    )
    writeFileSync(path, text)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const opened = vault()
    expect(opened.state).toBe('locked')
    expect(opened.recovery).toBe('damaged')
    expect(await opened.unlock(PASSWORD)).toEqual({ ok: true })
    opened.lock()
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('writing the vault checksum failed'),
    )
    log.mockRestore()
    expect(readFileSync(path, 'utf8')).toBe(text)
  })
})
