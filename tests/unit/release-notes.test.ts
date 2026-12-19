import { describe, expect, it } from 'vitest'
import { releaseNotes } from '../../scripts/release-notes.mjs'

const TASKS = [
  '# Tasks',
  '',
  '## 0.4.0 Archiving',
  '- [x] Archive an account (D048)',
  '- [x] Recovery key (D049)',
  '',
  '## 0.4.1',
  '- [x] Likely duplicates by payee (D052)',
  '',
].join('\n')

describe('releaseNotes', () => {
  it('gives the lines of the version section, without the boxes', () => {
    expect(releaseNotes(TASKS, '0.4.0')).toBe(
      '- Archive an account (D048)\n- Recovery key (D049)',
    )
  })

  it('reads the last section to the end of the file', () => {
    expect(releaseNotes(TASKS, '0.4.1')).toBe(
      '- Likely duplicates by payee (D052)',
    )
  })

  it.each(['0.5.0', '0.4'])('has none for %j', (version) => {
    expect(releaseNotes(TASKS, version)).toBeNull()
  })

  it('has none for a section without lines', () => {
    expect(
      releaseNotes('## 0.6.0\n\n## 0.7.0\n- [x] A change', '0.6.0'),
    ).toBeNull()
  })
})
