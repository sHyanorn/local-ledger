import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import {
  createCategory,
  deleteCategory,
  listCategories,
} from '../../src/main/ledger/categories'
import {
  applyRule,
  createRule,
  declineSuggestion,
  deleteRule,
  firstRule,
  listRules,
  matches,
  moveRule,
  payeeOf,
  ruleReach,
  suggestRule,
  updateRule,
} from '../../src/main/ledger/rules'
import { createTransaction } from '../../src/main/ledger/transactions'
import { pairTransfers } from '../../src/main/ledger/transfers'
import type { Db } from '../../src/main/vault/database'
import type { RuleMatch } from '../../src/shared/rules'
import { tempDatabase, type TempDatabase } from '../support/temp-database'
import { previewAndCommit } from '../support/import'

let temp: TempDatabase
let db: Db
let accountId: number
beforeEach(() => {
  temp = tempDatabase('ledger-rules-')
  db = temp.db
  const account = createAccount(db, {
    name: 'Fake Everyday',
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })
  if (!account.ok) throw new Error('no account')
  accountId = account.id
})
afterEach(() => temp.dispose())

const category = (name: string, parentId: number | null = null) => {
  const result = createCategory(db, { name, parentId })
  if (!result.ok) throw new Error('no category')
  return result.id
}
const transaction = (description: string, categoryId: number | null = null) => {
  const result = createTransaction(db, {
    accountId,
    date: '2026-05-03',
    amountCents: -450,
    description,
    categoryId,
    notes: '',
    lines: [],
  })
  if (!result.ok) throw new Error('no transaction')
  return result.id
}
const rule = (
  pattern: string,
  match: RuleMatch,
  categoryId: number,
  apply = false,
) => {
  const result = createRule(db, { pattern, match, categoryId, apply })
  if (!result.ok) throw new Error('no rule')
  return result
}
const categoryOf = (id: number) =>
  db
    .prepare('SELECT category_id AS c, edited FROM transactions WHERE id = ?')
    .get(id) as {
    c: number | null
    edited: number
  }

describe('matching', () => {
  it.each([
    ['contains', 'fake cafe', 'fake cafe newtown', true],
    ['contains', 'Cafe  Newtown', 'fake cafe newtown', true],
    ['contains', 'bakery', 'fake cafe newtown', false],
    ['starts-with', 'FAKE', 'fake cafe newtown', true],
    ['starts-with', 'cafe', 'fake cafe newtown', false],
    ['is', 'Fake Cafe Newtown', 'fake cafe newtown', true],
    ['is', 'Fake Cafe', 'fake cafe newtown', false],
  ] as const)('%s %j against %j: %s', (match, pattern, key, expected) => {
    expect(matches({ pattern, match }, key)).toBe(expected)
  })

  it('takes the first rule that matches', () => {
    const coffee = category('Fake Coffee')
    const dining = category('Fake Dining')
    rule('cafe', 'contains', dining)
    rule('Fake Cafe Newtown', 'is', coffee)
    expect(firstRule(listRules(db), 'FAKE CAFE NEWTOWN')?.categoryId).toBe(
      coffee,
    )
    expect(firstRule(listRules(db), 'Other Cafe')?.categoryId).toBe(dining)
    expect(firstRule(listRules(db), 'Fake Bakery')).toBeNull()
  })

  it('compares a rule with the description and with its payee', () => {
    for (const [match, pattern, description, expected] of [
      ['contains', 'MARKET NEWTOWN', 'FAKE MARKET 1111 NEWTOWN', true],
      ['starts-with', 'fake market newtown', 'FAKE MARKET 1111 NEWTOWN', true],
      ['is', 'fake cafe', 'FAKE CAFE Card xx0000 Value Date: 02/05/2026', true],
      ['contains', '1111', 'FAKE MARKET 1111 NEWTOWN', true],
      ['contains', 'market 1111', 'FAKE MARKET 1111 NEWTOWN', true],
      ['contains', 'market 1555', 'FAKE MARKET 1111 NEWTOWN', false],
      ['is', 'fake market', 'FAKE MARKET 1111 NEWTOWN', false],
      // A payee is compared whole, though a suggestion cuts it at 100 characters.
      ['is', 'x'.repeat(100), 'x'.repeat(150), false],
    ] as const)
      expect(
        firstRule([{ id: 1, pattern, match, categoryId: 1 }], description) !==
          null,
        `${match} ${pattern} against ${description}`,
      ).toBe(expected)
  })

  it('offers a rule for transfers to one name whose references differ', () => {
    const rent = category('Fake Rent')
    transaction('Transfer To Fake Landlord NetBank 654321')
    const paid = transaction('Transfer To Fake Landlord NetBank 123456', rent)
    expect(suggestRule(db, paid)).toMatchObject({
      pattern: 'Transfer To Fake Landlord NetBank',
      matches: 2,
    })
  })

  it('tells a transfer from another by its number', () => {
    const rent = category('Fake Rent')
    const first = transaction('Transfer to xx1234 CommBank app', rent)
    transaction('Transfer to xx5678 CommBank app')
    expect(suggestRule(db, first)).toBeNull()
    transaction('Transfer to xx1234 CommBank app')
    expect(suggestRule(db, first)).toMatchObject({
      pattern: 'Transfer to xx1234 CommBank app',
      matches: 2,
    })
    rule('Transfer to CommBank app', 'contains', rent)
    expect(
      firstRule(listRules(db), 'Transfer to xx5678 CommBank app'),
    ).toBeNull()
  })

  it('keeps the order of rules when a later one matches the whole description', () => {
    const food = category('Fake Food')
    const bills = category('Fake Bills')
    rule('market newtown', 'contains', food)
    rule('1111', 'contains', bills)
    expect(
      firstRule(listRules(db), 'FAKE MARKET 1111 NEWTOWN')?.categoryId,
    ).toBe(food)
  })
})

