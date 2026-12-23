import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import {
  pageTransactions,
  updateTransaction,
} from '../../src/main/ledger/transactions'
import type { Db } from '../../src/main/vault/database'
import type { ImportFile, Mapping, RowStatus } from '../../src/shared/imports'
import type { AccountType } from '../../src/shared/ledger'
import type { Currency } from '../../src/shared/money'
import {
  balancesAfter,
  FILE_PROBLEMS,
  investmentsLeftOut,
  rowProblem,
} from '../../src/renderer/src/ledger/importing'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let db: Db
beforeEach(() => {
  temp = tempDatabase('ledger-ofx-')
  db = temp.db
})
afterEach(() => temp.dispose())

const sample = (name: string) =>
  readFileSync(join(__dirname, '../fixtures/ofx', name))
const bytes = (text: string) => new TextEncoder().encode(text)

const account = (name: string, currency: Currency = 'AUD') => {
  const result = createAccount(db, {
    name,
    type: 'bank',
    currency,
    openingBalanceCents: 0,
  })
  if (!result.ok) throw new Error('no account')
  return result.id
}

// The page sends columns for any file; an OFX file has none to choose.
const NO_COLUMNS: Mapping = {
  header: false,
  date: 0,
  dateOrder: 'dmy',
  description: [0],
  amount: { kind: 'signed', column: 0, negate: false },
}

/** The format of a file that opens, or why it does not. */
function outcome(data: Uint8Array) {
  const result = new ImportSession().open(db, 'file.ofx', data)
  return result.ok ? result.file.format : result.reason
}

function opened(session: ImportSession, data: Uint8Array): ImportFile {
  const result = session.open(db, 'file.ofx', Uint8Array.from(data))
  if (!result.ok) throw new Error(result.reason)
  return result.file
}

/** Each group of the file to the account its key names, or a file of one account to `accounts['']`. */
const request = (file: ImportFile, accounts: Record<string, number>) => ({
  id: file.id,
  encoding: file.encoding,
  mapping: file.mapping ?? NO_COLUMNS,
  targets: (file.groups ?? [{ key: '' }]).map(({ key }) => ({
    key,
    accountId: accounts[key] ?? null,
  })),
})

function previewOf(
  session: ImportSession,
  file: ImportFile,
  accounts: Record<string, number>,
) {
  const result = session.preview(db, request(file, accounts))
  if (!result.ok) throw new Error(result.reason)
  return result.preview
}

/** Opens and previews a file; `rows` as date, cents, description and status. */
function preview(data: Uint8Array, accounts: Record<string, number>) {
  const session = new ImportSession()
  const file = opened(session, data)
  const shown = previewOf(session, file, accounts)
  return {
    session,
    file,
    preview: shown,
    rows: shown.rows.map((row) => [
      row.date,
      row.amountCents,
      row.description,
      row.status,
    ]),
  }
}

/** Imports a file as the page proposes: its new rows only, and the opening balances of `openings`. */
function importAsProposed(
  data: Uint8Array,
  accounts: Record<string, number>,
  openings: number[] = [],
  statuses: readonly RowStatus[] = ['new'],
  confirmed = false,
) {
  const { session, file, preview: shown, rows } = preview(data, accounts)
  const done = session.commit(db, {
    ...request(file, accounts),
    selected: shown.rows
      .filter((row) => statuses.includes(row.status))
      .map((row) => row.index),
    openings,
    confirmed,
  })
  return { rows, done }
}

/** Imports a file with its likely duplicates ticked, as for a second instalment. */
const importTicked = (
  data: Uint8Array,
  accounts: Record<string, number>,
  confirmed = false,
) => importAsProposed(data, accounts, [], ['new', 'possible'], confirmed)

const statement = (rows: string[]) =>
  [
    'OFXHEADER:100',
    'DATA:OFXSGML',
    'VERSION:102',
    '',
    '<OFX>',
    '<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STMTRS><CURDEF>AUD',
    '<BANKACCTFROM><BANKID>062000<ACCTID>12345678<ACCTTYPE>CHECKING</BANKACCTFROM>',
    '<BANKTRANLIST><DTSTART>20260501<DTEND>20260531',
    ...rows,
    '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1>',
    '</OFX>',
    '',
  ].join('\r\n')
const row = (
  posted: string,
  amount: string,
  fitid: string,
  name = 'FAKE SHOP',
) =>
  `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${posted}<TRNAMT>${amount}<FITID>${fitid}<NAME>${name}</STMTTRN>`

const MAY = [
  ['2026-05-01', -450, 'FAKE CAFE NEWTOWN EFTPOS PURCHASE Card xx1234'],
  ['2026-05-02', 250000, 'FAKE EMPLOYER PTY LTD SALARY'],
  ['2026-05-03', -8215, 'FAKE MARKET & DELI'],
  ['2026-05-10', -1500, 'CAFÉ FAKE Card xx1234'],
  ['2026-05-15', -12000, 'FAKE FURNITURE CO INSTALMENT 1 OF 3'],
  ['2026-05-22', -320, 'FAKE TRANSIT Daily fare'],
  ['2026-05-30', -320, 'FAKE TRANSIT Daily fare'],
  ['2026-05-31', -320, 'FAKE TRANSIT Daily fare'],
] as const

