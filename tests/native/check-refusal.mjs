// Starts the AppImage as a user would, on Ubuntu 24.04 as the CI runner
// gives it, which blocks unprivileged user namespaces. There the sandbox
// cannot start and the AppImage starts the app without it, so the app must
// refuse cleanly: show its error box, then exit 1 with the refusal line.
import pkg from '../../package.json' with { type: 'json' }
import switches from '../../src/main/switches.json' with { type: 'json' }
import { refuse } from './refusal-box.mjs'

const appImage = `release/local-ledger-${pkg.version}-linux-x64.AppImage`
console.log(`starting ${appImage}`)
const result = await refuse(appImage, [])
const ok =
  result.box &&
  result.code === 1 &&
  result.signal === null &&
  result.output.includes(`Refusing to start with --${switches.sandboxOff[0]}.`)
console.log(
  `${ok ? 'ok' : 'FAIL'}: the app shows its error box and exits 1 with the refusal line (box: ${result.box}, code: ${result.code}, signal: ${result.signal})`,
)
if (!ok) process.exit(1)