describe('order', () => {
  it('puts a new rule before the first less specific one', () => {
    const food = category('Fake Food')
    rule('cafe', 'contains', food)
    rule('fake cafe', 'contains', food)
    rule('fake', 'starts-with', food)
    rule('fake cafe newtown', 'is', food)
    rule('fake bakery', 'starts-with', food)
    expect(
      listRules(db).map((entry) => `${entry.match} ${entry.pattern}`),
    ).toEqual([
      'is fake cafe newtown',
      'starts-with fake bakery',
      'starts-with fake',
      'contains fake cafe',
      'contains cafe',
    ])
  })

  it('moves a rule one place either way, and not past the ends', () => {
    const food = category('Fake Food')
    const a = rule('aaa', 'contains', food).id
    const b = rule('bb', 'contains', food).id
    const c = rule('c', 'contains', food).id
    expect(moveRule(db, c, -1)).toEqual({ ok: true })
    expect(listRules(db).map((entry) => entry.id)).toEqual([a, c, b])
    expect(moveRule(db, a, -1)).toEqual({ ok: true })
    expect(moveRule(db, b, 1)).toEqual({ ok: true })
    expect(listRules(db).map((entry) => entry.id)).toEqual([a, c, b])
    expect(moveRule(db, a, 1)).toEqual({ ok: true })
    expect(listRules(db).map((entry) => entry.id)).toEqual([c, a, b])
    expect(moveRule(db, 999, 1)).toEqual({ ok: false, reason: 'not-found' })
  })

  it('updates and deletes, refusing a missing category or rule', () => {
    const food = category('Fake Food')
    const id = rule('cafe', 'contains', food).id
    expect(
      updateRule(db, { id, pattern: 'Cafe', match: 'is', categoryId: food }),
    ).toEqual({ ok: true })
    expect(listRules(db)).toEqual([
      { id, pattern: 'Cafe', match: 'is', categoryId: food },
    ])
    expect(
      updateRule(db, { id, pattern: 'Cafe', match: 'is', categoryId: 999 }),
    ).toEqual({
      ok: false,
      reason: 'not-found',
    })
    expect(
      createRule(db, {
        pattern: 'x',
        match: 'is',
        categoryId: 999,
        apply: false,
      }),
    ).toEqual({
      ok: false,
      reason: 'not-found',
    })
    expect(deleteRule(db, id)).toEqual({ ok: true })
    expect(deleteRule(db, id)).toEqual({ ok: false, reason: 'not-found' })
  })
})

