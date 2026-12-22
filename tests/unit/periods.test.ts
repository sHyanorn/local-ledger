import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  balanceText,
  changeText,
  checkedText,
  periodRange,
} from '../../src/renderer/src/ledger/format'

describe('periodRange', () => {
  it.each([
    ['this-month', new Date(2026, 1, 15), '2026-02-01', '2026-02-28'],
    ['this-month', new Date(2024, 1, 29), '2024-02-01', '2024-02-29'],
    ['last-month', new Date(2026, 0, 31), '2025-12-01', '2025-12-31'],
    ['last-month', new Date(2026, 2, 31), '2026-02-01', '2026-02-28'],
    ['this-year', new Date(2026, 11, 31), '2026-01-01', '2026-12-31'],
  ] as const)('%s on %s runs from %s to %s', (period, today, from, to) => {
    expect(periodRange(period, today)).toEqual({ from, to })
  })

  it('has no bounds for all time', () => {
    expect(periodRange('all')).toEqual({})
  })
})

describe('formatDate', () => {
  // The formatter is made when its module loads, so each zone loads it anew.
  // West of UTC a date read as UTC shows a day early if shown in local time;
  // east of it, a date read as local time shows a day early in UTC.
  const zone = process.env.TZ
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
    vi.resetModules()
  })

  it.each(['America/Los_Angeles', 'UTC', 'Australia/Melbourne'])(
    'writes the calendar date in %s',
    async (timeZone) => {
      process.env.TZ = timeZone
      vi.resetModules()
      const { formatDate } =
        await import('../../src/renderer/src/ledger/format')
      expect(formatDate('2026-11-08')).toBe('8 Nov 2026')
      expect(formatDate('2026-01-01')).toBe('1 Jan 2026')
    },
  )
})

describe('balanceText', () => {
  const check = { accountId: 1, date: '2026-05-29', bankCents: 123456 }

  it('says the balance matches the bank’s', () => {
    expect(balanceText({ ...check, ledgerCents: 123456 }, 'AUD')).toBe(
      'The balance on 29 May 2026 matches the bank’s: $1,234.56.',
    )
  })

  it('gives the difference, and the account when asked', () => {
    expect(balanceText({ ...check, ledgerCents: 123906 }, 'AUD')).toBe(
      'The balance on 29 May 2026 is $1,239.06, $4.50 more than the bank’s.',
    )
    expect(
      balanceText({ ...check, ledgerCents: -1544 }, 'AUD', 'Fake Everyday'),
    ).toBe(
      'The balance of Fake Everyday on 29 May 2026 is -$15.44, $1,250.00 less than the bank’s.',
    )
  })
})

describe('checkedText', () => {
  const check = {
    accountId: 1,
    date: '2026-05-31',
    bankCents: 100000,
    ledgerCents: 100000,
  }
  const off = { ...check, ledgerCents: 99000 }

  it('names the latest day checked, and how far the latest check is off', () => {
    const text = (checkedTo: string | null, latestCheck: typeof check | null) =>
      checkedText({ checkedTo, latestCheck, currency: 'AUD' })
    expect(text(null, null)).toBeNull()
    expect(text('2026-05-31', check)).toBe('Checked to 31 May 2026.')
    expect(text('2026-04-30', off)).toBe(
      'Checked to 30 Apr 2026. The balance on 31 May 2026 is $990.00, $10.00 less than the bank’s.',
    )
    expect(text(null, off)).toBe(
      'The balance on 31 May 2026 is $990.00, $10.00 less than the bank’s.',
    )
  })
})

describe('changeText', () => {
  it('says what the change does to each account’s balance', () => {
    const check = {
      accountId: 1,
      account: 'Fake Everyday',
      currency: 'AUD',
      date: '2026-05-31',
      bankCents: 100000,
      ledgerCents: 99000,
    } as const
    expect(changeText([check])).toBe(
      'The balance of Fake Everyday on 31 May 2026 matches the bank’s: $1,000.00. This change makes it $10.00 less.',
    )
    expect(
      changeText([
        check,
        {
          ...check,
          accountId: 2,
          account: 'Fake Yuan',
          currency: 'CNY',
          ledgerCents: 100050,
        },
      ]),
    ).toBe(
      'The balance of Fake Everyday on 31 May 2026 matches the bank’s: $1,000.00. This change makes it $10.00 less. The balance of Fake Yuan on 31 May 2026 matches the bank’s: CNY\u00a01,000.00. This change makes it CNY\u00a00.50 more.',
    )
  })
})
