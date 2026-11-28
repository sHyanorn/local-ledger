// vault.json: the plaintext record of how to derive the key from the master
// password, and the data key sealed under it. The database is encrypted with
// the data key; the file names which database generation is current. It may
// also hold the data key sealed under a recovery key (recovery.ts).
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { KDF_BOUNDS, SALT_BYTES } from './kdf'
import type { KdfParams } from './kdf'
import type { Sealed } from './envelope'

export const VAULT_FILE = 'vault.json'

export interface VaultFile {
  generation: number
  kdf: KdfParams & { salt: Buffer }
  key: Sealed
  /**
   * The recovery field as read, any JSON value, written back as it is
   * unless a new data key replaces it; readRecovery validates it. A value
   * too deep for JSON.stringify is never written back: rewriting the
   * checksum at an unlock then fails and leaves the file as it is.
   */
  recovery?: unknown
}

/** Base64 text of exactly `length` bytes, read as a Buffer. */
export const base64Bytes = (length: number) =>
  z
    .base64()
    .transform((text) => Buffer.from(text, 'base64'))
    .refine((buffer) => buffer.length === length)

const bounded = ({ min, max }: { min: number; max: number }) =>
  z.int().min(min).max(max)

/** Argon2id settings and salt, as vault.json and backup headers store them. */
export const kdfSchema = z
  .strictObject({
    algorithm: z.literal('argon2id'),
    memoryKiB: bounded(KDF_BOUNDS.memoryKiB),
    iterations: bounded(KDF_BOUNDS.iterations),
    parallelism: bounded(KDF_BOUNDS.parallelism),
    salt: base64Bytes(SALT_BYTES),
  })
  .transform(({ memoryKiB, iterations, parallelism, salt }) => ({
    memoryKiB,
    iterations,
    parallelism,
    salt,
  }))

/** A data key sealed with AES-256-GCM: the nonce, then the key and its tag. */
export const sealedSchema = z.strictObject({
  nonce: base64Bytes(12),
  sealed: base64Bytes(48),
})

const schema = z.strictObject({
  version: z.literal(1),
  generation: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
  kdf: kdfSchema,
  key: sealedSchema,
  // Left to readRecovery: walking a deeply nested value here would throw
  // and make the whole file unreadable, not only the record.
  recovery: z.unknown().optional(),
  check: z.string().optional(),
})

/**
 * Authenticated with the sealed key, so changing the generation or the KDF
 * settings in the file makes it fail to open.
 */
export function associatedData({
  generation,
  kdf,
}: VaultFile | Omit<VaultFile, 'key'>): Buffer {
  return Buffer.from(
    [
      'local-ledger vault v1',
      generation,
      'argon2id',
      kdf.memoryKiB,
      kdf.iterations,
      kdf.parallelism,
      kdf.salt.toString('base64'),
    ].join('\n'),
  )
}

/**
 * SHA-256 over the password seal and its header. It tells a damaged file
 * from a wrong password; it is not keyed, so it proves nothing about who
 * wrote the file. Files written before it existed have none. The recovery
 * record has a checksum of its own.
 */
function checksum(file: VaultFile): Buffer {
  return createHash('sha256')
    .update(associatedData(file))
    .update(file.key.nonce)
    .update(file.key.sealed)
    .digest()
}

/**
 * How a file stands with its checksum: 'none' in a file from before the
 * checksum existed. The field is read as any text, so that damage to its
 * value that leaves the file valid JSON gives a file that parses and
 * differs.
 */
export type Check = 'matches' | 'differs' | 'none'

/**
 * The parsed file and how it stands with its checksum, or null when it is
 * not a valid vault file. One that differs may still hold a whole key:
 * only unsealing tells.
 */
export function readVaultFile(
  text: string,
): { file: VaultFile; check: Check } | null {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) return null
  const { generation, kdf, key, recovery, check } = parsed.data
  const file = { generation, kdf, key, recovery }
  if (check === undefined) return { file, check: 'none' }
  const matches = check === checksum(file).toString('base64')
  return { file, check: matches ? 'matches' : 'differs' }
}

/** The parsed file, whatever its checksum says, or null when it is not valid. */
export function parseVaultFile(text: string): VaultFile | null {
  return readVaultFile(text)?.file ?? null
}

/** Argon2id settings and salt as vault.json stores them. */
export const kdfJson = (kdf: VaultFile['kdf']) => ({
  algorithm: 'argon2id',
  memoryKiB: kdf.memoryKiB,
  iterations: kdf.iterations,
  parallelism: kdf.parallelism,
  salt: kdf.salt.toString('base64'),
})

/** Without a recovery field, the file is as versions before it wrote it. */
export function serializeVaultFile({
  generation,
  kdf,
  key,
  recovery,
}: VaultFile): string {
  return `${JSON.stringify(
    {
      version: 1,
      generation,
      kdf: kdfJson(kdf),
      key: {
        nonce: key.nonce.toString('base64'),
        sealed: key.sealed.toString('base64'),
      },
      recovery,
      check: checksum({ generation, kdf, key }).toString('base64'),
    },
    null,
    2,
  )}\n`
}
