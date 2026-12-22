import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import {
  cancelForm,
  createVault,
  expect,
  expectExited,
  launch,
  lockScreen,
  PASSWORD,
  rendererPid,
  replacedBy,
  saveRecoveryKey,
  shownKey,
  test,
  unlock,
} from './fixtures'

const vaultDir = (userData: string) => join(userData, 'vault')

test.describe('setup', () => {
  test('asks for at least 15 characters', async ({ page, userData }) => {
    await page.getByLabel('Master password').fill('fourteen chars')
    await page.getByLabel('Confirm password').fill('fourteen chars')
    await saveRecoveryKey(page)
    await page.getByRole('button', { name: 'Create Vault' }).click()
    await expect(page.getByRole('alert')).toHaveText(
      'Use at least 15 characters.',
    )
    expect(existsSync(vaultDir(userData))).toBe(false)
  })

  test('asks for the password twice', async ({ page, userData }) => {
    await page.getByLabel('Master password').fill(PASSWORD)
    await page.getByLabel('Confirm password').fill(`${PASSWORD}.`)
    await saveRecoveryKey(page)
    await page.getByRole('button', { name: 'Create Vault' }).click()
    await expect(page.getByRole('alert')).toHaveText(
      'The passwords do not match.',
    )
    expect(existsSync(vaultDir(userData))).toBe(false)
  })

  test('says a forgotten password and a lost key cannot be recovered, and what opens a backup', async ({
    page,
  }) => {
    await expect(
      page.getByText(
        'If you forget this password and lose your recovery key, your data cannot be recovered. A backup opens only with the password it was made under; the recovery key opens the vault on this computer or a copy of its folder.',
      ),
    ).toBeVisible()
    await expect(page.getByLabel('Master password')).toHaveAttribute(
      'placeholder',
      'A sentence only you would know',
    )
  })

  test('creates an encrypted vault in a new page process', async ({
    app,
    page,
    userData,
  }) => {
    const setupPid = await rendererPid(app)
    const home = await createVault(app, page)
    await expect(home.getByRole('button', { name: 'Lock' })).toBeVisible()
    expect(page.isClosed()).toBe(true)
    await expectExited(setupPid)

    expect(readdirSync(vaultDir(userData)).sort()).toEqual([
      'ledger-1.db',
      'vault.json',
    ])
    const database = readFileSync(join(vaultDir(userData), 'ledger-1.db'))
    expect(database.subarray(0, 16).toString('latin1')).not.toBe(
      'SQLite format 3\0',
    )
    expect(
      await home.evaluate(async () =>
        window.ledger.vault.create(
          'another passphrase here',
          await window.ledger.vault.newRecoveryKey(),
        ),
      ),
    ).toEqual({ ok: false, reason: 'exists' })
  })
})

