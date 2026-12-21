// OFX and QFX files (QFX is Quicken's OFX). OFX 1.x is SGML, where an
// element that holds a value may have no end tag; 2.x is XML. The npm
// parsers refuse a whole file over one element with no value (D058), so the
// elements are read here into a tree, which takes both forms.
import { isIsoDate } from '../../shared/dates'
import type { Encoding, RowError } from '../../shared/imports'
import { DESCRIPTION_MAX } from '../../shared/ledger'
import { parseAmount } from '../../shared/money'
import { cleanText } from '../clean-text'
import { matchKey } from '../ledger/match-key'
import { FileError, MAX_FILE_BYTES, MAX_ROWS } from './csv'
import { decode } from './decode'

/**
 * Elements open at once past which a file is refused; a bank statement
 * needs 8, an investment statement 9.
 */
const MAX_OPEN = 64
/** Elements read below, which only their own end tags may close. */
const READ = new Set([
  'STMTRS',
  'CCSTMTRS',
  'INVSTMTRS',
  'BANKACCTFROM',
  'CCACCTFROM',
  'INVACCTFROM',
  'BANKTRANLIST',
  'INVTRANLIST',
  'INVBANKTRAN',
  'STMTTRN',
  'PAYEE',
  'CURRENCY',
  'LEDGERBAL',
])

interface Element {
  name: string
  line: number
  /** Set for an element that holds a value, empty when it has none. */
  value?: string
  children: Element[]
}

/** A transaction of the file, its values as the file writes them. */
export interface OfxRow {
  /** The line of its STMTTRN element. */
  line: number
  /** The account of its statement, or '' in a file of one account. */
  key: string
  fitid: string | null
  /** TRNTYPE, such as DEBIT, CREDIT or POS. */
  type: string
  posted: string
  amount: string
  name: string
  memo: string
  currency: string
}

/**
 * The balance a statement states at the end of a day, signed as its rows
 * are, so a card's balance owed is negative.
 */
export interface OfxBalance {
  date: string
  cents: number
  currency: string
}

/** The transactions of a file, and the balance of each statement that states one. */
export interface OfxFile {
  encoding: Encoding
  rows: OfxRow[]
  /** Transactions of investment statements other than cash rows, which are not read. */
  investments: number
  /** By the account of its statement, or '' in a file of one account. */
  balances: Map<string, OfxBalance>
}

/** A row read into the ledger's forms. */
export interface OfxValues {
  line: number
  fitid: string | null
  date: string
  cents: number
  description: string
}

// Processing instructions, comments, CDATA sections, start, end and empty
// tags, and text.
const TOKEN =
  /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z][\w.]*)\s*(\/?)>|([^<]+)/y
