import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { DEMO_PASSWORD } from '../../scripts/seed/demo'
import { isoDate } from '../../src/shared/dates'
import { centsToDecimal } from '../../src/shared/money'
import {
  cancelForm,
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
      await expect(
        home.getByRole('region', { name: 'First step' }),
      ).toBeVisible()
      await scan(home, 'Overview with no account')
      await sidebar(home).getByRole('button', { name: 'Settings' }).click()
      const newKey = home.getByRole('button', { name: 'New Recovery Key…' })
      await expect(newKey).toBeVisible()
      await scan(home, 'Settings with a recovery key')
      await newKey.click()
      await expect(keyShown(home)).toBeVisible()
      await scan(home, 'new recovery key')
      // Each password form closes with a new page.
      let shown = home
      const cancel = async (scope: Page | Locator = shown) => {
        shown = await cancelForm(app, scope)
        await shown.emulateMedia({ colorScheme: scheme })
      }
      await cancel()
      await shown.getByRole('button', { name: 'Remove Recovery Key…' }).click()
      await scan(shown, 'remove recovery key')
      await cancel()

      const backup = testInfo.outputPath('a11y.llbackup')
      await saveTo(app, backup)
      expect(
        await shown.evaluate(
          (password) => window.ledger.backup.save(password),
          PASSWORD,
        ),
      ).toEqual({ ok: true })
      await chooseFile(app, backup)
      await shown.getByRole('button', { name: 'Restore from Backup…' }).click()
      const restoring = shown.getByRole('dialog', {
        name: 'Restore from Backup',
      })
      await restoring.getByRole('button', { name: 'Choose Backup…' }).click()
      await restoring.getByLabel('Backup password').fill(PASSWORD)
      await restoring.getByRole('button', { name: 'Open Backup' }).click()
      await expect(keyShown(restoring)).toBeVisible()
      await scan(shown, 'restore with a recovery key, confirming')
      await cancel(restoring)

      await shown
        .getByRole('button', { name: 'Change Master Password…' })
        .click()
      await expect(keyShown(shown)).toBeVisible()
      await scan(shown, 'change password with a recovery key')

      shown = await lockScreen(app)
      await shown.emulateMedia({ colorScheme: scheme })
      await expect(
        shown.getByRole('button', { name: 'Use Recovery Key…' }),
      ).toBeVisible()
      await scan(shown, 'locked with a recovery key')
      await shown.getByRole('button', { name: 'Use Recovery Key…' }).click()
      const dialog = shown.getByRole('dialog', { name: 'Use Recovery Key' })
      await dialog.getByLabel('Recovery key', { exact: true }).fill(key)
      await scan(shown, 'use recovery key')
      await dialog.getByRole('button', { name: 'Continue' }).click()
      await expect(dialog.getByLabel('New master password')).toBeVisible()
      await scan(shown, 'use recovery key, new password')
      await cancel(dialog)
      const locked = shown
      const useKey = locked.getByRole('button', { name: 'Use Recovery Key…' })
      // The new page reads the vault's state once it has loaded.
      await expect(useKey).toBeVisible()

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
      const selectAll = home.getByRole('checkbox', {
        name: 'Select all matching transactions',
      })
      await selectAll.check()
      await scan(home, 'account, all selected')
      await home.getByRole('button', { name: 'Clear Selection' }).click()
      await expect(selectAll).toBeFocused()
      await home.getByRole('button', { name: 'Add Transaction' }).click()
      const adding = home.getByRole('dialog', { name: 'New Transaction' })
      await adding.getByLabel('Amount').fill('100')
      await adding.getByRole('button', { name: 'Split' }).click()
      await adding.getByLabel('Amount, line 1').fill('70')
      await expect(adding.getByRole('status')).toHaveText(
        '$30.00 left to assign.',
      )
      await scan(home, 'split transaction')
      await adding.getByRole('button', { name: 'Cancel' }).click()
      await home.getByRole('button', { name: 'Check Balance…' }).click()
      await scan(home, 'check balance')
      // A day the bank's balance is kept for, and a change to it (D066).
      const cents = await home.evaluate(async () => {
        const accounts = await window.ledger.accounts.list()
        const { id } = accounts.find(({ name }) => name === 'Everyday')!
        const result = await window.ledger.accounts.check(id, '2026-04-30', 0)
        if (!result.ok) throw new Error(result.reason)
        return result.cents
      })
      const checking = home.getByRole('dialog', { name: 'Check Balance' })
      await checking.getByLabel('Bank balance').fill(centsToDecimal(cents))
      await checking.getByLabel('Date').fill('2026-04-30')
      await checking.getByRole('button', { name: 'Check' }).click()
      await expect(home.getByText('Checked to 30 Apr 2026.')).toBeVisible()
      await scan(home, 'account checked')
      await home.getByRole('button', { name: 'Check Balance…' }).click()
      await expect(checking.getByText(/^Last check:/)).toBeVisible()
      await scan(home, 'check balance with the last check')
      await checking.getByRole('button', { name: 'Cancel' }).click()
      await home.getByRole('button', { name: 'Edit Account…' }).click()
      await scan(home, 'edit account')
      const account = home.getByRole('dialog', { name: 'Edit Account' })
      await account.getByLabel('Opening balance').fill('98765.43')
      await account.getByRole('button', { name: 'Save' }).click()
      const asking = home.getByRole('alertdialog', {
        name: 'Change a Checked Balance?',
      })
      await expect(asking).toBeVisible()
      await scan(home, 'change a checked balance')
      await asking.getByRole('button', { name: 'Cancel' }).click()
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

      // A possible transfer, which the overview and the reports then name.
      await home.evaluate(async (date) => {
        const { accounts, transactions } = window.ledger
        const all = await accounts.list()
        for (const [name, amountCents] of [
          ['Everyday', -4321],
          ['Savings', 4321],
        ] as const)
          await transactions.create({
            accountId: all.find((account) => account.name === name)!.id,
            date,
            amountCents,
            description: 'Fake Move',
            categoryId: null,
            notes: '',
            lines: [],
          })
      }, isoDate(new Date()))
      for (const view of ['Overview', 'Budgets', 'Reports', 'Transfers']) {
        await nav.getByRole('button', { name: view }).first().click()
        await scan(home, view)
      }
      // A schedule that starts next month, so it adds no transaction.
      await nav.getByRole('button', { name: 'Scheduled' }).click()
      await home.getByRole('button', { name: 'Add Schedule…' }).click()
      const scheduling = home.getByRole('dialog', { name: 'New Schedule' })
      await scheduling.getByLabel('Description').fill('Fake Gym')
      await scheduling.getByLabel('Amount').fill('47.13')
      await scheduling.getByRole('radio', { name: 'After' }).check()
      await scheduling.getByLabel('Times').fill('3')
      await scan(home, 'new schedule')
      const next = new Date()
      next.setMonth(next.getMonth() + 1, 1)
      await scheduling.getByLabel('First date').fill(isoDate(next))
      await scheduling.getByRole('button', { name: 'Add Schedule' }).click()
      await expect(
        home.getByRole('table', { name: 'Schedules' }).getByRole('row'),
      ).toHaveCount(2)
      await scan(home, 'Scheduled')

      await nav.getByRole('button', { name: 'Settings' }).click()
      await expect(
        home.getByRole('button', { name: 'Create Recovery Key…' }),
      ).toBeVisible()
      await scan(home, 'Settings')
      // Each password form closes with a new page, which opens Settings.
      let page = home
      const cancel = async () => {
        page = await cancelForm(app, page)
        await page.emulateMedia({ colorScheme: scheme })
      }
      await page.getByRole('button', { name: 'Back Up…' }).click()
      await scan(page, 'backup dialog')
      await cancel()
      await page.getByRole('button', { name: 'Restore from Backup…' }).click()
      await scan(page, 'restore dialog')
      await cancel()
      await page
        .getByRole('button', { name: 'Change Master Password…' })
        .click()
      await scan(page, 'change password')
      await cancel()
      await page.getByRole('button', { name: 'Create Recovery Key…' }).click()
      await expect(keyShown(page)).toBeVisible()
      await scan(page, 'create recovery key')
      await cancel()
      await scan(page, 'Settings after a form closed')

      await chooseFile(app, resolve(__dirname, '../fixtures/csv/westpac.csv'))
      await sidebar(page)
        .getByRole('button', { name: /^Everyday/ })
        .click()
      await page.getByRole('button', { name: 'Import…' }).click()
      await page
        .getByRole('group', { name: 'Accounts' })
        .getByRole('combobox')
        .first()
        .selectOption({ label: 'Everyday' })
      await expect(page.getByText('2 new transactions')).toBeVisible()
      await scan(page, 'import')
      await page.getByRole('button', { name: 'Import 2 Transactions' }).click()
      // Once the rows are in, the page shows the account and Settings lists
      // the import; leaving sooner, the page would come back over Settings.
      await expect(page.getByText('Imported 2 transactions.')).toBeVisible()
      await sidebar(page).getByRole('button', { name: 'Settings' }).click()
      await scan(page, 'Settings with an import')
      await page.getByRole('button', { name: 'Undo…' }).click()
      await expect(
        page.getByRole('alertdialog', { name: 'Undo Import?' }),
      ).toBeVisible()
      await scan(page, 'undo import')
      await page.getByRole('button', { name: 'Cancel' }).click()

      const backup = testInfo.outputPath('a11y.llbackup')
      await saveTo(app, backup)
      expect(
        await page.evaluate(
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
