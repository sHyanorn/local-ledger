// Channels between the preload and the vault host, with the schema the host
// validates each payload against; vault:lock and page:replace go to the main
// process.
import { z } from 'zod'
import {
  accountFields,
  categoryFields,
  schemas,
  categoryChange,
  transactionFilter,
} from './schemas'
import {
  MAX_FILE_BYTES,
  type FileProblem,
  type ImportBatch,
  type ImportFile,
  type ImportPreview,
} from './imports'
import type { Rule, RuleReach, RuleSuggestion } from './rules'
import type { Posted, Schedule, Waiting } from './schedules'
import type { PossibleTransfer, TransferSide } from './transfers'
import type { MonthBudgets } from './budgets'
import type { PossibleInReport, ReportData, TrendPoint } from './reports'
import type { AutoBackupState, BackupSummary } from './backup'
import type { Settings } from './settings'
import type {
  Account,
  AccountCheck,
  BalanceCheck,
  Category,
  CurrencyTotal,
  TransactionPage,
  OpeningChange,
} from './ledger'
import { PASSWORD_MAX, PASSWORD_MIN, passwordLength } from './password'
import { PLACES } from './places'
import { isRecoveryKey } from './recovery-key'

// Bounds the work done before normalization; NFKC can lengthen a string.
const passwordText = z.string().max(PASSWORD_MAX * 4)

/** A password being set: the full length rule applies. */
const newPassword = passwordText.refine((password) => {
  const length = passwordLength(password)
  return length >= PASSWORD_MIN && length <= PASSWORD_MAX
})

/** A password being checked: only the upper bound, so a raised minimum never locks anyone out. */
const givenPassword = passwordText.refine((password) => {
  const length = passwordLength(password)
  return length >= 1 && length <= PASSWORD_MAX
})

/**
 * The key the page showed, sent back with the operation that seals it; the
 * schema takes any text that reads as a key.
 */
const issuedKey = z.string().max(64).refine(isRecoveryKey)

/** A key as typed; the host reads it and answers a wrong one as wrong. */
const typedKey = z.string().max(256)

export const channels = {
  'vault:status': z.undefined(),
  'vault:create': z.strictObject({
    password: newPassword,
    recoveryKey: issuedKey,
  }),
  'vault:unlock': z.strictObject({ password: givenPassword }),
  'vault:lock': z.undefined(),
  'page:replace': z.enum(PLACES).nullable(),
  'vault:change-password': z.strictObject({
    current: givenPassword,
    next: newPassword,
    recoveryKey: issuedKey.nullable(),
  }),
  'vault:take-notice': z.undefined(),
  'vault:new-recovery-key': z.undefined(),
  'vault:recovery': z.undefined(),
  'vault:check-recovery-key': z.strictObject({ recoveryKey: typedKey }),
  'vault:recover': z.strictObject({
    recoveryKey: typedKey,
    password: newPassword,
  }),
  'vault:set-recovery-key': z.strictObject({
    password: givenPassword,
    recoveryKey: issuedKey.nullable(),
  }),
  'accounts:list': z.undefined(),
  'accounts:create': accountFields,
  'accounts:update': schemas.accountUpdate,
  'accounts:archive': schemas.accountArchive,
  'accounts:delete': schemas.id,
  'accounts:check': schemas.accountCheck,
  'accounts:remove-check': schemas.accountRemoveCheck,
  'categories:list': z.undefined(),
  'categories:create': categoryFields,
  'categories:update': schemas.categoryUpdate,
  'categories:delete': schemas.id,
  'transactions:page': schemas.transactionPage,
  'transactions:totals': transactionFilter,
  'transactions:create': schemas.transactionCreate,
  'transactions:update': schemas.transactionUpdate,
  'transactions:set-category': schemas.transactionCategory,
  'transactions:categorize': categoryChange,
  'transactions:undo-categorize': schemas.transactionUndoCategorize,
  'transactions:delete': schemas.confirmedId,
  'import:open': z.undefined(),
  'import:drop': z.strictObject({
    name: z.string().max(1024),
    bytes: z
      .instanceof(Uint8Array)
      .refine((bytes) => bytes.byteLength <= MAX_FILE_BYTES),
  }),
  'import:preview': schemas.importPreview,
  'import:commit': schemas.importCommit,
  'import:discard': schemas.importDiscard,
  'import:batches': z.undefined(),
  'import:undo': schemas.confirmedId,
  'rules:list': z.undefined(),
  'rules:create': schemas.ruleCreate,
  'rules:update': schemas.ruleUpdate,
  'rules:delete': schemas.id,
  'rules:move': schemas.ruleMove,
  'rules:reach': schemas.ruleReach,
  'rules:suggest': schemas.id,
  'rules:decline': schemas.ruleDismiss,
  'transfers:possible': z.undefined(),
  'transfers:count': z.undefined(),
  'transfers:choices': schemas.id,
  'transfers:link': schemas.transferLink,
  'transfers:unlink': schemas.id,
  'transfers:reject': schemas.transferReject,
  'schedules:list': z.undefined(),
  'schedules:create': schemas.scheduleCreate,
  'schedules:update': schemas.scheduleUpdate,
  'schedules:delete': schemas.id,
  'schedules:post': schemas.schedulePost,
  'budgets:month': schemas.budgetMonth,
  'budgets:set': schemas.budgetSet,
  'reports:month': schemas.report,
  'reports:trend': schemas.trend,
  'export:save': schemas.exportSave,
  'export:all': z.undefined(),
  'settings:get': z.undefined(),
  'backup:save': z.strictObject({ password: givenPassword }),
  'backup:auto': z.undefined(),
  'backup:auto-choose': z.undefined(),
  'backup:auto-off': z.undefined(),
  'restore:open': z.undefined(),
  'restore:check': z.strictObject({ password: givenPassword }),
  'restore:commit': z.strictObject({
    currentPassword: givenPassword.nullable(),
    recoveryKey: issuedKey.nullable(),
  }),
  'restore:discard': z.undefined(),
  'settings:update': schemas.settingsUpdate,
} as const