const ENTITY = /&(?:(amp|lt|gt|quot|apos)|#(\d{1,7})|#x([\da-f]{1,6}));/gi
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

function unescape(text: string): string {
  return text.replace(
    ENTITY,
    (entity, name?: string, decimal?: string, hex?: string) => {
      if (name) return NAMED[name.toLowerCase()] ?? entity
      const code = decimal ? Number(decimal) : Number.parseInt(hex ?? '', 16)
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity
    },
  )
}

const lines = (text: string) => text.split('\n').length

/**
 * The OFX element and everything in it. An element followed by text holds
 * that value, and ends at the next tag or at its own end tag. Any other
 * element is an aggregate, which an end tag must close; an element an
 * outer end tag closes instead held no value, and the elements after it
 * that it took in are its parent's. An element read below may not be
 * closed so, since the rows in it would be lost, and no second OFX element
 * may follow.
 */
function readTree(text: string, start: number): Element {
  const root: Element = { name: '', line: 0, children: [] }
  const open = [root]
  // A value just read, whose end tag may follow.
  let valued: Element | null = null
  let line = lines(text.slice(0, start))
  TOKEN.lastIndex = start
  do {
    const match = TOKEN.exec(text)
    if (!match) throw new FileError('not-ofx')
    const [token, cdata, end, tag, empty, chars] = match
    const current = open.at(-1)!
    const value = cdata ?? chars
    if (value !== undefined) {
      if (value.trim() !== '') {
        if (current === root || current.children.length > 0) {
          throw new FileError('not-ofx')
        }
        // A CDATA section is literal text, with no entities.
        current.value = cdata?.trim() ?? unescape(value.trim())
        valued = open.pop()!
      }
    } else if (tag && !end) {
      const element: Element = { name: tag.toUpperCase(), line, children: [] }
      current.children.push(element)
      if (empty) element.value = ''
      // The root, open[0], is not one of the file's elements.
      else if (open.push(element) > MAX_OPEN + 1) {
        throw new FileError('not-ofx')
      }
      valued = null
    } else if (tag) {
      const name = tag.toUpperCase()
      if (valued?.name !== name) {
        const closed = open.findLastIndex((element) => element.name === name)
        if (closed < 1) throw new FileError('not-ofx')
        // Each element left open is the last child of the one below it.
        const parent = open[closed]!
        for (const element of open.splice(closed + 1)) {
          if (READ.has(element.name)) throw new FileError('not-ofx')
          for (const child of element.children) parent.children.push(child)
          element.children = []
          element.value = ''
        }
        open.pop()
      }
      valued = null
    }
    line += lines(token) - 1
  } while (open.length > 1)
  if (/<OFX\s*>/i.test(text.slice(TOKEN.lastIndex))) {
    throw new FileError('not-ofx')
  }
  return root.children[0]!
}

const child = (element: Element | undefined, name: string) =>
  element?.children.find((each) => each.name === name)

/** The value at the path below the element, or '' when there is none. */
function valueAt(element: Element | undefined, ...path: string[]): string {
  let at = element
  for (const name of path) at = child(at, name)
  return at?.value ?? ''
}

/** Elements of these names in document order, without recursion. */
function* elements(root: Element, names: ReadonlySet<string>) {
  const stack = [root]
  for (let element = stack.pop(); element; element = stack.pop()) {
    if (names.has(element.name)) yield element
    for (let at = element.children.length - 1; at >= 0; at--)
      stack.push(element.children[at]!)
  }
}

const STATEMENTS = new Set(['STMTRS', 'CCSTMTRS', 'INVSTMTRS'])
/** Elements of an investment statement's list that are not transactions. */
const RANGE = new Set(['DTSTART', 'DTEND'])

/**
 * The transactions of the bank, card and investment statements in an OFX
 * file, and the balance each states, or null if the file is not one: its
 * first kilobyte names no OFX header or element. Of an investment
 * statement only the cash rows, INVBANKTRAN, are read, and it states no
 * balance: its AVAILCASH takes in trades that are not read.
 */
export function readOfx(bytes: Uint8Array): OfxFile | null {
  if (bytes.byteLength > MAX_FILE_BYTES) throw new FileError('too-large')
  // The header's charset is not needed: UTF-8 and Windows-1252 both decode
  // as D023 detects them.
  const { text, encoding } = decode(bytes)
  if (!/OFXHEADER|<OFX>/i.test(text.slice(0, 1024))) return null
  const start = text.search(/<OFX\s*>/i)
  if (start === -1) throw new FileError('not-ofx')
  const rows: OfxRow[] = []
  const balances = new Map<string, OfxBalance>()
  let investments = 0
  for (const statement of elements(readTree(text, start), STATEMENTS)) {
    const account =
      child(statement, 'BANKACCTFROM') ??
      child(statement, 'CCACCTFROM') ??
      child(statement, 'INVACCTFROM')
    const key = cleanText(valueAt(account, 'ACCTID'))
    const currency = valueAt(statement, 'CURDEF')
    // A closing balance with no amount states none (D059).
    const amount = valueAt(statement, 'LEDGERBAL', 'BALAMT')
    if (amount !== '') {
      const date = postedDate(valueAt(statement, 'LEDGERBAL', 'DTASOF'))
      const cents = amountCents(amount)
      if (date === null || cents === null) throw new FileError('not-ofx')
      balances.set(key, { date, cents, currency: currency.toUpperCase() })
    }
    const list =
      child(statement, 'BANKTRANLIST') ?? child(statement, 'INVTRANLIST')
    for (const entry of list?.children ?? []) {
      const row = entry.name === 'INVBANKTRAN' ? child(entry, 'STMTTRN') : entry
      if (row?.name !== 'STMTTRN') {
        if (statement.name === 'INVSTMTRS' && !RANGE.has(entry.name)) {
          investments++
        }
        continue
      }
      if (rows.length === MAX_ROWS) throw new FileError('too-many-rows')
      rows.push({
        line: row.line,
        key,
        fitid: valueAt(row, 'FITID') || null,
        type: valueAt(row, 'TRNTYPE').toUpperCase(),
        posted: valueAt(row, 'DTPOSTED'),
        amount: valueAt(row, 'TRNAMT'),
        name: valueAt(row, 'NAME') || valueAt(row, 'PAYEE', 'NAME'),
        memo: valueAt(row, 'MEMO'),
        currency: (
          valueAt(row, 'CURRENCY', 'CURSYM') || currency
        ).toUpperCase(),
      })
    }
  }
  if (rows.length === 0) {
    throw new FileError(investments > 0 ? 'investments-only' : 'empty')
  }
  // Rows of one account need no account chosen for each.
  const keys = new Set(rows.map((row) => row.key))
  if (keys.size > 1) return { encoding, rows, investments, balances }
  for (const row of rows) row.key = ''
  const balance = balances.get([...keys][0]!)
  return {
    encoding,
    rows,
    investments,
    balances: new Map(balance ? [['', balance]] : []),
  }
}

// YYYYMMDD, then a time with optional seconds and fraction, and a zone.
const POSTED =
  /^(\d{4})(\d{2})(\d{2})(?:\d{4}(?:\d{2})?(?:\.\d+)?)?\s*(?:\[[^\]]*\])?$/

