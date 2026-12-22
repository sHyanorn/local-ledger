// Selecting transactions in the list, and what the page says of a change (D071).
import { describe, expect, it } from 'vitest'
import {
  ALL,
  between,
  changedText,
  isSelected,
  NONE,
  select,
  selectedCount,
  toRequest,
  undoneText,
} from '../../src/renderer/src/ledger/selecting'

describe('a selection', () => {
  it('of some rows counts them and names them', () => {
    const some = select(select(NONE, [1, 2, 3], true), [2], false)
    expect([1, 2, 3, 4].filter((id) => isSelected(some, id))).toEqual([1, 3])
    expect(selectedCount(some, 500)).toBe(2)
    expect(toRequest(some, { text: 'x' })).toEqual({ ids: [1, 3] })
  })

  it('of all takes in rows not loaded, but those taken out', () => {
    const all = select(select(ALL, [2, 3], false), [3], true)
    expect([1, 2, 3, 900].filter((id) => isSelected(all, id))).toEqual([
      1, 3, 900,
    ])
    expect(selectedCount(all, 500)).toBe(499)
    expect(toRequest(all, { text: 'x' })).toEqual({
      filter: { text: 'x' },
      except: [2],
    })
  })

  it('takes a range in either direction, and the row alone without a start', () => {
    const ids = [9, 7, 5, 3]
    expect(between(ids, 7, 3)).toEqual([7, 5, 3])
    expect(between(ids, 5, 9)).toEqual([9, 7, 5])
    expect(between(ids, null, 5)).toEqual([5])
    expect(between(ids, 100, 5)).toEqual([5])
  })
})

it('says what changed, was left and was put back, one and many', () => {
  expect(changedText({ changed: 1, already: 1, left: 1 }, 'Fees')).toBe(
    '1 transaction set to Fees. 1 was already set to Fees. 1 split or transfer left as it was.',
  )
  expect(
    changedText({ changed: 1204, already: 3, left: 3 }, 'Uncategorized'),
  ).toBe(
    '1,204 transactions set to Uncategorized. 3 were already set to Uncategorized. 3 splits or transfers left as they were.',
  )
  expect(changedText({ changed: 0, already: 0, left: 0 }, 'Fees')).toBe(
    'No transactions changed.',
  )
  expect(undoneText({ restored: 1, kept: 1 })).toBe(
    '1 transaction put back. 1 changed since and was kept.',
  )
  expect(undoneText({ restored: 37, kept: 2 })).toBe(
    '37 transactions put back. 2 changed since and were kept.',
  )
  expect(undoneText({ restored: 0, kept: 2 })).toBe(
    'No transactions put back. 2 changed since and were kept.',
  )
})
