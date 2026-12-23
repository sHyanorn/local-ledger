import type { ImportTarget, Mapping, Encoding } from './imports'
import type { Results, VaultState } from './ipc'
import type { RuleFields, RuleMatch } from './rules'
import type { ScheduleFields } from './schedules'
import type { Command } from './commands'
import type { Place } from './places'
import type { ExportFormat } from './export'
import type { Settings } from './settings'
import type { Currency } from './money'
import type {
  AccountFields,
  CategoryFields,
  TransactionCursor,
  TransactionFields,
  TransactionFilter,
  TransactionSelection,
} from './ledger'

type Updated<T> = T & { id: number }

// A change that would end a match between the ledger and a balance of the
// bank answers `checked` and is not made; `confirmed` makes it (D066).

/** The API that preload exposes to the renderer as `window.ledger`. */
export interface LedgerApi {
  readonly version: string
  /** The operating system, as Node names it: darwin, win32 or linux. */
  readonly platform: string
  readonly commands: {
    /** Calls back with each menu command; returns a function that stops. */
    on(listener: (command: Command) => void): () => void
  }
  readonly vault: {
    status(): Promise<VaultState>
    /** With the recovery key the page has shown, from newRecoveryKey. */
    create(
      password: string,
      recoveryKey: string,
    ): Promise<Results['vault:create']>
    unlock(password: string): Promise<Results['vault:unlock']>
    lock(): Promise<void>
    /**
     * With a new recovery key, shown first, when the vault has one, whole or
     * damaged; otherwise null.
     */
    changePassword(
      current: string,
      next: string,
      recoveryKey: string | null,
    ): Promise<Results['vault:change-password']>
    /** What the page should say or do once after it loads; taking it clears it. */
    takeNotice(): Promise<Results['vault:take-notice']>
    /** A key for the page to show and send back; the host keeps none. */
    newRecoveryKey(): Promise<Results['vault:new-recovery-key']>
    recovery(): Promise<Results['vault:recovery']>
    /** Whether the key opens the vault's recovery record; nothing changes. */
    checkRecoveryKey(
      recoveryKey: string,
    ): Promise<Results['vault:check-recovery-key']>
    /** Sets a new master password on a locked vault, which then opens. */
    recover(
      recoveryKey: string,
      password: string,
    ): Promise<Results['vault:recover']>
    /** Replaces the recovery key with one shown first, or with null removes it. */
    setRecoveryKey(
      password: string,
      recoveryKey: string | null,
    ): Promise<Results['vault:set-recovery-key']>
  }
  readonly page: {
    /**
     * Has the main process show a new page in place of this one, which ends
     * with its process; the new page opens at the place given, or with null
     * where the vault's state puts it.
     */
    replace(place: Place | null): Promise<void>
  }
  readonly accounts: {
    list(): Promise<Results['accounts:list']>
    create(fields: AccountFields): Promise<Results['accounts:create']>
    update(
      fields: Updated<AccountFields>,
      confirmed?: boolean,
    ): Promise<Results['accounts:update']>
    archive(id: number, archived: boolean): Promise<Results['accounts:archive']>
    delete(id: number): Promise<Results['accounts:delete']>
    /**
     * The opening balance plus the transactions to the end of the day; keeps
     * the bank's balance when it is the same (D066).
     */
    check(
      id: number,
      date: string,
      bankCents: number,
    ): Promise<Results['accounts:check']>
    /** Forgets the bank's balance kept for the day. */
    removeCheck(
      id: number,
      date: string,
    ): Promise<Results['accounts:remove-check']>
  }
  readonly categories: {
    list(): Promise<Results['categories:list']>
    create(fields: CategoryFields): Promise<Results['categories:create']>
    update(
      fields: Updated<CategoryFields>,
    ): Promise<Results['categories:update']>
    delete(id: number): Promise<Results['categories:delete']>
  }
  readonly transactions: {
    page(
      filter: TransactionFilter,
      limit: number,
      after?: TransactionCursor,
    ): Promise<Results['transactions:page']>
    totals(filter: TransactionFilter): Promise<Results['transactions:totals']>
    create(
      fields: TransactionFields,
      confirmed?: boolean,
    ): Promise<Results['transactions:create']>
    update(
      fields: Updated<TransactionFields>,
      confirmed?: boolean,
    ): Promise<Results['transactions:update']>
    /** Changes only the category, leaving the rest as stored. */
    setCategory(
      id: number,
      categoryId: number | null,
    ): Promise<Results['transactions:set-category']>
    /**
     * Gives many transactions a category, or none, but for split ones and
     * transfers, which `left` counts.
     */
    categorize(
      selection: TransactionSelection,
      categoryId: number | null,
    ): Promise<Results['transactions:categorize']>
    /** Puts back what the last `categorize` replaced, but for later changes, which `kept` counts. */
    undoCategorize(
      change: number,
    ): Promise<Results['transactions:undo-categorize']>
    delete(
      id: number,
      confirmed?: boolean,
    ): Promise<Results['transactions:delete']>
  }
  readonly imports: {
    /** Asks the user for a CSV file and reads it; the file waits in the vault host. */
    open(): Promise<Results['import:open']>
    /** Reads a file dropped on the window, as open reads a chosen one. */
    drop(
      name: string,
      bytes: Uint8Array<ArrayBuffer>,
    ): Promise<Results['import:drop']>
    preview(request: ImportRequest): Promise<Results['import:preview']>
    /**
     * Imports the rows whose indexes are selected, and gives the accounts in
     * `openings` the opening balance the preview offers them.
     */
    commit(
      request: ImportRequest,
      selected: number[],
      openings: number[],
      confirmed?: boolean,
    ): Promise<Results['import:commit']>
    discard(id: string): Promise<void>
    batches(): Promise<Results['import:batches']>
    /** Removes an import's transactions, edited or not. */
    undo(batchId: number, confirmed?: boolean): Promise<Results['import:undo']>
  }
  readonly rules: {
    list(): Promise<Results['rules:list']>
    /** With `apply`, also categorizes the uncategorized transactions it matches first. */
    create(
      fields: RuleFields & { apply: boolean },
    ): Promise<Results['rules:create']>
    update(fields: Updated<RuleFields>): Promise<Results['rules:update']>
    delete(id: number): Promise<Results['rules:delete']>
    /** One place earlier (-1) or later (1). */
    move(id: number, offset: -1 | 1): Promise<Results['rules:move']>
    reach(rule: {
      pattern: string
      match: RuleMatch
      id?: number
    }): Promise<Results['rules:reach']>
    /** A rule to offer after the user set this transaction's category. */
    suggest(transactionId: number): Promise<Results['rules:suggest']>
    /** Stops suggesting rules for this payee. */
    decline(pattern: string): Promise<void>
  }
  readonly budgets: {
    /** Each category's budget in effect and its spending in the month (YYYY-MM). */
    month(month: string): Promise<Results['budgets:month']>
    /** Sets a category's budget from the month on; null ends it from then. */
    set(
      categoryId: number,
      month: string,
      amountCents: number | null,
    ): Promise<Results['budgets:set']>
  }
  readonly reports: {
    /** The month's income, spending and categories, and the twelve months to it. */
    month(month: string, currency: Currency): Promise<Results['reports:month']>
    /** A category's spending in each of the twelve months to this one. */
    trend(
      categoryId: number,
      month: string,
      currency: Currency,
    ): Promise<Results['reports:trend']>
  }
  readonly backup: {
    /**
     * Seals a backup under the master password, which must be the current
     * one, and asks where to save it.
     */
    save(password: string): Promise<Results['backup:save']>
    /** Where automatic backups go, and how the last one went. */
    auto(): Promise<Results['backup:auto']>
    /**
     * Asks for a folder for automatic backups, turns them on there and
     * saves one now; refuses a folder inside the app's own data folder.
     */
    chooseFolder(): Promise<Results['backup:auto-choose']>
    /** Turns automatic backups off; the files saved stay. */
    turnOff(): Promise<Results['backup:auto-off']>
  }
  readonly restore: {
    /** Asks for a backup file and keeps it in the vault host. */
    open(): Promise<Results['restore:open']>
    /** Opens the chosen backup with its password and says what it holds. */
    check(password: string): Promise<Results['restore:check']>
    /**
     * Puts the checked backup in place of the vault, which is moved aside.
     * From an open vault, with its current password, which the restored
     * vault keeps; at setup, with null, and the backup's password applies.
     * The restored vault has the recovery key the page has shown, or none.
     */
    commit(
      currentPassword: string | null,
      recoveryKey: string | null,
    ): Promise<Results['restore:commit']>
    discard(): Promise<void>
  }
  readonly settings: {
    get(): Promise<Results['settings:get']>
    /** Stores the given settings and returns them all. */
    update(changes: Partial<Settings>): Promise<Results['settings:update']>
  }
  readonly export: {
    /**
     * Asks where to save the month's statement in one currency, then writes
     * it there, unencrypted.
     */
    save(
      month: string,
      currency: Currency,
      format: ExportFormat,
    ): Promise<Results['export:save']>
    /**
     * Asks where to save every transaction of the ledger as CSV, then writes
     * it there, unencrypted.
     */
    all(): Promise<Results['export:all']>
  }
  readonly transfers: {
    /** Pairs that may be one transfer but have other candidates. */
    possible(): Promise<Results['transfers:possible']>
    count(): Promise<Results['transfers:count']>
    /** Transactions this one could be paired with by hand. */
    choices(transactionId: number): Promise<Results['transfers:choices']>
    link(
      transactionId: number,
      otherId: number,
    ): Promise<Results['transfers:link']>
    /** Splits a transfer; the two are not offered as a pair again. */
    unlink(transactionId: number): Promise<Results['transfers:unlink']>
    /** Records that two transactions are not a transfer. */
    reject(outId: number, inId: number): Promise<Results['transfers:reject']>
  }
  readonly schedules: {
    list(): Promise<Results['schedules:list']>
    /** Saves it, then adds or takes its transactions due by today. */
    create(
      fields: ScheduleFields,
      confirmed?: boolean,
    ): Promise<Results['schedules:create']>
    /** The new fields reach only the dates after the last it handled. */
    update(
      fields: Updated<ScheduleFields>,
      confirmed?: boolean,
    ): Promise<Results['schedules:update']>
    /** The transactions it added stay in the ledger. */
    delete(id: number): Promise<Results['schedules:delete']>
    /**
     * Adds or takes the transactions due by today; more than a few of one
     * schedule, or far ahead, are left `waiting` until `confirmed` (D083).
     */
    post(confirmed?: boolean): Promise<Results['schedules:post']>
  }
}

export interface ImportRequest {
  id: string
  encoding: Encoding
  mapping: Mapping
  targets: ImportTarget[]
}
