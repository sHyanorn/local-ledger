// Reports as the page sees them. Every figure comes from report_transactions,
// so paired transfers are left out, and from one currency at a time.
import type { Currency } from './money'

/**
 * A month's income and spending. Each top-level category, with its
 * subcategories, is netted; a net below zero is spending, above zero income.
 * A refund so lowers its category's spending. Uncategorized money in counts
 * as income and money out as spending, each on its own.
 */
export interface MonthReport {
  month: string
  currency: Currency
  incomeCents: number
  spendingCents: number
  /**
   * Top-level categories and their nets, spending negative; null is
   * uncategorized, once for money in and once for money out.
   */
  categories: { categoryId: number | null; netCents: number }[]
}

export interface MonthTotals {
  month: string
  incomeCents: number
  spendingCents: number
}

export interface ReportData {
  report: MonthReport
  /** The twelve months to this one, oldest first. */
  months: MonthTotals[]
}

/** How many possible transfers have a side in the report's month, or its twelve, and count in them (D079). */
export interface PossibleInReport {
  month: number
  months: number
}

/** A category's spending, subcategories included, net of refunds and never below zero. */
export interface TrendPoint {
  month: string
  spentCents: number
}
