// Backups as the page sees them.

/** What a checked backup holds, for the user to confirm before restoring it. */
export interface BackupSummary {
  accounts: number
  transactions: number
  /** The latest transaction's date, or null without any. */
  lastDate: string | null
}

/**
 * Why an automatic backup was not saved: its folder is not there, cannot be
 * written to or is on a full drive, or the backup did not finish.
 */
export type AutoBackupFailure = 'missing' | 'unwritable' | 'full' | 'failed'

/** An automatic backup: when the newest one was saved, or why it was not. */
export type AutoBackupResult =
  { ok: true; date: string } | { ok: false; reason: AutoBackupFailure }

export interface AutoBackupState {
  /** The folder automatic backups go to, or null when they are off. */
  folder: string | null
  /** The last one tried since the vault opened, or null. */
  last: AutoBackupResult | null
}
