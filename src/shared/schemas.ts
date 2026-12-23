// The schemas the vault host checks every payload from the page against.
import { z } from 'zod'
import { isIsoDate } from './dates'
import { DATE_ORDERS, ENCODINGS, MAX_COLUMNS, SKIP_MAX } from './imports'
import { PATTERN_MAX, RULE_MATCHES } from './rules'
import {
  ACCOUNT_TYPES,
  DESCRIPTION_MAX,
  NAME_MAX,
  NOTES_MAX,
  PAGE_MAX,
  SEARCH_MAX,
  SPLIT_LINES_MAX,
} from './ledger'
import { EXPORT_FORMATS } from './export'
import { EVERY_MAX, SCHEDULE_UNITS, TIMES_MAX } from './schedules'
import { IDLE_LOCK_CHOICES } from './settings'
import { CURRENCIES, MAX_CENTS } from './money'

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
/**
 * Trimmed text in Unicode's composed form (NFC), so text that looks the
 * same is stored the same, and names and searches compare as written.
 */
const text = (max: number, min = 0) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .transform((value) => value.normalize('NFC'))
const name = text(NAME_MAX, 1)
const cents = z.number().int().min(-MAX_CENTS).max(MAX_CENTS)
/** A calendar date from 1900 to 2999. */
const date = z.string().refine(isIsoDate)
/** A calendar month, YYYY-MM, from 1900 to 2999. */
const month = z
  .string()
  .regex(/^\d{4}-\d{2}$/)
  .refine((value) => isIsoDate(`${value}-01`))
/** The user was asked about the bank's balances the change ends the match of (D066). */
const confirmed = z.boolean().optional()

export const accountFields = z.strictObject({
  name,
  type: z.enum(ACCOUNT_TYPES),
  currency: z.enum(CURRENCIES),
  openingBalanceCents: cents,
})

export const categoryFields = z.strictObject({
  name,
  parentId: id.nullable(),
})

/** A part of a split transaction's amount, in a category of its own. */
const splitLine = z.strictObject({
  amountCents: cents,
  categoryId: id.nullable(),
  note: text(DESCRIPTION_MAX),
})

const transactionObject = z.strictObject({
  accountId: id,
  date,
  amountCents: cents,
  description: text(DESCRIPTION_MAX, 1),
  /** Null for a split transaction, whose lines carry the categories. */
  categoryId: id.nullable(),
  notes: text(NOTES_MAX),
  /** Empty, or 2 or more lines in the amount's direction that add up to it (D061). */
  lines: z.array(splitLine).max(SPLIT_LINES_MAX),
})

/** Whether the lines, if any, split the amount: each a part of it, together all of it. */
function splitsAmount({
  amountCents,
  categoryId,
  lines,
}: z.infer<typeof transactionObject>): boolean {
  if (lines.length === 0) return true
  return (
    lines.length >= 2 &&
    categoryId === null &&
    lines.every(
      (line) =>
        line.amountCents !== 0 &&
        Math.sign(line.amountCents) === Math.sign(amountCents),
    ) &&
    lines.reduce((sum, line) => sum + line.amountCents, 0) === amountCents
  )
}

const scheduleObject = z.strictObject({
  accountId: id,
  description: text(DESCRIPTION_MAX, 1),
  amountCents: cents.refine((value) => value !== 0),
  categoryId: id.nullable(),
  notes: text(NOTES_MAX),
  unit: z.enum(SCHEDULE_UNITS),
  every: z.number().int().min(1).max(EVERY_MAX),
  firstDate: date,
  /** It ends on a date, after a number of times, or never: not both. */
  endDate: date.nullable(),
  times: z.number().int().min(1).max(TIMES_MAX).nullable(),
})

/** Whether it ends at most one way, and not before it starts. */
const endsOnce = ({
  firstDate,
  endDate,
  times,
}: z.infer<typeof scheduleObject>): boolean =>
  endDate === null || (times === null && endDate >= firstDate)

export const transactionFilter = z.strictObject({
  accountId: id.optional(),
  /** A category with its subcategories, or 'none' for uncategorized. */
  category: z.union([id, z.literal('none')]).optional(),
  from: date.optional(),
  to: date.optional(),
  /** Matched against the description and notes. */
  text: text(SEARCH_MAX).optional(),
})

const manyIds = z.array(id).max(1_000_000)

/** Transactions picked one by one, or all that match a filter but some. */
export const transactionSelection = z.union([
  z.strictObject({ ids: manyIds.min(1) }),
  z.strictObject({ filter: transactionFilter, except: manyIds }),
])

export const categoryChange = z.strictObject({
  selection: transactionSelection,
  categoryId: id.nullable(),
})

const transactionCursor = z.strictObject({ date, id })

const column = z
  .number()
  .int()
  .min(0)
  .max(MAX_COLUMNS - 1)

const amountColumns = z.discriminatedUnion('kind', [
  /**
   * One column, money out negative; `negate` for files that write it positive.
   * With `direction`, the words of that column give the sign instead (D073).
   */
  z.strictObject({
    kind: z.literal('signed'),
    column,
    negate: z.boolean(),
    direction: column.optional(),
  }),
  /** Money out and money in in separate columns, written positive, or all of one below zero (D074). */
  z.strictObject({ kind: z.literal('split'), debit: column, credit: column }),
])

