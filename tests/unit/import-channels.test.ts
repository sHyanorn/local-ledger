import { afterEach, describe, expect, it } from 'vitest'
import { createDispatcher } from '../../src/main/dispatch'
import { handleImport } from '../../src/main/import/handlers'
import { createAccount } from '../../src/main/ledger/accounts'
import { deriveHere } from '../../src/main/vault/kdf'
import { Vault } from '../../src/main/vault/vault'
import type { ImportFile } from '../../src/shared/imports'
import { channels, type Channel } from '../../src/shared/ipc'
import { mainServices } from '../support/services'
import { tempDirs } from '../support/temp-dir'
import { FAST, PASSWORD } from '../support/vault'

const id = '00000000-0000-4000-8000-000000000000'
const mapping = {
  header: false,
  date: 0,
  dateOrder: 'dmy',
  description: [2],
  amount: { kind: 'signed', column: 1, negate: false },
}
const request = {
  id,
  encoding: 'utf-8',
  mapping,
  targets: [{ key: '', accountId: 1 }],
}

// Each channel added in M3, with a valid payload and payloads it refuses.
const cases: [Channel, unknown, unknown[]][] = [
  ['import:open', undefined, [{}, '/etc/passwd', { path: '/etc/passwd' }]],
  [
    'import:preview',
    request,
    [
      { ...request, id: 'not-a-uuid' },
      { ...request, encoding: 'utf-32' },
      { ...request, path: '/tmp/x.csv' },
      { ...request, targets: [] },
      { ...request, targets: Array(51).fill({ key: '', accountId: 1 }) },
      { ...request, targets: [{ key: 'x'.repeat(65), accountId: 1 }] },
      { ...request, mapping: { ...mapping, date: 64 } },
      { ...request, mapping: { ...mapping, date: -1 } },
      { ...request, mapping: { ...mapping, description: [] } },
      { ...request, mapping: { ...mapping, description: [1, 2, 3, 4] } },
      { ...request, mapping: { ...mapping, dateOrder: 'ydm' } },
      {
        ...request,
        mapping: { ...mapping, amount: { kind: 'split', debit: 1 } },
      },
      { ...request, mapping: { ...mapping, extra: true } },
    ],
  ],
  [
    'import:commit',
    { ...request, selected: [0, 1], openings: [1] },
    [
      request,
      { ...request, selected: [-1], openings: [] },
      { ...request, selected: [1.5], openings: [] },
      { ...request, selected: Array(50_001).fill(0), openings: [] },
      { ...request, selected: [0] },
      { ...request, selected: [0], openings: [0] },
      { ...request, selected: [0], openings: Array(51).fill(1) },
    ],
  ],
  ['import:discard', { id }, [{ id: 'x' }, {}]],
  ['import:batches', undefined, [{}]],
  ['import:undo', { id: 1 }, [{ id: 0 }, { id: '1' }]],
  ['rules:list', undefined, [{}]],
  [
    'rules:create',
    { pattern: 'Fake', match: 'contains', categoryId: 1, apply: true },
    [
      { pattern: 'Fake', match: 'regex', categoryId: 1, apply: true },
      { pattern: '', match: 'is', categoryId: 1, apply: true },
      { pattern: 'x'.repeat(101), match: 'is', categoryId: 1, apply: true },
      { pattern: 'Fake', match: 'is', categoryId: 1 },
    ],
  ],
  [
    'rules:update',
    { id: 1, pattern: 'Fake', match: 'is', categoryId: 1 },
    [{ id: 1, pattern: 'Fake', match: 'is' }],
  ],
  ['rules:delete', { id: 1 }, [{ id: -1 }]],
  [
    'rules:move',
    { id: 1, offset: -1 },
    [
      { id: 1, offset: 2 },
      { id: 1, offset: 0 },
    ],
  ],
  [
    'rules:reach',
    { pattern: 'Fake', match: 'starts-with' },
    [{ pattern: 'Fake', match: 'starts-with', categoryId: 1 }],
  ],
  ['rules:suggest', { id: 1 }, [{ id: 'x' }]],
  [
    'rules:decline',
    { pattern: 'Fake' },
    [{ pattern: '' }, { pattern: 'x'.repeat(501) }],
  ],
  ['transfers:possible', undefined, [{}]],
  ['transfers:count', undefined, [{}]],
  ['transfers:choices', { id: 1 }, [{}]],
  ['transfers:link', { id: 1, otherId: 2 }, [{ id: 1 }, { id: 1, otherId: 0 }]],
  ['transfers:unlink', { id: 1 }, [{ id: 1, otherId: 2 }]],
  [
    'transfers:reject',
    { outId: 1, inId: 2 },
    [{ outId: 1 }, { outId: 1, inId: 2, status: 'confirmed' }],
  ],
]

