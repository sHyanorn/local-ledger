import { app, dialog } from 'electron'
import { startApp } from './app'
import { devUserData, refusedSwitches } from './security'
import { isolateUserData, SELF_TEST_SWITCH } from './self-test'
import switches from './switches.json'

const hasSwitch = (name: string) => app.commandLine.hasSwitch(name)
const refused = refusedSwitches(hasSwitch, app.isPackaged)
if (refused.length > 0) {
  const named = `--${refused.join(', --')}`
  console.error(`Refusing to start with ${named}.`)
  if (hasSwitch(SELF_TEST_SWITCH)) app.exit(1)
  else {
    // Started from a file manager, the app has no terminal to print to. On
    // Linux the box shows only once the app is ready, and no debugging port
    // may open while it waits.
    for (const name of switches.remoteDebugging) {
      app.commandLine.removeSwitch(name)
    }
    void app.whenReady().then(() => {
      dialog.showErrorBox(
        'Local Ledger cannot start',
        `It was started with ${named}, which would weaken its protection, so it will not open. The README at github.com/shyanorn/local-ledger says what to do, under Install.`,
      )
      app.exit(1)
    })
  }
} else {
  if (hasSwitch(SELF_TEST_SWITCH)) isolateUserData()
  else {
    const userData = devUserData(
      hasSwitch,
      app.isPackaged,
      app.getPath('appData'),
    )
    if (userData) app.setPath('userData', userData)
  }
  // One process per user data directory, so one process per vault.
  if (app.requestSingleInstanceLock()) startApp()
  else app.quit()
}
