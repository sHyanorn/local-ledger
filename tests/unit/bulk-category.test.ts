// Changing the category of many transactions at once, and undoing it (D071).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listBatches } from '../../src/main/import/batches'
import { ImportSession } from '../../src/main/import/session'
import { createAccount } from '../../src/main/ledger/accounts'
import { categorize, undoCategorize } from '../../src/main/ledger/bulk-category'
import {
  createCategory,
  deleteCategory,
} from '../../src/main/ledger/categories'
import { createRule } from '../../src/main/ledger/rules'
import {
  createTransaction,
  deleteTransaction,
  setTransactionCategory,
  updateTransaction,
} from '../../src/main/ledger/transactions'
import { linkTransfer } from '../../src/main/ledger/transfers'
import type { Db } from '../../src/main/vault/database'
import type {
  TransactionFields,
  TransactionSelection,
} from '../../src/shared/ledger'
import { previewAndCommit } from '../support/import'
import { tempDatabase, type TempDatabase } from '../support/temp-database'

let temp: TempDatabase
let db: Db
let everyday: number
let savings: number
let food: number
let fun: number
const created = (result: { ok: boolean; id?: number }) => {
  if (!result.ok || result.id === undefined) throw new Error('not created')
  return result.id
}
beforeEach(() => {
  temp = tempDatabase('ledger-bulk-')
  db = temp.db
  const account = (name: string) =>
    created(
      createAccount(db, {
        name,
        type: 'bank',
        currency: 'AUD',
        openingBalanceCents: 0,
      }),
    )
  everyday = account('Fake Everyday')
  savings = account('Fake Savings')
  food = created(createCategory(db, { name: 'Fake Food', parentId: null }))
  fun = created(createCategory(db, { name: 'Fake Fun', parentId: null }))
})
afterEach(() => temp.dispose())

const fields = (over: Partial<TransactionFields> = {}): TransactionFields => ({
  accountId: everyday,
  date: '2026-05-14',
  amountCents: -500,
  description: 'Fake Shop',
  categoryId: null,
  notes: '',
  lines: [],
  ...over,
})
const add = (over?: Partial<TransactionFields>) =>
  created(createTransaction(db, fields(over)))
/** Each transaction's category and edited mark, by id. */
const state = () =>
  Object.fromEntries(
    (
      db
        .prepare('SELECT id, category_id AS c, edited FROM transactions')
        .all() as {
        id: number
        c: number | null
        edited: number
      }[]
    ).map(({ id, c, edited }) => [id, [c, edited]]),
  )
const change = (
  selection: TransactionSelection,
  categoryId: number | null = food,
) => {
  const result = categorize(db, { selection, categoryId })
  if (!result.ok) throw new Error(result.reason)
  return result
}

describe('changing many', () => {
  it('changes those picked, counting as edited only the ones it changes', () => {
    const [a, b, c] = [add(), add({ categoryId: food }), add()]
    expect(change({ ids: [a, b, 999] })).toMatchObject({
      changed: 1,
      already: 1,
      left: 0,
    })
    expect(state()).toEqual({ [a]: [food, 1], [b]: [food, 0], [c]: [null, 0] })
    expect(change({ ids: [a, b] }, null)).toMatchObject({ changed: 2 })
    expect(state()).toEqual({ [a]: [null, 1], [b]: [null, 1], [c]: [null, 0] })
  })

  it('changes all that match a filter now, but those excepted', () => {
    const [a, b] = [add(), add()]
    add({ description: 'Fake Cinema' })
    const late = add()
    expect(change({ filter: { text: 'shop' }, except: [b] })).toMatchObject({
      changed: 2,
      left: 0,
    })
    expect(state()).toMatchObject({
      [a]: [food, 1],
      [b]: [null, 0],
      [late]: [food, 1],
    })
  })

  it('leaves split transactions and both sides of a transfer, and counts them', () => {
    const line = (amountCents: number) => ({
      amountCents,
      categoryId: fun,
      note: '',
    })
    const split = add({ lines: [line(-300), line(-200)] })
    const out = add()
    const into = add({ accountId: savings, amountCents: 500 })
    expect(linkTransfer(db, out, into)).toEqual({ ok: true })
    const plain = add()
    expect(change({ filter: {}, except: [] })).toMatchObject({
      changed: 1,
      left: 3,
    })
    expect(state()).toMatchObject({
      [split]: [null, 0],
      [out]: [null, 0],
      [into]: [null, 0],
      [plain]: [food, 1],
    })
  })

  it('changes nothing for a category that is gone, or when all have it', () => {
    const a = add({ categoryId: food })
    expect(
      categorize(db, { selection: { ids: [a] }, categoryId: 999 }),
    ).toEqual({ ok: false, reason: 'not-found' })
    expect(change({ ids: [a] })).toEqual({
      ok: true,
      change: null,
      changed: 0,
      already: 1,
      left: 0,
    })
    expect(state()).toEqual({ [a]: [food, 0] })
  })
})

