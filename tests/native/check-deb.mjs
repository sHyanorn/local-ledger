// Checks the deb once apt has installed it, on Ubuntu 24.04 as the CI runner
// gives it, which restricts unprivileged user namespaces. The package's
// AppArmor profile must let the installed app start sandboxed: Chromium
// aborts rather than run without a sandbox, and the app refuses the switches
// that would turn it off (D010), so a self-test that passes ran sandboxed.
import { spawnSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import pkg from '../../package.json' with { type: 'json' }
import config from '../../electron-builder.ts'
import switches from '../../src/main/switches.json' with { type: 'json' }

const executable = `/opt/${config.productName}/${pkg.name}`
let failures = 0

/** @param {boolean} ok @param {string} message */
function check(ok, message) {
  console.log(`${ok ? 'ok' : 'FAIL'}: ${message}`)
  if (!ok) failures++
}

check(
  realpathSync(`/usr/bin/${pkg.name}`) === executable,
  `/usr/bin/${pkg.name} starts ${executable}`,
)

const entry = readFileSync(
  `/usr/share/applications/${pkg.name}.desktop`,
  'utf8',
)
const exec = /^Exec=(.*)$/m.exec(entry)?.[1] ?? ''
check(
  !switches.sandboxOff.some((name) => exec.includes(`--${name}`)),
  `the menu entry starts the app with no switch it refuses (Exec=${exec})`,
)

const result = spawnSync(`/usr/bin/${pkg.name}`, ['--self-test'], {
  encoding: 'utf8',
  timeout: 60_000,
})
const output = `${result.stdout}${result.stderr}`
console.log(output.trimEnd().replace(/^/gm, '  | '))
check(
  result.status === 0 && output.includes('self-test passed'),
  'the installed app passes its self-test with the sandbox on',
)
check(
  !output.includes('Refusing to start'),
  'the installed app refuses nothing',
)

if (failures > 0) {
  console.error(`${failures} check(s) failed`)
  process.exit(1)
}