export type Channel = keyof typeof channels
export type Payload<C extends Channel> = z.infer<(typeof channels)[C]>

/** A call from a page to the vault host, over the page's port. */
export interface PortCall {
  id: number
  channel: string
  payload: unknown
}

/** The host's answer: the result, or only a code. */
export type PortAnswer =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; code: string }

export type VaultState = 'new' | 'locked' | 'unlocked' | 'damaged'

/** How the recovery record in vault.json stands. */
export type RecoveryState = 'none' | 'whole' | 'damaged'

/**
 * Something the vault host has the next page say or do once; a changed
 * recovery key opens Settings, where the change was made.
 */
export type Notice =
  | 'password-changed'
  | 'recovery-key-changed'
  | 'recovery-record-damaged'
  | 'auto-backup-failed'
  | 'auto-backup-offer'

export type Outcome<Reason extends string> =
  { ok: true } | { ok: false; reason: Reason }

/** An outcome that names the new record. */
export type Created<Reason extends string> =
  { ok: true; id: number } | { ok: false; reason: Reason }

/**
 * A change not made: the ledger would no longer match these balances of the
 * bank, one an account. The same call with `confirmed` makes it (D066).
 */
export interface Checked {
  ok: false
  reason: 'checked'
  checks: AccountCheck[]
  /** Opening balances it would put back under transactions that stay; only an undo has them (D068). */
  openings?: OpeningChange[]
}