describe('undoing it', () => {
  const undo = (id: number | null) => undoCategorize(db, { change: id! })

  it('puts back each former category and edited mark, once', () => {
    const [a, b, c] = [add(), add({ categoryId: fun }), add()]
    setTransactionCategory(db, c, fun)
    const before = state()
    const { change: id } = change({ ids: [a, b, c] })
    expect(undo(id)).toEqual({ ok: true, restored: 3, kept: 0 })
    expect(state()).toEqual(before)
    expect(undo(id)).toEqual({ ok: false, reason: 'not-found' })
  })

  it('is only for the last change', () => {
    const a = add()
    const first = change({ ids: [a] }).change
    const second = change({ ids: [a] }, fun).change
    expect(undo(first)).toEqual({ ok: false, reason: 'not-found' })
    expect(undo(second)).toMatchObject({ ok: true, restored: 1 })
    expect(state()[a]).toEqual([food, 1])
  })

  it('keeps a category given since, also the same one given again', () => {
    const [a, b, c] = [add(), add(), add()]
    const { change: id } = change({ ids: [a, b, c] })
    setTransactionCategory(db, a, fun)
    setTransactionCategory(db, b, fun)
    setTransactionCategory(db, b, food)
    expect(undo(id)).toEqual({ ok: true, restored: 1, kept: 2 })
    expect(state()).toEqual({ [a]: [fun, 1], [b]: [food, 1], [c]: [null, 0] })
  })

  it('keeps the mark of an edit made since, and leaves one split or paired since', () => {
    const [a, b, c] = [add(), add(), add()]
    const into = add({ accountId: savings, amountCents: 500 })
    const { change: id } = change({ ids: [a, b, c] }, null)
    expect(id).toBeNull()
    const { change: real } = change({ ids: [a, b, c] })
    updateTransaction(db, {
      id: a,
      ...fields({ categoryId: food, notes: 'x' }),
    })
    const line = (amountCents: number) => ({
      amountCents,
      categoryId: fun,
      note: '',
    })
    updateTransaction(db, {
      id: b,
      ...fields({ lines: [line(-1), line(-499)] }),
    })
    linkTransfer(db, c, into)
    const linked = state()[c]
    expect(undo(real)).toEqual({ ok: true, restored: 1, kept: 2 })
    expect(state()).toMatchObject({
      [a]: [null, 1],
      [b]: [null, 1],
      [c]: linked,
    })
  })

  it('keeps the categories a rule gave between the change and the undo', () => {
    const [a, b] = [
      add({ categoryId: fun }),
      add({ categoryId: fun, description: 'Fake Cinema' }),
    ]
    const { change: id } = change({ ids: [a, b] }, null)
    expect(
      createRule(db, {
        pattern: 'fake shop',
        match: 'contains',
        categoryId: food,
        apply: true,
      }),
    ).toMatchObject({ applied: 1 })
    expect(undo(id)).toEqual({ ok: true, restored: 1, kept: 1 })
    expect(state()).toEqual({ [a]: [food, 1], [b]: [fun, 0] })
  })

  it('does not take an imported transaction for a deleted one whose id it got', () => {
    const a = add({ categoryId: fun })
    const last = add({ categoryId: fun })
    const { change: id } = change({ ids: [a, last] })
    expect(deleteTransaction(db, last)).toEqual({ ok: true })
    createRule(db, {
      pattern: 'bakery',
      match: 'contains',
      categoryId: food,
      apply: false,
    })
    const session = new ImportSession()
    const opened = session.open(
      db,
      'file.csv',
      new TextEncoder().encode('20/05/2026,-4.50,FAKE BAKERY,1\n'),
    )
    if (!opened.ok) throw new Error(opened.reason)
    expect(
      previewAndCommit(db, session, {
        id: opened.file.id,
        encoding: opened.file.encoding,
        mapping: opened.file.mapping!,
        targets: [{ key: '', accountId: everyday }],
        selected: [0],
      }),
    ).toMatchObject({ ok: true, count: 1 })
    // The import's row has the id of the one deleted, and the same category.
    expect(state()).toEqual({ [a]: [food, 1], [last]: [food, 0] })
    expect(undo(id)).toEqual({ ok: true, restored: 1, kept: 0 })
    expect(state()).toEqual({ [a]: [fun, 0], [last]: [food, 0] })
    expect(listBatches(db)).toMatchObject([{ count: 1, edited: 0 }])
  })

  it('leaves uncategorized those whose former category was deleted', () => {
    const a = add({ categoryId: fun })
    const { change: id } = change({ ids: [a] })
    deleteCategory(db, fun)
    expect(undo(id)).toEqual({ ok: true, restored: 1, kept: 0 })
    expect(state()).toEqual({ [a]: [null, 0] })
  })
})
