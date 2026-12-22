// Which incoming rows the ledger already holds. Nothing here changes or
// removes a transaction: it only decides which rows are new.
//
// A row's fingerprint is its account, date, amount and description, plus its
// occurrence among identical rows of the file (YNAB's import_id has no
// description). Two genuine purchases alike in every way are occurrences 1 and
// 2, so both import; a later file that overlaps gives them the same
// fingerprints, so neither repeats. A row of an OFX file with the bank's ID
// for it, the FITID, is fingerprinted by that ID, date and amount instead,
// marked `fitid:`, so only the same ID, date and amount make a duplicate.
//
// A row with a FITID the account holds under another date or amount is a
// likely duplicate of the transaction with that FITID nearest in date, then
// in amount: banks give a transaction again a day later or for another
// amount, and a second instalment of one FITID left for the user to tick
// costs less than a transaction counted twice without notice (D058).
//
// Any other row without an exact match may still be a transaction already
// there: one of the same amount in the same account within a few days. An
// imported one counts only when the words of one payee (payeeOf) include
// every word of the other, so a bus fare beside an imported coffee of the
// same amount stays new while a row the bank reformatted is caught; one
// entered by hand counts by amount and date alone, since it is often typed in
// other words, and so does one imported with a FITID, since CSV files and OFX
// files word descriptions differently. A row with a FITID is never a likely
// duplicate of a transaction with another FITID, as a different FITID is a
// different transaction; it takes any other by amount and date alone, for the
// same reason. Each existing transaction answers for one row at most, so two
// alike rows against one transaction leave one of them new.
import { createHash } from 'node:crypto'
import type { ExistingMatch, RowStatus } from '../../shared/imports'
import { matchKey } from '../ledger/match-key'
import { payeeOf } from '../ledger/rules'
import type { Db } from '../vault/database'

/** Days apart that a reworded or hand-entered transaction may be. */
const MATCH_DAYS = 4
/** Unclaimed candidates considered for each incoming row, nearest first. */
const NEAREST = 10
/** Marks the fingerprint of a row with a FITID. */
const FITID = 'fitid:'

export interface IncomingRow {
  index: number
  accountId: number
  date: string
  cents: number
  description: string
  /** The bank's ID of the transaction, given by an OFX file. */
  fitid?: string | null
}

interface Classified {
  fingerprint: string
  status: RowStatus
  match: ExistingMatch | null
  /** The transaction a duplicate is, with its amount now. */
  held: { id: number; amountCents: number } | null
}

/** Fingerprints in file order; identical rows are counted, not merged. */
export function fingerprints(rows: readonly IncomingRow[]): string[] {
  const seen = new Map<string, number>()
  return rows.map((row) => {
    const values = row.fitid
      ? [row.fitid, row.date, row.cents]
      : [row.date, row.cents, matchKey(row.description)]
    const key = [row.accountId, row.fitid ? FITID : '', ...values].join(
      '\u001f',
    )
    const occurrence = (seen.get(key) ?? 0) + 1
    seen.set(key, occurrence)
    const hash = createHash('sha256')
      .update([...values, occurrence].join('\u001f'))
      .digest('hex')
    return row.fitid ? FITID + hash : hash
  })
}

const DAY = 86_400_000
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY
const shiftDate = (date: string, days: number) =>
  new Date((dayNumber(date) + days) * DAY).toISOString().slice(0, 10)

const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 1),
  )

/** Words two descriptions share, of all their words: 0 to 1. */
export function similarity(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): number {
  if (left.size === 0 && right.size === 0) return 0
  let shared = 0
  for (const word of left) if (right.has(word)) shared++
  return shared / (left.size + right.size - shared)
}

/** Whether every word of one set is in the other. */
const within = (left: ReadonlySet<string>, right: ReadonlySet<string>) => {
  const [small, large] = left.size <= right.size ? [left, right] : [right, left]
  for (const word of small) if (!large.has(word)) return false
  return true
}

