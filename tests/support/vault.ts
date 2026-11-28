// Settings and fake passphrases shared by the vault tests.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DamagedError, openDatabase } from '../../src/main/vault/database'
import { deriveHere, type KdfParams } from '../../src/main/vault/kdf'
import { databaseName } from '../../src/main/vault/layout'
import { openRecovery, readRecovery } from '../../src/main/vault/recovery'
import { parseVaultFile, VAULT_FILE } from '../../src/main/vault/vault-file'
import { readRecoveryKey } from '../../src/shared/recovery-key'

/** The cheapest key derivation a vault accepts, so tests run fast. */
export const FAST: KdfParams = {
  memoryKiB: 19_456,
  iterations: 1,
  parallelism: 1,
}
export const PASSWORD = 'fake ledger passphrase for tests'
export const OLD = 'old fake ledger passphrase'
export const NEW = 'new fake ledger passphrase'

/**
 * Whether the recovery key opens the record in the vault directory's
 * vault.json and the data key sealed there opens its database: a record
 * could seal another key.
 */
export async function recoveryKeyOpens(
  dir: string,
  recoveryKey: string,
): Promise<boolean> {
  const file = parseVaultFile(readFileSync(join(dir, VAULT_FILE), 'utf8'))
  if (!file) throw new Error('vault.json does not read')
  const recovery = readRecovery(file.recovery, file.generation)
  const key = readRecoveryKey(recoveryKey)
  if (recovery.state !== 'whole' || !key) return false
  const dataKey = await openRecovery(
    key,
    recovery.record,
    file.generation,
    deriveHere,
  )
  if (!dataKey) return false
  try {
    openDatabase(join(dir, databaseName(file.generation)), dataKey).close()
    return true
  } catch (error) {
    if (error instanceof DamagedError) return false
    throw error
  } finally {
    dataKey.fill(0)
  }
}
