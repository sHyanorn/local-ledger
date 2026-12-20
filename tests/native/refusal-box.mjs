// A user who starts the app from a file manager sees no terminal, so a
// refused start must show an error box. Under an X display, starts the app,
// waits for the box, closes it with Return and reports how the app exited.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// GTK titles an error box's window Error and shows its title as the heading.
const TITLE = 'Error'

/** @returns {string | undefined} the id of the error box's window */
function findBox() {
  try {
    return execFileSync('xdotool', ['search', '--name', `^${TITLE}$`], {
      encoding: 'utf8',
    }).split('\n')[0]
  } catch {
    // xdotool exits 1 when no window matches.
    return undefined
  }
}

/**
 * @param {string} executable
 * @param {string[]} args
 * @returns {Promise<{ box: boolean, debugPort: boolean, code: number | null, signal: string | null, output: string }>}
 */
export async function refuse(executable, args) {
  const userData = mkdtempSync(join(tmpdir(), 'ledger-refusal-'))
  const child = spawn(executable, [...args, `--user-data-dir=${userData}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (data) => (output += data))
  child.stderr.on('data', (data) => (output += data))
  /** @type {Promise<{ code: number | null, signal: string | null }>} */
  const exited = new Promise((resolve) =>
    child.once('exit', (code, signal) => resolve({ code, signal })),
  )
  let running = true
  void exited.then(() => (running = false))
  let box
  for (let waited = 0; running && !box && waited < 30_000; waited += 500) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    box = findBox()
  }
  // Chromium writes this file once a debugging port listens.
  const debugPort = existsSync(join(userData, 'DevToolsActivePort'))
  if (box) {
    execFileSync('xdotool', ['windowfocus', '--sync', box, 'key', 'Return'])
  }
  const timer = setTimeout(() => child.kill('SIGKILL'), box ? 10_000 : 0)
  const { code, signal } = await exited
  clearTimeout(timer)
  rmSync(userData, { recursive: true, force: true })
  console.log(output.trimEnd().replace(/^/gm, '  | '))
  return { box: Boolean(box), debugPort, code, signal, output }
}
