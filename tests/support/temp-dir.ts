// Directories for unit tests, each removed after the test that made it.
import {
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach } from 'vitest'

/**
 * The files and directories under `dir` this process still has open, where
 * /proc lists them. Windows refuses to remove a file while it is open, so a
 * test that leaves one open fails there at the removal; this makes it fail
 * everywhere, naming the file.
 */
function held(dir: string): string[] {
  let fds: string[]
  let real: string
  try {
    fds = readdirSync('/proc/self/fd')
    real = realpathSync(dir)
  } catch {
    // No /proc here, or the test moved the directory away.
    return []
  }
  return fds.flatMap((fd) => {
    try {
      const path = readlinkSync(`/proc/self/fd/${fd}`)
      return path === real || path.startsWith(real + sep) ? [path] : []
    } catch {
      // Closed since the listing.
      return []
    }
  })
}

/** Returns a function that makes a new directory under the system's temp. */
export function tempDirs(prefix: string): () => string {
  const made: string[] = []
  afterEach(() => {
    const open = made.flatMap(held)
    for (const dir of made.splice(0))
      rmSync(dir, { recursive: true, force: true })
    if (open.length > 0)
      throw new Error(`The test left open: ${open.join(', ')}`)
  })
  return () => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    made.push(dir)
    return dir
  }
}
