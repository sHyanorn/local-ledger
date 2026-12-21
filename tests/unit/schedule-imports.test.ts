// Imports beside scheduled transactions (D064): a transaction a schedule
// added counts as one entered by hand, so the bank's row of it starts
// unselected as a likely duplicate, and undoing an import leaves it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoBatch } from '../../src/main/import/batches'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import { createSchedule, postSchedules } from '../../src/main/ledger/schedules'
import type { Db } from '../../src/main/vault/database'
import type { Mapping } from '../../src/shared/imports'
import { centsToDecimal } from '../../src/shared/money'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let db: Db
let everyday: number
beforeEach(() => {
  temp = tempDatabase('ledger-schedule-imports-')
  db = temp.db
  const created = createAccount(db, {
    name: 'Fake Everyday',
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  if (!created.ok) throw new Error('no account')
  everyday = created.id
})
afterEach(() => temp.dispose())

/** Monthly rent from 1 May 2026, saved on 31 May; what saving it did. */
const rentFromMay = () =>
  createSchedule(
    db,
    {
      accountId: everyday,
      description: 'Fake Rent',
      amountCents: -200_000,
      categoryId: null,
      notes: '',
      unit: 'month',
      every: 1,
      firstDate: '2026-05-01',
      endDate: null,
      times: null,
    },
    '2026-05-31',
  )

const bytes = (text: string) => new TextEncoder().encode(text)
/** A CommBank CSV statement from a balance of 0, each row with the balance after it. */
const commbank = (rows: [string, number, string][]) => {
  let balance = 0
  return bytes(
    rows
      .map(([date, cents, description]) => {
        balance += cents
        return `${date},${centsToDecimal(cents)},${description},${centsToDecimal(balance)}`
      })
      .join('\n'),
  )
}
/** An OFX statement of May 2026 with one row. */
const ofx = (posted: string, amount: string, fitid: string) =>
  bytes(
    [
      'OFXHEADER:100',
      'DATA:OFXSGML',
      'VERSION:102',
      '',
      '<OFX>',
      '<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STMTRS><CURDEF>AUD',
      '<BANKACCTFROM><BANKID>062000<ACCTID>12345678<ACCTTYPE>CHECKING</BANKACCTFROM>',
      '<BANKTRANLIST><DTSTART>20260501<DTEND>20260531',
      `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${posted}<TRNAMT>${amount}<FITID>${fitid}<NAME>FAKE REAL ESTATE</STMTTRN>`,
      '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1>',
      '</OFX>',
      '',
    ].join('\r\n'),
  )
const NO_COLUMNS: Mapping = {
  header: false,
  date: 0,
  dateOrder: 'dmy',
  description: [0],
  amount: { kind: 'signed', column: 0, negate: false },
}

/** Opens and previews a file for the everyday account. */
function previewOf(data: Uint8Array, name: string) {
  const session = new ImportSession()
  const file = session.open(db, name, data)
  if (!file.ok) throw new Error(file.reason)
  const request = {
    id: file.file.id,
    encoding: file.file.encoding,
    mapping: file.file.mapping ?? NO_COLUMNS,
    targets: [{ key: file.file.groups?.[0]?.key ?? '', accountId: everyday }],
  }
  const preview = session.preview(db, request)
  if (!preview.ok) throw new Error(preview.reason)
  return { session, request, rows: preview.preview.rows }
}

/** Imports a file's new rows, as the page proposes; gives every row's status. */
function importNew(data: Uint8Array) {
  const { session, request, rows } = previewOf(data, 'file.csv')
  const done = session.commit(db, {
    ...request,
    selected: rows.filter((r) => r.status === 'new').map((r) => r.index),
    openings: [],
  })
  if (!done.ok) throw new Error(done.reason)
  return { ...done, statuses: rows.map((r) => r.status) }
}

const ledger = () =>
  db
    .prepare(
      `SELECT date, amount_cents AS amountCents, import_batch_id AS batch
       FROM transactions ORDER BY date, id`,
    )
    .all()

describe('importing beside a schedule', () => {
  it('flags the bank’s CSV row of a scheduled transaction, and the balance check agrees', () => {
    rentFromMay()
    const done = importNew(
      commbank([
        ['03/05/2026', -200_000, 'FAKE REAL ESTATE RENT'],
        ['14/05/2026', -1500, 'FAKE CAFE'],
      ]),
    )
    expect(done.statuses).toEqual(['possible', 'new'])
    expect(done.balances).toEqual([
      {
        accountId: everyday,
        date: '2026-05-14',
        bankCents: -201_500,
        ledgerCents: -201_500,
      },
    ])
  })

  it('flags the bank’s OFX row, which has a FITID, as well', () => {
    rentFromMay()
    const { rows } = previewOf(ofx('20260502', '-2000.00', '9001'), 'file.ofx')
    expect(rows.map((r) => r.status)).toEqual(['possible'])
  })

  it('imports a row of another amount as new', () => {
    rentFromMay()
    expect(
      importNew(commbank([['02/05/2026', -210_000, 'FAKE REAL ESTATE RENT']]))
        .statuses,
    ).toEqual(['new'])
    expect(ledger()).toHaveLength(2)
  })

  it('leaves a scheduled transaction in the ledger when an import beside it is undone', () => {
    rentFromMay()
    const done = importNew(
      commbank([
        ['03/05/2026', -200_000, 'FAKE REAL ESTATE RENT'],
        ['14/05/2026', -1500, 'FAKE CAFE'],
      ]),
    )
    expect(undoBatch(db, done.id)).toEqual({ ok: true, count: 1, kept: 0 })
    expect(ledger()).toEqual([
      { date: '2026-05-01', amountCents: -200_000, batch: null },
    ])
  })

  it('does not add again a bank row it took once the row’s import is undone', () => {
    const done = importNew(
      commbank([
        ['02/05/2026', -200_000, 'FAKE REAL ESTATE RENT'],
        ['14/05/2026', -1500, 'FAKE CAFE'],
      ]),
    )
    expect(rentFromMay()).toMatchObject({ ok: true, added: 0, taken: 1 })
    expect(undoBatch(db, done.id)).toEqual({ ok: true, count: 2, kept: 0 })
    expect(postSchedules(db, '2026-05-31')).toEqual({ added: 0, taken: 0 })
    expect(ledger()).toEqual([])
  })
})
