// Scheduled transactions (D064). Each date a schedule falls on is handled
// once, in date order: a transaction already in the ledger that matches it
// is taken, or else one is added. A row of schedule_occurrences records
// each date with its transaction, written in the same SQLite transaction,
// so no date is handled twice, also after a crash or with the clock set
// back, and a deleted transaction is not added again.
import type { Outcome } from '../../shared/ipc'
import {
  datesThrough,
  shiftDays,
  type Posted,
  type Schedule,
  type ScheduleFields,
} from '../../shared/schedules'
import type { Db } from '../vault/database'
import { found, orNotFound } from './errors'

/** How many days from a date a transaction may be and still be taken for it. */
const TAKE_DAYS = 4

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
 * Handles the schedule's dates after the last it handled, through `today`.
 * A transaction is taken when it is in the account with the exact amount,
 * within TAKE_DAYS of the date, taken for no other date, and in the
 * schedule's category or with no category on either side; the nearest is
 * taken, then the one entered first. An archived account's dates are
 * handled with nothing added.
 */
function post(db: Db, schedule: Row, today: string): Posted {
  const take = db.prepare<Record<string, unknown>, { id: number }>(
    `SELECT t.id FROM transactions t
     WHERE t.account_id = @accountId AND t.amount_cents = @amountCents
       AND t.date BETWEEN @from AND @to
       AND NOT EXISTS (
         SELECT 1 FROM schedule_occurrences o WHERE o.transaction_id = t.id)
       -- A split transaction is in its lines' categories (D061).
       AND (@categoryId IS NULL OR EXISTS (
         SELECT 1 FROM category_amounts c
         WHERE c.id = t.id
           AND (c.category_id IS NULL OR c.category_id = @categoryId)))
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
  const posted = { added: 0, taken: 0 }
  for (const date of datesThrough(schedule, schedule.lastDate, today)) {
    let transactionId: number | null = null
    if (schedule.archived === 0) {
      const values = {
        ...row(schedule),
        date,
        from: shiftDays(date, -TAKE_DAYS),
        to: shiftDays(date, TAKE_DAYS),
      }
      transactionId = take.get(values)?.id ?? null
      if (transactionId !== null) {
        posted.taken++
      } else {
        transactionId = Number(add.run(values).lastInsertRowid)
        posted.added++
      }
    }
    record.run(schedule.id, date, transactionId)
  }
  return posted
}

const postOne = (db: Db, id: number, today: string) =>
  post(db, db.prepare(`${SELECT} WHERE s.id = ?`).get(id) as Row, today)

/** Handles every schedule's dates due by `today`, all or none. */
export function postSchedules(db: Db, today: string): Posted {
  return db.transaction(() => {
    const total = { added: 0, taken: 0 }
    const rows = db.prepare(`${SELECT} ORDER BY s.id`).all() as Row[]
    for (const schedule of rows) {
      const posted = post(db, schedule, today)
      total.added += posted.added
      total.taken += posted.taken
    }
    return total
  })()
}

export type ScheduleCreated =
  ({ ok: true; id: number } & Posted) | { ok: false; reason: 'not-found' }
export type ScheduleUpdated =
  ({ ok: true } & Posted) | { ok: false; reason: 'not-found' }

/** Saves a schedule and handles its dates due by `today` with it. */
export function createSchedule(
  db: Db,
  fields: ScheduleFields,
  today: string,
): ScheduleCreated {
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
      return { ok: true as const, id, ...postOne(db, id, today) }
    })(),
  )
}

/**
 * Saves a schedule's new fields, which reach only the dates after the last
 * it handled, and handles its dates due by `today` with them.
 */
export function updateSchedule(
  db: Db,
  { id, ...fields }: ScheduleFields & { id: number },
  today: string,
): ScheduleUpdated {
  return orNotFound(() =>
    db.transaction((): ScheduleUpdated => {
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
      return { ok: true, ...postOne(db, id, today) }
    })(),
  )
}

/** The transactions it added stay in the ledger. */
export function deleteSchedule(db: Db, id: number): Outcome<'not-found'> {
  const { changes } = db.prepare('DELETE FROM schedules WHERE id = ?').run(id)
  return found(changes)
}