describe('applying', () => {
  it('categorizes only uncategorized transactions it matches first', () => {
    const coffee = category('Fake Coffee')
    const dining = category('Fake Dining')
    const set = transaction('Fake Cafe Newtown', dining)
    const open = transaction('Fake Cafe Newtown')
    const taken = transaction('Fake Cafe Bondi')
    const other = transaction('Fake Bakery')
    rule('fake cafe bondi', 'is', dining)
    const { id, applied } = rule('fake cafe', 'contains', coffee, true)
    expect(applied).toBe(1)
    expect(categoryOf(set)).toEqual({ c: dining, edited: 0 })
    expect(categoryOf(open)).toEqual({ c: coffee, edited: 1 })
    expect(categoryOf(taken)).toEqual({ c: null, edited: 0 })
    expect(categoryOf(other)).toEqual({ c: null, edited: 0 })
    expect(applyRule(db, id)).toBe(0)
  })

  it('leaves paired transfers alone', () => {
    const coffee = category('Fake Coffee')
    const savings = createAccount(db, {
      name: 'Fake Savings',
      type: 'savings',
      currency: 'AUD',
      openingBalanceCents: 0,
    })
    if (!savings.ok) throw new Error('no account')
    transaction('Fake Transfer')
    createTransaction(db, {
      accountId: savings.id,
      date: '2026-05-03',
      amountCents: 450,
      description: 'Fake Transfer',
      categoryId: null,
      notes: '',
      lines: [],
    })
    pairTransfers(db)
    expect(ruleReach(db, { pattern: 'fake transfer', match: 'is' })).toEqual({
      matches: 2,
      taken: 0,
      uncategorized: 0,
    })
    expect(rule('fake transfer', 'is', coffee, true).applied).toBe(0)
  })

  it('measures what a rule would reach at its place', () => {
    const coffee = category('Fake Coffee')
    transaction('Fake Cafe Newtown', coffee)
    transaction('Fake Cafe Newtown')
    transaction('Fake Cafe Bondi')
    transaction('Fake Bakery')
    rule('fake cafe bondi', 'is', coffee)
    expect(ruleReach(db, { pattern: 'fake cafe', match: 'contains' })).toEqual({
      matches: 3,
      taken: 1,
      uncategorized: 1,
    })
    // An existing rule is measured where it stands.
    const first = listRules(db)[0]!
    expect(ruleReach(db, { ...first })).toEqual({
      matches: 1,
      taken: 0,
      uncategorized: 1,
    })
  })

  it('counts as taken what an earlier rule matches by the payee alone', () => {
    const groceries = category('Fake Groceries')
    transaction('WOOLWORTHS 1111 NEWTOWN')
    rule('WOOLWORTHS NEWTOWN', 'contains', groceries)
    expect(ruleReach(db, { pattern: 'newtown', match: 'contains' })).toEqual({
      matches: 1,
      taken: 1,
      uncategorized: 0,
    })
  })

  it('gives imported rows the category of their first matching rule', () => {
    const coffee = category('Fake Coffee')
    rule('fake cafe', 'contains', coffee)
    const session = new ImportSession()
    const opened = session.open(
      db,
      'file.csv',
      new TextEncoder().encode(
        '03/05/2026,-4.50,FAKE CAFE NEWTOWN,1\n04/05/2026,-2.00,Fake Bakery,1\n',
      ),
    )
    if (!opened.ok) throw new Error(opened.reason)
    const request = {
      id: opened.file.id,
      encoding: opened.file.encoding,
      mapping: opened.file.mapping!,
      targets: [{ key: '', accountId }],
    }
    const preview = session.preview(db, request)
    expect(
      preview.ok && preview.preview.rows.map((row) => row.categoryId),
    ).toEqual([coffee, null])
    previewAndCommit(db, session, { ...request, selected: [0, 1] })
    expect(
      db
        .prepare(
          'SELECT category_id AS c, edited FROM transactions ORDER BY id',
        )
        .all(),
    ).toEqual([
      { c: coffee, edited: 0 },
      { c: null, edited: 0 },
    ])
  })
})

