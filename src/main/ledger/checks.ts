// Balance checks (D066). When the ledger's balance of an account at the end
// of a day is the bank's, the bank's balance is kept with its day. Whether
// the ledger still matches it is worked out from the ledger at every read,
// so no way of writing to the ledger can hide a change to a checked balance.
import type { Checked, Outcome, Results } from '../../shared/ipc'
import type {
  AccountCheck,
  BalanceCheck,
  OpeningChange,
} from '../../shared/ledger'
import { shiftDays } from '../../shared/schedules'
import type { Db } from '../vault/database'
import { found } from './errors'

/** The opening balance plus the transactions to the end of the day; null without the account. */
export function balanceOn(db: Db, id: number, date: string): number | null {
  const row = db
    .prepare<[string, number], { cents: number }>(
      `SELECT a.opening_balance_cents + ifnull(
           (SELECT sum(amount_cents) FROM transactions
            WHERE account_id = a.id AND date <= ?), 0) AS cents
       FROM accounts a WHERE a.id = ?`,
    )
    .get(date, id)
  return row?.cents ?? null
}

/** Whether the ledger's balance is the bank's. */
export const matches = ({ bankCents, ledgerCents }: BalanceCheck) =>
  ledgerCents === bankCents

/**
 * Every check kept, by account and day, with the ledger's balance now. Each
 * adds the transactions since the check before it, so an account's
 * transactions are read once, however many checks it has.
 */
export function listChecks(db: Db): AccountCheck[] {
  return db
    .prepare(
      `WITH parts AS (
         SELECT c.account_id, c.date, c.bank_cents,
           (SELECT ifnull(sum(t.amount_cents), 0) FROM transactions t
            WHERE t.account_id = c.account_id
              AND t.date > c.before AND t.date <= c.date) AS cents
         FROM (SELECT *, lag(date, 1, '') OVER (
                 PARTITION BY account_id ORDER BY date) AS before
               FROM balance_checks) c)
       SELECT a.id AS accountId, a.name AS account, a.currency, p.date,
         p.bank_cents AS bankCents,
         a.opening_balance_cents + sum(p.cents) OVER (
           PARTITION BY p.account_id ORDER BY p.date) AS ledgerCents
       FROM parts p JOIN accounts a ON a.id = p.account_id
       ORDER BY a.id, p.date`,
    )
    .all() as AccountCheck[]
}

/**
 * Keeps the bank's balance if the ledger's matches it, in the SQLite
 * transaction of its caller, which found the ledger's. Today can still
 * bring transactions, so a match dated today or later is kept as of
 * yesterday, with the bank's balance less the transactions since, which is
 * the ledger's then. A check by hand takes the place of one on its day; one
 * an import makes does so only with another balance, so undoing the import
 * leaves the check that was there.
 */
export function keepCheck(
  db: Db,
  check: BalanceCheck,
  today: string,
  batchId: number | null,
): void {
  if (!matches(check)) return
  const { accountId, date } = check
  const day = date < today ? date : shiftDays(today, -1)
  db.prepare(
    `INSERT INTO balance_checks (account_id, date, bank_cents, import_batch_id)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, date) DO UPDATE
       SET bank_cents = excluded.bank_cents,
         import_batch_id = excluded.import_batch_id
       WHERE excluded.import_batch_id IS NULL
         OR bank_cents <> excluded.bank_cents`,
  ).run(accountId, day, balanceOn(db, accountId, day), batchId)
}

/** The ledger's balance at the end of a day the user gives the bank's for, kept when they match. */
export function checkBalance(
  db: Db,
  { id, date, bankCents }: { id: number; date: string; bankCents: number },
  today: string,
): Results['accounts:check'] {
  return db.transaction((): Results['accounts:check'] => {
    const ledgerCents = balanceOn(db, id, date)
    if (ledgerCents === null) return { ok: false, reason: 'not-found' }
    keepCheck(db, { accountId: id, date, bankCents, ledgerCents }, today, null)
    return { ok: true, cents: ledgerCents }
  })()
}

/**
 * What a change to the ledger gives, with the balances that matched the
 * bank's before it and no longer do. Each is compared with the bank's
 * balance kept before the change, since an import can restate a day.
 */
export function withBroken<R>(
  db: Db,
  change: () => R,
): { result: R; broken: AccountCheck[] } {
  const key = ({ accountId, date }: BalanceCheck) => `${accountId} ${date}`
  const matched = new Map(
    listChecks(db)
      .filter(matches)
      .map((check) => [key(check), check.bankCents]),
  )
  const result = change()
  const broken = listChecks(db)
    .filter((check) => matched.has(key(check)))
    .map((check) => ({ ...check, bankCents: matched.get(key(check))! }))
    .filter((check) => !matches(check))
  return { result, broken }
}

/** The latest of each account's checks, which come in date order. */
export const latestOfEach = (checks: AccountCheck[]): AccountCheck[] => [
  ...new Map(checks.map((check) => [check.accountId, check])).values(),
]

/** Thrown to take a change back; it never leaves `askFirst`. */
class NotConfirmed extends Error {
  readonly answer: Checked
  constructor(checks: AccountCheck[], openings: OpeningChange[]) {
    super('not confirmed')
    this.answer = {
      ok: false,
      reason: 'checked',
      checks,
      ...(openings.length > 0 && { openings }),
    }
  }
}

/**
 * Makes a change in one SQLite transaction, unless a balance that matched
 * the bank's would no longer: then, until the user confirms it, nothing is
 * changed and the answer names those balances. `excused` lets a balance go
 * without asking; `openingsOf` gives the opening balances the change put
 * back that ask too (D068).
 */
export function askFirst<R>(
  db: Db,
  confirmed: boolean | undefined,
  change: () => R,
  excused: (check: AccountCheck, result: R) => boolean = () => false,
  openingsOf: (result: R) => OpeningChange[] = () => [],
): R | Checked {
  if (confirmed) return db.transaction(change)()
  try {
    return db.transaction(() => {
      const { result, broken } = withBroken(db, change)
      const checks = broken.filter((check) => !excused(check, result))
      const openings = openingsOf(result)
      if (checks.length > 0 || openings.length > 0)
        throw new NotConfirmed(latestOfEach(checks), openings)
      return result
    })()
  } catch (error) {
    if (!(error instanceof NotConfirmed)) throw error
    return error.answer
  }
}

export function removeCheck(
  db: Db,
  { id, date }: { id: number; date: string },
): Outcome<'not-found'> {
  const { changes } = db
    .prepare('DELETE FROM balance_checks WHERE account_id = ? AND date = ?')
    .run(id, date)
  return found(changes)
}
