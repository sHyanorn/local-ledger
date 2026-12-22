// A change after which the ledger no longer matches a kept bank balance asks
// before it is made (D066). Each channel either asks or is named here with
// why it does not, so a new one must be placed.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDispatcher } from '../../src/main/dispatch'
import { handleImport } from '../../src/main/import/handlers'
import { listAccounts } from '../../src/main/ledger/accounts'
import { listChecks } from '../../src/main/ledger/checks'
import { handleLedger } from '../../src/main/ledger/handlers'
import { deriveHere } from '../../src/main/vault/kdf'
import { Vault } from '../../src/main/vault/vault'
import {
  channels,
  type Channel,
  type Payload,
  type Results,
} from '../../src/shared/ipc'
import type { ImportFile } from '../../src/shared/imports'
import { centsToDecimal } from '../../src/shared/money'
import { mainServices } from '../support/services'
import { FAST, PASSWORD } from '../support/vault'

type Asking = {
  [C in Channel]: Extract<Results[C], { reason: 'checked' }> extends never
    ? never
    : C
}[Channel]

/** The channels that ask. */
const ASKS = [
  'accounts:update',
  'transactions:create',
  'transactions:update',
  'transactions:delete',
  'import:commit',
  'import:undo',
  'schedules:create',
  'schedules:update',
] as const satisfies Asking[]

const READS = 'reads the ledger'
const NO_AMOUNTS = 'changes no account, date, amount or opening balance'
const NOT_THE_LEDGER = 'the vault, its page or its files, not its ledger'
const OWN_FILE = 'changes only the file waiting to be imported'

/** Why each other channel does not ask. */
const DOES_NOT_ASK: Record<Exclude<Channel, (typeof ASKS)[number]>, string> = {
  'schedules:post':
    'adds transactions when the vault opens, with nobody to ask; its notice gives the difference',
  'accounts:create': 'a new account has no checks',
  'accounts:delete': 'refuses an account with transactions; its checks go too',
  'accounts:check': 'keeps a balance the ledger matches',
  'accounts:remove-check': 'the user removes the check itself',
  'restore:commit': 'the restored ledger comes with its own checks',
  'accounts:archive': NO_AMOUNTS,
  'categories:create': NO_AMOUNTS,
  'categories:update': NO_AMOUNTS,
  'categories:delete': NO_AMOUNTS,
  'transactions:set-category': NO_AMOUNTS,
  'transactions:categorize': NO_AMOUNTS,
  'transactions:undo-categorize': NO_AMOUNTS,
  'rules:create': NO_AMOUNTS,
  'rules:update': NO_AMOUNTS,
  'rules:delete': NO_AMOUNTS,
  'rules:move': NO_AMOUNTS,
  'rules:decline': NO_AMOUNTS,
  'transfers:link': NO_AMOUNTS,
  'transfers:unlink': NO_AMOUNTS,
  'transfers:reject': NO_AMOUNTS,
  'schedules:delete': NO_AMOUNTS,
  'budgets:set': NO_AMOUNTS,
  'settings:update': NO_AMOUNTS,
  'accounts:list': READS,
  'categories:list': READS,
  'transactions:page': READS,
  'transactions:totals': READS,
  'import:batches': READS,
  'rules:list': READS,
  'rules:reach': READS,
  'rules:suggest': READS,
  'transfers:possible': READS,
  'transfers:count': READS,
  'transfers:choices': READS,
  'schedules:list': READS,
  'budgets:month': READS,
  'reports:month': READS,
  'reports:trend': READS,
  'export:save': READS,
  'export:all': READS,
  'settings:get': READS,
  'import:open': OWN_FILE,
  'import:drop': OWN_FILE,
  'import:preview': OWN_FILE,
  'import:discard': OWN_FILE,
  'vault:status': NOT_THE_LEDGER,
  'vault:create': NOT_THE_LEDGER,
  'vault:unlock': NOT_THE_LEDGER,
  'vault:lock': NOT_THE_LEDGER,
  'page:replace': NOT_THE_LEDGER,
  'vault:change-password': NOT_THE_LEDGER,
  'vault:take-notice': NOT_THE_LEDGER,
  'vault:new-recovery-key': NOT_THE_LEDGER,
  'vault:recovery': NOT_THE_LEDGER,
  'vault:check-recovery-key': NOT_THE_LEDGER,
  'vault:recover': NOT_THE_LEDGER,
  'vault:set-recovery-key': NOT_THE_LEDGER,
  'backup:save': NOT_THE_LEDGER,
  'backup:auto': NOT_THE_LEDGER,
  'backup:auto-choose': NOT_THE_LEDGER,
  'backup:auto-off': NOT_THE_LEDGER,
  'restore:open': NOT_THE_LEDGER,
  'restore:check': NOT_THE_LEDGER,
  'restore:discard': NOT_THE_LEDGER,
}

