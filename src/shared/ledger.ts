// Ledger records as the page sees them. Free of zod: the page imports it,
// and zod probes for eval, which the CSP refuses. The schemas are in
// schemas.ts, for the vault host.
import type { Currency } from './money'
import type {
  AccountFields,
  CategoryFields,
  TransactionCursor,
  TransactionFields,
} from './schemas'

export type {
  AccountFields,
  CategoryChange,
  CategoryFields,
  SplitLine,
  TransactionCursor,
  TransactionFields,
  TransactionFilter,
  TransactionSelection,
} from './schemas'

export const ACCOUNT_TYPES = ['bank', 'savings', 'credit', 'cash'] as const
export type AccountType = (typeof ACCOUNT_TYPES)[number]

export const NAME_MAX = 100
export const DESCRIPTION_MAX = 500
export const NOTES_MAX = 2000
export const SEARCH_MAX = 200
/** Rows per page of transactions. */
export const PAGE_MAX = 500
/** The most lines a split transaction may have; it has at least 2 (D061). */
export const SPLIT_LINES_MAX = 20

export interface Account extends AccountFields {
  id: number
  /** The opening balance plus every transaction. */
  balanceCents: number
  transactionCount: number
  archived: boolean
  /** Its schedules, which go with it (D064). */
  scheduleCount: number
  /** The latest day whose kept balance the ledger still matches (D066). */
  checkedTo: string | null
  /** Its latest check, which the ledger may no longer match. */
  latestCheck: BalanceCheck | null
}

export interface Category extends CategoryFields {
  id: number
  /** Transactions in it or its subcategories, each counted once. */
  transactionCount: number
  /** Of those, the split ones, which have lines there (D061). */
  splitCount: number
  /** Rules that give this category. */
  ruleCount: number
  /** Schedules in it or its subcategories (D064). */
  scheduleCount: number
}

export interface Transaction extends TransactionFields {
  id: number
  /** The account's currency. */
  currency: Currency
  /** The other account, when this is one side of a transfer. */
  transferAccountId: number | null
  /** With a category filter, the part of the amount in that category (D061). */
  categoryCents?: number
}

export interface TransactionPage {
  rows: Transaction[]
  /** Where the next page starts, or null after the last. */
  next: TransactionCursor | null
}

/** The bank's balance of an account at the end of a day, and the ledger's (D054). */
export interface BalanceCheck {
  accountId: number
  date: string
  bankCents: number
  /** The opening balance plus the account's transactions to the end of the day. */
  ledgerCents: number
}

/** A balance check kept for an account (D066). */
export interface AccountCheck extends BalanceCheck {
  /** The account's name. */
  account: string
  currency: Currency
}

/** An opening balance an undo would put back under transactions that stay (D068). */
export interface OpeningChange {
  accountId: number
  account: string
  currency: Currency
  /** The opening balance before and after; the same when only transactions go. */
  fromCents: number
  toCents: number
  /** The last day with a transaction that stays whose balance changes, and the account's balance then, before and after. */
  date: string
  balanceFromCents: number
  balanceToCents: number
}

/** The sum of matching transactions in one currency; currencies never mix. */
export interface CurrencyTotal {
  currency: Currency
  count: number
  cents: number
}
