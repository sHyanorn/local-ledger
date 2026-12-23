// The order of day and month in a CSV file: what its dates prove, and when
// the page asks (D072).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import type { Db } from '../../src/main/vault/database'
import type { Mapping } from '../../src/shared/imports'
import type { Currency } from '../../src/shared/money'
import { dateQuestionText } from '../../src/renderer/src/ledger/importing'
import { previewAndCommit } from '../support/import'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let db: Db
let accountId: number
const account = (name: string, currency: Currency) => {
  const made = createAccount(db, {
    name,
    type: 'bank',
    currency,
    openingBalanceCents: 0,
  })
  if (!made.ok) throw new Error('no account')
  return made.id
}
beforeEach(() => {
  temp = tempDatabase('ledger-dates-')
  db = temp.db
  accountId = account('Fake Everyday', 'AUD')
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
  it('goes by the dates that prove one', () => {
    expect(open(file(['05/04/2026', '05/28/2026']))).toMatchObject({
      dates: ['2026-05-04', '2026-05-28'],
      question: null,
    })
    expect(open(file(['04/06/2026', '28/06/2026']))).toMatchObject({
      dates: ['2026-06-04', '2026-06-28'],
      question: null,
    })
  })

  it('asks with the first date that reads as two days', () => {
    expect(open(early).question).toBe('06/04/2026: 6 April or 4 June?')
    expect(open(file(['05/05/2026', '04/06/2026'])).question).toBe(
      '04/06/2026: 4 June or 6 April?',
    )
  })

  it('asks again after a file of the same header, which can be another bank’s', () => {
    const everyday = accountId
    accountId = account('Fake Checking', 'USD')
    open(file(['11/28/2026', '12/03/2026'])).import()
    open(early, { dateOrder: 'mdy' }).import()
    accountId = everyday
    expect(open(file(['03/12/2026'])).question).toBe(
      '03/12/2026: 3 December or 12 March?',
    )
  })

  it.each([
    ['equal day and month', ['05/05/2026']],
    ['month names', ['4 Jun 2026']],
  ])('does not ask about %s', (_, dates) => {
    expect(open(file(dates)).question).toBeNull()
  })

  it('remembers columns changed without the order they were read in', () => {
    open(early, {
      dateOrder: 'mdy',
      amount: { kind: 'signed', column: 2, negate: true },
    }).import()
    const next = open(early)
    expect(next.mapping.amount).toMatchObject({ negate: true })
    expect(next.question).not.toBeNull()
    expect(open(file(['04/06/2026', '28/06/2026'])).dates).toEqual([
      '2026-06-04',
      '2026-06-28',
    ])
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
