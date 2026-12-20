import { readFileSync } from 'node:fs'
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

  it('reads a file checked out with Windows line ends', () => {
    expect(releaseNotes(TASKS.replaceAll('\n', '\r\n'), '0.4.0')).toBe(
      '- Archive an account (D048)\n- Recovery key (D049)',
    )
  })

  it('has none for a section without lines', () => {
    expect(
      releaseNotes('## 0.6.0\n\n## 0.7.0\n- [x] A change', '0.6.0'),
    ).toBeNull()
  })
})

// Release pages take their notes from TASKS since 0.5.0 (D038).
describe('the release notes of a version that moves the schema', () => {
  const tasks = readFileSync('docs/TASKS.md', 'utf8')
  // Each version the README says moves the schema, and the version it moves to.
  const moves = Array.from(
    readFileSync('README.md', 'utf8').matchAll(
      /A vault opened by version (\S+) .* schema version (\d+)\./g,
    ),
    ([, version, schema]) => [version!, schema!] as const,
  ).filter(
    ([version]) => version.localeCompare('0.5.0', 'en', { numeric: true }) >= 0,
  )

  it('has at least one to check', () => {
    expect(moves.length).toBeGreaterThan(0)
  })

  it.each(moves)(
    '%s says it moves the database to schema version %s',
    (version, schema) => {
      // A version not yet released has its lines under Unreleased, which its
      // release commit names after it (D038).
      expect(
        releaseNotes(tasks, version) ?? releaseNotes(tasks, 'Unreleased'),
      ).toContain(`schema version ${schema}`)
    },
  )
})

describe('the release notes of 0.5.0', () => {
  const notes = releaseNotes(readFileSync('docs/TASKS.md', 'utf8'), '0.5.0')

  it.each([
    ['the overview’s backup notice', 'the overview says'],
    ['amounts with a decimal comma', 'decimal comma'],
  ])('name %s', (_, words) => {
    expect(notes).toContain(words)
  })
})

// A tag stops while Unreleased in TASKS.md lists a change (D038).
describe('the release workflow', () => {
  const workflow = readFileSync('.github/workflows/release.yml', 'utf8')

  it('stops a tag while the Unreleased section lists a change', () => {
    const step =
      /- name: Nothing waits under Unreleased\s+if: github\.event_name == 'push'\s+run: \|\s+if node scripts\/release-notes\.mjs (\S+) 2> \/dev\/null; then\s+echo [^\n]*\s+exit 1\s+fi/.exec(
        workflow,
      )
    expect(step?.[1]).toBe('Unreleased')
    expect(releaseNotes('## Unreleased\n- [x] A change', 'Unreleased')).toBe(
      '- A change',
    )
    // The checks, and so the builds, wait for it.
    expect(workflow).toMatch(/\n {2}checks:\s+needs: unreleased\s/)
  })
})
