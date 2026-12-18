// The data key and its envelope. The master password only ever derives the
// key that seals the data key; the database is encrypted with the data key.
import { randomFillSync } from 'node:crypto'
import { open, seal } from './envelope'
import { encodePassword, KEY_BYTES, SALT_BYTES } from './kdf'
import type { Derive, KdfParams } from './kdf'
import { associatedData } from './vault-file'
import type { VaultFile } from './vault-file'

/** A data key and the key the password derives to seal it. */
export interface Keys {
  dataKey: Buffer
  sealingKey: Buffer
}

export interface NewKey extends Keys {
  file: VaultFile
}

/**
 * A fresh random data key, sealed under the password, for a generation.
 * The caller zeroes both keys once the database holds the data key.
 */
export async function createKey(
  password: string,
  generation: number,
  derive: Derive,
  params: KdfParams,
): Promise<NewKey> {
  const dataKey = randomFillSync(Buffer.alloc(KEY_BYTES))
  try {
    const sealed = await sealDataKey(
      password,
      dataKey,
      generation,
      derive,
      params,
    )
    return { ...sealed, dataKey }
  } catch (error) {
    dataKey.fill(0)
    throw error
  }
}

/**
 * The data key and the sealing key that opened it, or null when the
 * password is wrong or the file was altered. The caller zeroes both.
 */
export async function openKeys(
  file: VaultFile,
  password: string,
  derive: Derive,
): Promise<Keys | null> {
  const sealingKey = await derive(
    encodePassword(password),
    file.kdf.salt,
    file.kdf,
  )
  let dataKey: Buffer | null = null
  try {
    dataKey = open(sealingKey, file.key, associatedData(file))
    return dataKey && { dataKey, sealingKey }
  } finally {
    if (!dataKey) sealingKey.fill(0)
  }
}

/** The data key, or null when the password is wrong or the file was altered. */
export async function openKey(
  file: VaultFile,
  password: string,
  derive: Derive,
): Promise<Buffer | null> {
  const keys = await openKeys(file, password, derive)
  keys?.sealingKey.fill(0)
  return keys && keys.dataKey
}

/**
 * A given data key sealed under the password with a fresh salt, for a
 * generation, and the sealing key, which the caller zeroes.
 */
export async function sealDataKey(
  password: string,
  dataKey: Uint8Array,
  generation: number,
  derive: Derive,
  params: KdfParams,
): Promise<{ file: VaultFile; sealingKey: Buffer }> {
  const salt = randomFillSync(Buffer.alloc(SALT_BYTES))
  const header = { generation, kdf: { ...params, salt } }
  const sealingKey = await derive(encodePassword(password), salt, params)
  try {
    const key = seal(sealingKey, dataKey, associatedData(header))
    return { file: { ...header, key }, sealingKey }
  } catch (error) {
    sealingKey.fill(0)
    throw error
  }
}
