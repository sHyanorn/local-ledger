// The opening balance an import sets, over imports and undos that overlap
// (D055, D068). Dates are of March 2026 unless they say otherwise.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoBatch, undoImport } from '../../src/main/import/batches'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import { balanceOn } from '../../src/main/ledger/checks'
import { createTransaction } from '../../src/main/ledger/transactions'
import type { Db } from '../../src/main/vault/database'
import type { Mapping } from '../../src/shared/imports'
import { centsToDecimal, formatAmount } from '../../src/shared/money'
import { changeText, openingText } from '../../src/renderer/src/ledger/format'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let db: Db
let everyday: number
const account = (name: string) => {
  const created = createAccount(db, {
    name,
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  if (!created.ok) throw new Error('no account')
  return created.id
}
beforeEach(() => {
  temp = tempDatabase('ledger-openings-')
  db = temp.db
  everyday = account('Fake Everyday')
})
afterEach(() => temp.dispose())

/** A day of March, or a date, and the cents of one transaction then. */
type Row = [day: number | string, cents: number]
const dateOf = (day: number | string) =>
  typeof day === 'string' ? day : `2026-03-${String(day).padStart(2, '0')}`

/** CommBank rows, oldest first, with the balance after each from `opening`. */
function csv(opening: number, rows: Row[]): string {
  let balance = opening
  return rows
    .map(([day, cents]) => {
      balance += cents
      const date = dateOf(day).split('-').reverse().join('/')
      return `${date},${centsToDecimal(cents)},Fake Shop ${day},${centsToDecimal(balance)}`
    })
    .join('\n')
}

/** One account's rows, and the bank's balance of it on a day. */
type Statement = [rows: Row[], balance: number, asOf: number | string]

/** An OFX file of these statements, a FITID for each row. */
const statements = (...list: Statement[]) =>
  [
    'OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nENCODING:USASCII\nCHARSET:1252\n',
    '<OFX><BANKMSGSRSV1>',
    ...list.flatMap(([rows, balance, asOf], at) => [
      '<STMTTRNRS><STMTRS><CURDEF>AUD',
      `<BANKACCTFROM><BANKID>000000<ACCTID>000${at}<ACCTTYPE>CHECKING</BANKACCTFROM>`,
      '<BANKTRANLIST>',
      ...rows.map(
        ([day, cents]) =>
          `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${dateOf(day).replaceAll('-', '')}<TRNAMT>${centsToDecimal(cents)}<FITID>${day}<NAME>Fake Shop ${day}</STMTTRN>`,
      ),
      '</BANKTRANLIST>',
      `<LEDGERBAL><BALAMT>${centsToDecimal(balance)}<DTASOF>${dateOf(asOf).replaceAll('-', '')}</LEDGERBAL>`,
      '</STMTRS></STMTTRNRS>',
    ]),
    '</BANKMSGSRSV1></OFX>',
  ].join('\n')
const ofx = (...statement: Statement) => statements(statement)

const NO_COLUMNS: Mapping = {
  header: false,
  date: 0,
  dateOrder: 'dmy',
  description: [0],
  amount: { kind: 'signed', column: 0, negate: false },
}

/** Opens a file for these accounts, in the order it names its own; null skips one. */
function preview(text: string, into: (number | null)[] = [everyday]) {
  const session = new ImportSession()
  const opened = session.open(db, 'file', new TextEncoder().encode(text))
  if (!opened.ok) throw new Error(opened.reason)
  const request = {
    id: opened.file.id,
    encoding: opened.file.encoding,
    mapping: opened.file.mapping ?? NO_COLUMNS,
    targets: (opened.file.groups ?? [{ key: '' }]).map(({ key }, at) => ({
      key,
      accountId: into[at] ?? null,
    })),
  }
  const shown = session.preview(db, request)
  if (!shown.ok) throw new Error(shown.reason)
  return { session, request, preview: shown.preview }
}

/** Imports as the page does: the new rows, and the opening balance if offered and wanted. */
function commit(
  text: string,
  takeOpening = true,
  confirmed = false,
  into: (number | null)[] = [everyday],
) {
  const { session, request, preview: shown } = preview(text, into)
  return session.commit(db, {
    ...request,
    selected: shown.rows
      .filter((row) => row.status === 'new')
      .map((row) => row.index),
    openings: takeOpening ? into.filter((id) => id !== null) : [],
    confirmed,
  })
}
const imported = (text: string, into?: (number | null)[]) => {
  const done = commit(text, true, false, into)
  if (!done.ok) throw new Error(done.reason)
  return done.id
}
const offer = (text: string) =>
  preview(text).preview.balances[0]?.openingCents ?? null
const opening = (id = everyday) =>
  db
    .prepare('SELECT opening_balance_cents FROM accounts WHERE id = ?')
    .pluck()
    .get(id)
/** Undoes it as the page does, without the user confirming a question. */
const undo = (id: number) => undoImport(db, id).ok

describe('an import that replaces the opening balance', () => {
  it('asks when a checked balance no longer matches, though a later day does', () => {
    imported(
      csv(90000, [
        [20, -5000],
        [21, -1000],
      ]),
    )
    expect(opening()).toBe(90000)
    // 2,000.00 came on 2 April, which the statement's balance has and its
    // rows do not.
    const march = ofx(
      [
        [5, -10000],
        [20, -5000],
        [21, -1000],
      ],
      284000,
      '2026-04-03',
    )
    expect(offer(march)).toBe(300000)
    expect(commit(march)).toMatchObject({
      ok: false,
      reason: 'checked',
      checks: [{ date: '2026-03-21', bankCents: 84000, ledgerCents: 284000 }],
    })
    expect(opening()).toBe(90000)
    // Confirmed, it is the user's choice.
    expect(commit(march, true, true)).toMatchObject({ ok: true, count: 1 })
    expect(opening()).toBe(300000)
  })

  it('is not offered when the ledger has transactions between the file’s last row and its balance', () => {
    // Both statements give the balance of the day they were downloaded.
    const april = ofx(
      [
        ['2026-04-05', 200000],
        ['2026-04-20', -30000],
      ],
      254000,
      '2026-05-01',
    )
    imported(april)
    expect(opening()).toBe(84000)
    const march = ofx(
      [
        [5, -10000],
        [20, -6000],
      ],
      254000,
      '2026-05-01',
    )
    expect(offer(march)).toBeNull()
    expect(preview(march).preview.balances).toMatchObject([
      { bankCents: 254000, ledgerCents: 254000 },
    ])
    // With the balance of its own last day, it is.
    expect(
      offer(
        ofx(
          [
            [5, -10000],
            [20, -6000],
          ],
          84000,
          20,
        ),
      ),
    ).toBe(100000)
  })
})

describe('undoing an import whose transactions a later one also held', () => {
  /** The bank's balance after a day of March that costs a dollar a day more than the one before. */
  const after = (day: number) => 100000 - 50 * day * (day + 1)
  const file = (from: number, to: number) =>
    csv(
      after(from - 1),
      Array.from({ length: to - from + 1 }, (_, at): Row => [
        from + at,
        -100 * (from + at),
      ]),
    )
  const last = () => balanceOn(db, everyday, '2026-03-31')

  it('keeps the opening balance it set, for the later import to put back', () => {
    const first = imported(
      ofx(
        [
          [8, -5000],
          [10, -1450],
        ],
        93550,
        10,
      ),
    )
    expect(opening()).toBe(100000)
    const second = imported(
      csv(100000, [
        [8, -5000],
        [10, -1450],
        [12, -100],
      ]),
    )
    expect(undo(first)).toBe(true)
    expect(opening()).toBe(100000)
    expect(last()).toBe(93450)
    expect(undo(second)).toBe(true)
    expect(opening()).toBe(0)
    expect(last()).toBe(0)
  })

  it('takes in the transactions removed before the first that stays', () => {
    const first = imported(file(1, 15))
    const second = imported(file(10, 31))
    expect(undo(first)).toBe(true)
    expect(opening()).toBe(after(9))
    expect(last()).toBe(after(31))
    // The one that stays can be replaced by an older file's again.
    expect(offer(file(1, 9))).toBe(100000)
    expect(undo(second)).toBe(true)
    expect(opening()).toBe(0)
  })

  it('takes in those of the first day that stays which the later file does not hold', () => {
    const first = imported(
      csv(100000, [
        [2, -5000],
        [14, -2000],
        [14, -1000],
      ]),
    )
    // The later file starts within 14 March.
    imported(
      csv(93000, [
        [14, -1000],
        [30, -4000],
      ]),
    )
    expect(undo(first)).toBe(true)
    expect(opening()).toBe(93000)
    expect(last()).toBe(88000)
  })

  it('keeps an older import’s, and undoing that one puts back the balance before those that stay', () => {
    const first = imported(file(10, 20))
    imported(file(1, 9))
    const third = imported(file(15, 31))
    expect(opening()).toBe(100000)
    undoBatch(db, first)
    // The older import's opening balance is the account's, as before.
    expect(opening()).toBe(100000)
    undoBatch(db, first + 1)
    expect(opening()).toBe(after(14))
    expect(last()).toBe(after(31))
    undoBatch(db, third)
    expect(opening()).toBe(0)
  })

  it('hands on both opening balances to one import that takes over two', () => {
    const newer = imported(file(10, 20))
    const older = imported(file(1, 9))
    const whole = imported(file(1, 31))
    expect(undo(newer)).toBe(true)
    expect(undo(older)).toBe(true)
    expect(opening()).toBe(100000)
    expect(last()).toBe(after(31))
    expect(undo(whole)).toBe(true)
    expect(opening()).toBe(0)
  })

  it('leaves an opening balance the user typed since', () => {
    const first = imported(file(1, 15))
    imported(file(10, 31))
    db.prepare(
      'UPDATE accounts SET opening_balance_cents = 5 WHERE id = ?',
    ).run(everyday)
    undoBatch(db, first)
    expect(opening()).toBe(5)
  })

  it('hands on what the first of three replaced to the second, not the last', () => {
    const newest = imported(file(20, 25))
    const older = imported(file(10, 19))
    const oldest = imported(file(5, 9))
    expect(undo(newest)).toBe(true)
    expect(opening()).toBe(after(4))
    expect(undo(oldest)).toBe(true)
    expect(opening()).toBe(after(9))
    expect(undo(older)).toBe(true)
    expect(opening()).toBe(0)
  })

  it('takes the last opening balance for the account’s also after one was handed on', () => {
    const newer = imported(file(10, 20))
    imported(file(5, 9))
    imported(file(15, 31))
    undoBatch(db, newer)
    expect(offer(file(1, 4))).toBe(100000)
  })

  it('keeps apart the accounts of one file, and of files in between', () => {
    const savings = account('Fake Savings')
    // The later file sets the savings' opening balance and holds the other's rows.
    const first = imported(ofx([[8, -5000]], 95000, 8))
    const both = imported(
      statements([[[8, -5000]], 95000, 8], [[[9, 700]], 2700, 9]),
      [everyday, savings],
    )
    expect(undo(first)).toBe(true)
    expect([opening(), opening(savings)]).toEqual([100000, 2000])
    expect(undo(both)).toBe(true)
    expect([opening(), opening(savings)]).toEqual([0, 0])

    // Only the savings' row stays for the third, so only they keep theirs.
    const two = imported(
      statements([[[8, -5000]], 95000, 8], [[[9, 700]], 2700, 9]),
      [everyday, savings],
    )
    const third = imported(
      ofx(
        [
          [9, 700],
          [12, 100],
        ],
        2800,
        12,
      ),
      [savings],
    )
    imported(ofx([[25, -900]], 1, 25))
    undoBatch(db, two)
    expect([opening(), opening(savings)]).toEqual([0, 2000])
    undoBatch(db, third)
    db.exec('DELETE FROM import_batches; DELETE FROM transactions')
    expect([opening(), opening(savings)]).toEqual([0, 0])

    const newer = imported(file(10, 20))
    imported(file(1, 3), [savings])
    const older = imported(file(1, 9))
    expect(undo(newer)).toBe(true)
    expect(undo(older)).toBe(true)
    expect([opening(), opening(savings)]).toEqual([0, 100000])
  })
})

describe('undoing an import whose opening balance goes while others stay', () => {
  const change = (fromCents: number, toCents: number) => ({
    accountId: everyday,
    account: 'Fake Everyday',
    currency: 'AUD',
    fromCents,
    toCents,
  })
  /** March, with 1,000.00 before it, and April after a gap, whose balance does not match. */
  const withGap = () => {
    const march = imported(
      csv(100000, [
        [2, -5000],
        [14, -2000],
      ]),
    )
    imported(
      csv(92000, [
        ['2026-04-01', -500],
        ['2026-04-20', -500],
      ]),
    )
    return march
  }

  it('asks with both opening balances, though no checked balance ends', () => {
    const march = withGap()
    expect(undoImport(db, march)).toEqual({
      ok: false,
      reason: 'checked',
      checks: [],
      openings: [
        {
          ...change(100000, 0),
          date: '2026-04-20',
          balanceFromCents: 92000,
          balanceToCents: -1000,
        },
      ],
    })
    expect(opening()).toBe(100000)
    expect(undoImport(db, march, true)).toEqual({ ok: true, count: 2, kept: 0 })
    expect(opening()).toBe(0)
  })

  it('asks for one that another import took over', () => {
    const march = withGap()
    const between = imported(
      csv(95000, [
        [14, -2000],
        [31, -1000],
        ['2026-04-01', -500],
      ]),
    )
    undoImport(db, march, true)
    expect(opening()).toBe(95000)
    expect(undoImport(db, between)).toMatchObject({
      ok: false,
      openings: [change(95000, 0)],
    })
  })

  it('asks once when a checked balance ends too', () => {
    const march = imported(csv(100000, [[2, -5000]]))
    imported(csv(95000, [[3, -500]]))
    expect(undoImport(db, march)).toMatchObject({
      ok: false,
      reason: 'checked',
      checks: [{ date: '2026-03-03', bankCents: 94500 }],
      openings: [change(100000, 0)],
    })
  })

  /** The question's text, and the amounts in it, in cents. */
  const told = (id: number) => {
    const answer = undoImport(db, id)
    if (answer.ok || answer.reason !== 'checked') return null
    const { checks, openings = [] } = answer
    const text = [changeText(checks), openingText(openings, checks)]
      .filter(Boolean)
      .join(' ')
    return { checks, openings, text }
  }

  it('names one change for an account, that of a balance that stays', () => {
    const march = imported(
      csv(100000, [
        [2, -5000],
        [30, 250000],
      ]),
    )
    imported(csv(345000, [['2026-04-20', -1000]]))
    expect(told(march)?.text).toBe(
      'The balance of Fake Everyday on 20 Apr 2026 matches the bank’s: $3,440.00. This change makes it $3,450.00 less. The opening balance of Fake Everyday goes back from $1,000.00 to $0.00.',
    )
  })

  it('says how the balance changes when no check does', () => {
    expect(told(withGap())?.text).toBe(
      'The opening balance of Fake Everyday goes back from $1,000.00 to $0.00. The balance of Fake Everyday on 20 Apr 2026 changes from $920.00 to -$10.00.',
    )
  })

  it('does not say that an opening balance that stays the same goes back', () => {
    // The account starts from zero, which an older file's import set again.
    const newer = imported(csv(5000, [[10, -100]]))
    const older = imported(csv(0, [[2, 5000]]))
    undoImport(db, newer, true)
    imported(csv(9000, [[20, -700]]))
    const text = told(older)?.text ?? ''
    expect(text).not.toContain('goes back')
    expect(text).toBe(
      'The balance of Fake Everyday on 20 Mar 2026 changes from $43.00 to -$7.00.',
    )
  })

  it('tells the change the undo then makes, over random imports and undos', () => {
    let seed = 7
    const random = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return Math.floor((seed / 2147483648) * below)
    }
    let asked = 0
    for (let round = 0; round < 60; round++) {
      everyday = account(`Fake Account ${round}`)
      const rows = Array.from({ length: 30 }, (_, at): Row => [
        at + 1,
        (random(2) ? 1 : -1) * (1000 + at * 10 + random(9)),
      ])
      const upTo = (day: number) =>
        rows.slice(0, day).reduce((sum, [, cents]) => sum + cents, 100000)
      const imports: number[] = []
      for (let step = 0; step < 6; step++) {
        if (imports.length > 1 && random(2)) {
          const [id] = imports.splice(random(imports.length), 1)
          const question = told(id!)
          const watched = [
            ...(question?.checks ?? []).map(
              ({ date, bankCents, ledgerCents }) => ({
                date,
                from: bankCents,
                to: ledgerCents,
              }),
            ),
            ...(question?.openings ?? []).map((change) => ({
              date: change.date,
              from: change.balanceFromCents,
              to: change.balanceToCents,
            })),
          ]
          const from = watched.map(({ date }) => balanceOn(db, everyday, date))
          undoImport(db, id!, true)
          const to = watched.map(({ date }) => balanceOn(db, everyday, date))
          expect(watched.map((entry) => entry.from)).toEqual(from)
          expect(watched.map((entry) => entry.to)).toEqual(to)
          if (!question) continue
          asked++
          // One sentence on the balance, with that change and no other.
          const [last] = watched
          const change =
            question.checks.length > 0
              ? formatAmount(Math.abs(last!.to - last!.from), 'AUD')
              : `changes from ${formatAmount(last!.from, 'AUD')} to ${formatAmount(last!.to, 'AUD')}`
          expect(question.text).toContain(change)
          expect(question.text.match(/makes it|changes from/g)).toHaveLength(1)
        } else {
          const start = 1 + random(26)
          const file = rows.slice(start - 1, start + 1 + random(6))
          const done = commit(csv(upTo(start - 1), file), true, true)
          if (done.ok) imports.push(done.id)
        }
      }
    }
    expect(asked).toBeGreaterThan(20)
  })

  it('does not ask when no transaction stays, nor when those that stay keep their balances', () => {
    const newer = imported(csv(95000, [[10, -100]]))
    const older = imported(csv(100000, [[2, -5000]]))
    expect(undo(older)).toBe(true)
    expect(opening()).toBe(95000)
    expect(undo(newer)).toBe(true)
    expect(opening()).toBe(0)
  })
})

describe('the transactions no row of the file matches', () => {
  const add = (accountId: number, day: number, amountCents: number) => {
    const done = createTransaction(db, {
      accountId,
      date: dateOf(day),
      amountCents,
      description: `Fake Extra ${day}`,
      categoryId: null,
      notes: '',
      lines: [],
    })
    if (!done.ok) throw new Error(done.reason)
    return done.id
  }

  it('leave out one that a row already imported by its FITID is', () => {
    const march = ofx(
      [
        [8, -5000],
        [9, -100],
      ],
      94900,
      9,
    )
    imported(march)
    const extra = add(everyday, 9, -777)
    expect(preview(march).preview.unmatched).toMatchObject([
      { id: extra, row: null },
    ])
  })

  it('are looked for from the first day of each account’s own rows', () => {
    const savings = account('Fake Savings')
    add(savings, 5, -100)
    const extra = add(savings, 9, -200)
    const { unmatched } = preview(
      statements(
        [
          [
            [3, -5000],
            [9, -100],
          ],
          94900,
          9,
        ],
        [
          [
            [8, 700],
            [9, 900],
          ],
          3600,
          9,
        ],
      ),
      [everyday, savings],
    ).preview
    expect(unmatched.map(({ id }) => id)).toEqual([extra])
  })

  it('name the likely duplicate they depend on by its row in the file, not among the accounts taken', () => {
    const savings = account('Fake Savings')
    const typed = add(savings, 9, -700)
    const { rows, unmatched } = preview(
      [
        'Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial',
        '0001,08/03/2026,Fake Shop,50.00,,950.00,,',
        '0002,09/03/2026,Fake Shop,7.00,,20.00,,',
      ].join('\n'),
      [null, savings],
    ).preview
    expect(rows).toMatchObject([{ index: 1, status: 'possible' }])
    expect(unmatched).toMatchObject([{ id: typed, row: 1 }])
  })
})