/** May's first four rows, as CommBank writes them. */
const MAY_CSV = [
  '10/05/2026,"-15.00","CAFE FAKE SURRY HILLS NS AUS Card xx1234 Value Date: 08/05/2026","+2398.35"',
  '03/05/2026,"-82.15","FAKE MKT AND DELI SURRY HILLS NS AUS Card xx1234","+2413.35"',
  '02/05/2026,"+2500.00","Salary FAKE EMPLOYER","+2495.50"',
  '01/05/2026,"-4.50","FAKE CAFE NEWTOWN NS AUS Card xx1234 Value Date: 29/04/2026","-4.50"',
].join('\n')

describe('reading OFX files', () => {
  it('reads an OFX 1.0.2 statement in Windows-1252', () => {
    const everyday = account('Fake Everyday')
    const {
      file,
      preview: shown,
      rows,
    } = preview(sample('bank-102.ofx'), {
      '': everyday,
    })
    expect([file.format, file.template, file.groups]).toEqual([
      'ofx',
      null,
      null,
    ])
    expect(rows).toEqual(MAY.map((cells) => [...cells, 'new']))
    expect(shown.errors).toEqual([])
  })

  it('reads an OFX 2.1.1 card statement and lists a row in another currency', () => {
    const card = account('Fake Card')
    const { rows, preview: shown } = preview(sample('card-211.ofx'), {
      '': card,
    })
    expect(rows).toEqual([
      ['2026-05-03', -4590, 'FAKE BOOKSHOP', 'new'],
      ['2026-05-04', -1250, 'FAKE STREAMING Monthly plan', 'new'],
      ['2026-05-20', 50000, 'PAYMENT RECEIVED THANK YOU', 'new'],
    ])
    expect(shown.errors).toEqual([
      { line: 38, problem: 'currency', value: 'USD' },
    ])
    // In an account of that currency, the other rows are the ones listed.
    const dollars = account('Fake Dollars', 'USD')
    const other = preview(sample('card-211.ofx'), { '': dollars })
    expect(other.rows).toEqual([['2026-05-10', -2000, 'FAKE APP STORE', 'new']])
    expect(other.preview.errors.map((error) => error.value)).toEqual([
      'AUD',
      'AUD',
      'AUD',
    ])
  })

  it('groups a QFX file by the account of each statement', () => {
    const savings = account('Fake Savings')
    const card = account('Fake Card')
    const { file, rows } = preview(sample('two-accounts.qfx'), {
      '87654321': savings,
      '5555': card,
    })
    expect(file.groups).toEqual([
      { key: '87654321', rows: 3 },
      { key: '5555', rows: 3 },
    ])
    expect(rows).toEqual([
      ['2026-05-01', 1234, 'INTEREST', 'new'],
      ['2026-05-15', -20000, 'FAKE HOLIDAY FUND', 'new'],
      ['2026-05-20', -500, 'ACCOUNT FEE', 'new'],
      ['2026-05-05', -480, 'FAKE BAKERY', 'new'],
      ['2026-05-05', -480, 'FAKE BAKERY', 'new'],
      ['2026-05-12', -6000, 'FAKE FUEL Card 5555', 'new'],
    ])
  })

  it('reads amounts in each form OFX allows, and lists any other', () => {
    const everyday = account('Fake Everyday')
    const valid = [
      ['-4.50', -450],
      ['4.50', 450],
      ['+4.50', 450],
      ['-4,50', -450],
      ['4,5', 450],
      ['-1200', -120000],
      ['1200', 120000],
      ['-.5', -50],
      ['.5', 50],
      ['-0,05', -5],
      [',05', 5],
      ['-12.500', -1250],
      ['12.500', 1250],
    ] as const
    const invalid = ['1,234.56', '12.345', '4.50-', '1 200.00', '']
    const amounts = [...valid.map(([text]) => text), ...invalid]
    const { rows, preview: shown } = preview(
      bytes(
        statement(amounts.map((amount, n) => row('20260501', amount, `F${n}`))),
      ),
      { '': everyday },
    )
    expect(rows.map((cells) => cells[1])).toEqual(
      valid.map(([, cents]) => cents),
    )
    expect(shown.errors.map(({ problem, value }) => [problem, value])).toEqual(
      invalid.map((value) => ['amount', value]),
    )
  })

  it('takes a comma before three digits for a thousands separator', () => {
    const everyday = account('Fake Everyday')
    const amounts = ['-1,200', '1,200', '-4,50', '4,5', '12.500']
    const { rows, preview: shown } = preview(
      bytes(
        statement(amounts.map((amount, n) => row('20260501', amount, `F${n}`))),
      ),
      { '': everyday },
    )
    expect(rows.map((cells) => cells[1])).toEqual([-450, 450, 1250])
    expect(shown.errors.map(({ problem, value }) => [problem, value])).toEqual([
      ['amount', '-1,200'],
      ['amount', '1,200'],
    ])
  })

  it('takes dates as the bank wrote them, in any time zone', () => {
    const everyday = account('Fake Everyday')
    const posted = [
      '20260501',
      '20260501000000',
      '20260501230000[-5:EST]',
      '20260501120000.000[+10:AEST]',
      '20260501235959.999[-12]',
    ]
    const zone = process.env.TZ
    try {
      for (const tz of ['America/Los_Angeles', 'Australia/Melbourne']) {
        process.env.TZ = tz
        const { rows, preview: shown } = preview(
          bytes(
            statement([
              ...posted.map((date, n) => row(date, '-1.00', `${tz}${n}`)),
              row('20261301', '-1.00', 'bad'),
            ]),
          ),
          { '': everyday },
        )
        expect(rows.map((cells) => cells[0])).toEqual(
          posted.map(() => '2026-05-01'),
        )
        expect(
          shown.errors.map(({ problem, value }) => [problem, value]),
        ).toEqual([['date', '20261301']])
      }
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('reads a value in a CDATA section as its literal text', () => {
    const everyday = account('Fake Everyday')
    const { rows, preview: shown } = preview(sample('cdata-200.ofx'), {
      '': everyday,
    })
    expect(rows).toEqual([
      [
        '2013-12-15',
        -1685,
        'EFTPOS WDL FAKE FRUIT & VEG GEELONG WEST VICAU',
        'new',
      ],
    ])
    expect(shown.errors).toEqual([])
    // Markup in a CDATA section is text, and its entities are not decoded.
    const text = sample('cdata-200.ofx')
      .toString('utf8')
      .replace(/<MEMO>.*<\/MEMO>/, '<MEMO/>')
      .replace(
        /<NAME>.*<\/NAME>/,
        '<NAME><![CDATA[ FAKE <A> &amp; B ]]></NAME>',
      )
    expect(preview(bytes(text), { '': everyday }).rows).toEqual([
      ['2013-12-15', -1685, 'FAKE <A> &amp; B', 'new'],
    ])
  })

  it('refuses a damaged OFX file whole', () => {
    const text = sample('bank-102.ofx').toString('latin1')
    const damaged = [
      text.slice(0, text.indexOf('<NAME>FAKE TRANSIT')),
      text.slice(0, text.indexOf('</BANKTRANLIST>') + 5),
      text.replace('</BANKTRANLIST>', '</BANKTRANLST>'),
      text.replace('FAKE EMPLOYER', 'FAKE <EMPLOYER'),
      text.replace('</STMTRS>', 'balance follows</STMTRS>'),
    ]
    for (const each of damaged) {
      expect(outcome(Buffer.from(each, 'latin1'))).toBe('not-ofx')
    }
  })

  it('refuses a file whose statement, list or row is left open', () => {
    const qfx = sample('two-accounts.qfx').toString('latin1')
    const ofx = sample('bank-102.ofx').toString('latin1')
    const damaged = [
      qfx.replace('</BANKTRANLIST>', ''),
      qfx.replace('</STMTRS>', ''),
      ofx.replace('</BANKTRANLIST>', ''),
      ofx.replace('</STMTTRN>', ''),
    ]
    expect(damaged.map((each) => outcome(Buffer.from(each, 'latin1')))).toEqual(
      Array(4).fill('not-ofx'),
    )
  })

  it('refuses a file with more than 64 elements open at once', () => {
    const nested = (depth: number) =>
      bytes(`OFXHEADER:100\r\n\r\n<OFX>${'<A>'.repeat(depth)}</OFX>`)
    // The OFX element and 63 inside it hold no statement.
    expect(outcome(nested(63))).toBe('empty')
    expect(outcome(nested(64))).toBe('not-ofx')
    expect(outcome(nested(3000))).toBe('not-ofx')
  })

  it('refuses a file with a second OFX document', () => {
    const qfx = sample('two-accounts.qfx').toString('latin1')
    const second = Buffer.from(qfx.slice(qfx.indexOf('<OFX>')), 'latin1')
    expect(outcome(Buffer.concat([sample('bank-102.ofx'), second]))).toBe(
      'not-ofx',
    )
  })
})

describe('duplicates by FITID', () => {
  it('finds every row of a file imported again', () => {
    const everyday = account('Fake Everyday')
    const savings = account('Fake Savings')
    const card = account('Fake Card')
    expect(
      importAsProposed(sample('bank-102.ofx'), { '': everyday }).done,
    ).toMatchObject({ ok: true, count: 8 })
    // Two rows alike in FITID, date and amount, and one without a FITID.
    const accounts = { '87654321': savings, '5555': card }
    expect(
      importAsProposed(sample('two-accounts.qfx'), accounts).done,
    ).toMatchObject({ ok: true, count: 6 })

    const again = importAsProposed(sample('bank-102.ofx'), { '': everyday })
    expect(again.rows.map((cells) => cells[3])).toEqual(
      MAY.map(() => 'duplicate'),
    )
    expect(again.done).toEqual({ ok: false, reason: 'nothing' })
    const twice = importAsProposed(sample('two-accounts.qfx'), accounts)
    expect(twice.rows.map((cells) => cells[3])).toEqual(
      Array(6).fill('duplicate'),
    )
  })

  it('repeats no row of an overlapping statement and flags only an instalment of a known FITID', () => {
    const everyday = account('Fake Everyday')
    importAsProposed(sample('bank-102.ofx'), { '': everyday })
    const { rows, preview: shown } = preview(sample('bank-102-june.ofx'), {
      '': everyday,
    })
    expect(rows).toEqual([
      ['2026-06-02', -320, 'FAKE TRANSIT Daily fare', 'new'],
      ['2026-05-31', -320, 'FAKE TRANSIT Daily fare', 'duplicate'],
      ['2026-06-01', -320, 'FAKE TRANSIT Daily fare', 'new'],
      ['2026-05-30', -320, 'FAKE TRANSIT Daily fare', 'duplicate'],
      // The second instalment has the first one's FITID.
      ['2026-06-15', -12000, 'FAKE FURNITURE CO INSTALMENT 2 OF 3', 'possible'],
      ['2026-06-16', 250000, 'FAKE EMPLOYER PTY LTD SALARY', 'new'],
    ])
    expect(shown.rows.map((each) => each.match?.description ?? null)).toEqual([
      null,
      null,
      null,
      null,
      'FAKE FURNITURE CO INSTALMENT 1 OF 3',
      null,
    ])

    // Without the rows it shares with May, the May fares are no longer
    // matched exactly, and still none is a candidate for a June fare.
    const june = sample('bank-102-june.ofx')
      .toString('latin1')
      .replace(
        /<STMTTRN>\r\n<TRNTYPE>POS\r\n<DTPOSTED>2026053[01]\r\n[\s\S]*?<\/STMTTRN>\r\n/g,
        '',
      )
    expect(preview(Buffer.from(june, 'latin1'), { '': everyday }).rows).toEqual(
      [
        ['2026-06-02', -320, 'FAKE TRANSIT Daily fare', 'new'],
        ['2026-06-01', -320, 'FAKE TRANSIT Daily fare', 'new'],
        [
          '2026-06-15',
          -12000,
          'FAKE FURNITURE CO INSTALMENT 2 OF 3',
          'possible',
        ],
        ['2026-06-16', 250000, 'FAKE EMPLOYER PTY LTD SALARY', 'new'],
      ],
    )
  })

  it.each([
    ['a day later', '20260502', '-40.00', '2026-05-02', -4000],
    ['with another amount', '20260501', '-46.00', '2026-05-01', -4600],
  ])(
    'takes a row whose FITID the account holds %s as a likely duplicate of it',
    (_, posted, amount, date, cents) => {
      const everyday = account('Fake Everyday')
      importAsProposed(bytes(statement([row('20260501', '-40.00', 'SAME')])), {
        '': everyday,
      })
      const again = bytes(statement([row(posted, amount, 'SAME')]))
      const { rows, preview: shown } = preview(again, { '': everyday })
      expect(rows).toEqual([[date, cents, 'FAKE SHOP', 'possible']])
      expect(shown.rows[0]?.match).toMatchObject({
        date: '2026-05-01',
        amountCents: -4000,
        description: 'FAKE SHOP',
      })
      expect(importAsProposed(again, { '': everyday }).done).toEqual({
        ok: false,
        reason: 'nothing',
      })
    },
  )

  it.each([
    ['one row matches it exactly', '20260501', ['duplicate', 'new']],
    ['the other row is nearer', '20260503', ['new', 'possible']],
  ])('gives a held FITID to one row of a file when %s', (_, posted, given) => {
    const everyday = account('Fake Everyday')
    importAsProposed(bytes(statement([row('20260501', '-40.00', 'SAME')])), {
      '': everyday,
    })
    const again = statement([
      row(posted, '-40.00', 'SAME'),
      row('20260502', '-40.00', 'SAME'),
    ])
    expect(
      preview(bytes(again), { '': everyday }).rows.map((cells) => cells[3]),
    ).toEqual(given)
  })

  it('drops the FITID of a transaction moved to another account', () => {
    const everyday = account('Fake Everyday')
    const savings = account('Fake Savings')
    importAsProposed(bytes(statement([row('20260501', '-40.00', 'SAME')])), {
      '': everyday,
    })
    const [moved] = pageTransactions(db, {
      filter: { accountId: everyday },
      limit: 1,
    }).rows
    expect(
      updateTransaction(db, { ...moved!, accountId: savings, notes: '' }),
    ).toEqual({ ok: true })
    const { rows } = preview(
      bytes(statement([row('20260501', '-46.00', 'SAME')])),
      { '': savings },
    )
    expect(rows).toEqual([['2026-05-01', -4600, 'FAKE SHOP', 'new']])
  })

  it('finds a split row again by its FITID, and leaves its lines', () => {
    const everyday = account('Fake Everyday')
    const data = bytes(statement([row('20260501', '-40.00', 'SPLIT')]))
    importAsProposed(data, { '': everyday })
    const [split] = pageTransactions(db, { filter: {}, limit: 1 }).rows
    const lines = [
      { amountCents: -3000, categoryId: null, note: '' },
      { amountCents: -1000, categoryId: null, note: '' },
    ]
    expect(updateTransaction(db, { ...split!, lines })).toEqual({ ok: true })
    expect(importAsProposed(data, { '': everyday }).rows).toEqual([
      ['2026-05-01', -4000, 'FAKE SHOP', 'duplicate'],
    ])
    expect(pageTransactions(db, { filter: {}, limit: 2 }).rows).toEqual([
      { ...split, lines },
    ])
  })

  it('finds rows listed in another order and place', () => {
    const savings = account('Fake Savings')
    const card = account('Fake Card')
    const accounts = { '87654321': savings, '5555': card }
    importAsProposed(sample('two-accounts.qfx'), accounts)
    // Each statement's rows reversed, the statements swapped, a new row first.
    const text = sample('two-accounts.qfx')
      .toString('latin1')
      .replace(
        /(<BANKTRANLIST>\n<DTSTART>\d+\n<DTEND>\d+\n)([\s\S]*?)(<\/BANKTRANLIST>)/g,
        (_, head: string, list: string, end: string) =>
          head +
          (list.match(/<STMTTRN>[\s\S]*?<\/STMTTRN>\n/g) ?? [])
            .toReversed()
            .join('') +
          end,
      )
      .replace(
        /(<BANKMSGSRSV1>[\s\S]*<\/BANKMSGSRSV1>)\n(<CREDITCARDMSGSRSV1>[\s\S]*<\/CREDITCARDMSGSRSV1>)/,
        '$2\n$1',
      )
      .replace(
        '<CCSTMTRS>\n<CURDEF>AUD\n<CCACCTFROM>\n<ACCTID>5555\n</CCACCTFROM>\n<BANKTRANLIST>\n<DTSTART>20260501\n<DTEND>20260531\n',
        (head) =>
          `${head}${row('20260506', '-7.10', 'NEW1', 'FAKE NEWSAGENT')}\n`,
      )
    const { rows } = preview(Buffer.from(text, 'latin1'), accounts)
    expect(rows).toEqual([
      ['2026-05-06', -710, 'FAKE NEWSAGENT', 'new'],
      ['2026-05-12', -6000, 'FAKE FUEL Card 5555', 'duplicate'],
      ['2026-05-05', -480, 'FAKE BAKERY', 'duplicate'],
      ['2026-05-05', -480, 'FAKE BAKERY', 'duplicate'],
      ['2026-05-20', -500, 'ACCOUNT FEE', 'duplicate'],
      ['2026-05-15', -20000, 'FAKE HOLIDAY FUND', 'duplicate'],
      ['2026-05-01', 1234, 'INTEREST', 'duplicate'],
    ])
  })

  it('takes rows imported from CSV as likely duplicates by amount and date', () => {
    const everyday = account('Fake Everyday')
    const session = new ImportSession()
    const result = session.open(db, 'May.csv', bytes(MAY_CSV))
    if (!result.ok) throw new Error(result.reason)
    expect(result.file.template).toBe('commbank')
    const first = previewOf(session, result.file, { '': everyday })
    expect(
      session.commit(db, {
        ...request(result.file, { '': everyday }),
        selected: first.rows.map((each) => each.index),
        openings: [],
      }),
    ).toMatchObject({ ok: true, count: 4 })

    const { rows, preview: shown } = preview(sample('bank-102.ofx'), {
      '': everyday,
    })
    expect(rows.map((cells) => cells[3])).toEqual([
      'possible',
      'possible',
      'possible',
      'possible',
      'new',
      'new',
      'new',
      'new',
    ])
    expect(
      shown.rows.slice(0, 4).map((each) => each.match?.description),
    ).toEqual([
      'FAKE CAFE NEWTOWN NS AUS Card xx1234 Value Date: 29/04/2026',
      'Salary FAKE EMPLOYER',
      'FAKE MKT AND DELI SURRY HILLS NS AUS Card xx1234',
      'CAFE FAKE SURRY HILLS NS AUS Card xx1234 Value Date: 08/05/2026',
    ])
  })

  it('takes rows of a CSV file as likely duplicates of rows imported from OFX', () => {
    const everyday = account('Fake Everyday')
    importAsProposed(sample('bank-102.ofx'), { '': everyday })
    const { rows, done } = importAsProposed(bytes(MAY_CSV), { '': everyday })
    expect(rows.map((cells) => cells[3])).toEqual(Array(4).fill('possible'))
    expect(done).toEqual({ ok: false, reason: 'nothing' })
  })
})

describe('the balance check', () => {
  const newAccount = (
    name: string,
    type: AccountType,
    openingBalanceCents = 0,
    currency: Currency = 'AUD',
  ) => {
    const result = createAccount(db, {
      name,
      type,
      currency,
      openingBalanceCents,
    })
    if (!result.ok) throw new Error('no account')
    return result.id
  }
  const check = (
    accountId: number,
    date: string,
    bankCents: number,
    ledgerCents = bankCents,
  ) => ({ accountId, date, bankCents, ledgerCents })
  const latin1 = (text: string) => Buffer.from(text, 'latin1')

  it('finds the ledger at the closing balance of each statement whose rows add up', () => {
    const everyday = newAccount('Fake Everyday', 'bank')
    const may = preview(sample('bank-102.ofx'), { '': everyday }).preview
    expect(may.balances).toEqual([
      { ...check(everyday, '2026-05-31', 226875, 0), openingCents: null },
    ])
    // The page, with every row selected.
    const every = new Set(may.rows.map((row) => row.index))
    expect(balancesAfter(may, every, new Set())).toEqual([
      check(everyday, '2026-05-31', 226875),
    ])
    expect(
      importAsProposed(sample('bank-102.ofx'), { '': everyday }).done,
    ).toMatchObject({
      ok: true,
      balances: [check(everyday, '2026-05-31', 226875)],
    })
    // The second instalment, a likely duplicate of the first, ticked.
    expect(
      importTicked(sample('bank-102-june.ofx'), { '': everyday }).done,
    ).toMatchObject({
      ok: true,
      balances: [check(everyday, '2026-06-30', 464235)],
    })
  })

  it.each([
    ['the same statement', 'bank-102.ofx', '2026-05-31', 226875],
    ['the next statement', 'bank-102-june.ofx', '2026-06-30', 464235],
  ])(
    'differs by exactly the two rows that %s brings in again under new FITIDs',
    (_, name, date, bankCents) => {
      const everyday = newAccount('Fake Everyday', 'bank')
      importAsProposed(sample('bank-102.ofx'), { '': everyday })
      // The bank gave May's last two fares new FITIDs in this download.
      const text = sample(name)
        .toString('latin1')
        .replace(/<FITID>(2026053[01])/g, '<FITID>NEW$1')
      const accounts = { '': everyday }
      // May was checked by its first import, so bringing the two in asks.
      expect(importTicked(latin1(text), accounts).done).toMatchObject({
        reason: 'checked',
        checks: [check(everyday, '2026-05-31', 226875, 226875 - 640)],
      })
      const { rows, done } = importTicked(latin1(text), accounts, true)
      const again = rows
        .filter(([day, , , status]) => `${day}` < '2026-06' && status === 'new')
        .map(([day, cents]) => [day, cents])
      expect(again.sort()).toEqual([
        ['2026-05-30', -320],
        ['2026-05-31', -320],
      ])
      expect(done).toMatchObject({
        ok: true,
        balances: [check(everyday, date, bankCents, bankCents - 640)],
      })
    },
  )

  it('takes a card’s balance owed as negative, as its purchases are', () => {
    const savings = newAccount('Fake Savings', 'savings')
    const card = newAccount('Fake Card', 'credit')
    const accounts = { '87654321': savings, '5555': card }
    const { preview: shown } = preview(sample('two-accounts.qfx'), accounts)
    // The card owed nothing before the statement; the savings held 2,000.00.
    expect(shown.balances).toEqual([
      { ...check(savings, '2026-05-31', 180734, 0), openingCents: 200000 },
      { ...check(card, '2026-05-31', -6960, 0), openingCents: null },
    ])
    expect(
      importAsProposed(sample('two-accounts.qfx'), accounts, [savings]).done,
    ).toMatchObject({
      ok: true,
      balances: [
        check(savings, '2026-05-31', 180734),
        check(card, '2026-05-31', -6960),
      ],
    })
  })

  it('offers an empty card the balance it owed before the statement', () => {
    const card = newAccount('Fake Card', 'credit')
    // Without its row in USD: 58.40 spent and 500.00 paid, to owe 421.60.
    const text = sample('card-211.ofx')
      .toString('utf8')
      .replace(
        /<STMTTRN>\s*<TRNTYPE>DEBIT<\/TRNTYPE>\s*<DTPOSTED>20260510[\s\S]*?<\/STMTTRN>/,
        '',
      )
    const { preview: shown } = preview(bytes(text), { '': card })
    expect(shown.errors).toEqual([])
    expect(shown.balances).toEqual([
      { ...check(card, '2026-05-31', -42160, 0), openingCents: -86320 },
    ])
    expect(
      importAsProposed(bytes(text), { '': card }, [card]).done,
    ).toMatchObject({ ok: true, balances: [check(card, '2026-05-31', -42160)] })
  })

  // The bank's balance before the file would take in the rows left out.
  it.each([
    ['amounts and a date that do not read', 'edge.ofx', 'bank', 10000],
    ['a row in USD', 'card-211.ofx', 'credit', -42160],
  ] as const)(
    'offers no opening balance to an account with %s',
    (_, name, type, bankCents) => {
      const account = newAccount('Fake Statement', type)
      const { preview: shown } = preview(sample(name), { '': account })
      expect(shown.errors.length).toBeGreaterThan(0)
      expect(shown.balances).toEqual([
        { ...check(account, '2026-05-31', bankCents, 0), openingCents: null },
      ])
    },
  )

  it('lists a DEBIT row that is not negative and a CREDIT row that is not positive, and offers no opening balance', () => {
    const card = newAccount('Fake Card', 'credit')
    const { rows, preview: shown } = preview(sample('sign-against-type.qfx'), {
      '': card,
    })
    expect(rows).toEqual([['2026-05-04', -1250, 'FAKE CINEMA', 'new']])
    expect(shown.errors).toEqual([
      { line: 9, problem: 'sign', value: '45.90' },
      { line: 11, problem: 'sign', value: '-100.00' },
    ])
    expect(shown.balances).toEqual([
      { ...check(card, '2026-05-31', -15840, 0), openingCents: null },
    ])
    expect(shown.errors.map(rowProblem)).toEqual([
      '“45.90” is positive for a debit',
      '“-100.00” is negative for a credit',
    ])
  })

  it('offers the opening balance still to an account of the file whose rows all read', () => {
    const savings = newAccount('Fake Savings', 'savings')
    const card = newAccount('Fake Card', 'credit')
    const text = sample('two-accounts.qfx')
      .toString('latin1')
      .replace('<TRNAMT>-60.00', '<TRNAMT>-60.00 X')
    const { preview: shown } = preview(latin1(text), {
      '87654321': savings,
      '5555': card,
    })
    expect(shown.errors).toHaveLength(1)
    expect(shown.balances).toEqual([
      { ...check(savings, '2026-05-31', 180734, 0), openingCents: 200000 },
      { ...check(card, '2026-05-31', -6960, 0), openingCents: null },
    ])
  })

  it('checks nothing for an account given the rows of two statements', () => {
    const savings = newAccount('Fake Savings', 'savings')
    const { rows, preview: shown } = preview(sample('two-accounts.qfx'), {
      '87654321': savings,
      '5555': savings,
    })
    expect(rows).toHaveLength(6)
    expect(shown.balances).toEqual([])
  })

  it('checks nothing for a statement without a closing balance, or in another currency', () => {
    const everyday = newAccount('Fake Everyday', 'bank')
    const data = bytes(statement([row('20260501', '-4.50', 'F1')]))
    expect(preview(data, { '': everyday }).preview.balances).toEqual([])
    expect(importAsProposed(data, { '': everyday }).done).toMatchObject({
      ok: true,
      count: 1,
      balances: [],
    })
    // The card's balance is in AUD.
    const dollars = newAccount('Fake Dollars', 'credit', 0, 'USD')
    expect(
      preview(sample('card-211.ofx'), { '': dollars }).preview.balances,
    ).toEqual([])
  })

  it('checks nothing for a closing balance without an amount', () => {
    const everyday = newAccount('Fake Everyday', 'bank')
    const { rows, preview: shown } = preview(sample('empty-balance.ofx'), {
      '': everyday,
    })
    expect(rows).toEqual([['2018-05-07', 1234, 'CBA:Transfer', 'new']])
    expect(shown.errors).toEqual([])
    expect(shown.balances).toEqual([])
  })

  it('reads the closing balance as it reads rows, and refuses a file whose closing balance has an amount that does not read', () => {
    const everyday = newAccount('Fake Everyday', 'bank')
    const text = sample('bank-102.ofx').toString('latin1')
    const written = text
      .replace('<BALAMT>2268.75', '<BALAMT>+2268,75')
      .replace('<DTASOF>20260531', '<DTASOF>20260531235959.999[-12]')
    expect(preview(latin1(written), { '': everyday }).preview.balances).toEqual(
      [{ ...check(everyday, '2026-05-31', 226875, 0), openingCents: null }],
    )
    const damaged = [
      text.replace('</LEDGERBAL>', ''),
      text.replace('<BALAMT>2268.75', '<BALAMT>2,268.75'),
      text.replace('<BALAMT>2268.75', '<BALAMT>1,200'),
      text.replace('<DTASOF>20260531', '<DTASOF>20261301'),
      text.replace('<DTASOF>20260531\r\n', ''),
    ]
    expect(damaged.map((each) => outcome(latin1(each)))).toEqual(
      Array(damaged.length).fill('not-ofx'),
    )
    // A closing balance with an empty or no amount states none.
    for (const each of [
      text.replace('<BALAMT>2268.75', '<BALAMT>'),
      text.replace('<BALAMT>2268.75\r\n', ''),
    ]) {
      expect(preview(latin1(each), { '': everyday }).preview.balances).toEqual(
        [],
      )
    }
  })
})

/** A deterministic generator (mulberry32), so a failure can be run again. */
function random(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('investment statements', () => {
  /** The account's transactions as date, cents, description and FITID. */
  const imported = (accountId: number) =>
    db
      .prepare<[number], [string, number, string, string | null]>(
        `SELECT date, amount_cents, description, fitid FROM transactions
         WHERE account_id = ? ORDER BY date`,
      )
      .raw()
      .all(accountId)

  const CASH = [
    ['2026-05-04', 150000, 'FAKE DEPOSIT From everyday account', 'CASH-0504'],
    ['2026-05-30', -250, 'FAKE ACCOUNT FEE', 'CASH-0530'],
  ]

  it('reads the cash rows of an investment statement and counts the rest as left out', () => {
    const cash = account('Fake Cash Management')
    const {
      file,
      preview: shown,
      rows,
    } = preview(sample('invest-102.qfx'), {
      '': cash,
    })
    expect(file.groups).toBeNull()
    expect(rows).toEqual(
      CASH.map(([date, cents, description]) => [
        date,
        cents,
        description,
        'new',
      ]),
    )
    expect(shown.errors).toEqual([])
    expect(file.investments).toBe(1)
    expect(investmentsLeftOut(file.investments)).toBe(
      '1 investment transaction left out: only cash transactions are imported',
    )
    expect(investmentsLeftOut(2)).toBe(
      '2 investment transactions left out: only cash transactions are imported',
    )
    // AVAILCASH takes in the trade, which is not read.
    expect(shown.balances).toEqual([])
    expect(
      importAsProposed(sample('invest-102.qfx'), { '': cash }).done,
    ).toEqual({ ok: true, id: 1, count: 2, paired: 0, balances: [] })
    expect(imported(cash)).toEqual(CASH)
  })

  it('finds both cash rows again by FITID', () => {
    const cash = account('Fake Cash Management')
    importAsProposed(sample('invest-102.qfx'), { '': cash })
    const { rows, done } = importAsProposed(sample('invest-102.qfx'), {
      '': cash,
    })
    expect(rows.map((cells) => cells[3])).toEqual(['duplicate', 'duplicate'])
    expect(done).toEqual({ ok: false, reason: 'nothing' })
    expect(imported(cash)).toEqual(CASH)
  })

  it('refuses a file with only investment transactions, saying so', () => {
    expect(outcome(sample('invest-only.qfx'))).toBe('investments-only')
    expect(FILE_PROBLEMS['investments-only']).toBe(
      'The file has no cash transactions, and its investment transactions are not imported.',
    )
    // An investment statement with no transactions at all is empty.
    const text = sample('invest-only.qfx').toString('latin1')
    const none = text.replace(/<BUYMF>[\s\S]*<\/INCOME>\n/, '')
    expect(outcome(bytes(none))).toBe('empty')
  })

  it('reads the same rows from OFX 1.0.2 and 2.1.1', () => {
    const sgml = account('Fake Cash SGML')
    const xml = account('Fake Cash XML')
    const first = preview(sample('invest-102.qfx'), { '': sgml })
    const second = preview(sample('invest-211.ofx'), { '': xml })
    expect(second.rows).toEqual(first.rows)
    expect(second.file.investments).toBe(1)
    importAsProposed(sample('invest-102.qfx'), { '': sgml })
    importAsProposed(sample('invest-211.ofx'), { '': xml })
    expect(imported(xml)).toEqual(imported(sgml))
  })

  it('lists a DEBIT cash row with a positive amount as unreadable', () => {
    const cash = account('Fake Cash Management')
    const text = sample('invest-102.qfx')
      .toString('latin1')
      .replace('<TRNAMT>-2.50', '<TRNAMT>2.50')
    const { rows, preview: shown } = preview(bytes(text), { '': cash })
    expect(rows.map((cells) => cells[2])).toEqual([
      'FAKE DEPOSIT From everyday account',
    ])
    expect(shown.errors).toEqual([{ line: 72, problem: 'sign', value: '2.50' }])
  })

  it('gives the cash rows their own account in a file that also holds a bank statement', () => {
    const savings = account('Fake Savings')
    const card = account('Fake Card')
    const cash = account('Fake Cash Management')
    const invest = sample('invest-102.qfx').toString('latin1')
    const text = sample('two-accounts.qfx')
      .toString('latin1')
      .replace(
        '</OFX>',
        invest.slice(
          invest.indexOf('<INVSTMTMSGSRSV1>'),
          invest.indexOf('<SECLISTMSGSRSV1>'),
        ) + '</OFX>',
      )
    const {
      file,
      rows,
      preview: shown,
    } = preview(bytes(text), {
      '87654321': savings,
      '5555': card,
      'INV-7001': cash,
    })
    expect(file.groups).toEqual([
      { key: '87654321', rows: 3 },
      { key: '5555', rows: 3 },
      { key: 'INV-7001', rows: 2 },
    ])
    expect(file.investments).toBe(1)
    expect(rows.slice(6).map((cells) => cells[2])).toEqual([
      'FAKE DEPOSIT From everyday account',
      'FAKE ACCOUNT FEE',
    ])
    // Only the bank statements state a closing balance.
    expect(shown.balances.map((balance) => balance.accountId)).toEqual([
      savings,
      card,
    ])
  })

  it('refuses a file whose investment list or cash row is left open', () => {
    const text = sample('invest-102.qfx').toString('latin1')
    for (const tag of [
      'INVSTMTRS',
      'INVACCTFROM',
      'INVTRANLIST',
      'INVBANKTRAN',
    ]) {
      expect(outcome(bytes(text.replaceAll(`</${tag}>`, '')))).toBe('not-ofx')
    }
  })
})

describe('damaged files', () => {
  it('gives rows or refuses the file, for 2,800 damaged copies of the samples', () => {
    const next = random(20261218)
    const below = (n: number) => Math.floor(next() * n)
    // The header stays, so each copy is still taken for OFX.
    const KEEP = 120
    const savings = account('Fake Savings')
    const card = account('Fake Card')
    const accounts = { '': savings, '87654321': savings, '5555': card }
    const outcomes = new Map<string, number>()
    for (const name of [
      'bank-102.ofx',
      'card-211.ofx',
      'two-accounts.qfx',
      'invest-102.qfx',
    ]) {
      const original = sample(name)
      for (let n = 0; n < 700; n++) {
        // Cut short, or one to four bytes changed, or one to four runs
        // of up to 20 bytes deleted.
        let data = Uint8Array.from(original)
        const at = () => KEEP + below(data.length - KEEP)
        const kind = n % 3
        if (kind === 0) data = data.slice(0, at())
        for (let edits = kind === 0 ? 0 : 1 + below(4); edits > 0; edits--) {
          const from = at()
          if (kind === 1) data[from] = data[from]! ^ (1 + below(255))
          else {
            data = Uint8Array.from([
              ...data.subarray(0, from),
              ...data.subarray(from + 1 + below(20)),
            ])
          }
        }
        const session = new ImportSession()
        const result = session.open(db, name, data)
        if (!result.ok) {
          expect(['not-ofx', 'empty', 'investments-only']).toContain(
            result.reason,
          )
          outcomes.set(result.reason, (outcomes.get(result.reason) ?? 0) + 1)
          continue
        }
        expect(result.file.format).toBe('ofx')
        const shown = session.preview(db, request(result.file, accounts))
        expect(shown.ok).toBe(true)
        outcomes.set('rows', (outcomes.get('rows') ?? 0) + 1)
        session.clear()
      }
    }
    expect([...outcomes.values()].reduce((a, b) => a + b)).toBe(2800)
    expect(outcomes.get('rows')).toBeGreaterThan(100)
    expect(outcomes.get('not-ofx')).toBeGreaterThan(100)
  }, 30_000)
})
