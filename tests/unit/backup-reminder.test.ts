import { describe, expect, it } from 'vitest'
import { backupReminder } from '../../src/renderer/src/ledger/format'

const DAY = 24 * 60 * 60 * 1000
const now = Date.parse('2026-12-19T10:00:00Z')
const folder = '/home/fake/Backups'
const savedAgo = (days: number) => ({
  folder,
  last: { ok: true as const, date: new Date(now - days * DAY).toISOString() },
})

describe('backupReminder', () => {
  it('says automatic backups are off while they are', () => {
    expect(backupReminder({ folder: null, last: null }, now)).toBe(
      'Automatic backups are off.',
    )
  })

  it('says nothing once one was saved within 30 days', () => {
    expect(backupReminder(savedAgo(0), now)).toBeNull()
    expect(backupReminder(savedAgo(30), now)).toBeNull()
  })

  it('says so when the newest is more than 30 days old', () => {
    expect(backupReminder(savedAgo(31), now)).toBe(
      'The newest automatic backup is more than 30 days old.',
    )
  })

  it('leaves a failed backup to the notice that says why', () => {
    expect(
      backupReminder({ folder, last: { ok: false, reason: 'missing' } }, now),
    ).toBeNull()
  })
})