test.describe('unlock and lock', () => {
  test.beforeEach(async ({ app, page }) => {
    await createVault(app, page)
  })

  test('a restart asks for the password and refuses a wrong one', async ({
    app,
    userData,
  }) => {
    await app.close()
    const again = await launch(userData)
    try {
      const page = await again.firstWindow()
      await expect(
        page.getByRole('heading', { name: 'Local Ledger' }),
      ).toBeVisible()
      await page.getByLabel('Master password').fill(`${PASSWORD} with a typo`)
      await page.getByRole('button', { name: 'Unlock' }).click()
      await expect(page.getByRole('alert')).toHaveText('Wrong password.')

      const lockedPid = await rendererPid(again)
      const home = await unlock(again, page, PASSWORD)
      await expect(home.getByRole('button', { name: 'Lock' })).toBeVisible()
      await expectExited(lockedPid)
    } finally {
      await again.close()
    }
  })

  test('locking replaces the page process and closes the vault', async ({
    app,
  }) => {
    const home = app.windows().at(-1)
    if (!home) throw new Error('no page')
    const unlockedPid = await rendererPid(app)
    const locked = await replacedBy(app, () =>
      home.getByRole('button', { name: 'Lock' }).click(),
    )
    await expectExited(unlockedPid)
    await expect(locked.getByLabel('Master password')).toBeVisible()
    expect(await locked.evaluate(() => window.ledger.vault.status())).toBe(
      'locked',
    )
  })

  test('closing the window ends its page process and locks the vault', async ({
    app,
  }) => {
    const unlockedPid = await rendererPid(app)
    await app.evaluate(({ app, BaseWindow }) => {
      // As on macOS, where the app keeps running without a window.
      app.removeAllListeners('window-all-closed')
      BaseWindow.getAllWindows()[0]?.close()
    })
    await expectExited(unlockedPid)
    const reopened = await replacedBy(app, () =>
      app.evaluate(({ app }) => {
        app.emit('activate')
      }),
    )
    expect(await reopened.evaluate(() => window.ledger.vault.status())).toBe(
      'locked',
    )
  })

  test('a lock while an unlock derives its key keeps the vault locked', async ({
    app,
  }) => {
    const home = app.windows().at(-1)
    if (!home) throw new Error('no page')
    const locked = await replacedBy(app, () =>
      home.getByRole('button', { name: 'Lock' }).click(),
    )
    await locked.getByLabel('Master password').fill(PASSWORD)
    const unlockingPid = await rendererPid(app)
    const replaced = replacedBy(app, async () => {
      await locked.getByRole('button', { name: 'Unlock' }).click()
      // The key derivation takes a few hundred milliseconds.
      await new Promise((resolve) => setTimeout(resolve, 50))
      await app.evaluate(({ powerMonitor }) => {
        powerMonitor.emit('lock-screen')
      })
    })
    // The page that took the password is replaced by a locked one.
    const relocked = await replaced
    await expectExited(unlockingPid)
    await expect(relocked.getByLabel('Master password')).toBeVisible()
    // Queued behind the cancelled unlock, so this returns once it has ended.
    expect(
      await relocked.evaluate(() =>
        window.ledger.vault.unlock('not the fake passphrase'),
      ),
    ).toEqual({ ok: false, reason: 'wrong-password' })
    expect(await relocked.evaluate(() => window.ledger.vault.status())).toBe(
      'locked',
    )
  })

  test('a lock clears a password typed but not submitted', async ({ app }) => {
    const home = app.windows().at(-1)
    if (!home) throw new Error('no page')
    const locked = await replacedBy(app, () =>
      home.getByRole('button', { name: 'Lock' }).click(),
    )
    await locked.getByLabel('Master password').fill(PASSWORD)
    const typedPid = await rendererPid(app)
    const cleared = await lockScreen(app)
    await expectExited(typedPid)
    await expect(cleared.getByLabel('Master password')).toHaveValue('')
  })

  // Menu accelerators are not delivered under Xvfb, so this clicks the item;
  // a unit test checks its accelerator.
  test('the Lock menu item locks', async ({ app }) => {
    const locked = await replacedBy(app, () =>
      app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()?.getMenuItemById('lock')?.click(),
      ),
    )
    expect(await locked.evaluate(() => window.ledger.vault.status())).toBe(
      'locked',
    )
  })
})

test('a vault whose database is missing is reported, and nothing is deleted', async ({
  app,
  page,
  userData,
}) => {
  await createVault(app, page)
  await app.close()
  rmSync(join(vaultDir(userData), 'ledger-1.db'))

  const again = await launch(userData)
  try {
    const shown = await again.firstWindow()
    await expect(
      shown.getByRole('heading', { name: 'This vault cannot be opened' }),
    ).toBeVisible()
    await expect(
      shown.getByRole('button', { name: 'Restore from Backup…' }),
    ).toBeVisible()
    expect(
      await shown.evaluate(
        (password) => window.ledger.vault.unlock(password),
        PASSWORD,
      ),
    ).toEqual({ ok: false, reason: 'damaged' })
    expect(readdirSync(vaultDir(userData))).toEqual(['vault.json'])
  } finally {
    await again.close()
  }
})

test.describe('automatic lock', () => {
  test.beforeEach(async ({ app, page }) => {
    await createVault(app, page)
  })

  for (const event of ['lock-screen', 'suspend']) {
    test(`locks when the system emits ${event}`, async ({ app }) => {
      const locked = await replacedBy(app, () =>
        app.evaluate(({ powerMonitor }, name) => {
          powerMonitor.emit(name)
        }, event),
      )
      expect(await locked.evaluate(() => window.ledger.vault.status())).toBe(
        'locked',
      )
    })
  }

  test('locks after five minutes of system idle time', async ({ app }) => {
    const locked = await replacedBy(app, () =>
      app.evaluate(({ powerMonitor }) => {
        // The real check reads this on each poll.
        powerMonitor.getSystemIdleTime = () => 5 * 60
      }),
    )
    expect(await locked.evaluate(() => window.ledger.vault.status())).toBe(
      'locked',
    )
  })
})

