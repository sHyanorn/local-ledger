// Prints the release notes of a version: its section of docs/TASKS.md, with
// the done boxes dropped. Fails when the file has no section for it.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * @param {string} tasks the text of docs/TASKS.md
 * @param {string} version such as 0.5.0
 * @returns {string | null} the section's lines, or null when there are none
 */
export function releaseNotes(tasks, version) {
  const lines = tasks.split(/\r?\n/)
  const start = lines.findIndex(
    (line) => line === `## ${version}` || line.startsWith(`## ${version} `),
  )
  if (start < 0) return null
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith('## '),
  )
  const notes = lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join('\n')
    .replaceAll(/^- \[x\] /gm, '- ')
    .trim()
  return notes || null
}

function main() {
  const version = process.argv[2] ?? ''
  const notes = releaseNotes(readFileSync('docs/TASKS.md', 'utf8'), version)
  if (!notes) {
    console.error(`docs/TASKS.md has no section for version ${version}`)
    process.exit(1)
  }
  console.log(notes)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
