// The recovery key: a random key, shown once, that seals the data key a
// second time. Its record in vault.json has a salt, a nonce and a checksum of
// its own, so a damaged record leaves the password working (D049).
import { createHash, randomFillSync } from 'node:crypto'
import { z } from 'zod'
import {
  RECOVERY_ALPHABET,
  RECOVERY_KEY_LENGTH,
} from '../../shared/recovery-key'
import { open, seal } from './envelope'
import type { Sealed } from './envelope'
import { SALT_BYTES } from './kdf'
import type { Derive, KdfParams } from './kdf'
import { kdfJson, kdfSchema, sealedSchema } from './vault-file'

export interface RecoveryRecord {
  kdf: KdfParams & { salt: Buffer }
  key: Sealed
}

/** How vault.json's recovery field stands. */
export type Recovery =
  | { state: 'none' }
  | { state: 'damaged' }
  | { state: 'whole'; record: RecoveryRecord }

const recordSchema = z.strictObject({
  kdf: kdfSchema,
  key: sealedSchema,
  check: z.string(),
})

/** A new key, as the user writes it down: XXXXX-XXXXX-XXXXX-XXXXX-XXXXXX. */
export function newRecoveryKey(): string {
  const bytes = randomFillSync(Buffer.alloc(RECOVERY_KEY_LENGTH))
  // 256 is a multiple of 32, so the low five bits of a random byte are
  // uniform: 26 characters carry 130 random bits.
  const chars = Array.from(bytes, (byte) => RECOVERY_ALPHABET[byte & 31])
  bytes.fill(0)
  return [0, 5, 10, 15, 20]
    .map((start) => chars.slice(start, start === 20 ? undefined : start + 5))
    .map((group) => group.join(''))
    .join('-')
}

/**
 * Authenticated with the record's sealed key, as the password seal's header
 * is with its own; the first line keeps the two seals apart.
 */
export function recoveryAssociatedData(
  generation: number,
  kdf: RecoveryRecord['kdf'],
): Buffer {
  return Buffer.from(
    [
      'local-ledger recovery v1',
      generation,
      'argon2id',
      kdf.memoryKiB,
      kdf.iterations,
      kdf.parallelism,
      kdf.salt.toString('base64'),
    ].join('\n'),
  )
}

/** SHA-256 that tells a damaged record from a wrong key, as D041's does. */
function checksum(generation: number, { kdf, key }: RecoveryRecord): string {
  return createHash('sha256')
    .update(recoveryAssociatedData(generation, kdf))
    .update(key.nonce)
    .update(key.sealed)
    .digest('base64')
}

/** The record of vault.json's recovery field, as read for its generation. */
export function readRecovery(value: unknown, generation: number): Recovery {
  if (value === undefined) return { state: 'none' }
  const parsed = recordSchema.safeParse(value)
  if (!parsed.success) return { state: 'damaged' }
  const { kdf, key, check } = parsed.data
  const record = { kdf, key }
  return check === checksum(generation, record)
    ? { state: 'whole', record }
    : { state: 'damaged' }
}

/** The recovery field vault.json holds for a record of a generation. */
export function recoveryJson(generation: number, record: RecoveryRecord) {
  return {
    kdf: kdfJson(record.kdf),
    key: {
      nonce: record.key.nonce.toString('base64'),
      sealed: record.key.sealed.toString('base64'),
    },
    check: checksum(generation, record),
  }
}

/**
 * The data key sealed under the recovery key, with a fresh salt, for a
 * generation. Consumes the key's bytes, as a derivation does.
 */
export async function sealRecovery(
  recoveryKey: Uint8Array,
  dataKey: Uint8Array,
  generation: number,
  derive: Derive,
  params: KdfParams,
): Promise<RecoveryRecord> {
  const kdf = { ...params, salt: randomFillSync(Buffer.alloc(SALT_BYTES)) }
  const sealingKey = await derive(recoveryKey, kdf.salt, params)
  try {
    return {
      kdf,
      key: seal(sealingKey, dataKey, recoveryAssociatedData(generation, kdf)),
    }
  } finally {
    sealingKey.fill(0)
  }
}

/** The data key, or null when the key is wrong. Consumes the key's bytes. */
export async function openRecovery(
  recoveryKey: Uint8Array,
  record: RecoveryRecord,
  generation: number,
  derive: Derive,
): Promise<Buffer | null> {
  const sealingKey = await derive(recoveryKey, record.kdf.salt, record.kdf)
  try {
    return open(
      sealingKey,
      record.key,
      recoveryAssociatedData(generation, record.kdf),
    )
  } finally {
    sealingKey.fill(0)
  }
}
