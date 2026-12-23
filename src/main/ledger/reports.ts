// Monthly figures for reports, from report_transactions in one currency.
// See shared/reports.ts for how income and spending are told apart.
import type { Currency } from '../../shared/money'
import { shiftMonth } from '../../shared/months'
import type {
  MonthReport,
  MonthTotals,
  PossibleInReport,
  ReportData,
  TrendPoint,
} from '../../shared/reports'
import type { Db } from '../vault/database'
import { countPossibleIn } from './transfers'

const MONTHS = 12

/** A top-level category's net, or uncategorized money in or out. */
type Net = { categoryId: number | null; netCents: number }

/**
 * Each month's top-level category nets, for months from `first` to `last`.
 * Uncategorized money in and out are two figures: netting them would hide
 * spending behind income nobody has sorted yet.
 */
function nets(
  db: Db,
  currency: Currency,
  first: string,
  last: string,
): Map<string, Net[]> {
  const rows = db
    .prepare(
      `SELECT substr(t.date, 1, 7) AS month,
         coalesce(c.parent_id, c.id) AS categoryId,
         sum(t.amount_cents) AS netCents
       FROM report_transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN categories c ON c.id = t.category_id
       WHERE a.currency = ? AND t.date >= ? AND t.date < ?
       GROUP BY month, categoryId,
         CASE WHEN categoryId IS NULL THEN t.amount_cents > 0 END`,
    )
    .all(currency, `${first}-01`, `${shiftMonth(last, 1)}-01`) as ({
    month: string
  } & Net)[]
  const byMonth = new Map<string, Net[]>()
  for (const { month, ...net } of rows) {
    const list = byMonth.get(month) ?? []
    list.push(net)
    byMonth.set(month, list)
  }
  return byMonth
}

function totals(month: string, net: Net[] | undefined): MonthTotals {
  let incomeCents = 0
  let spendingCents = 0
  for (const { netCents } of net ?? []) {
    if (netCents > 0) incomeCents += netCents
    else spendingCents -= netCents
  }
  return { month, incomeCents, spendingCents }
}

/** The month's spending in one currency, as its report counts it. */
export function monthSpending(
  db: Db,
  month: string,
  currency: Currency,
): number {
  return totals(month, nets(db, currency, month, month).get(month))
    .spendingCents
}

/** The month's report and the totals of the twelve months to it. */
export function reportData(
  db: Db,
  month: string,
  currency: Currency,
): ReportData {
  const first = shiftMonth(month, -(MONTHS - 1))
  const byMonth = nets(db, currency, first, month)
  const net = byMonth.get(month)
  const { incomeCents, spendingCents } = totals(month, net)
  const report: MonthReport = {
    month,
    currency,
    incomeCents,
    spendingCents,
    categories: [...(net ?? [])].sort((a, b) => a.netCents - b.netCents),
  }
  const months = Array.from({ length: MONTHS }, (_, index) => {
    const each = shiftMonth(first, index)
    return totals(each, byMonth.get(each))
  })
  return { report, months }
}

/** The possible transfers that `reportData` counts. */
export function possibleInReport(
  db: Db,
  month: string,
  currency: Currency,
): PossibleInReport {
  const first = shiftMonth(month, -(MONTHS - 1))
  return {
    month: countPossibleIn(db, currency, month, month),
    months: countPossibleIn(db, currency, first, month),
  }
}

/** A category's spending in each of the twelve months to this one. */
export function categoryTrend(
  db: Db,
  categoryId: number,
  month: string,
  currency: Currency,
): TrendPoint[] {
  const first = shiftMonth(month, -(MONTHS - 1))
  const rows = db
    .prepare(
      `SELECT substr(t.date, 1, 7) AS month, sum(t.amount_cents) AS cents
       FROM report_transactions t
       JOIN accounts a ON a.id = t.account_id
       JOIN categories c ON c.id = t.category_id
       WHERE a.currency = ? AND t.date >= ? AND t.date < ?
         AND (c.id = ? OR c.parent_id = ?)
       GROUP BY month`,
    )
    .all(
      currency,
      `${first}-01`,
      `${shiftMonth(month, 1)}-01`,
      categoryId,
      categoryId,
    ) as {
    month: string
    cents: number
  }[]
  const byMonth = new Map(rows.map((row) => [row.month, row.cents]))
  return Array.from({ length: MONTHS }, (_, index) => {
    const each = shiftMonth(first, index)
    return { month: each, spentCents: Math.max(0, -(byMonth.get(each) ?? 0)) }
  })
}
