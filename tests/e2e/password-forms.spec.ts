// A form that takes passwords empties its fields before it sends them or
// closes, and closes with a new page in a new process (SECURITY_DESIGN,
// Memory), which opens where the form was opened.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { DEMO_PASSWORD } from '../../scripts/seed/demo'
import { newRecoveryKey } from '../../src/main/vault/recovery'
import {
  cancelForm,
  expect,
  expectExited,
  ledgerTest,
  rendererPid,
  replacedBy,
  shownKey,
  sidebar,
  test,
} from './fixtures'

const RECOVERY_KEY = newRecoveryKey()

const openSettings = (page: Page) =>
  sidebar(page).getByRole('button', { name: 'Settings' }).click()

const menu = (app: ElectronApplication, id: string) =>
  app.evaluate(({ Menu }, id) => {
    Menu.getApplicationMenu()!.getMenuItemById(id)!.click()
  }, id)

/** Closes the form with Cancel, or Escape, and checks the page that replaces it. */
async function closesToSettings(
  app: ElectronApplication,
  page: Page,
  opener: string,
  key: 'Cancel' | 'Escape',
) {
  const shown = await rendererPid(app)
  const settings =
    key === 'Cancel'
      ? await cancelForm(app, page)
      : await replacedBy(app, () => page.keyboard.press('Escape'))
  await expectExited(shown)
  await expect(
    sidebar(settings).getByRole('button', { name: 'Settings' }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(settings.getByRole('button', { name: opener })).toBeFocused()
}

ledgerTest.describe('with a recovery key', () => {
  ledgerTest.use({ seedRecoveryKey: RECOVERY_KEY })

  for (const [opener, field, key] of [
    ['Back Up…', 'Master password', 'Cancel'],
    ['Restore from Backup…', null, 'Escape'],
    ['Change Master Password…', 'New password', 'Cancel'],
    ['New Recovery Key…', 'Master password', 'Escape'],
    ['Remove Recovery Key…', 'Master password', 'Cancel'],
  ] as const) {
    ledgerTest(
      `${opener} closes with ${key} to a new page, on the button that opened it`,
      async ({ app, home }) => {
        await openSettings(home)
        await home.getByRole('button', { name: opener }).click()
        if (field) {
          await home.getByLabel(field, { exact: true }).fill('a fake typed')
        }
        await closesToSettings(app, home, opener, key)
      },
    )
  }

  ledgerTest(
    'a form refused keeps its page, with its field empty',
    async ({ app, home }) => {
      await openSettings(home)
      await home.getByRole('button', { name: 'Remove Recovery Key…' }).click()
      const dialog = home.getByRole('dialog', { name: 'Remove Recovery Key' })
      const shown = await rendererPid(app)
      await dialog.getByLabel('Master password').fill('not the fake one')
      await dialog.getByRole('button', { name: 'Remove Key' }).click()
      await expect(dialog.getByRole('alert')).toHaveText('Wrong password.')
      await expect(dialog.getByLabel('Master password')).toHaveValue('')
      expect(await rendererPid(app)).toBe(shown)
    },
  )

  ledgerTest(
    'the locked page empties its field before a form opens over it',
    async ({ page }) => {
      await page.getByLabel('Master password').fill('a fake typed')
      await page.getByRole('button', { name: 'Restore from Backup…' }).click()
      await expect(
        page.getByRole('dialog', { name: 'Restore from Backup' }),
      ).toBeVisible()
      await expect(page.getByLabel('Master password')).toHaveValue('')
    },
  )

  ledgerTest(
    'the damaged page closes a form with a new damaged page',
    async ({ app, page, userData }) => {
      // A damaged password seal: the files read, and an unlock finds it.
      const path = join(userData, 'vault', 'vault.json')
      const json = JSON.parse(readFileSync(path, 'utf8')) as {
        key: { sealed: string }
      }
      const { sealed } = json.key
      json.key.sealed = `${sealed[0] === 'A' ? 'B' : 'A'}${sealed.slice(1)}`
      writeFileSync(path, JSON.stringify(json))
      await page.getByLabel('Master password').fill(DEMO_PASSWORD)
      await page.getByRole('button', { name: 'Unlock' }).click()
      const heading = { name: 'This vault cannot be opened' }
      await expect(page.getByRole('heading', heading)).toBeVisible()
      await page.getByRole('button', { name: 'Use Recovery Key…' }).click()
      const damaged = await cancelForm(
        app,
        page.getByRole('dialog', { name: 'Use Recovery Key' }),
      )
      await expect(damaged.getByRole('heading', heading)).toBeVisible()
    },
  )

  ledgerTest(
    'the locked page closes a recovery key form with a new locked page',
    async ({ app, page }) => {
      await page.getByRole('button', { name: 'Use Recovery Key…' }).click()
      const dialog = page.getByRole('dialog', { name: 'Use Recovery Key' })
      await dialog.getByLabel('Recovery key', { exact: true }).fill('A-FAKE')
      const shown = await rendererPid(app)
      const locked = await cancelForm(app, dialog)
      await expectExited(shown)
      await expect(locked.getByLabel('Master password')).toBeFocused()
    },
  )
})

ledgerTest(
  'Create Recovery Key… closes to a new page, on its button',
  async ({ app, home }) => {
    await openSettings(home)
    await home.getByRole('button', { name: 'Create Recovery Key…' }).click()
    await home.getByLabel('Master password').fill('a fake typed')
    await closesToSettings(app, home, 'Create Recovery Key…', 'Cancel')
  },
)

ledgerTest(
  'while Change Password is open the ledger keeps its view',
  async ({ app, home }) => {
    await openSettings(home)
    await home.getByRole('button', { name: 'Change Master Password…' }).click()
    const heading = home.getByRole('heading', {
      name: 'Change master password',
    })
    await expect(heading).toBeVisible()
    await expect(sidebar(home)).toHaveJSProperty('inert', true)
    // Counts the commands the page receives, so the checks follow them.
    await home.evaluate(() => {
      const page = window as unknown as { commands: number }
      page.commands = 0
      window.ledger.commands.on(() => page.commands++)
    })
    await menu(app, 'overview')
    await menu(app, 'new-transaction')
    await home.waitForFunction(
      () => (window as unknown as { commands: number }).commands === 2,
    )
    await home.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    )
    await expect(heading).toBeVisible()
    await expect(home.getByRole('dialog')).toHaveCount(0)

    const settings = await cancelForm(app, home)
    await expect(sidebar(settings)).toHaveJSProperty('inert', false)
    await menu(app, 'overview')
    await expect(
      sidebar(settings).getByRole('button', { name: 'Overview' }),
    ).toHaveAttribute('aria-current', 'page')
  },
)

ledgerTest(
  'a wrong password on the locked page leaves its field empty',
  async ({ app, page }) => {
    const shown = await rendererPid(app)
    await page.getByLabel('Master password').fill('not the fake passphrase')
    await page.getByRole('button', { name: 'Unlock' }).click()
    await expect(page.getByRole('alert')).toHaveText('Wrong password.')
    await expect(page.getByLabel('Master password')).toHaveValue('')
    expect(await rendererPid(app)).toBe(shown)
  },
)

// A new setup page would show a new recovery key, so the form closes in
// place.
test('restore at setup closes without replacing the page', async ({
  app,
  page,
}) => {
  const key = await shownKey(page)
  const shown = await rendererPid(app)
  await page.getByRole('button', { name: 'Restore from Backup…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Restore from Backup' })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  expect(await rendererPid(app)).toBe(shown)
  expect(await shownKey(page)).toBe(key)
})