/**
 * The date as the bank wrote it. Its time and zone are left out: the
 * statement shows the day in the bank's zone, and converting would move a
 * transaction to another day on a computer elsewhere.
 */
function postedDate(text: string): string | null {
  const match = POSTED.exec(text)
  if (!match) return null
  const date = `${match[1]}-${match[2]}-${match[3]}`
  return isIsoDate(date) ? date : null
}

// A sign, digits, and a point or comma before the decimals; no grouping.
const AMOUNT = /^([+-]?)(\d*)(?:([.,])(\d*))?$/

/** Cents from an OFX amount; null for anything else, or a fraction of a cent. */
function amountCents(text: string): number | null {
  const match = AMOUNT.exec(text)
  if (!match) return null
  const [, sign = '', whole = '', point = '', fraction = ''] = match
  if ((whole === '' && fraction === '') || /[1-9]/.test(fraction.slice(2))) {
    return null
  }
  // Australian banks write a comma only between thousands.
  if (point === ',' && fraction.length === 3) return null
  return parseAmount(
    `${sign}${whole || '0'}.${fraction.slice(0, 2).padEnd(2, '0')}`,
  )
}

/** The name and the memo, the longer alone when it holds the other. */
function describe(name: string, memo: string): string {
  const [first, second] = [cleanText(name), cleanText(memo)]
  if (matchKey(second).includes(matchKey(first))) return second
  if (matchKey(first).includes(matchKey(second))) return first
  return `${first} ${second}`
}

/** The row in the ledger's forms, or why it cannot be imported into an account in this currency. */
export function readOfxRow(
  row: OfxRow,
  currency: string,
): OfxValues | RowError {
  const { line, fitid } = row
  const date = postedDate(row.posted)
  if (date === null) return { line, problem: 'date', value: row.posted }
  const cents = amountCents(row.amount)
  if (cents === null) return { line, problem: 'amount', value: row.amount }
  // A sign against DEBIT or CREDIT contradicts it, as "-12.50 CR" does in a
  // CSV file; the other types take the amount's sign.
  if (
    (row.type === 'DEBIT' && cents > 0) ||
    (row.type === 'CREDIT' && cents < 0)
  ) {
    return { line, problem: 'sign', value: row.amount }
  }
  if (row.currency !== currency) {
    return { line, problem: 'currency', value: row.currency }
  }
  const description = describe(row.name, row.memo)
  if (description === '') return { line, problem: 'description', value: '' }
  if (description.length > DESCRIPTION_MAX) {
    return {
      line,
      problem: 'description-too-long',
      value: `${description.slice(0, 40)}…`,
    }
  }
  return { line, fitid, date, cents, description }
}
