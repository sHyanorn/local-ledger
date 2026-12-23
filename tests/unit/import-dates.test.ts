// The order of day and month in a CSV file: what its dates prove, what is
// remembered for its header, and when the page asks (D072).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import type { Db } from '../../src/main/vault/database'
import type { DateOrder, Mapping } from '../../src/shared/imports'
import { dateQuestionText } from '../../src/renderer/src/ledger/importing'
import { previewAndCommit } from '../support/import'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let db: Db
let accountId: number
beforeEach(() => {
  temp = tempDatabase('ledger-dates-')
  db = temp.db
  const made = createAccount(db, {
    name: 'Fake Everyday',
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  if (!made.ok) throw new Error('no account')
  accountId = made.id
})
afterEach(() => temp.dispose())

const HEADER = 'Date,Description,Amount'
const file = (dates: string[], header = HEADER) =>
  [header, ...dates.map((date, at) => `${date},Fake Shop ${at},-1.50`)].join(
    '\n',
  )

/** Opens a file as the page does: its rows' dates, and the question asked. */
function open(text: string, change: Partial<Mapping> = {}) {
  const session = new ImportSession()
  const opened = session.open(db, 'file.csv', new TextEncoder().encode(text))
  if (!opened.ok) throw new Error(opened.reason)
  const request = {
    id: opened.file.id,
    encoding: opened.file.encoding,
    mapping: { ...opened.file.mapping!, ...change },
    targets: [{ key: '', accountId }],
  }
  const shown = session.preview(db, request)
  if (!shown.ok) throw new Error(shown.reason)
  const { rows, dateQuestion } = shown.preview
  return {
    order: request.mapping.dateOrder,
    mapping: request.mapping,
    dates: rows.map((row) => row.date),
    question: dateQuestion && dateQuestionText(dateQuestion),
    import: () => {
      const done = previewAndCommit(db, session, {
        ...request,
        selected: rows.map((row) => row.index),
      })
      if (!done.ok) throw new Error('not imported')
    },
  }
}

const early = file(['06/04/2026', '06/05/2026'])

describe('the order of day and month', () => {
  it('reads the next file of a header in the order the first one’s dates proved', () => {
    const first = open(file(['05/04/2026', '05/28/2026']))
    expect(first).toMatchObject({ order: 'mdy', question: null })
    first.import()
    expect(open(early)).toMatchObject({
      dates: ['2026-06-04', '2026-06-05'],
      question: null,
    })
  })

  it('asks with a date in both readings when nothing is remembered', () => {
    expect(open(early).question).toBe('06/04/2026: 6 April or 4 June?')
    // The first date that differs, not the first date.
    expect(open(file(['05/05/2026', '04/06/2026'])).question).toBe(
      '04/06/2026: 4 June or 6 April?',
    )
  })

  it.each<DateOrder>(['dmy', 'mdy'])('remembers the answer %s', (dateOrder) => {
    open(early, { dateOrder }).import()
    expect(open(file(['07/08/2026']))).toMatchObject({
      order: dateOrder,
      question: null,
    })
  })

  it('goes by the dates of a file that prove another order than the one remembered, and remembers that', () => {
    open(file(['05/28/2026'])).import()
    const next = open(file(['04/06/2026', '28/06/2026']))
    expect(next).toMatchObject({
      dates: ['2026-06-04', '2026-06-28'],
      question: null,
    })
    next.import()
    expect(open(file(['04/07/2026'])).dates).toEqual(['2026-07-04'])
  })

  it.each([
    ['equal day and month', ['05/05/2026']],
    ['month names', ['4 Jun 2026']],
  ])('neither asks about %s nor learns an order from it', (_, dates) => {
    const alike = open(file(dates))
    expect(alike.question).toBeNull()
    alike.import()
    expect(open(early).question).not.toBeNull()
    open(file(['05/28/2026'])).import()
    open(file([...dates, ...dates])).import()
    expect(open(early).order).toBe('mdy')
  })

  it('remembers columns changed in such a file without an order', () => {
    const swapped = open(file(['05/05/2026']), {
      amount: { kind: 'signed', column: 2, negate: true },
    })
    swapped.import()
    const next = open(early)
    expect(next.mapping.amount).toMatchObject({ negate: true })
    expect(next.question).not.toBeNull()
  })

  it('keeps the order when the detected columns are chosen again', () => {
    const { mapping } = open(file(['05/28/2026']))
    open(file(['05/28/2026']), { description: [2] }).import()
    open(file(['06/28/2026']), { description: mapping.description }).import()
    expect(open(early)).toMatchObject({
      mapping: { description: [1], dateOrder: 'mdy' },
      question: null,
    })
  })

  it('asks for another date column whose dates are open', () => {
    const text =
      'Posted,Paid,Description,Amount\n4 Jun 2026,03/06/2026,Fake Shop,-1.50\n'
    expect(open(text).question).toBeNull()
    expect(open(text, { date: 1 }).question).toBe(
      '03/06/2026: 3 June or 6 March?',
    )
  })
})

describe('the banks the app knows', () => {
  it.each([
    ['CommBank', '04/06/2026,-1.50,Fake Shop,10.00'],
    ['ANZ', '04/06/2026,-1.50,Fake Shop'],
    [
      'Westpac',
      'Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial\n,04/06/2026,Fake Shop,1.50,,10.00,,',
    ],
  ])('are read day first, with no question: %s', (_, text) => {
    expect(open(text)).toMatchObject({ dates: ['2026-06-04'], question: null })
  })

  it('do not answer for a file of their shape with a header of its own', () => {
    expect(
      open('Date,Amount,Description\n04/06/2026,-1.50,Fake Shop').question,
    ).not.toBeNull()
  })
})
