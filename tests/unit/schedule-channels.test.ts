// Schedules post what is due (D064), and a bank balance matched today is kept
// as of yesterday (D066), by the user's local date, which can differ from the
// date in UTC.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDispatcher } from '../../src/main/dispatch'
import { handleLedger } from '../../src/main/ledger/handlers'
import { deriveHere } from '../../src/main/vault/kdf'
import { Vault } from '../../src/main/vault/vault'
import type { Account } from '../../src/shared/ledger'
import { FAST, PASSWORD } from '../support/vault'

let root: string
let vault: Vault
const zone = process.env.TZ
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ledger-schedule-channels-'))
  vault = new Vault(root, { derive: deriveHere, kdf: FAST })
  await vault.create(PASSWORD, null)
  process.env.TZ = 'Australia/Sydney'
  vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
  vault.lock()
  rmSync(root, { recursive: true, force: true })
})

it('posts what is due by the local date', async () => {
  const { handle, dispatch } = createDispatcher()
  handleLedger(vault, handle)
  const account = (await dispatch('accounts:create', {
    name: 'Fake Everyday',
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 0,
  })) as { id: number }
  // 10:30 on 31 May in Sydney, still 30 May in UTC.
  vi.setSystemTime(new Date('2026-05-31T00:30:00Z'))
  expect(
    await dispatch('schedules:create', {
      accountId: account.id,
      description: 'Fake Rent',
      amountCents: -200_000,
      categoryId: null,
      notes: '',
      unit: 'day',
      every: 1,
      firstDate: '2026-05-31',
      endDate: null,
      times: null,
    }),
  ).toEqual({ ok: true, id: expect.any(Number), added: 1, taken: 0 })
  expect(await dispatch('schedules:post', undefined)).toEqual({
    added: 0,
    taken: 0,
    checks: [],
  })
  // 00:10 on 1 June in Sydney.
  vi.setSystemTime(new Date('2026-05-31T14:10:00Z'))
  expect(await dispatch('schedules:post', undefined)).toEqual({
    added: 1,
    taken: 0,
    checks: [],
  })
  expect(await dispatch('schedules:list', undefined)).toMatchObject([
    { lastDate: '2026-06-01' },
  ])
})

it('keeps a balance matched today as of yesterday, by the local date', async () => {
  const { handle, dispatch } = createDispatcher()
  handleLedger(vault, handle)
  const { id } = (await dispatch('accounts:create', {
    name: 'Fake Everyday',
    type: 'bank',
    currency: 'AUD',
    openingBalanceCents: 5000,
  })) as { id: number }
  for (const [date, amountCents] of [
    ['2026-05-30', -300],
    ['2026-05-31', -20],
  ] as const) {
    await dispatch('transactions:create', {
      accountId: id,
      date,
      amountCents,
      description: 'Fake Cafe',
      categoryId: null,
      notes: '',
      lines: [],
    })
  }
  const checkedTo = async (date: string, bankCents: number) => {
    await dispatch('accounts:check', { id, date, bankCents })
    const [account] = (await dispatch('accounts:list', undefined)) as [Account]
    return [account.checkedTo, account.latestCheck?.bankCents]
  }
  // 10:30 on 31 May in Sydney, still 30 May in UTC: the 30th is over.
  vi.setSystemTime(new Date('2026-05-31T00:30:00Z'))
  expect(await checkedTo('2026-05-31', 4680)).toEqual(['2026-05-30', 4700])
  // 00:10 on 1 June in Sydney, still 31 May in UTC: now the 31st is.
  vi.setSystemTime(new Date('2026-05-31T14:10:00Z'))
  expect(await checkedTo('2026-05-31', 4680)).toEqual(['2026-05-31', 4680])
})
