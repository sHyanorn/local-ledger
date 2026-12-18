// Every transaction of the ledger as one CSV file (D056): UTF-8 with a byte
// order mark, CRLF between records, every field quoted, and text that starts
// like a formula prefixed with an apostrophe (D030). Each account's opening
// balance that is not zero comes first, as a row without a date.
import { centsToDecimal } from '../../shared/money'
import { TRANSFER_JOIN } from '../ledger/transactions'
import type { Db } from '../vault/database'
import { startsLikeFormula } from './formula'

const HEADER = [
  'Date',
  'Account',
  'Currency',
  'Description',
  'Amount',
  'Category',
  'Transfer account',
  'Notes',
]

const quoted = (value: string) => `"${value.replaceAll('"', '""')}"`
/** Text the user or a bank wrote, which a spreadsheet must not run. */
const text = (value: string) =>
  quoted(startsLikeFormula(value) ? `'${value}` : value)

export function ledgerCsv(db: Db): string {
  const openings = db
    .prepare(
      `SELECT name, currency, opening_balance_cents AS cents FROM accounts
       WHERE opening_balance_cents <> 0
       ORDER BY name COLLATE NOCASE`,
    )
    .all() as { name: string; currency: string; cents: number }[]
  const transactions = db
    .prepare(
      `SELECT t.date, a.name AS account, a.currency, t.description,
         t.amount_cents AS cents,
         CASE WHEN p.name IS NULL THEN ifnull(c.name, '')
           ELSE p.name || ' › ' || c.name END AS category,
         ifnull(oa.name, '') AS transfer, ifnull(t.notes, '') AS notes
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN categories p ON p.id = c.parent_id
       ${TRANSFER_JOIN}
       LEFT JOIN accounts oa ON oa.id = other.account_id
       ORDER BY t.date, t.id`,
    )
    .all() as {
    date: string
    account: string
    currency: string
    description: string
    cents: number
    category: string
    transfer: string
    notes: string
  }[]
  const lines = [
    HEADER.map(quoted).join(','),
    ...openings.map((account) =>
      [
        quoted(''),
        text(account.name),
        quoted(account.currency),
        quoted('Opening balance'),
        quoted(centsToDecimal(account.cents)),
        quoted(''),
        quoted(''),
        quoted(''),
      ].join(','),
    ),
    ...transactions.map((row) =>
      [
        quoted(row.date),
        text(row.account),
        quoted(row.currency),
        text(row.description),
        quoted(centsToDecimal(row.cents)),
        text(row.category),
        text(row.transfer),
        text(row.notes),
      ].join(','),
    ),
  ]
  return `\uFEFF${lines.map((line) => `${line}\r\n`).join('')}`
}