/** Which columns of a CSV file hold what. */
export const mapping = z.strictObject({
  /** The first row names the columns. */
  header: z.boolean(),
  date: column,
  dateOrder: z.enum(DATE_ORDERS),
  /** The first of these columns that is not empty. */
  description: z.array(column).min(1).max(3),
  amount: amountColumns,
  /** Amounts are written 1.250,00, and may carry € or £. */
  decimalComma: z.boolean().optional(),
  /** Lines above the table, such as the account's name, left out (D077). */
  skip: z.number().int().min(0).max(SKIP_MAX).optional(),
  /** The balance after each row, or null for none; left out, the one detected (D076). */
  balance: column.nullable().optional(),
})

/**
 * What is remembered for a file's header: the columns the user changed, the
 * date order that its dates proved or the user chose, or both (D072).
 */
export const rememberedMapping = z.union([
  mapping.partial({ dateOrder: true }),
  mapping.pick({ dateOrder: true }),
])

/** The account for one group of a file's rows; null skips the group. */
const importTarget = z.strictObject({
  /** The bank account the rows name, or '' for a file of one account. */
  key: z.string().max(64),
  accountId: id.nullable(),
})

const importRequest = z.strictObject({
  id: z.uuid(),
  encoding: z.enum(ENCODINGS),
  mapping,
  targets: z.array(importTarget).min(1).max(50),
})

const ruleFields = z.strictObject({
  pattern: text(PATTERN_MAX, 1),
  match: z.enum(RULE_MATCHES),
  categoryId: id,
})

export const schemas = {
  id: z.strictObject({ id }),
  confirmedId: z.strictObject({ id, confirmed }),
  accountUpdate: accountFields.extend({ id, confirmed }),
  accountArchive: z.strictObject({ id, archived: z.boolean() }),
  accountCheck: z.strictObject({ id, date, bankCents: cents }),
  accountRemoveCheck: z.strictObject({ id, date }),
  categoryUpdate: categoryFields.extend({ id }),
  transactionCreate: transactionObject
    .extend({ confirmed })
    .refine(splitsAmount),
  transactionUpdate: transactionObject
    .extend({ id, confirmed })
    .refine(splitsAmount),
  transactionCategory: z.strictObject({ id, categoryId: id.nullable() }),
  transactionUndoCategorize: z.strictObject({ change: id }),
  importPreview: importRequest,
  importCommit: importRequest.extend({
    /** The indexes of the preview rows to import. */
    selected: z.array(z.number().int().min(0).max(50_000)).max(50_000),
    /** The accounts whose opening balance becomes the one the preview offers. */
    openings: z.array(id).max(50),
    confirmed,
  }),
  importDiscard: z.strictObject({ id: z.uuid() }),
  ruleCreate: ruleFields.extend({
    /** Also categorize the uncategorized transactions it matches first. */
    apply: z.boolean(),
  }),
  ruleUpdate: ruleFields.extend({ id }),
  ruleMove: z.strictObject({
    id,
    offset: z.union([z.literal(-1), z.literal(1)]),
  }),
  ruleReach: ruleFields
    .omit({ categoryId: true })
    .extend({ id: id.optional() }),
  ruleDismiss: z.strictObject({ pattern: text(DESCRIPTION_MAX, 1) }),
  transferLink: z.strictObject({ id, otherId: id }),
  budgetMonth: z.strictObject({ month }),
  settingsUpdate: z
    .strictObject({
      homeCurrency: z.enum(CURRENCIES).optional(),
      idleLockMinutes: z
        .union(IDLE_LOCK_CHOICES.map((choice) => z.literal(choice)))
        .optional(),
    })
    .refine((changes) => Object.keys(changes).length > 0),
  exportSave: z.strictObject({
    month,
    currency: z.enum(CURRENCIES),
    format: z.enum(EXPORT_FORMATS),
  }),
  report: z.strictObject({ month, currency: z.enum(CURRENCIES) }),
  trend: z.strictObject({
    categoryId: id,
    month,
    currency: z.enum(CURRENCIES),
  }),
  budgetSet: z.strictObject({
    categoryId: id,
    month,
    amountCents: z.number().int().min(0).max(MAX_CENTS).nullable(),
  }),
  transferReject: z.strictObject({ outId: id, inId: id }),
  scheduleCreate: scheduleObject.extend({ confirmed }).refine(endsOnce),
  scheduleUpdate: scheduleObject.extend({ id, confirmed }).refine(endsOnce),
  transactionPage: z.strictObject({
    filter: transactionFilter,
    after: transactionCursor.optional(),
    limit: z.number().int().min(1).max(PAGE_MAX),
  }),
}

export type AccountFields = z.infer<typeof accountFields>
export type CategoryFields = z.infer<typeof categoryFields>
export type TransactionFields = z.infer<typeof transactionObject>
export type ScheduleFields = z.infer<typeof scheduleObject>
export type SplitLine = z.infer<typeof splitLine>
export type TransactionFilter = z.infer<typeof transactionFilter>
export type TransactionSelection = z.infer<typeof transactionSelection>
export type CategoryChange = z.infer<typeof categoryChange>
export type TransactionCursor = z.infer<typeof transactionCursor>
export type AmountColumns = z.infer<typeof amountColumns>
export type Mapping = z.infer<typeof mapping>
export type RememberedMapping = z.infer<typeof rememberedMapping>
export type ImportTarget = z.infer<typeof importTarget>
export type RuleFields = z.infer<typeof ruleFields>
