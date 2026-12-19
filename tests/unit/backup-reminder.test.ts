import { describe, expect, it } from 'vitest'
import { backupReminder } from '../../src/renderer/src/ledger/format'

const folder = '/home/fake/Backups'

describe('backupReminder', () => {
  it('says automatic backups are off while they are', () => {
    expect(backupReminder({ folder: null, last: null })).toBe(
      'Automatic backups are off.',
    )
  })

  // A newest backup that old still holds the database when nothing changed.
  it('says nothing while they are on, however old the newest backup', () => {
    expect(
      backupReminder({
        folder,
        last: { ok: true, date: '2020-01-01T00:00:00.000Z' },
      }),
    ).toBeNull()
  })

  it('leaves a failed backup to the notice that says why', () => {
    expect(
      backupReminder({ folder, last: { ok: false, reason: 'missing' } }),
    ).toBeNull()
  })
})