describe('suggestions', () => {
  it.each([
    [
      'FAKE MARKET STALL SYDNEY NS AUS Card xx0000 Value Date: 27/05/2026',
      'FAKE MARKET STALL SYDNEY NS AUS',
    ],
    ['EFTPOS 7-ELEVEN 2190 SYDNEY', 'EFTPOS 7-ELEVEN SYDNEY'],
    ['Direct Debit 123456 FAKE GYM', 'Direct Debit FAKE GYM'],
    ['123456', '123456'],
    // The number alone tells one transfer from another.
    ['Transfer to xx1234 CommBank app', 'Transfer to xx1234 CommBank app'],
    ['TRANSFER FROM  123456 Fake', 'TRANSFER FROM 123456 Fake'],
    ['Fake transfer to 123456', 'Fake transfer to'],
    // A reference after the payee's name varies, as elsewhere.
    [
      'Transfer To Fake Landlord NetBank 123456',
      'Transfer To Fake Landlord NetBank',
    ],
  ])('takes the payee of %j', (description, payee) => {
    expect(payeeOf(description)).toBe(payee)
  })

  it('keeps a long payee within a rule text, cut at a word', () => {
    const payee = payeeOf(`${'Fake Words '.repeat(20)}End`)
    expect(payee.length).toBeLessThanOrEqual(100)
    expect(payee.endsWith('Words')).toBe(true)
    expect(payeeOf('x'.repeat(150))).toHaveLength(100)
  })

  it('offers a rule when another transaction has the same payee', () => {
    const coffee = category('Fake Coffee')
    transaction('FAKE CAFE NEWTOWN Card xx0000 Value Date: 01/05/2026')
    const changed = transaction(
      'FAKE CAFE NEWTOWN Card xx0000 Value Date: 02/05/2026',
      coffee,
    )
    expect(suggestRule(db, changed)).toEqual({
      pattern: 'FAKE CAFE NEWTOWN',
      match: 'contains',
      categoryId: coffee,
      matches: 2,
      rule: null,
    })
  })

  it('offers a rule for a payee with a number in the middle, which then categorizes the others', () => {
    const groceries = category('Fake Groceries')
    const other = transaction('WOOLWORTHS 1555 NEWTOWN')
    const changed = transaction('WOOLWORTHS 1111 NEWTOWN', groceries)
    expect(suggestRule(db, changed)).toEqual({
      pattern: 'WOOLWORTHS NEWTOWN',
      match: 'contains',
      categoryId: groceries,
      matches: 2,
      rule: null,
    })
    expect(
      ruleReach(db, { pattern: 'WOOLWORTHS NEWTOWN', match: 'contains' }),
    ).toEqual({ matches: 2, taken: 0, uncategorized: 1 })
    const { applied } = rule('WOOLWORTHS NEWTOWN', 'contains', groceries, true)
    expect(applied).toBe(1)
    expect(categoryOf(other)).toEqual({ c: groceries, edited: 1 })
    // The rule now gives that category, so nothing is left to offer.
    expect(suggestRule(db, changed)).toBeNull()
  })

  it('stays quiet for a single transaction, no category, a rule that agrees, or a declined payee', () => {
    const coffee = category('Fake Coffee')
    const alone = transaction('Fake Lone Shop', coffee)
    expect(suggestRule(db, alone)).toBeNull()

    transaction('Fake Cafe Newtown')
    const none = transaction('Fake Cafe Newtown')
    expect(suggestRule(db, none)).toBeNull()

    const changed = transaction('Fake Cafe Newtown', coffee)
    rule('fake cafe', 'contains', coffee)
    expect(suggestRule(db, changed)).toBeNull()

    const tea = category('Fake Tea')
    transaction('Fake Tea House')
    const tea2 = transaction('Fake Tea House', tea)
    declineSuggestion(db, 'FAKE  tea house')
    expect(suggestRule(db, tea2)).toBeNull()
    expect(suggestRule(db, 999)).toBeNull()
  })

  it('offers to update the rule that puts the payee elsewhere', () => {
    const coffee = category('Fake Coffee')
    const dining = category('Fake Dining')
    const existing = rule('fake cafe', 'contains', dining).id
    transaction('Fake Cafe Newtown', dining)
    const changed = transaction('Fake Cafe Newtown', coffee)
    expect(suggestRule(db, changed)?.rule).toEqual({
      id: existing,
      pattern: 'fake cafe',
      match: 'contains',
      categoryId: dining,
    })
  })
})

describe('deleting a category', () => {
  it('counts its rules, and deletes them with it and its subcategories', () => {
    const food = category('Fake Food')
    const coffee = category('Fake Coffee', food)
    rule('fake cafe', 'contains', coffee)
    rule('fake market', 'contains', food)
    rule('fake bakery', 'contains', food)
    const counts = Object.fromEntries(
      listCategories(db).map((entry) => [entry.name, entry.ruleCount]),
    )
    expect(counts).toEqual({ 'Fake Coffee': 1, 'Fake Food': 2 })
    deleteCategory(db, food)
    expect(listRules(db)).toEqual([])
  })
})