test('a password change that fails says so, and the old password still works', async ({
  app,
  page,
  userData,
}) => {
  // A read-only vault directory makes the copy fail; Windows has no such mode.
  test.skip(process.platform === 'win32')
  const NEW = 'a new fake passphrase for tests'
  const home = await createVault(app, page)
  await home.getByRole('button', { name: 'Settings', exact: true }).click()
  await home.getByRole('button', { name: 'Change Master Password…' }).click()
  await saveRecoveryKey(home)
  await home.getByLabel('Current password').fill(PASSWORD)
  await home.getByLabel('New password', { exact: true }).fill(NEW)
  await home.getByLabel('Confirm new password').fill(NEW)
  chmodSync(vaultDir(userData), 0o500)
  try {
    await home.getByRole('button', { name: 'Change Password' }).click()
    await expect(home.getByRole('alert')).toHaveText(
      'The password could not be changed.',
    )
    for (const field of ['Current password', 'Confirm new password'])
      await expect(home.getByLabel(field)).toHaveValue('')
    await expect(home.getByLabel('New password', { exact: true })).toHaveValue(
      '',
    )
  } finally {
    chmodSync(vaultDir(userData), 0o700)
  }
  const settings = await cancelForm(app, home)
  const locked = await replacedBy(app, () =>
    settings.getByRole('button', { name: 'Lock' }).click(),
  )
  expect(
    await locked.evaluate((next) => window.ledger.vault.unlock(next), NEW),
  ).toEqual({ ok: false, reason: 'wrong-password' })
  const unlocked = await unlock(app, locked, PASSWORD)
  expect(await unlocked.evaluate(() => window.ledger.vault.status())).toBe(
    'unlocked',
  )
})

test('changing the password re-keys the vault in a new page process', async ({
  app,
  page,
  userData,
}) => {
  const NEW = 'a new fake passphrase for tests'
  const home = await createVault(app, page)
  await home.getByRole('button', { name: 'Settings', exact: true }).click()
  await home.getByRole('button', { name: 'Change Master Password…' }).click()
  const key = await shownKey(home)
  await expect(
    home.getByRole('button', { name: 'Change Password' }),
  ).toBeDisabled()
  await saveRecoveryKey(home)
  await home.getByLabel('Current password').fill('not the fake passphrase')
  await home.getByLabel('New password', { exact: true }).fill(NEW)
  await home.getByLabel('Confirm new password').fill(NEW)
  await home.getByRole('button', { name: 'Change Password' }).click()
  await expect(home.getByRole('alert')).toHaveText('Wrong password.')
  await expect(home.getByLabel('Current password')).toBeFocused()

  const changingPid = await rendererPid(app)
  await home.getByLabel('Current password').fill(PASSWORD)
  await home.getByLabel('New password', { exact: true }).fill(NEW)
  await home.getByLabel('Confirm new password').fill(NEW)
  const changed = await replacedBy(app, () =>
    home.getByRole('button', { name: 'Change Password' }).click(),
  )
  await expectExited(changingPid)
  // The key the form showed opens the new generation.
  expect(
    await changed.evaluate(
      (key) => window.ledger.vault.checkRecoveryKey(key),
      key,
    ),
  ).toEqual({ ok: true })
  expect(readdirSync(vaultDir(userData)).sort()).toEqual([
    'ledger-2.db',
    'vault.json',
  ])

  const locked = await replacedBy(app, () =>
    changed.getByRole('button', { name: 'Lock' }).click(),
  )
  expect(
    await locked.evaluate((old) => window.ledger.vault.unlock(old), PASSWORD),
  ).toEqual({ ok: false, reason: 'wrong-password' })
  const unlocked = await unlock(app, locked, NEW)
  expect(await unlocked.evaluate(() => window.ledger.vault.status())).toBe(
    'unlocked',
  )
})

test('a changed password is pointed out once, on the page that follows', async ({
  app,
  page,
}) => {
  const NEW = 'a new fake passphrase for tests'
  const home = await createVault(app, page)
  const notice = (on: Page) =>
    on.getByRole('region', { name: 'Password notice' })
  await expect(
    home.getByRole('button', { name: 'Settings', exact: true }),
  ).toBeVisible()
  expect(await home.evaluate(() => window.ledger.vault.takeNotice())).toBeNull()
  await expect(notice(home)).toHaveCount(0)

  await home.getByRole('button', { name: 'Settings', exact: true }).click()
  await home.getByRole('button', { name: 'Change Master Password…' }).click()
  await saveRecoveryKey(home)
  await home.getByLabel('Current password').fill(PASSWORD)
  await home.getByLabel('New password', { exact: true }).fill(NEW)
  await home.getByLabel('Confirm new password').fill(NEW)
  const changed = await replacedBy(app, () =>
    home.getByRole('button', { name: 'Change Password' }).click(),
  )
  await expect(notice(changed).getByRole('paragraph')).toHaveText(
    'Master password changed. Backups made before now still open only with the old password.',
  )
  expect(
    await changed.evaluate(() => window.ledger.vault.takeNotice()),
  ).toBeNull()
  await notice(changed).getByRole('button', { name: 'Dismiss' }).click()
  await expect(notice(changed)).toHaveCount(0)

  const locked = await replacedBy(app, () =>
    changed.getByRole('button', { name: 'Lock' }).click(),
  )
  const unlocked = await unlock(app, locked, NEW)
  await expect(
    unlocked.getByRole('button', { name: 'Settings', exact: true }),
  ).toBeVisible()
  await expect(notice(unlocked)).toHaveCount(0)
})
