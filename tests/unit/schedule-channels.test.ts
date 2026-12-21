// The schedule channels post what is due by the user's local date (D064),
// which can differ from the date in UTC.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDispatcher } from '../../src/main/dispatch'
import { handleLedger } from '../../src/main/ledger/handlers'
import { deriveHere } from '../../src/main/vault/kdf'
import { Vault } from '../../src/main/vault/vault'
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
  })
  // 00:10 on 1 June in Sydney.
  vi.setSystemTime(new Date('2026-05-31T14:10:00Z'))
  expect(await dispatch('schedules:post', undefined)).toEqual({
    added: 1,
    taken: 0,
  })
  expect(await dispatch('schedules:list', undefined)).toMatchObject([
    { lastDate: '2026-06-01' },
  ])
})
