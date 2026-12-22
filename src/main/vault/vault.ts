// The vault: vault.json and the current database generation, in one
// directory under the user data directory. Holds the open database while
// unlocked, and the key the password derived to open it, which seals the
// automatic backups (D057). Operations run one at a time; a lock takes
// effect at once and cancels the operations already called, except a
// backup check (D034).
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import type { AutoBackupResult } from '../../shared/backup'
import type { Outcome, VaultState } from '../../shared/ipc'
import { addStarterCategories } from '../ledger/starter-categories'
import { errorCode } from '../error-code'
import {
  changeKey,
  openDatabase,
  openFailure,
  passesIntegrityCheck,
  passesOnDisk,
  passesQuickCheck,
} from './database'
import type { Db } from './database'
import {
  flushDirectory,
  noCheckpoint,
  syncDirectory,
  syncFile,
  writeFileAtomic,
} from './files'
import type { Checkpoint } from './files'
import {
  autoBackupTarget,
  saveAutoBackup,
  snapshot,
  type AutoBackupTarget,
  type Snapshot,
} from './auto-backup'
import { openBackupKey, readBackup, writeBackup } from './backup'
import { open } from './envelope'
import { DEFAULT_KDF, encodePassword } from './kdf'
import type { Derive, KdfParams } from './kdf'
import { createKey, openKeys, sealDataKey } from './keys'
import type { Keys, NewKey } from './keys'
import {
  databaseName,
  recoverStaged,
  removeRestoring,
  removeStaging,
  replacedName,
  STAGING_PREFIX,
  VAULT_DIR,
} from './layout'
import {
  openRecovery,
  readRecovery,
  recoveryJson,
  sealRecovery,
} from './recovery'
import type { Recovery } from './recovery'
import { stageBackup, type StagedBackup } from './stage-backup'
import {
  associatedData,
  readVaultFile,
  serializeVaultFile,
  VAULT_FILE,
} from './vault-file'
import type { Check, VaultFile } from './vault-file'
import { readRecoveryKey } from '../../shared/recovery-key'

/** Files an interrupted change can leave behind. */
const LEFTOVER =
  /^(ledger-\d+\.db(\.tmp|\.before-migration)?(-journal)?|vault\.json\.tmp)$/
/** Operations waiting or running at once; the page sends one at a time. */
const MAX_PENDING = 4

export class LockedError extends Error {
  constructor() {
    super('the vault is locked')
    this.name = 'LockedError'
  }
}

export class BusyError extends Error {
  constructor() {
    super('too many vault operations are waiting')
    this.name = 'BusyError'
  }
}

type Listener = (state: VaultState) => void
/** True once a lock has come after the operation was called. */
type Cancelled = () => boolean
interface OpenOptions {
  /** Remove other generations and temporary files. */
  removeLeftovers?: boolean
  /** Tell listeners, which replaces the page. */
  emit?: boolean
}

interface VaultOptions {
  /** The key derivation; the app runs it in a worker. */
  derive: Derive
  /** Settings for new keys; tests lower them to run faster. */
  kdf?: KdfParams
  /** Lets tests interrupt multi-file changes. */
  checkpoint?: Checkpoint
}

export class Vault {
  readonly root: string
  readonly dir: string
  readonly derive: Derive
  readonly kdf: KdfParams
  readonly checkpoint: Checkpoint
  #db: Db | null = null
  #queue: Promise<unknown> = Promise.resolve()
  #pending = 0
  #locks = 0
  #listeners = new Set<Listener>()
  /** Connections whose close failed because a statement was still running. */
  #unclosed = new Set<Db>()
  /** The sealing key of the open generation, from open until lock. */
  #held: Buffer | null = null
  /** Automatic backups, saved one at a time. */
  #backups: Promise<unknown> = Promise.resolve()
  #lastBackup: Promise<AutoBackupResult | null> = Promise.resolve(null)

  /** @param root the user data directory; the vault lives in its `vault` folder */
  constructor(
    root: string,
    { derive, kdf = DEFAULT_KDF, checkpoint = noCheckpoint }: VaultOptions,
  ) {
    this.root = root
    this.dir = join(root, VAULT_DIR)
    this.derive = derive
    this.kdf = kdf
    this.checkpoint = checkpoint
    recoverStaged(root, this.dir)
    removeRestoring(root)
  }

