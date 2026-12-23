// Scheduled transactions (D064). Each date a schedule falls on is handled
// once, the dates of all schedules together in date order: a transaction
// already in the ledger that matches it is taken, or else one is added. A
// row of schedule_occurrences records each date with its transaction,
// written in the same SQLite transaction, so no date is handled twice, also
// after a crash or with the clock set back, and a deleted transaction is
// not added again.
import type { Outcome, Results } from '../../shared/ipc'
import {
  datesThrough,
  shiftDays,
  type Posted,
  type Schedule,
  type ScheduleFields,
  type Waiting,
} from '../../shared/schedules'
import type { Db } from '../vault/database'
import { found, orNotFound } from './errors'
import { IN_TRANSFER } from './transfers'

/** How many days from a date a transaction may be and still be taken for it. */
const TAKE_DAYS = 4
/** How many dates of one schedule are handled at once without asking. */
const UNASKED_MAX = 3

type Row = Omit<Schedule, 'archived'> & { archived: 0 | 1 }

const SELECT = `SELECT s.id, s.account_id AS accountId, s.description,
    s.amount_cents AS amountCents, s.category_id AS categoryId,
    ifnull(s.notes, '') AS notes, s.unit, s.every, s.first_date AS firstDate,
    s.end_date AS endDate, s.times, a.currency, a.archived,
    (SELECT max(date) FROM schedule_occurrences o
     WHERE o.schedule_id = s.id) AS lastDate
  FROM schedules s JOIN accounts a ON a.id = s.account_id`

const row = (fields: ScheduleFields) => ({
  ...fields,
  notes: fields.notes === '' ? null : fields.notes,
})

export function listSchedules(db: Db): Schedule[] {
  const rows = db
    .prepare(`${SELECT} ORDER BY s.description COLLATE NOCASE, s.id`)
    .all() as Row[]
  return rows.map((schedule) => ({
    ...schedule,
    archived: schedule.archived === 1,
  }))
}

/**
 * Handles each schedule's dates after the last it handled, through `today`,
 * all of them together: the nearest transactions are taken first, then in
 * date order, and the dates left add theirs. A transaction is taken when
 * it is in the account with the exact amount, within TAKE_DAYS of the date,
 * taken for no other date, no side of a transfer, and in the schedule's
 * category, a subcategory of it or its parent, or with no category on
 * either side, where a split one goes by its lines with a category; of two
 * as near, the one entered first is taken. An archived account's
 * dates are handled with nothing added.
 *
 * A schedule with more than UNASKED_MAX dates due, or one more than a year
 * after the newest transaction, waits with all of them, since the computer's
 * clock may be ahead (D083); but not the one just saved, whose dialog said
 * how many are due, nor any once the user has confirmed.
 */
