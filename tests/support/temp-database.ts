// A throwaway encrypted ledger database for tests of the data layer.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, type Db } from '../../src/main/vault/database'

export interface TempDatabase {
  db: Db
  /** Closes the database and removes its directory. */
  dispose: () => void
}

const KEY = Buffer.alloc(32, 7)

/**
 * An empty ledger with every migration run, made once for each test file:
 * the migrations write to the disk many times, which takes seconds on a
 * Windows runner.
 */
let empty: Buffer | null = null

function emptyLedger(): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-empty-'))
  try {
    const file = join(dir, 'ledger.db')
    openDatabase(file, KEY, { create: true }).close()
    return readFileSync(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** A new database under a fixed fake key, in a directory of its own. */
export function tempDatabase(prefix: string): TempDatabase {
  empty ??= emptyLedger()
  const dir = mkdtempSync(join(tmpdir(), prefix))
  const file = join(dir, 'ledger.db')
  writeFileSync(file, empty)
  const db = openDatabase(file, KEY)
  // Nothing outlives the test, so its writes need not reach the disk.
  db.pragma('synchronous = OFF')
  return {
    db,
    dispose: () => {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