  get unlocked(): boolean {
    return this.#db !== null
  }

  get state(): VaultState {
    if (this.#db) return 'unlocked'
    if (!existsSync(this.dir)) return 'new'
    const file = this.#readFile()?.file
    if (!file || !existsSync(join(this.dir, databaseName(file.generation))))
      return 'damaged'
    return 'locked'
  }

  /** How the recovery record in vault.json stands; 'none' without a file. */
  get recovery(): Recovery['state'] {
    const file = this.#readFile()?.file
    return file ? readRecovery(file.recovery, file.generation).state : 'none'
  }

  onChange(listener: Listener): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** The open database; throws LockedError while locked. */
  database(): Db {
    if (!this.#db) throw new LockedError()
    return this.#db
  }

  /**
   * Builds the vault in a staging directory and renames it into place, so a
   * crash leaves either no vault or a whole one, its starter categories
   * included (D070). With a recovery key, which the page has shown, the
   * data key is sealed under it too.
   */
  create(
    password: string,
    recoveryKey: string | null,
  ): Promise<Outcome<'exists' | 'locked'>> {
    return this.#run(async (cancelled) => {
      if (cancelled()) return { ok: false, reason: 'locked' }
      if (existsSync(this.dir)) return { ok: false, reason: 'exists' }
      const created = await createKey(password, 1, this.derive, this.kdf)
      const { dataKey, sealingKey } = created
      try {
        const file = await this.#withRecovery(
          created.file,
          dataKey,
          recoveryKey,
        )
        if (cancelled()) return { ok: false, reason: 'locked' }
        removeStaging(this.root)
        const staging = mkdtempSync(join(this.root, STAGING_PREFIX))
        const db = openDatabase(join(staging, databaseName(1)), dataKey, {
          create: true,
        })
        try {
          addStarterCategories(db)
        } finally {
          db.close()
        }
        if (
          !writeFileAtomic(join(staging, VAULT_FILE), serializeVaultFile(file))
        )
          throw new Error('the new vault could not be flushed')
        this.checkpoint('vault staged')
        renameSync(staging, this.dir)
        // The vault is in place: nothing after this undoes it, and the page
        // shows it either way.
        try {
          flushDirectory(this.root)
          const opened = this.#openWithKey(file, created)
          if (!opened.ok)
            throw new Error(`the new vault did not open: ${opened.reason}`)
        } finally {
          if (!this.#db) this.#emit()
        }
        return { ok: true }
      } finally {
        dataKey.fill(0)
        sealingKey.fill(0)
      }
    })
  }

