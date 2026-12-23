// Importing bank files, CSV or OFX, as the page sees it. Free of zod, like
// ledger.ts.
import type { BalanceCheck } from './ledger'
import type { Mapping } from './schemas'

export type { Mapping, AmountColumns, ImportTarget } from './schemas'

export const ENCODINGS = [
  'utf-8',
  'utf-16le',
  'utf-16be',
  'windows-1252',
] as const
export type Encoding = (typeof ENCODINGS)[number]

/** The order of day, month and year in a numeric date. */
export const DATE_ORDERS = ['dmy', 'mdy', 'ymd'] as const
export type DateOrder = (typeof DATE_ORDERS)[number]

const TEMPLATES = ['commbank', 'nab', 'anz', 'westpac'] as const
export type TemplateId = (typeof TEMPLATES)[number]

/** Why a whole file cannot be imported. */
export type FileProblem =
  | 'too-large'
  | 'too-many-rows'
  | 'too-many-columns'
  | 'record-too-long'
  | 'not-csv'
  | 'not-ofx'
  | 'empty'
  /** An OFX file whose investment statements list no cash rows. */
  | 'investments-only'
  | 'unreadable'

/** Why one row cannot be imported. */
type RowProblem =
  | 'date'
  | 'amount'
  /** An amount perhaps split at a decimal comma in a comma-separated file. */
  | 'decimal-comma'
  /** The cell that should say debit or credit says neither (D073). */
  | 'direction'
  /** An OFX amount whose sign contradicts its TRNTYPE, DEBIT or CREDIT. */
  | 'sign'
  | 'currency'
  | 'description'
  | 'description-too-long'

/** A file larger than this is refused before it is read. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024
/** The most columns a mapping can name: the file limit. */
export const MAX_COLUMNS = 64
/** The most lines above a table that can be left out. */
export const SKIP_MAX = 1000

/** A file read and waiting in the vault host to be imported. */
export interface ImportFile {
  /** Names the waiting file in later calls. */
  id: string
  fileName: string
  /** An OFX file, QFX included, has no columns to choose. */
  format: 'csv' | 'ofx'
  encoding: Encoding
  template: TemplateId | null
  /** The columns as detected, guessed or remembered; null if none could be. */
  mapping: Mapping | null
  columns: number
  /** The column detected as the balance after each row, if any. */
  balanceColumn: number | null
  /** The first rows with their lines, to choose columns by. */
  sample: { line: number; cells: string[] }[]
  /** The bank accounts in a file that holds several, with their row counts. */
  groups: { key: string; rows: number }[] | null
  /** Transactions of an OFX file's investment statements left out: only cash rows are read. */
  investments: number
}

/** A date of the file that its dates leave open, in each order they fit. */
export interface DateQuestion {
  text: string
  readings: { order: DateOrder; date: string }[]
}

export interface RowError {
  line: number
  problem: RowProblem
  /** The cell at fault. */
  value: string
}

export interface ExistingMatch {
  id: number
  date: string
  amountCents: number
  description: string
}

export type RowStatus =
  /** Not in the ledger. */
  | 'new'
  /** Imported before, from this or an overlapping file. */
  | 'duplicate'
  /** Close to a transaction already in the ledger; the user decides. */
  | 'possible'

export interface PreviewRow {
  /** Position among the file's readable rows; names the row when importing. */
  index: number
  line: number
  accountId: number
  date: string
  amountCents: number
  description: string
  status: RowStatus
  match: ExistingMatch | null
  /** The category the first matching rule gives, if any. */
  categoryId: number | null
}

/** The bank's balance of an account, and the ledger's before the import (D055). */
export interface PreviewBalance extends BalanceCheck {
  /**
   * The bank's balance before the file's first row, offered as the account's
   * opening balance when every row of the file for it reads and the account
   * has no transactions and none, or one an import set and only
   * transactions after the file's first day (D068); otherwise null.
   */
  openingCents: number | null
  /** With one offered, the opening balance an import set that it replaces. */
  replacesCents?: number
}

/**
 * A transaction in the ledger, within the days of the file's rows for its
 * account, that no row of the file matches with its amount (D069).
 */
export interface Unmatched extends ExistingMatch {
  accountId: number
  /** The likely duplicate that matches it while left unselected, by index; null when none does. */
  row: number | null
}

export interface ImportPreview {
  rows: PreviewRow[]
  errors: RowError[]
  /** What the bank says of each row left out because it is not posted, such as "pending" (D078). */
  unposted: string[]
  balances: PreviewBalance[]
  /** For the accounts the file states a balance for and whose rows all read, in date order. */
  unmatched: Unmatched[]
  /** Set when the file's dates fit several orders and the app does not know the bank (D072). */
  dateQuestion: DateQuestion | null
  /**
   * The column read as the amount and the others named as one that differ
   * from it in some row; null for none, or when the balance proves the
   * amounts (D078).
   */
  amounts: { read: string; others: string[] } | null
  /**
   * How many rows have a fee in a column of its own that is not taken off
   * the amount, since no balance proves that it should be; null for none (D076).
   */
  fees: { column: string; rows: number } | null
  /**
   * 1 when the balance after each row moves by its amount, -1 when it moves
   * against it, as an amount owed does; null when it does neither all along,
   * or the file states none (D076).
   */
  balanceSign: 1 | -1 | null
}

export interface ImportBatch {
  id: number
  fileName: string
  importedAt: string
  /** Transactions of the import still in the ledger. */
  count: number
  /** Of those, how many an undo keeps, since a later import also held them. */
  kept: number
  /** Of those an undo deletes, how many the user has changed since. */
  edited: number
  /** Of those an undo deletes, how many are paired as transfers; undoing unpairs them. */
  paired: number
}
