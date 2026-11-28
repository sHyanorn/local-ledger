import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { DEMO_PASSWORD } from '../../scripts/seed/demo'
import {
  chooseFile,
  createVault,
  expect,
  keyShown,
  ledgerTest,
  lockScreen,
  PASSWORD,
  saveTo,
  shownKey,
  sidebar,
  test,
} from './fixtures'

// Every screen, in both colour schemes, against the WCAG 2.2 A and AA rules
// axe-core can check by itself (D044).
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

interface Violation {
  id: string
  nodes: { html: string }[]
}

/** The violations on the page as it is now, one line each. */
async function violations(page: Page, screen: string): Promise<string[]> {
  // Transitions between views and into dialogs end first.
  await page.waitForTimeout(400)
  await page.evaluate(AXE)
  // On macOS the page is transparent over the window's material (D037),
  // which axe cannot see and takes for white. The panel colour, the
  // sidebar's background on the other systems, stands in for it.
  await page.evaluate(() => {
    const root = document.documentElement
    if (root.dataset.platform === 'darwin')
      root.style.background = 'var(--panel)'
  })
  const found = await page.evaluate(async (tags) => {
    const { axe } = globalThis as unknown as {
      axe: {
        run(
          context: Document,
          options: unknown,
        ): Promise<{ violations: Violation[] }>
      }
    }
    const result = await axe.run(document, {
      runOnly: { type: 'tag', values: tags },
    })
    return result.violations.map(({ id, nodes }) => ({
      id,
      nodes: nodes.map(({ html }) => ({ html })),
    }))
  }, TAGS)
  return found.flatMap(({ id, nodes }) =>
    nodes.map(({ html }) => `${screen}: ${id}: ${html.slice(0, 200)}`),
  )
}

