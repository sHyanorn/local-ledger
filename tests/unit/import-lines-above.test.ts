// The lines some exports put above the table: found, and left out (D077).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import type { Mapping } from '../../src/shared/imports'
import { previewAndCommit } from '../support/import'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let accountId: number
beforeEach(() => {
  temp = tempDatabase('ledger-lines-')
  const made = createAccount(temp.db, {
    name: 'Fake Everyday',
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  if (!made.ok) throw new Error('no account')
  accountId = made.id
})
afterEach(() => temp.dispose())

function read(lines: string[], change: Partial<Mapping> = {}) {
  const session = new ImportSession()
  const opened = session.open(
    temp.db,
    'file.csv',
    new TextEncoder().encode(lines.join('\n')),
  )
  if (!opened.ok) throw new Error(opened.reason)
  const { id, encoding } = opened.file
  const mapping = { ...opened.file.mapping!, ...change }
  const request = {
    id,
    encoding,
    mapping,
    targets: [{ key: '', accountId }],
  }
  const shown = session.preview(temp.db, request)
  if (!shown.ok) throw new Error(shown.reason)
  const { rows, errors, dateQuestion } = shown.preview
  return {
    template: opened.file.template,
    skip: mapping.skip,
    description: mapping.description,
    dates: rows.map((row) => row.date),
    unread: errors.map((error) => error.line),
    asks: dateQuestion !== null,
    import: () => {
      const done = previewAndCommit(temp.db, session, {
        ...request,
        selected: rows.map((row) => row.index),
      })
      if (!done.ok) throw new Error('not imported')
    },
  }
}

const HEADER = 'Date,Description,Amount'
const ROWS = ['28/05/2026,Fake Cafe,-12.50', '29/05/2026,Fake Pay,100.00']
const DATES = ['2026-05-28', '2026-05-29']

describe('lines above the table', () => {
  it.each([
    ['an account and a period', ['Account,Fake', 'From 01/05/2026']],
    ['a blank line and a date', ['Fake Bank', '', 'Printed,30/05/2026']],
    ['a balance of its own', ['Opening,"1,000.00"']],
  ])('are left out: %s', (_, above) => {
    expect(read([...above, HEADER, ...ROWS])).toMatchObject({
      skip: above.length,
      dates: DATES,
      unread: [],
    })
  })

  it('are left out above a table without names, also a known bank’s', () => {
    expect(
      read([
        'Fake Everyday',
        '28/05/2026,-12.50,Fake Cafe,87.50',
        '29/05/2026,100.00,Fake Pay,187.50',
      ]),
    ).toMatchObject({ template: 'commbank', skip: 1, dates: DATES })
  })

  it('do not take in a header, or a row that cannot be read', () => {
    expect(read([HEADER, ...ROWS]).skip).toBeUndefined()
    expect(read([HEADER, 'Brought forward,,', ...ROWS])).toMatchObject({
      skip: undefined,
      unread: [2],
    })
  })

  it('can be counted by the user', () => {
    expect(read([HEADER, ...ROWS], { header: false, skip: 2 }).dates).toEqual([
      '2026-05-29',
    ])
  })

  it('are no part of what is remembered for the header below them', () => {
    const table = (date: string) => [HEADER, `${date},Fake Shop,-1.00`]
    read(['Account,Fake', ...table('05/28/2026')], {
      description: [2],
    }).import()
    expect(
      read(['Account,Fake', 'Period,June', ...table('06/04/2026')]),
    ).toMatchObject({
      skip: 2,
      description: [2],
      dates: ['2026-06-04'],
      asks: false,
    })
    expect(read(table('06/05/2026'))).toMatchObject({
      skip: undefined,
      dates: ['2026-06-05'],
    })
  })
})