  unlock(
    password: string,
  ): Promise<
    Outcome<'wrong-password' | 'no-vault' | 'damaged' | 'newer' | 'locked'>
  > {
    return this.#run(async (cancelled) => {
      if (cancelled()) return { ok: false, reason: 'locked' }
      if (this.#db) {
        // A page that still asks is out of date; replace it.
        this.#emit()
        return { ok: true }
      }
      const state = this.state
      if (state === 'new') return { ok: false, reason: 'no-vault' }
      const read = this.#readFile()
      if (state === 'damaged' || !read) return { ok: false, reason: 'damaged' }
      const { file, check } = read
      const keys = await openKeys(file, password, this.derive)
      if (!keys) return { ok: false, reason: unsealFailure(check) }
      try {
        if (cancelled()) return { ok: false, reason: 'locked' }
        const opened = this.#openWithKey(file, keys)
        // The key unsealed, so the file is whole whatever its checksum says.
        if (opened.ok && check !== 'matches') this.#writeChecksum(file)
        return opened
      } finally {
        wipe(keys)
      }
    })
  }

  /**
   * Closes the database now, without waiting for queued operations, and
   * cancels those already called: each stops at its next step. A backup
   * check runs on, and its caller drops what it staged. Returns whether
   * anything was open or waiting, in which case listeners were told. Then
   * an automatic backup of the closed database starts, which zeroes the
   * held key once it is done; backedUp() tells when.
   */
  lock(): boolean {
    this.#locks++
    this.#closeUnclosed()
    const db = this.#db
    if (!db && this.#pending === 0) return false
    this.#db = null
    this.#lastBackup = Promise.resolve(null)
    const held = this.#held
    this.#held = null
    // Read while it is open. A connection that does not close may hold
    // a write not yet in the file, which is then left to the next open.
    const target = db && this.#target(db)
    const closed = db !== null && this.#close(db)
    this.#emit()
    if (held && target && closed) {
      void this.#save(target, held).then((result) => {
        if (!result.ok)
          console.error(`automatic backup failed: ${result.reason}`)
      })
    } else held?.fill(0)
    return true
  }

  /**
   * Saves an automatic backup of the open vault, unless the newest one
   * holds the same database, as each open does; null while they are off.
   */
  backUp(): Promise<AutoBackupResult | null> {
    const target = this.#db && this.#target(this.#db)
    this.#lastBackup =
      target && this.#held
        ? this.#save(target, Buffer.from(this.#held))
        : Promise.resolve(null)
    return this.#lastBackup
  }

  /** The last automatic backup since the vault opened, once it is done. */
  get lastBackup(): Promise<AutoBackupResult | null> {
    return this.#lastBackup
  }

  /** Resolves once the automatic backups started so far are done. */
  backedUp(): Promise<void> {
    return this.#backups.then(() => {})
  }

  /**
   * Seals a new data key under the new password and re-encrypts a copy of
   * the database with it. A vault with a recovery record, whole or damaged,
   * gets a new recovery key with it, which the page has shown (D050).
   */
  changePassword(
    current: string,
    next: string,
    recoveryKey: string | null,
  ): Promise<Outcome<'wrong-password' | 'locked' | 'damaged'>> {
    return this.#rekey(current, next, recoveryKey, (file) => {
      if ((file.recovery !== undefined) !== (recoveryKey !== null))
        throw new Error('a new recovery key goes with a vault that has one')
    })
  }

  /**
   * Gives the vault a new recovery key, or with null none, under the same
   * password. A new data key goes with it, so no copy of vault.json with
   * the old record opens the vault this becomes.
   */
  setRecoveryKey(
    password: string,
    recoveryKey: string | null,
  ): Promise<Outcome<'wrong-password' | 'locked' | 'damaged'>> {
    return this.#rekey(password, password, recoveryKey, () => {})
  }

  /**
   * Whether the recovery key opens the vault's record: the first step of a
   * recovery. Nothing is kept.
   */
  checkRecoveryKey(
    recoveryKey: string,
  ): Promise<
    Outcome<'wrong-recovery-key' | 'record-damaged' | 'damaged' | 'locked'>
  > {
    return this.#run(async (cancelled) => {
      if (cancelled()) return { ok: false, reason: 'locked' }
      const opened = await this.#openRecord(recoveryKey)
      if (!opened.ok) return opened
      opened.dataKey.fill(0)
      return { ok: true }
    })
  }

  /**
   * Sets a new password with the recovery key, from a locked vault: the key
   * opens the data key, the database opens as at an unlock, and it is
   * re-encrypted into the next generation under the new password and the
   * same key, as a password change does. A ledger that already fails
   * integrity_check is held to quick_check, as a restore holds it. One
   * that fails before its commit stays locked: the old generation is not
   * reopened behind the locked page.
   */
  recover(
    recoveryKey: string,
    password: string,
  ): Promise<
    Outcome<
      'wrong-recovery-key' | 'record-damaged' | 'damaged' | 'newer' | 'locked'
    >
  > {
    return this.#run(async (cancelled) => {
      if (cancelled()) return { ok: false, reason: 'locked' }
      if (this.#db) {
        // A page that still asks is out of date; replace it. Nothing was
        // recovered, so it is refused as a page a lock replaces is.
        this.#emit()
        return { ok: false, reason: 'locked' }
      }
      const opened = await this.#openRecord(recoveryKey)
      if (!opened.ok) return opened
      const { file, dataKey } = opened
      let created: NewKey | null = null
      try {
        if (cancelled()) return { ok: false, reason: 'locked' }
        try {
          openDatabase(
            join(this.dir, databaseName(file.generation)),
            dataKey,
          ).close()
        } catch (error) {
          const reason = openFailure(error)
          if (reason) return { ok: false, reason }
          throw error
        }
        created = await createKey(
          password,
          file.generation + 1,
          this.derive,
          this.kdf,
        )
        created.file = await this.#withRecovery(
          created.file,
          created.dataKey,
          recoveryKey,
        )
        if (cancelled()) return { ok: false, reason: 'locked' }
        return this.#reencrypt(file, dataKey, created, null)
      } finally {
        dataKey.fill(0)
        if (created) wipe(created)
      }
    })
  }

  /**
   * A backup file of the open vault: its database file as it is, with the
   * data key sealed under the password, which must be the current one.
   */
  backup(
    password: string,
  ): Promise<
    | { ok: true; file: Buffer }
    | { ok: false; reason: 'wrong-password' | 'locked' | 'damaged' }
  > {
    return this.#run(async (cancelled) => {
      if (!this.#db) return { ok: false, reason: 'locked' }
      const read = this.#readFile()
      if (!read) return { ok: false, reason: 'damaged' }
      const { file, check } = read
      const sealingKey = await this.derive(
        encodePassword(password),
        file.kdf.salt,
        file.kdf,
      )
      let dataKey: Buffer | null = null
      try {
        dataKey = open(sealingKey, file.key, associatedData(file))
        if (!dataKey) return { ok: false, reason: unsealFailure(check) }
        if (cancelled() || !this.#db) return { ok: false, reason: 'locked' }
        const schema = this.#db.pragma('user_version', {
          simple: true,
        }) as number
        // Operations run one at a time and none is writing, so the file on
        // disk is the whole database.
        const database = readFileSync(
          join(this.dir, databaseName(file.generation)),
        )
        return {
          ok: true,
          file: writeBackup(database, schema, dataKey, sealingKey, file.kdf),
        }
      } finally {
        sealingKey.fill(0)
        dataKey?.fill(0)
      }
    })
  }

  /**
   * Checks a backup file with its password and stages its database in a
   * directory of its own: the key opens, the database opens as a vault's
   * does, its schema is not newer than this app's, and under its new key it
   * passes integrity_check, or quick_check if it came failing the first, so
   * a vault that opens makes a backup that restores. Nothing of the vault
   * changes. The caller discards the result or restores it.
   */
  checkBackup(
    bytes: Buffer,
    password: string,
  ): Promise<
    | { ok: true; staged: StagedBackup }
    | { ok: false; reason: 'invalid' | 'wrong-password' | 'newer' | 'damaged' }
  > {
    return this.#run(async () => {
      const backup = readBackup(bytes)
      if (!backup) return { ok: false, reason: 'invalid' }
      const { header } = backup
      const sealingKey = await this.derive(
        encodePassword(password),
        header.kdf.salt,
        header.kdf,
      )
      let dataKey: Buffer | null = null
      try {
        dataKey = openBackupKey(header, sealingKey)
        if (!dataKey) return { ok: false, reason: 'wrong-password' }
        removeRestoring(this.root)
        const staging = stageBackup(
          this.root,
          backup.database,
          header.kdf,
          dataKey,
          sealingKey,
        )
        if (!staging.ok || this.#db) return staging
        // With no vault open, the restore keeps the backup's password. Its
        // key is sealed again under a salt of its own, so the sealing key
        // held while the restored vault is open unseals no other generation.
        const { staged } = staging
        try {
          const sealed = await sealDataKey(
            password,
            staged.dataKey,
            1,
            this.derive,
            this.kdf,
          )
          staged.sealingKey.fill(0)
          return { ok: true, staged: { ...staged, ...sealed } }
        } catch (error) {
          this.discardBackup(staged)
          throw error
        }
      } finally {
        sealingKey.fill(0)
        dataKey?.fill(0)
      }
    })
  }

  /** Removes a staged backup and wipes its keys. */
  discardBackup(staged: StagedBackup): void {
    staged.dataKey.fill(0)
    staged.sealingKey.fill(0)
    rmSync(staged.dir, { recursive: true, force: true })
  }

  /**
   * Puts a staged backup in place of the vault. With the current password,
   * from an open vault, the data key is sealed under that password, so it
   * stays the one to use; without one, only while no vault is open, under
   * the backup's. The vault it replaces is renamed, never deleted. A crash
   * before that rename leaves the old vault; after it, startup finishes the
   * restore from the staged vault.
   */
  async restore(
    staged: StagedBackup,
    currentPassword: string | null,
    recoveryKey: string | null,
  ): Promise<Outcome<'wrong-password' | 'exists' | 'locked' | 'damaged'>> {
    // Copies, taken now, so nothing else can wipe the keys before this
    // runs; wiped however the call ends, also when the queue refuses it.
    const dataKey = Buffer.from(staged.dataKey)
    const sealingKey = Buffer.from(staged.sealingKey)
    try {
      return await this.#run(async (cancelled) => {
        if (cancelled() || !existsSync(staged.dir)) {
          return { ok: false, reason: cancelled() ? 'locked' : 'damaged' }
        }
        let current: VaultFile | null = null
        let currentKeys: Keys | null = null
        try {
          let file = staged.file
          if (currentPassword === null) {
            // An open vault is replaced only with its password.
            if (this.#db) return { ok: false, reason: 'exists' }
          } else {
            if (!this.#db) return { ok: false, reason: 'locked' }
            const read = this.#readFile()
            if (!read) return { ok: false, reason: 'damaged' }
            current = read.file
            currentKeys = await openKeys(current, currentPassword, this.derive)
            if (!currentKeys)
              return { ok: false, reason: unsealFailure(read.check) }
            const sealed = await sealDataKey(
              currentPassword,
              dataKey,
              1,
              this.derive,
              this.kdf,
            )
            file = sealed.file
            // The restored vault opens under the current password's key.
            sealingKey.set(sealed.sealingKey)
            sealed.sealingKey.fill(0)
            if (cancelled() || !this.#db) return { ok: false, reason: 'locked' }
          }
          file = await this.#withRecovery(file, dataKey, recoveryKey)
          if (cancelled()) return { ok: false, reason: 'locked' }
          if (
            !writeFileAtomic(
              join(staged.dir, VAULT_FILE),
              serializeVaultFile(file),
            )
          )
            throw new Error('the restored vault could not be flushed')
          removeStaging(this.root)
          const whole = mkdtempSync(join(this.root, STAGING_PREFIX))
          rmSync(whole, { recursive: true })
          renameSync(staged.dir, whole)
          flushDirectory(this.root)
          this.checkpoint('restore staged')
          this.#closeForChange()
          let aside: string | null = null
          try {
            if (existsSync(this.dir)) {
              aside = join(this.root, replacedName(new Date()))
              renameSync(this.dir, aside)
              flushDirectory(this.root)
              this.checkpoint('vault moved aside')
            }
            renameSync(whole, this.dir)
          } catch (error) {
            // Nothing was replaced after all: put back and reopen the vault
            // that was there, so the page is not left on a closed one. The
            // staged vault, a second copy of the backup sealed under the
            // password the restore was given, then goes.
            try {
              if (aside && !existsSync(this.dir)) renameSync(aside, this.dir)
              flushDirectory(this.root)
              if (current && currentKeys)
                this.#openWithKey(current, currentKeys)
              if (existsSync(this.dir))
                rmSync(whole, { recursive: true, force: true })
            } catch {
              // Left as it is; startup finds whichever vault is whole.
            }
            if (!this.#db) this.#emit()
            throw error
          }
          // The restored vault is in place: the page shows it either way.
          try {
            flushDirectory(this.root)
            const opened = this.#openWithKey(file, { dataKey, sealingKey })
            if (!opened.ok)
              throw new Error(
                `the restored vault did not open: ${opened.reason}`,
              )
          } finally {
            staged.dataKey.fill(0)
            staged.sealingKey.fill(0)
            if (!this.#db) this.#emit()
          }
          return { ok: true }
        } finally {
          if (currentKeys) wipe(currentKeys)
        }
      })
    } finally {
      dataKey.fill(0)
      sealingKey.fill(0)
    }
  }

  /**
   * Runs operations one at a time, in call order. Each learns whether a
   * lock has come since it was called.
   */
  #run<T>(operation: (cancelled: Cancelled) => Promise<T>): Promise<T> {
    if (this.#pending >= MAX_PENDING) return Promise.reject(new BusyError())
    const locks = this.#locks
    this.#pending++
    const result = this.#queue
      .then(() => operation(() => this.#locks !== locks))
      .finally(() => this.#pending--)
    // The caller gets the error through result; the queue only waits.
    this.#queue = result.catch(() => {})
    return result
  }

  /**
   * A new data key under the next password, and the recovery key when one
   * is given, re-encrypting a copy of the database: a password change and a
   * recovery key change. `refuse` throws for a request the vault does not
   * take.
   */
  #rekey(
    current: string,
    next: string,
    recoveryKey: string | null,
    refuse: (file: VaultFile) => void,
  ): Promise<Outcome<'wrong-password' | 'locked' | 'damaged'>> {
    return this.#run(async (cancelled) => {
      if (!this.#db) return { ok: false, reason: 'locked' }
      const read = this.#readFile()
      if (!read) return { ok: false, reason: 'damaged' }
      const { file, check } = read
      refuse(file)
      let old: Keys | null = null
      let created: NewKey | null = null
      try {
        old = await openKeys(file, current, this.derive)
        if (!old) return { ok: false, reason: unsealFailure(check) }
        if (cancelled()) return { ok: false, reason: 'locked' }
        created = await createKey(
          next,
          file.generation + 1,
          this.derive,
          this.kdf,
        )
        created.file = await this.#withRecovery(
          created.file,
          created.dataKey,
          recoveryKey,
        )
        if (cancelled()) return { ok: false, reason: 'locked' }
        return this.#reencrypt(file, old.dataKey, created, old.sealingKey)
      } finally {
        if (old) wipe(old)
        if (created) wipe(created)
      }
    })
  }

  /** The file with the data key also sealed under the recovery key, if given. */
  async #withRecovery(
    file: VaultFile,
    dataKey: Uint8Array,
    recoveryKey: string | null,
  ): Promise<VaultFile> {
    if (recoveryKey === null) return { ...file, recovery: undefined }
    // The channels take only text that reads as a key.
    const key = readRecoveryKey(recoveryKey)
    if (!key) throw new Error('the recovery key does not read as one')
    const record = await sealRecovery(
      key,
      dataKey,
      file.generation,
      this.derive,
      this.kdf,
    )
    return { ...file, recovery: recoveryJson(file.generation, record) }
  }

  /** The data key the recovery key unseals from the current vault.json. */
  async #openRecord(
    recoveryKey: string,
  ): Promise<
    | { ok: true; file: VaultFile; dataKey: Buffer }
    | { ok: false; reason: 'wrong-recovery-key' | 'record-damaged' | 'damaged' }
  > {
    // As at an unlock, a vault without its database is damaged; the record
    // alone opens nothing.
    const read = this.state === 'damaged' ? null : this.#readFile()
    if (!read) return { ok: false, reason: 'damaged' }
    const { file } = read
    const recovery = readRecovery(file.recovery, file.generation)
    if (recovery.state === 'damaged')
      return { ok: false, reason: 'record-damaged' }
    const key = readRecoveryKey(recoveryKey)
    if (recovery.state === 'none' || !key) {
      key?.fill(0)
      return { ok: false, reason: 'wrong-recovery-key' }
    }
    const dataKey = await openRecovery(
      key,
      recovery.record,
      file.generation,
      this.derive,
    )
    if (!dataKey) return { ok: false, reason: 'wrong-recovery-key' }
    return { ok: true, file, dataKey }
  }

  /**
   * Copies the database, re-encrypts the copy under the new data key and
   * commits it by renaming the new vault.json over the old one. A crash
   * before that rename leaves the old password working, after it the new
   * one; the other generation is removed on the next successful open.
   * `oldSealingKey` reopens the old generation should the change fail
   * before its commit; a recovery has none, as the vault stays locked.
   */
  #reencrypt(
    file: VaultFile,
    oldKey: Buffer,
    created: NewKey,
    oldSealingKey: Buffer | null,
  ): Outcome<'damaged'> {
    const recovering = oldSealingKey === null
    const currentPath = join(this.dir, databaseName(file.generation))
    const nextPath = join(this.dir, databaseName(created.file.generation))
    const temporary = `${nextPath}.tmp`
    this.#closeForChange()
    try {
      rmSync(temporary, { force: true })
      copyFileSync(currentPath, temporary)
      this.checkpoint('copied')
      const copy = openDatabase(temporary, oldKey)
      let check = passesIntegrityCheck
      try {
        if (recovering && !passesIntegrityCheck(copy)) check = passesQuickCheck
        changeKey(copy, created.dataKey)
      } finally {
        copy.close()
      }
      if (!passesOnDisk(temporary, created.dataKey, check)) {
        const name =
          check === passesQuickCheck ? 'quick_check' : 'integrity_check'
        throw new Error(`the re-encrypted copy failed ${name}`)
      }
      syncFile(temporary)
      this.checkpoint('re-encrypted')
      renameSync(temporary, nextPath)
      syncDirectory(this.dir)
      this.checkpoint('renamed')
      writeFileAtomic(
        join(this.dir, VAULT_FILE),
        serializeVaultFile(created.file),
        this.checkpoint,
      )
      this.checkpoint('committed')
      // Other generations go only once a directory flush shows that
      // vault.json names this one.
      const opened = this.#openWithKey(created.file, created)
      return opened.ok ? opened : { ok: false, reason: 'damaged' }
    } catch (error) {
      return this.#afterFailure(error, file, oldKey, created, oldSealingKey)
    } finally {
      // A recovery that did not commit leaves the locked page, to say so.
      if (!this.#db && (!recovering || this.#named(created.file.generation)))
        this.#emit()
    }
  }

  /**
   * A step of a change failed without a crash. vault.json on disk tells
   * whether the change committed, and the generation it names is reopened;
   * nothing is deleted here. Before the commit, the old generation reopens
   * without replacing the page, which then reports the failure, except
   * after a recovery, which was locked and stays so. After it, the change
   * stands.
   */
  #afterFailure(
    error: unknown,
    file: VaultFile,
    oldKey: Buffer,
    created: NewKey,
    oldSealingKey: Buffer | null,
  ): Outcome<'damaged'> {
    const named = this.#readFile()?.file.generation
    if (named === created.file.generation) {
      console.error(`change committed, then failed: ${errorCode(error)}`)
      if (!this.#db)
        this.#tryOpen(created.file, created, { removeLeftovers: false })
      return { ok: true }
    }
    if (named === file.generation && oldSealingKey) {
      const old = { dataKey: oldKey, sealingKey: oldSealingKey }
      this.#tryOpen(file, old, { emit: false })
    }
    throw error
  }

  /** Opens the generation, staying locked if it does not open. */
  #tryOpen(file: VaultFile, keys: Keys, options: OpenOptions): void {
    try {
      this.#openWithKey(file, keys, options)
    } catch {
      // Stays locked.
    }
  }

  /**
   * Opens the generation with its data key, holds a copy of the sealing
   * key the password derived for it until the next lock or change, and
   * starts an automatic backup if the newest does not hold the database.
   */
  #openWithKey(
    file: VaultFile,
    { dataKey, sealingKey }: Keys,
    { removeLeftovers = true, emit = true }: OpenOptions = {},
  ): Outcome<'damaged' | 'newer'> {
    this.#closeUnclosed()
    let db: Db
    try {
      db = openDatabase(join(this.dir, databaseName(file.generation)), dataKey)
    } catch (error) {
      const reason = openFailure(error)
      if (reason) return { ok: false, reason }
      throw error
    }
    this.#db = db
    this.#held?.fill(0)
    this.#held = Buffer.from(sealingKey)
    if (removeLeftovers) this.#removeLeftovers(file.generation)
    void this.backUp()
    if (emit) this.#emit()
    return { ok: true }
  }

  /** Closes the database for a change, which reopens it with its own key. */
  #closeForChange(): void {
    if (this.#db) this.#close(this.#db)
    this.#db = null
    this.#held?.fill(0)
    this.#held = null
  }

  /**
   * The automatic backups' folder and the database's schema version, or
   * null when they are off or the database cannot be read.
   */
  #target(db: Db): (AutoBackupTarget & { schema: number }) | null {
    try {
      const target = autoBackupTarget(db)
      if (!target) return null
      const schema = db.pragma('user_version', { simple: true }) as number
      return { ...target, schema }
    } catch (error) {
      console.error(`reading the backup folder failed: ${errorCode(error)}`)
      return null
    }
  }

  /**
   * Seals the database file as it is now and saves it once the backups
   * before it are done. Takes the key and zeroes it at the end.
   */
  #save(
    target: AutoBackupTarget & { schema: number },
    key: Buffer,
  ): Promise<AutoBackupResult> {
    let taken: Snapshot | null = null
    try {
      const file = this.#readFile()?.file
      if (file) taken = snapshot(this.dir, file, target.schema, key)
    } catch (error) {
      console.error(
        `reading the vault for a backup failed: ${errorCode(error)}`,
      )
    }
    const saved = this.#backups
      .then(() =>
        taken
          ? saveAutoBackup(target, taken, key, this.checkpoint)
          : ({ ok: false, reason: 'failed' } as const),
      )
      .finally(() => key.fill(0))
    this.#backups = saved
    return saved
  }

  /** Whether vault.json on disk names the generation. */
  #named(generation: number): boolean {
    return this.#readFile()?.file.generation === generation
  }

  #readFile(): { file: VaultFile; check: Check } | null {
    try {
      return readVaultFile(readFileSync(join(this.dir, VAULT_FILE), 'utf8'))
    } catch {
      return null
    }
  }

  /**
   * Rewrites a vault.json that has no checksum, being from before it
   * existed, or one that does not match, now that its key has opened the
   * database. The vault is open either way.
   */
  #writeChecksum(file: VaultFile): void {
    const path = join(this.dir, VAULT_FILE)
    try {
      writeFileAtomic(path, serializeVaultFile(file), this.checkpoint)
    } catch (error) {
      console.error(`writing the vault checksum failed: ${errorCode(error)}`)
    }
  }

  /**
   * Removes what an interrupted change left behind, once the current
   * generation has opened and passed quick_check, and only after a
   * directory flush shows that vault.json names it on disk. Never throws:
   * whatever stays is tried again at the next unlock.
   */
  #removeLeftovers(current: number): void {
    const keep = new Set([
      VAULT_FILE,
      databaseName(current),
      `${databaseName(current)}-journal`,
    ])
    let names: string[]
    try {
      syncDirectory(this.dir)
      names = readdirSync(this.dir)
    } catch {
      return
    }
    for (const name of names) {
      if (!LEFTOVER.test(name) || keep.has(name)) continue
      try {
        rmSync(join(this.dir, name), { force: true })
      } catch {
        // Held open by another program.
      }
    }
  }

  /**
   * Closes a connection, returning whether it closed. One that is busy,
   * with a statement still being stepped, cannot close now; it is kept and
   * closed at the next lock or open. Nothing reaches it meanwhile, since
   * the vault no longer hands it out.
   */
  #close(db: Db): boolean {
    try {
      db.close()
      return true
    } catch (error) {
      this.#unclosed.add(db)
      console.error(`closing the database failed: ${errorCode(error)}`)
      return false
    }
  }

  #closeUnclosed(): void {
    for (const db of this.#unclosed) {
      try {
        db.close()
        this.#unclosed.delete(db)
      } catch {
        // Still busy.
      }
    }
  }

  /** A listener that fails does not undo a change that has happened. */
  #emit(): void {
    const state = this.state
    for (const listener of this.#listeners) {
      try {
        listener(state)
      } catch (error) {
        console.error(`vault listener failed: ${errorCode(error)}`)
      }
    }
  }
}

/**
 * The signal for work begun now, aborted at the vault's next lock or
 * unlock, so that work stops there.
 */
export function signalUntilChange(vault: Vault): () => AbortSignal {
  let controller = new AbortController()
  vault.onChange(() => {
    controller.abort()
    controller = new AbortController()
  })
  return () => controller.signal
}

const wipe = (keys: Keys) => {
  keys.dataKey.fill(0)
  keys.sealingKey.fill(0)
}

/**
 * Why a password did not unseal the key. A file that matches its checksum
 * is whole, so the password is wrong, and one without a checksum cannot
 * tell and is taken the same way. One that does not match is damaged.
 */
const unsealFailure = (check: Check): 'damaged' | 'wrong-password' =>
  check === 'differs' ? 'damaged' : 'wrong-password'