// Channels added in M5.
const password = 'fake ledger passphrase'
const m5: [Channel, unknown, unknown[]][] = [
  [
    'import:drop',
    { name: 'fake.csv', bytes: new Uint8Array(3) },
    [
      { name: 'fake.csv' },
      { name: 'fake.csv', bytes: 'a,b,c' },
      { name: 'fake.csv', bytes: [1, 2, 3] },
      { name: 'fake.csv', bytes: new Uint8Array(10 * 1024 * 1024 + 1) },
      { name: 'x'.repeat(1025), bytes: new Uint8Array(3) },
      { name: 'fake.csv', bytes: new Uint8Array(3), path: '/etc/passwd' },
    ],
  ],
  ['settings:get', undefined, [{}]],
  [
    'backup:save',
    { password },
    [{}, { password: '' }, { password, path: '/tmp' }],
  ],
  ['restore:open', undefined, [{}, '/tmp/x.llbackup']],
  ['restore:check', { password }, [{}, { password: '' }]],
  [
    'restore:commit',
    { currentPassword: null, recoveryKey: null },
    [
      {},
      { currentPassword: null },
      { currentPassword: '', recoveryKey: null },
      { currentPassword: 1, recoveryKey: null },
    ],
  ],
  ['restore:discard', undefined, [{}]],
  [
    'export:save',
    { month: '2026-11', currency: 'AUD', format: 'xlsx' },
    [{ month: '2026-11', currency: 'AUD', format: 'csv' }],
  ],
]

describe('M3 channels', () => {
  it.each(cases)(
    '%s accepts a valid payload and refuses bad ones',
    (channel, valid, invalid) => {
      expect(channels[channel].safeParse(valid).success).toBe(true)
      for (const payload of invalid) {
        expect(
          channels[channel].safeParse(payload).success,
          JSON.stringify(payload)?.slice(0, 80),
        ).toBe(false)
      }
    },
  )
})

describe('M5 channels', () => {
  it.each(m5)(
    '%s accepts a valid payload and refuses bad ones',
    (channel, valid, invalid) => {
      expect(channels[channel].safeParse(valid).success).toBe(true)
      for (const payload of invalid) {
        expect(channels[channel].safeParse(payload).success).toBe(false)
      }
    },
  )
})

describe('an import the drive has no room for', () => {
  const tempDir = tempDirs('ledger-full-')
  let vault: Vault
  afterEach(() => void vault.lock())

  it('says so, changes nothing, and goes through once there is room', async () => {
    vault = new Vault(tempDir(), { derive: deriveHere, kdf: FAST })
    expect(await vault.create(PASSWORD, null)).toEqual({ ok: true })
    const db = vault.database()
    const account = createAccount(db, {
      name: 'Fake Everyday',
      type: 'bank',
      currency: 'AUD',
      openingBalanceCents: 0,
    })
    if (!account.ok) throw new Error('no account')
    const { handle, dispatch } = createDispatcher()
    handleImport(vault, mainServices(), handle)
    const rows = Array.from(
      { length: 500 },
      (_, i) => `08/11/2026,"-${i + 1}.00","FAKE SHOP ${i}","+100.00"`,
    )
    const { file } = (await dispatch('import:drop', {
      name: 'fake.csv',
      bytes: new TextEncoder().encode(rows.join('\n')),
    })) as { file: ImportFile }
    const request = {
      id: file.id,
      encoding: file.encoding,
      mapping: file.mapping,
      targets: [{ key: '', accountId: account.id }],
    }
    await dispatch('import:preview', request)
    const commit = () =>
      dispatch('import:commit', {
        ...request,
        selected: rows.map((_, index) => index),
        openings: [],
      })
    const count = () =>
      db.prepare('SELECT count(*) FROM transactions').pluck().get()

    // SQLite reports a file at its page limit as it does a full drive.
    const pages = db.pragma('page_count', { simple: true }) as number
    db.pragma(`max_page_count = ${pages + 2}`)
    expect(await commit()).toEqual({ ok: false, reason: 'full' })
    expect(count()).toBe(0)

    db.pragma(`max_page_count = ${pages + 1000}`)
    expect(await commit()).toMatchObject({ ok: true, count: 500 })
    expect(count()).toBe(500)
  })
})