function post(
  db: Db,
  today: string,
  confirmed: boolean,
  saved?: number,
): Posted & { waiting?: Waiting } {
  const nearest = db.prepare<
    Record<string, unknown>,
    { id: number; days: number }
  >(
    `SELECT t.id,
       CAST(abs(julianday(t.date) - julianday(@date)) AS INTEGER) AS days
     FROM transactions t
     WHERE t.account_id = @accountId AND t.amount_cents = @amountCents
       AND t.date BETWEEN @from AND @to
       AND NOT EXISTS (
         SELECT 1 FROM schedule_occurrences o WHERE o.transaction_id = t.id)
       AND NOT ${IN_TRANSFER}
       -- A split transaction is in its lines' categories (D061), and a
       -- line with none does not match. The schedule's category matches
       -- itself, its subcategories and its parent.
       AND (@categoryId IS NULL OR EXISTS (
         SELECT 1 FROM category_amounts c
         WHERE c.id = t.id
           AND ((c.category_id IS NULL AND NOT EXISTS (
                  SELECT 1 FROM split_lines s WHERE s.transaction_id = t.id))
             OR c.category_id IN (
               SELECT id FROM categories WHERE @categoryId IN (id, parent_id)
               UNION SELECT parent_id FROM categories WHERE id = @categoryId))))
     ORDER BY abs(julianday(t.date) - julianday(@date)), t.id
     LIMIT 1`,
  )
  const add = db.prepare(
    `INSERT INTO transactions
       (account_id, date, amount_cents, description, category_id, notes)
     VALUES (@accountId, @date, @amountCents, @description, @categoryId, @notes)`,
  )
  const record = db.prepare(
    `INSERT INTO schedule_occurrences (schedule_id, date, transaction_id)
     VALUES (?, ?, ?)`,
  )
  const newest = db
    .prepare('SELECT max(date) FROM transactions')
    .pluck()
    .get() as string | null
  // 29 February gives a date that does not exist but sorts in its place.
  const yearAfter =
    newest && `${Number(newest.slice(0, 4)) + 1}${newest.slice(4)}`
  const asking: string[] = []
  const due = (db.prepare(SELECT).all() as Row[])
    .flatMap((schedule) => {
      const dates = datesThrough(schedule, schedule.lastDate, today)
      const last = dates.at(-1)
      if (
        !confirmed &&
        schedule.id !== saved &&
        schedule.archived === 0 &&
        last !== undefined &&
        (dates.length > UNASKED_MAX || (yearAfter !== null && last > yearAfter))
      ) {
        asking.push(...dates)
        return []
      }
      return dates.map((date) => ({ schedule, date }))
    })
    .sort((a, b) =>
      a.date === b.date
        ? a.schedule.id - b.schedule.id
        : a.date < b.date
          ? -1
          : 1,
    )
    .map(({ schedule, date }) => ({
      schedule,
      date,
      values: {
        ...row(schedule),
        date,
        from: shiftDays(date, -TAKE_DAYS),
        to: shiftDays(date, TAKE_DAYS),
      },
    }))
  const posted = { added: 0, taken: 0 }
  // The nearest are taken first over all dates, so a date never takes the
  // transaction of another date's own day (D075).
  const taken = new Set<(typeof due)[number]>()
  let waiting = due.filter(({ schedule }) => schedule.archived === 0)
  for (let days = 0; days <= TAKE_DAYS && waiting.length > 0; days++) {
    waiting = waiting.filter((item) => {
      const found = nearest.get(item.values)
      if (found?.days !== days) return found !== undefined
      record.run(item.schedule.id, item.date, found.id)
      taken.add(item)
      posted.taken++
      return false
    })
  }
  for (const item of due) {
    if (taken.has(item)) continue
    let transactionId: number | null = null
    if (item.schedule.archived === 0) {
      transactionId = Number(add.run(item.values).lastInsertRowid)
      posted.added++
    }
    record.run(item.schedule.id, item.date, transactionId)
  }
  asking.sort()
  const [from] = asking
  const to = asking.at(-1)
  return from === undefined || to === undefined
    ? posted
    : { ...posted, waiting: { count: asking.length, from, to } }
}

/**
 * Handles every schedule's dates due by `today` in one SQLite transaction,
 * but those that wait for the user to confirm.
 */
export function postSchedules(
  db: Db,
  today: string,
  confirmed = false,
): Posted & { waiting?: Waiting } {
  return db.transaction(() => post(db, today, confirmed))()
}

/**
 * Saves a schedule and handles every schedule's dates due by `today`, but
 * those of others that wait for the user to confirm.
 */
export function createSchedule(
  db: Db,
  fields: ScheduleFields,
  today: string,
): Results['schedules:create'] {
  return orNotFound(() =>
    db.transaction(() => {
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO schedules (account_id, description, amount_cents,
             category_id, notes, unit, every, first_date, end_date, times)
           VALUES (@accountId, @description, @amountCents, @categoryId,
             @notes, @unit, @every, @firstDate, @endDate, @times)`,
        )
        .run(row(fields))
      const id = Number(lastInsertRowid)
      return { ok: true as const, id, ...post(db, today, false, id) }
    })(),
  )
}

/**
 * Saves a schedule's new fields, which reach only the dates after the last
 * it handled, and handles every schedule's dates due by `today`, but those
 * of others that wait for the user to confirm.
 */
export function updateSchedule(
  db: Db,
  { id, ...fields }: ScheduleFields & { id: number },
  today: string,
): Results['schedules:update'] {
  return orNotFound(() =>
    db.transaction((): Results['schedules:update'] => {
      const { changes } = db
        .prepare(
          `UPDATE schedules SET account_id = @accountId,
             description = @description, amount_cents = @amountCents,
             category_id = @categoryId, notes = @notes, unit = @unit,
             every = @every, first_date = @firstDate, end_date = @endDate,
             times = @times
           WHERE id = @id`,
        )
        .run({ id, ...row(fields) })
      if (changes === 0) return { ok: false, reason: 'not-found' }
      return { ok: true, ...post(db, today, false, id) }
    })(),
  )
}

/** The transactions it added stay in the ledger. */
export function deleteSchedule(db: Db, id: number): Outcome<'not-found'> {
  const { changes } = db.prepare('DELETE FROM schedules WHERE id = ?').run(id)
  return found(changes)
}