export function classify(db: Db, rows: readonly IncomingRow[]): Classified[] {
  const prints = fingerprints(rows)
  const wordSets = new Map<string, Set<string>>()
  // Without numbers for transfers too: a bank can word one with a new one.
  const wordsOf = (text: string) => {
    let set = wordSets.get(text)
    if (!set) wordSets.set(text, (set = words(payeeOf(text, false))))
    return set
  }
  const exact = db.prepare<
    [number, string],
    { id: number; amountCents: number }
  >(
    'SELECT id, amount_cents AS amountCents FROM transactions WHERE account_id = ? AND hash = ?',
  )
  // Transactions an exact fingerprint already accounts for.
  const taken = new Set<number>()
  const result: Classified[] = rows.map((row, position) => {
    const fingerprint = prints[position] ?? ''
    const found = exact.get(row.accountId, fingerprint)
    if (found) taken.add(found.id)
    return {
      fingerprint,
      status: found ? 'duplicate' : 'new',
      match: null,
      held: found ?? null,
    }
  })

  // Transactions matched exactly are no candidates; they leave before the
  // limit below, so they cannot crowd out a real one.
  db.exec(
    'CREATE TEMP TABLE IF NOT EXISTS dedup_taken (id INTEGER PRIMARY KEY)',
  )
  db.exec('DELETE FROM temp.dedup_taken')
  const take = db.prepare(
    'INSERT OR IGNORE INTO temp.dedup_taken (id) VALUES (?)',
  )
  for (const id of taken) take.run(id)

  // Each new row, in file order, takes the best of its nearest unclaimed
  // candidates and claims it. Looking at a few each keeps
  // many alike rows on alike days from comparing every one with every other,
  // and claiming as it goes means no row runs short of candidates.
  const near = db.prepare<
    [number, number, string, string, number, string, number],
    {
      id: number
      date: string
      amountCents: number
      description: string
      imported: number
    }
  >(
    `SELECT id, date, amount_cents AS amountCents, description,
       hash IS NOT NULL AND substr(hash, 1, 6) <> '${FITID}' AS imported
     FROM transactions
     WHERE account_id = ? AND amount_cents = ? AND date BETWEEN ? AND ?
       AND id NOT IN (SELECT id FROM temp.dedup_taken)
       AND (? = 0 OR hash IS NULL OR substr(hash, 1, 6) <> '${FITID}')
     ORDER BY abs(julianday(date) - julianday(?)), id
     LIMIT ${NEAREST} OFFSET ?`,
  )
  const sameFitid = db.prepare<[number, string, string, number], ExistingMatch>(
    `SELECT id, date, amount_cents AS amountCents, description
     FROM transactions
     WHERE account_id = ? AND fitid = ?
       AND id NOT IN (SELECT id FROM temp.dedup_taken)
     ORDER BY abs(julianday(date) - julianday(?)), abs(amount_cents - ?), id
     LIMIT 1`,
  )
  rows.forEach((row, position) => {
    const entry = result[position]
    if (entry?.status !== 'new') return
    const held = row.fitid
      ? sameFitid.get(row.accountId, row.fitid, row.date, row.cents)
      : undefined
    if (held) {
      take.run(held.id)
      entry.status = 'possible'
      entry.match = held
      return
    }
    const payee = wordsOf(row.description)
    let best: { match: ExistingMatch; days: number; alike: number } | null =
      null
    let considered = 0
    // Imported rows of other payees are passed over, a page at a time.
    for (let offset = 0; considered < NEAREST; offset += NEAREST) {
      const page = near.all(
        row.accountId,
        row.cents,
        shiftDate(row.date, -MATCH_DAYS),
        shiftDate(row.date, MATCH_DAYS),
        row.fitid ? 1 : 0,
        row.date,
        offset,
      )
      for (const { imported, ...match } of page) {
        if (considered === NEAREST) break
        const other = wordsOf(match.description)
        if (imported && !row.fitid && !within(other, payee)) continue
        considered++
        const days = Math.abs(dayNumber(match.date) - dayNumber(row.date))
        const alike = similarity(other, payee)
        // Nearest date first, then the most alike; the query gives ties by id.
        if (
          !best ||
          days < best.days ||
          (days === best.days && alike > best.alike)
        ) {
          best = { match, days, alike }
        }
      }
      if (page.length < NEAREST) break
    }
    if (!best) return
    take.run(best.match.id)
    entry.status = 'possible'
    entry.match = best.match
  })
  return result
}