export interface Results {
  'vault:status': VaultState
  'vault:create': Outcome<'exists' | 'locked'>
  'vault:unlock': Outcome<
    'wrong-password' | 'no-vault' | 'damaged' | 'newer' | 'locked'
  >
  'vault:lock': void
  'page:replace': void
  'vault:change-password': Outcome<'wrong-password' | 'locked' | 'damaged'>
  'vault:take-notice': Notice | null
  'vault:new-recovery-key': string
  'vault:recovery': RecoveryState
  'vault:check-recovery-key': Outcome<
    'wrong-recovery-key' | 'record-damaged' | 'damaged' | 'locked'
  >
  'vault:recover': Outcome<
    'wrong-recovery-key' | 'record-damaged' | 'damaged' | 'newer' | 'locked'
  >
  'vault:set-recovery-key': Outcome<'wrong-password' | 'locked' | 'damaged'>
  'accounts:list': Account[]
  'accounts:create': Created<'duplicate'>
  'accounts:update':
    Outcome<'duplicate' | 'not-found' | 'currency-in-use'> | Checked
  'accounts:archive': Outcome<'not-found'>
  'accounts:delete': Outcome<'in-use' | 'not-found'>
  'accounts:check':
    { ok: true; cents: number } | { ok: false; reason: 'not-found' }
  'accounts:remove-check': Outcome<'not-found'>
  'categories:list': Category[]
  'categories:create': Created<'duplicate' | 'not-found' | 'too-deep'>
  'categories:update': Outcome<'duplicate' | 'not-found' | 'too-deep'>
  'categories:delete': Outcome<'not-found'>
  'transactions:page': TransactionPage
  'transactions:totals': CurrencyTotal[]
  'transactions:create': Created<'not-found'> | Checked
  'transactions:update': Outcome<'not-found'> | Checked
  'transactions:set-category': Outcome<'not-found'>
  /** With the number that undoes it, or null when nothing changed. */
  'transactions:categorize':
    | {
        ok: true
        change: number | null
        changed: number
        /** Selected ones that had the category before. */
        already: number
        left: number
      }
    | { ok: false; reason: 'not-found' }
  'transactions:undo-categorize':
    | { ok: true; restored: number; kept: number }
    | { ok: false; reason: 'not-found' }
  'transactions:delete': Outcome<'not-found'> | Checked
  'import:open':
    | { ok: true; file: ImportFile }
    | { ok: false; reason: FileProblem | 'cancelled' }
  'import:drop':
    { ok: true; file: ImportFile } | { ok: false; reason: FileProblem }
  'import:preview':
    | { ok: true; preview: ImportPreview }
    | { ok: false; reason: FileProblem | 'not-found' }
  'import:commit':
    | {
        ok: true
        id: number
        count: number
        paired: number
        balances: BalanceCheck[]
      }
    | {
        ok: false
        reason: FileProblem | 'not-found' | 'nothing' | 'changed' | 'full'
      }
    | Checked
  'import:discard': void
  'import:batches': ImportBatch[]
  'import:undo':
    | { ok: true; count: number; kept: number }
    | { ok: false; reason: 'not-found' }
    | Checked
  'rules:list': Rule[]
  'rules:create':
    | { ok: true; id: number; applied: number }
    | { ok: false; reason: 'not-found' }
  'rules:update': Outcome<'not-found'>
  'rules:delete': Outcome<'not-found'>
  'rules:move': Outcome<'not-found'>
  'rules:reach': RuleReach
  'rules:suggest': RuleSuggestion | null
  'rules:decline': void
  'transfers:possible': PossibleTransfer[]
  'transfers:count': number
  'transfers:choices': TransferSide[]
  'transfers:link': Outcome<'not-found' | 'not-a-pair'>
  'transfers:unlink': Outcome<'not-found'>
  'transfers:reject': Outcome<'not-found'>
  'schedules:list': Schedule[]
  'schedules:create':
    | ({ ok: true; id: number } & Posted)
    | { ok: false; reason: 'not-found' }
    | Checked
  'schedules:update':
    ({ ok: true } & Posted) | { ok: false; reason: 'not-found' } | Checked
  'schedules:delete': Outcome<'not-found'>
  /** With the bank's balances the transactions added end the match of. */
  'schedules:post': Posted & { waiting?: Waiting; checks: AccountCheck[] }
  'budgets:month': MonthBudgets & { possible: number }
  'budgets:set': Outcome<'not-found'>
  'reports:month': ReportData & { possible: PossibleInReport }
  'reports:trend': TrendPoint[]
  'export:save': Outcome<
    'cancelled' | 'busy' | 'unwritable' | 'unwritable-kept'
  >
  'export:all': Results['export:save']
  'settings:get': Settings
  'restore:open':
    | { ok: true; name: string }
    | {
        ok: false
        reason: 'cancelled' | 'busy' | 'too-large' | 'unreadable' | 'invalid'
      }
  'restore:check':
    | { ok: true; summary: BackupSummary }
    | {
        ok: false
        reason:
          | 'no-file'
          | 'busy'
          | 'invalid'
          | 'wrong-password'
          | 'newer'
          | 'damaged'
      }
  'restore:commit': Outcome<
    'not-checked' | 'busy' | 'wrong-password' | 'exists' | 'damaged'
  >
  'restore:discard': void
  'backup:save': Outcome<
    | 'wrong-password'
    | 'damaged'
    | 'cancelled'
    | 'unwritable'
    | 'unwritable-kept'
  >
  'settings:update': Settings
  'backup:auto': AutoBackupState
  'backup:auto-choose': Outcome<'cancelled' | 'inside'>
  'backup:auto-off': void
}