it('every channel asks or is named with why it does not', () => {
  expect([...ASKS, ...Object.keys(DOES_NOT_ASK)].toSorted()).toEqual(
    Object.keys(channels).toSorted(),
  )
})

const TODAY = '2026-07-15'
let root: string
let vault: Vault
let dispatch: ReturnType<typeof createDispatcher>['dispatch']
let everyday: number
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${TODAY}T12:00:00`))
  root = mkdtempSync(join(tmpdir(), 'ledger-checked-channels-'))
  vault = new Vault(root, { derive: deriveHere, kdf: FAST })
  await vault.create(PASSWORD, null)
  const dispatcher = createDispatcher()
  dispatch = dispatcher.dispatch
  handleLedger(vault, dispatcher.handle)
  handleImport(vault, mainServices(), dispatcher.handle)
  everyday = await created('accounts:create', EVERYDAY)
})
afterEach(() => {
  vi.useRealTimers()
  vault.lock()
  rmSync(root, { recursive: true, force: true })
})

const EVERYDAY = {
  name: 'Fake Everyday',
  type: 'bank',
  currency: 'AUD',
  openingBalanceCents: 0,
} as const

const call = async <C extends Channel>(channel: C, payload: Payload<C>) =>
  (await dispatch(channel, payload)) as Results[C]

/** The id of the record a call makes. */
async function created<
  C extends 'accounts:create' | 'transactions:create' | 'schedules:create',
>(channel: C, payload: Payload<C>): Promise<number> {
  const result = await call(channel, payload)
  if (!result.ok) throw new Error(result.reason)
  return result.id
}

const fields = (date: string, amountCents: number, accountId = everyday) => ({
  accountId,
  date,
  amountCents,
  description: 'Fake Cafe',
  categoryId: null,
  notes: '',
  lines: [],
})
const add = (...args: Parameters<typeof fields>) =>
  created('transactions:create', fields(...args))

/** Keeps the ledger's own balance at the end of each day as the bank's. */
async function check(...dates: string[]) {
  for (const date of dates) {
    const { cents } = (await call('accounts:check', {
      id: everyday,
      date,
      bankCents: 0,
    })) as { cents: number }
    await call('accounts:check', { id: everyday, date, bankCents: cents })
  }
  expect(broken()).toEqual([])
}

/** The days whose bank balance the ledger no longer matches. */
const broken = () =>
  listChecks(vault.database())
    .filter((c) => c.bankCents !== c.ledgerCents)
    .map((c) => c.date)

/** Everything of the ledger a refused change could have touched. */
const ledger = () => {
  const all = (table: string) =>
    vault.database().prepare(`SELECT * FROM ${table}`).all()
  return [
    'accounts',
    'transactions',
    'schedules',
    'schedule_occurrences',
    'import_batches',
    'balance_checks',
  ].map(all)
}

/**
 * The change asks, naming the day's balances, and has changed nothing; once
 * confirmed it is made.
 */
async function asks<C extends (typeof ASKS)[number]>(
  channel: C,
  payload: Payload<C>,
  checks: { date: string; bankCents: number; ledgerCents: number }[],
) {
  const before = ledger()
  expect(await call(channel, payload)).toEqual({
    ok: false,
    reason: 'checked',
    checks: checks.map((c) => expect.objectContaining(c)),
  })
  expect(ledger()).toEqual(before)
  expect(await call(channel, { ...payload, confirmed: true })).toMatchObject({
    ok: true,
  })
  expect(broken()).toContain(checks[0]!.date)
}

/** The change is made at once, and every balance still matches. */
async function silent<C extends Channel>(channel: C, payload: Payload<C>) {
  const result = await call(channel, payload)
  if (result !== undefined) expect(result).toMatchObject({ ok: true })
  expect(broken()).toEqual([])
}

/** A CommBank file, each row with the balance after it, from `balance`. */
function statement(balance: number, rows: [string, number, string?][]) {
  const text = rows
    .map(([date, cents, description = 'FAKE SHOP'], index) => {
      balance += cents
      const day = date.split('-').toReversed().join('/')
      return `${day},${centsToDecimal(cents)},${description} ${index},${centsToDecimal(balance)}`
    })
    .join('\n')
  return new TextEncoder().encode(text)
}

/**
 * Drops the file, previews it into Everyday, or the accounts of its groups,
 * and gives the call that imports its new rows.
 */
async function previewed(
  bytes: Uint8Array<ArrayBuffer>,
  targets = [{ key: '', accountId: everyday }],
): Promise<Payload<'import:commit'>> {
  const opened = await call('import:drop', { name: 'fake.csv', bytes })
  if (!opened.ok) throw new Error(opened.reason)
  const file: ImportFile = opened.file
  const request = {
    id: file.id,
    encoding: file.encoding,
    mapping: file.mapping!,
    targets,
  }
  const preview = await call('import:preview', request)
  if (!preview.ok) throw new Error(preview.reason)
  return {
    ...request,
    selected: preview.preview.rows
      .filter((row) => row.status === 'new')
      .map((row) => row.index),
    openings: [],
  }
}

const RENT = {
  description: 'Fake Rent',
  amountCents: -5000,
  categoryId: null,
  notes: '',
  unit: 'month',
  every: 1,
  endDate: null,
  times: null,
} as const

describe('a change to a checked balance asks', () => {
  it('when a new transaction is dated inside, on the checked day too', async () => {
    await add('2026-05-10', -200)
    await check('2026-05-31')
    await asks('transactions:create', fields('2026-05-31', -50), [
      { date: '2026-05-31', bankCents: -200, ledgerCents: -250 },
    ])
  })

  it('when a transaction changes amount', async () => {
    const id = await add('2026-05-10', -200)
    await check('2026-05-31')
    await asks('transactions:update', { id, ...fields('2026-05-10', -300) }, [
      { date: '2026-05-31', bankCents: -200, ledgerCents: -300 },
    ])
  })

  it('when a transaction moves out of it', async () => {
    const id = await add('2026-05-10', -200)
    await check('2026-05-31')
    await asks('transactions:update', { id, ...fields('2026-06-01', -200) }, [
      { date: '2026-05-31', bankCents: -200, ledgerCents: 0 },
    ])
  })

  it('when a transaction moves from April to May, both checked, though May still matches', async () => {
    const id = await add('2026-04-10', -100)
    await add('2026-05-10', -200)
    await check('2026-04-30', '2026-05-31')
    await asks('transactions:update', { id, ...fields('2026-05-02', -100) }, [
      { date: '2026-04-30', bankCents: -100, ledgerCents: 0 },
    ])
    expect(broken()).toEqual(['2026-04-30'])
  })

  it('when a transaction moves to another account, for both', async () => {
    const savings = await created('accounts:create', {
      ...EVERYDAY,
      name: 'Fake Savings',
    })
    const id = await add('2026-05-10', -200)
    await check('2026-05-31')
    await call('accounts:check', {
      id: savings,
      date: '2026-06-30',
      bankCents: 0,
    })
    await asks(
      'transactions:update',
      { id, ...fields('2026-05-10', -200, savings) },
      [
        { date: '2026-05-31', bankCents: -200, ledgerCents: 0 },
        { date: '2026-06-30', bankCents: 0, ledgerCents: -200 },
      ],
    )
  })

  it('when a transaction is deleted, naming the latest of the days it breaks', async () => {
    const id = await add('2026-04-10', -100)
    await add('2026-05-10', -200)
    await check('2026-04-30', '2026-05-31')
    await asks('transactions:delete', { id }, [
      { date: '2026-05-31', bankCents: -300, ledgerCents: -200 },
    ])
  })

  it('when the opening balance changes', async () => {
    await check('2026-05-31')
    await asks(
      'accounts:update',
      { id: everyday, ...EVERYDAY, openingBalanceCents: 100 },
      [{ date: '2026-05-31', bankCents: 0, ledgerCents: 100 }],
    )
  })

  it('when a schedule saved adds a transaction inside it', async () => {
    await check('2026-06-30')
    await asks(
      'schedules:create',
      { ...RENT, accountId: everyday, firstDate: '2026-06-20' },
      [{ date: '2026-06-30', bankCents: 0, ledgerCents: -5000 }],
    )
  })

  it('when a schedule edited adds a transaction inside it', async () => {
    const id = await created('schedules:create', {
      ...RENT,
      accountId: everyday,
      firstDate: '2026-08-20',
    })
    await check('2026-06-30')
    await asks(
      'schedules:update',
      { ...RENT, id, accountId: everyday, firstDate: '2026-06-20' },
      [{ date: '2026-06-30', bankCents: 0, ledgerCents: -5000 }],
    )
  })

  it('and only for days that matched before it', async () => {
    const id = await add('2026-05-10', -200)
    await check('2026-05-31')
    await call('transactions:delete', { id, confirmed: true })
    expect(broken()).toEqual(['2026-05-31'])
    expect(
      await call('transactions:create', fields('2026-05-12', -10)),
    ).toMatchObject({ ok: true })
  })
})

describe('an import', () => {
  it('asks when a row falls inside a checked balance and its own statement does not match', async () => {
    await add('2026-05-10', -200)
    await check('2026-05-31')
    // The bank's balance is 700 more than the ledger's.
    const commit = await previewed(
      statement(500, [
        ['2026-05-20', -50],
        ['2026-06-10', -25],
      ]),
    )
    // Asking twice is no matter: the file waits until the import is made.
    expect(await call('import:commit', commit)).toMatchObject({
      reason: 'checked',
    })
    await asks('import:commit', commit, [
      { date: '2026-05-31', bankCents: -200, ledgerCents: -250 },
    ])
    expect(await call('import:commit', commit)).toMatchObject({ ok: false })
  })

  it('does not ask for a row posted late, when its statement matches on a later day', async () => {
    await add('2026-05-10', -200)
    await check('2026-05-31')
    const commit = await previewed(
      statement(-200, [
        ['2026-05-30', -50, 'FAKE LATE CARD'],
        ['2026-06-10', -25],
      ]),
    )
    expect(await call('import:commit', commit)).toMatchObject({
      ok: true,
      count: 2,
    })
    // The page still shows May off by the late row, and June checked.
    expect(broken()).toEqual(['2026-05-31'])
    expect(listAccounts(vault.database())).toMatchObject([
      { checkedTo: '2026-06-10', latestCheck: { date: '2026-06-10' } },
    ])
  })

  it('asks when its statement matches on an earlier day only', async () => {
    await add('2026-06-05', -10)
    await check('2026-06-30')
    await asks(
      'import:commit',
      await previewed(statement(0, [['2026-05-20', -50]])),
      [{ date: '2026-06-30', bankCents: -10, ledgerCents: -60 }],
    )
  })
})

describe('an import that restates a checked day', () => {
  it('asks, though its statement matches on that day, and its undo does not bring the first check back', async () => {
    await add('2026-05-10', -2000)
    await check('2026-05-31')
    const commit = await previewed(
      statement(-2000, [['2026-05-31', -1000, 'FAKE LATE']]),
    )
    const before = ledger()
    expect(await call('import:commit', commit)).toEqual({
      ok: false,
      reason: 'checked',
      checks: [
        expect.objectContaining({
          date: '2026-05-31',
          bankCents: -2000,
          ledgerCents: -3000,
        }),
      ],
    })
    expect(ledger()).toEqual(before)
    // Not imported, the first check still guards the month.
    expect(
      await call('transactions:create', fields('2026-05-20', -700)),
    ).toMatchObject({ reason: 'checked' })

    const done = await call('import:commit', { ...commit, confirmed: true })
    if (!done.ok) throw new Error(done.reason)
    const kept = () =>
      listChecks(vault.database()).map((c) => [c.date, c.bankCents])
    expect(kept()).toEqual([['2026-05-31', -3000]])
    expect(broken()).toEqual([])
    await silent('import:undo', { id: done.id })
    expect(kept()).toEqual([])
  })

  it('names that account beside the other one it asks about', async () => {
    const savings = await created('accounts:create', {
      ...EVERYDAY,
      name: 'Fake Savings',
    })
    await check('2026-05-31')
    await call('accounts:check', {
      id: savings,
      date: '2026-05-31',
      bankCents: 0,
    })
    const westpac = [
      'Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial',
      '000000000001,31/05/2026,"FAKE LATE",0.50,,-0.50,OTHER,',
      '000000000002,20/05/2026,"FAKE SHOP",0.70,,900.00,OTHER,',
    ].join('\n')
    const commit = await previewed(new TextEncoder().encode(westpac), [
      { key: '000000000001', accountId: everyday },
      { key: '000000000002', accountId: savings },
    ])
    expect(await call('import:commit', commit)).toMatchObject({
      reason: 'checked',
      checks: [
        { account: 'Fake Everyday', bankCents: 0, ledgerCents: -50 },
        { account: 'Fake Savings', bankCents: 0, ledgerCents: -70 },
      ],
    })
  })
})

describe('an import into two accounts', () => {
  it('asks for one whose own statement does not match, though the other’s does', async () => {
    const savings = await created('accounts:create', {
      ...EVERYDAY,
      name: 'Fake Savings',
    })
    await check('2026-05-31')
    const westpac = [
      'Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial',
      '000000000001,20/05/2026,"FAKE SHOP",0.50,,900.00,OTHER,',
      '000000000002,10/06/2026,"FAKE INTEREST",,3.00,3.00,INT,',
    ].join('\n')
    await asks(
      'import:commit',
      await previewed(new TextEncoder().encode(westpac), [
        { key: '000000000001', accountId: everyday },
        { key: '000000000002', accountId: savings },
      ]),
      [{ date: '2026-05-31', bankCents: 0, ledgerCents: -50 }],
    )
    expect(listChecks(vault.database())).toMatchObject([
      { accountId: everyday, date: '2026-05-31' },
      { accountId: savings, date: '2026-06-10', bankCents: 300 },
    ])
  })
})

describe('undoing an import', () => {
  it('does not ask for the check the import made', async () => {
    const commit = await previewed(statement(0, [['2026-05-20', -50]]))
    const { id } = (await call('import:commit', commit)) as { id: number }
    expect(listChecks(vault.database())).toHaveLength(1)
    await silent('import:undo', { id })
    expect(listChecks(vault.database())).toEqual([])
  })

  it('asks for any other its transactions are in, though a later one still matches', async () => {
    const commit = await previewed(
      statement(0, [
        ['2026-05-20', -50],
        ['2026-06-10', 50],
      ]),
    )
    const { id } = (await call('import:commit', commit)) as { id: number }
    await check('2026-05-31', '2026-06-30')
    await asks('import:undo', { id }, [
      { date: '2026-05-31', bankCents: -50, ledgerCents: 0 },
    ])
  })
})

describe('a change that leaves every checked balance as it was does not ask', () => {
  let food: number
  let id: number
  beforeEach(async () => {
    food = (
      (await call('categories:create', {
        name: 'Fake Food',
        parentId: null,
      })) as { id: number }
    ).id
    id = await add('2026-05-10', -200)
    await check('2026-05-31', '2026-06-30')
  })

  it('a transaction’s text, category, split lines, or date within the period', async () => {
    const line = (amountCents: number) => ({
      amountCents,
      categoryId: food,
      note: '',
    })
    await silent('transactions:update', {
      id,
      ...fields('2026-05-31', -200),
      description: 'Fake Bakery',
      notes: 'Fake note',
      lines: [line(-150), line(-50)],
    })
    await silent('transactions:update', { id, ...fields('2026-05-01', -200) })
    await silent('transactions:set-category', { id, categoryId: food })
  })

  it('a transaction dated after the last checked day', async () => {
    await silent('transactions:create', fields('2026-07-01', -999))
  })

  it('a rule applied, and its category deleted', async () => {
    await silent('rules:create', {
      pattern: 'Fake Cafe',
      match: 'is',
      categoryId: food,
      apply: true,
    })
    await silent('categories:delete', { id: food })
  })

  it('a pair made a transfer, split, or refused', async () => {
    const savings = await created('accounts:create', {
      ...EVERYDAY,
      name: 'Fake Savings',
    })
    const otherId = await add('2026-05-10', 200, savings)
    await silent('transfers:link', { id, otherId })
    await silent('transfers:unlink', { id })
    await silent('transfers:reject', { outId: id, inId: otherId })
  })

  it('an account renamed or archived', async () => {
    await silent('accounts:update', {
      id: everyday,
      ...EVERYDAY,
      name: 'Fake Daily',
    })
    await silent('accounts:archive', { id: everyday, archived: true })
  })

  it('a schedule that takes a transaction already there', async () => {
    await silent('schedules:create', {
      ...RENT,
      description: 'Fake Cafe',
      amountCents: -200,
      accountId: everyday,
      firstDate: '2026-05-10',
      times: 1,
    })
  })
})

describe('schedules that add when the vault opens', () => {
  it('do not ask, and give the difference of a balance they change', async () => {
    await created('schedules:create', {
      ...RENT,
      accountId: everyday,
      firstDate: '2026-07-20',
    })
    vi.setSystemTime(new Date('2026-07-25T12:00:00'))
    // Checked on a day after the date due, with nothing added yet.
    await call('accounts:check', {
      id: everyday,
      date: '2026-07-22',
      bankCents: 0,
    })
    expect(await call('schedules:post', undefined)).toEqual({
      added: 1,
      taken: 0,
      checks: [
        {
          accountId: everyday,
          account: 'Fake Everyday',
          currency: 'AUD',
          date: '2026-07-22',
          bankCents: 0,
          ledgerCents: -5000,
        },
      ],
    })
    expect(await call('schedules:post', undefined)).toEqual({
      added: 0,
      taken: 0,
      checks: [],
    })
  })
})