async function setScheme(
  app: ElectronApplication,
  page: Page,
  scheme: 'light' | 'dark',
) {
  await app.evaluate(({ nativeTheme }, source) => {
    nativeTheme.themeSource = source
  }, scheme)
  await page.emulateMedia({ colorScheme: scheme })
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(() => {
    // The light run is the suite's first test, which on a fresh CI machine
    // has taken anywhere from 1 s to over 30 s, the app's launch included.
    test.describe.configure({ timeout: 60_000 })
    test(`the setup page has no accessibility violations, ${scheme}`, async ({
      app,
      page,
    }) => {
      await setScheme(app, page, scheme)
      await expect(keyShown(page)).toBeVisible()
      expect(await violations(page, 'setup')).toEqual([])
    })

    test(`the recovery key forms have no accessibility violations, ${scheme}`, async ({
      app,
      page,
      userData,
    }, testInfo) => {
      await setScheme(app, page, scheme)
      const key = await shownKey(page)
      const home = await createVault(app, page)
      await home.emulateMedia({ colorScheme: scheme })
      const found: string[] = []
      const scan = async (on: Page, screen: string) => {
        found.push(...(await violations(on, screen)))
      }
      await sidebar(home).getByRole('button', { name: 'Settings' }).click()
      const newKey = home.getByRole('button', { name: 'New Recovery Key…' })
      await expect(newKey).toBeVisible()
      await scan(home, 'Settings with a recovery key')
      await newKey.click()
      await expect(keyShown(home)).toBeVisible()
      await scan(home, 'new recovery key')
      await home.getByRole('button', { name: 'Cancel' }).click()
      await home.getByRole('button', { name: 'Remove Recovery Key…' }).click()
      await scan(home, 'remove recovery key')
      await home.getByRole('button', { name: 'Cancel' }).click()

      const backup = testInfo.outputPath('a11y.llbackup')
      await saveTo(app, backup)
      expect(
        await home.evaluate(
          (password) => window.ledger.backup.save(password),
          PASSWORD,
        ),
      ).toEqual({ ok: true })
      await chooseFile(app, backup)
      await home.getByRole('button', { name: 'Restore from Backup…' }).click()
      const restoring = home.getByRole('dialog', {
        name: 'Restore from Backup',
      })
      await restoring.getByRole('button', { name: 'Choose Backup…' }).click()
      await restoring.getByLabel('Backup password').fill(PASSWORD)
      await restoring.getByRole('button', { name: 'Open Backup' }).click()
      await expect(keyShown(restoring)).toBeVisible()
      await scan(home, 'restore with a recovery key, confirming')
      await restoring.getByRole('button', { name: 'Cancel' }).click()

      await home
        .getByRole('button', { name: 'Change Master Password…' })
        .click()
      await expect(keyShown(home)).toBeVisible()
      await scan(home, 'change password with a recovery key')

      const locked = await lockScreen(app)
      await locked.emulateMedia({ colorScheme: scheme })
      const useKey = locked.getByRole('button', { name: 'Use Recovery Key…' })
      await expect(useKey).toBeVisible()
      await scan(locked, 'locked with a recovery key')
      await useKey.click()
      const dialog = locked.getByRole('dialog', { name: 'Use Recovery Key' })
      await dialog.getByLabel('Recovery key', { exact: true }).fill(key)
      await scan(locked, 'use recovery key')
      await dialog.getByRole('button', { name: 'Continue' }).click()
      await expect(dialog.getByLabel('New master password')).toBeVisible()
      await scan(locked, 'use recovery key, new password')
      await dialog.getByRole('button', { name: 'Cancel' }).click()

      // A damaged password seal, with the record whole, takes the page to
      // the damaged vault, which offers the key.
      const path = join(userData, 'vault', 'vault.json')
      const json = JSON.parse(readFileSync(path, 'utf8')) as {
        key: { sealed: string }
      }
      const { sealed } = json.key
      json.key.sealed = `${sealed[0] === 'A' ? 'B' : 'A'}${sealed.slice(1)}`
      writeFileSync(path, JSON.stringify(json))
      await locked.getByLabel('Master password').fill(PASSWORD)
      await locked.getByRole('button', { name: 'Unlock' }).click()
      await expect(
        locked.getByRole('heading', { name: 'This vault cannot be opened' }),
      ).toBeVisible()
      await expect(useKey).toBeVisible()
      await scan(locked, 'damaged with a recovery key')
      expect(found).toEqual([])
    })
  })

  ledgerTest(
    `no screen of the ledger has accessibility violations, ${scheme}`,
    async ({ app, home }, testInfo) => {
      ledgerTest.setTimeout(120_000)
      await setScheme(app, home, scheme)
      const nav = sidebar(home)
      const found = await violations(home, 'transactions')
      const scan = async (page: Page, screen: string) => {
        found.push(...(await violations(page, screen)))
      }
      // A selected account, with the pointer resting on it.
      await nav.getByRole('button', { name: /^Everyday/ }).click()
      await scan(home, 'account')
      // Muted text on the hover colour: a balance in the sidebar, a date in
      // the table.
      await nav.getByRole('button', { name: /^Savings/ }).hover()
      await scan(home, 'account, pointer on another account')
      await home
        .getByRole('table', { name: 'Transactions' })
        .getByRole('row')
        .nth(1)
        .hover()
      await scan(home, 'account, pointer on a transaction')
      await home.getByRole('button', { name: 'Edit Account…' }).click()
      await scan(home, 'edit account')
      await home
        .getByRole('button', { name: 'Archive Account', exact: true })
        .click()
      await expect(
        nav.getByRole('list', { name: 'Archived' }).getByRole('button'),
      ).toHaveCount(1)
      await scan(home, 'archived accounts')
      await home.getByRole('button', { name: 'Edit Account…' }).click()
      await home.getByRole('button', { name: 'Unarchive Account' }).click()
      await expect(nav.getByRole('button', { name: 'Archived' })).toHaveCount(0)

      for (const view of ['Overview', 'Budgets', 'Reports', 'Transfers']) {
        await nav.getByRole('button', { name: view }).first().click()
        await scan(home, view)
      }

      await nav.getByRole('button', { name: 'Settings' }).click()
      await expect(
        home.getByRole('button', { name: 'Create Recovery Key…' }),
      ).toBeVisible()
      await scan(home, 'Settings')
      await home.getByRole('button', { name: 'Back Up…' }).click()
      await scan(home, 'backup dialog')
      await home.getByRole('button', { name: 'Cancel' }).click()
      await home.getByRole('button', { name: 'Restore from Backup…' }).click()
      await scan(home, 'restore dialog')
      await home.getByRole('button', { name: 'Cancel' }).click()
      await home
        .getByRole('button', { name: 'Change Master Password…' })
        .click()
      await scan(home, 'change password')
      await home.getByRole('button', { name: 'Cancel' }).click()
      await home.getByRole('button', { name: 'Create Recovery Key…' }).click()
      await expect(keyShown(home)).toBeVisible()
      await scan(home, 'create recovery key')
      await home.getByRole('button', { name: 'Cancel' }).click()

      await chooseFile(app, resolve(__dirname, '../fixtures/csv/westpac.csv'))
      await nav.getByRole('button', { name: /^Everyday/ }).click()
      await home.getByRole('button', { name: 'Import CSV…' }).click()
      await home
        .getByRole('group', { name: 'Accounts' })
        .getByRole('combobox')
        .first()
        .selectOption({ label: 'Everyday' })
      await expect(home.getByText('2 new transactions')).toBeVisible()
      await scan(home, 'import')
      await home.getByRole('button', { name: 'Import 2 Transactions' }).click()
      // Once the rows are in, the page shows the account and Settings lists
      // the import; leaving sooner, the page would come back over Settings.
      await expect(home.getByText('Imported 2 transactions.')).toBeVisible()
      await nav.getByRole('button', { name: 'Settings' }).click()
      await scan(home, 'Settings with an import')
      await home.getByRole('button', { name: 'Undo…' }).click()
      await expect(
        home.getByRole('alertdialog', { name: 'Undo Import?' }),
      ).toBeVisible()
      await scan(home, 'undo import')
      await home.getByRole('button', { name: 'Cancel' }).click()

      const backup = testInfo.outputPath('a11y.llbackup')
      await saveTo(app, backup)
      expect(
        await home.evaluate(
          (password) => window.ledger.backup.save(password),
          DEMO_PASSWORD,
        ),
      ).toEqual({ ok: true })
      const locked = await lockScreen(app)
      await locked.emulateMedia({ colorScheme: scheme })
      await scan(locked, 'locked')
      await chooseFile(app, backup)
      await locked.getByRole('button', { name: 'Restore from Backup…' }).click()
      const dialog = locked.getByRole('dialog', { name: 'Restore from Backup' })
      await dialog.getByRole('button', { name: 'Choose Backup…' }).click()
      await dialog.getByLabel('Backup password').fill(DEMO_PASSWORD)
      await scan(locked, 'restore from locked')
      await dialog.getByRole('button', { name: 'Open Backup' }).click()
      await expect(
        dialog.getByRole('button', { name: 'Restore' }),
      ).toBeVisible()
      await scan(locked, 'restore from locked, confirming')

      expect(found).toEqual([])
    },
  )
}
