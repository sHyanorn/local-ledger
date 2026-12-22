// Checked balances through the page (D066): a bank balance the ledger matches
// is kept, the account says to which day it is checked, and a change that
// would end the match asks first.
import { writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { chooseFile, expect, failNext, ledgerTest, sidebar } from './fixtures'

/** Adds the account Fake Statement, which held $100.00, and shows it. */
async function addAccount(home: Page) {
  await sidebar(home).getByRole('button', { name: 'Add Account' }).click()
  const account = home.getByRole('dialog', { name: 'New Account' })
  await account.getByLabel('Name').fill('Fake Statement')
  await account.getByLabel('Opening balance').fill('100')
  await account.getByRole('button', { name: 'Add Account' }).click()
  await expect(
    home.getByRole('heading', { name: 'Fake Statement' }),
  ).toBeVisible()
}

const question = (home: Page) =>
  home.getByRole('alertdialog', { name: 'Change a Checked Balance?' })
/** Which day the account is checked to, or how far its latest check is off. */
const line = (home: Page) => home.locator('.checked')

async function checkBalance(home: Page, date: string, balance: string) {
  await home.getByRole('button', { name: 'Check Balance…' }).click()
  const check = home.getByRole('dialog', { name: 'Check Balance' })
  await check.getByLabel('Bank balance').fill(balance)
  await check.getByLabel('Date').fill(date)
  await check.getByRole('button', { name: 'Check', exact: true }).click()
  await expect(check).toBeHidden()
}

async function edit(home: Page, description: string) {
  await home
    .getByRole('table', { name: 'Transactions' })
    .getByRole('row')
    .filter({ hasText: description })
    .dblclick()
  return home.getByRole('dialog', { name: 'Edit Transaction' })
}

// Newest first, with the balance after each row.
const STATEMENT =
  '14/05/2026,-20.00,Fake Grocer,74.50\n13/05/2026,-5.50,Fake Cafe,94.50\n'

ledgerTest(
  'an import that matches the bank checks the account, and an edit inside it asks first',
  async ({ app, home }, testInfo) => {
    await addAccount(home)
    await expect(line(home)).toHaveCount(0)
    const path = testInfo.outputPath('statement.csv')
    writeFileSync(path, STATEMENT)
    await chooseFile(app, path)
    await home.getByRole('button', { name: 'Import…' }).click()
    await home.getByRole('button', { name: 'Import 2 Transactions' }).click()
    await expect(line(home)).toHaveText('Checked to 14 May 2026.')

    const dialog = await edit(home, 'Fake Cafe')
    await dialog.getByLabel('Amount').fill('15.50')
    await dialog.getByLabel('Notes').fill('Fake note')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(question(home)).toContainText(
      'The balance of Fake Statement on 14 May 2026 matches the bank’s: $74.50. This change makes it $10.00 less.',
    )
    // Escape goes back to the form as it was filled in, with nothing saved.
    await home.keyboard.press('Escape')
    await expect(question(home)).toBeHidden()
    await expect(dialog.getByLabel('Amount')).toHaveValue('15.50')
    await expect(dialog.getByLabel('Notes')).toHaveValue('Fake note')
    await expect(line(home)).toHaveText('Checked to 14 May 2026.')

    await dialog.getByRole('button', { name: 'Save' }).click()
    await question(home).getByRole('button', { name: 'Save' }).click()
    await expect(line(home)).toHaveText(
      'The balance on 14 May 2026 is $64.50, $10.00 less than the bank’s.',
    )
    await expect(question(home)).toBeHidden()
    await expect(dialog).toBeHidden()

    // Putting it right does not ask, and the account is checked again.
    await edit(home, 'Fake Cafe')
    await dialog.getByLabel('Amount').fill('5.50')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(line(home)).toHaveText('Checked to 14 May 2026.')
    await expect(dialog).toBeHidden()
  },
)

ledgerTest(
  'a change confirmed after another account was opened is shown there',
  async ({ app, home }, testInfo) => {
    await addAccount(home)
    const path = testInfo.outputPath('statement.csv')
    writeFileSync(path, STATEMENT)
    await chooseFile(app, path)
    await home.getByRole('button', { name: 'Import…' }).click()
    await home.getByRole('button', { name: 'Import 2 Transactions' }).click()
    await expect(line(home)).toHaveText('Checked to 14 May 2026.')
    await home.getByRole('searchbox', { name: 'Search' }).fill('Fake Cafe')
    const totals = home.locator('.totals')
    await expect(totals).toHaveText('1 transaction · -$5.50')

    const dialog = await edit(home, 'Fake Cafe')
    await dialog.getByLabel('Amount').fill('15.50')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(question(home)).toBeVisible()
    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById('transactions')?.click()
    })
    await expect(home.locator('h1')).toHaveText('All Transactions')
    await question(home).getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()
    await expect(totals).toHaveText('1 transaction · -$15.50')
  },
)

ledgerTest(
  'a balance from a paper statement is kept, and can be removed',
  async ({ app, home }) => {
    await addAccount(home)
    await checkBalance(home, '2026-05-31', '100')
    await expect(
      home.getByText('The balance on 31 May 2026 matches the bank’s: $100.00.'),
    ).toBeVisible()
    await expect(line(home)).toHaveText('Checked to 31 May 2026.')

    await home.getByRole('button', { name: 'Check Balance…' }).click()
    const check = home.getByRole('dialog', { name: 'Check Balance' })
    const last = check.getByText('Last check: 31 May 2026, $100.00.')
    await expect(last).toBeVisible()
    const remove = check.getByRole('button', {
      name: 'Remove check of 31 May 2026',
    })
    await failNext(app, 'accounts:remove-check')
    await remove.click()
    await expect(check.getByRole('alert')).toHaveText(
      'The check could not be removed.',
    )
    await remove.click()
    await expect(last).toHaveCount(0)
    await expect(check.getByRole('alert')).toHaveCount(0)
    await expect(check.getByLabel('Bank balance')).toBeFocused()
    await check.getByRole('button', { name: 'Cancel' }).click()
    await expect(line(home)).toHaveCount(0)
  },
)

ledgerTest(
  'undoing an import asks before its opening balance goes from under other transactions',
  async ({ app, home }, testInfo) => {
    await sidebar(home).getByRole('button', { name: 'Add Account' }).click()
    const account = home.getByRole('dialog', { name: 'New Account' })
    await account.getByLabel('Name').fill('Fake Statement')
    await account.getByRole('button', { name: 'Add Account' }).click()
    const heading = home.getByRole('heading', { name: 'Fake Statement' })
    await expect(heading).toBeVisible()
    const open = async (name: string, text: string) => {
      const path = testInfo.outputPath(name)
      writeFileSync(path, text)
      await chooseFile(app, path)
      await home.getByRole('button', { name: 'Import…' }).click()
    }
    const importOne = async () => {
      await home.getByRole('button', { name: 'Import 1 Transaction' }).click()
      await expect(heading).toBeVisible()
    }
    await open('march.csv', '02/03/2026,-50.00,Fake Shop,950.00\n')
    await home.getByRole('checkbox', { name: /^Set the opening/ }).check()
    await importOne()
    // After a gap, so its balance does not match and none is checked.
    await open('april.csv', '20/04/2026,-10.00,Fake Fuel,800.00\n')
    await importOne()

    await sidebar(home).getByRole('button', { name: 'Settings' }).click()
    const undo = async () => {
      await home
        .getByRole('listitem')
        .filter({ hasText: 'march.csv' })
        .getByRole('button', { name: 'Undo…' })
        .click()
      await home
        .getByRole('alertdialog', { name: 'Undo Import?' })
        .getByRole('button', { name: 'Undo Import' })
        .click()
    }
    await undo()
    const asked = home.getByRole('alertdialog', {
      name: 'Change the Opening Balance?',
    })
    await expect(asked).toContainText(
      'The opening balance of Fake Statement goes back from $1,000.00 to $0.00. The balance of Fake Statement on 20 Apr 2026 changes from $940.00 to -$10.00.',
    )
    await asked.getByRole('button', { name: 'Cancel' }).click()
    await expect(home.getByText('march.csv')).toBeVisible()
    await undo()
    await asked.getByRole('button', { name: 'Undo Import' }).click()
    await expect(home.getByText('march.csv')).toHaveCount(0)
  },
)

ledgerTest(
  'adding, deleting, importing, undoing, scheduling and a new opening balance ask with their own button',
  async ({ app, home }, testInfo) => {
    await addAccount(home)
    const path = testInfo.outputPath('statement.csv')
    writeFileSync(path, STATEMENT)
    await chooseFile(app, path)
    await home.getByRole('button', { name: 'Import…' }).click()
    await home.getByRole('button', { name: 'Import 2 Transactions' }).click()
    await checkBalance(home, '2026-05-31', '74.50')
    await expect(line(home)).toHaveText('Checked to 31 May 2026.')

    let balance = '74.50'
    /** The question says what the change does, and Cancel makes no change. */
    const cancels = async (action: string, change: string) => {
      await expect(question(home)).toContainText(
        `The balance of Fake Statement on 31 May 2026 matches the bank’s: $${balance}. This change makes it ${change}.`,
      )
      await expect(
        question(home).getByRole('button', { name: action, exact: true }),
      ).toBeVisible()
      await question(home).getByRole('button', { name: 'Cancel' }).click()
      await expect(question(home)).toBeHidden()
    }

    const confirm = (action: string) =>
      question(home).getByRole('button', { name: action, exact: true }).click()
    /** The change confirmed is made; the account is then checked at its new balance. */
    const changed = async (now: string, change: string) => {
      await expect(line(home)).toHaveText(
        `The balance on 31 May 2026 is $${now}, ${change} than the bank’s.`,
      )
      await expect(question(home)).toBeHidden()
      await checkBalance(home, '2026-05-31', now)
      await expect(line(home)).toHaveText('Checked to 31 May 2026.')
      balance = now
    }
    const openAccount = () =>
      sidebar(home)
        .getByRole('button', { name: /^Fake Statement/ })
        .click()

    await home.getByRole('button', { name: 'Add Transaction' }).click()
    const adding = home.getByRole('dialog', { name: 'New Transaction' })
    await adding.getByLabel('Description').fill('Fake Kiosk')
    await adding.getByLabel('Date').fill('2026-05-20')
    await adding.getByLabel('Amount').fill('3')
    await adding.getByRole('button', { name: 'Add Transaction' }).click()
    await cancels('Add Transaction', '$3.00 less')
    await expect(adding.getByLabel('Description')).toHaveValue('Fake Kiosk')
    await adding.getByRole('button', { name: 'Cancel' }).click()

    const editing = await edit(home, 'Fake Grocer')
    const deleteIt = async () => {
      await editing.getByRole('button', { name: 'Delete…' }).click()
      await home
        .getByRole('alertdialog', { name: 'Delete transaction?' })
        .getByRole('button', { name: 'Delete' })
        .click()
    }
    await deleteIt()
    await cancels('Delete', '$20.00 more')
    await deleteIt()
    await confirm('Delete')
    await changed('94.50', '$20.00 more')

    await home.getByRole('button', { name: 'Edit Account…' }).click()
    const account = home.getByRole('dialog', { name: 'Edit Account' })
    await account.getByLabel('Opening balance').fill('101')
    await account.getByRole('button', { name: 'Save' }).click()
    await cancels('Save', '$1.00 more')
    await expect(account.getByLabel('Opening balance')).toHaveValue('101')
    await account.getByRole('button', { name: 'Save' }).click()
    await confirm('Save')
    await changed('95.50', '$1.00 more')

    // A file whose own balance does not match either.
    const late = testInfo.outputPath('late.csv')
    writeFileSync(late, '16/05/2026,-7.25,Fake Parking,900.00\n')
    await chooseFile(app, late)
    await home.getByRole('button', { name: 'Import…' }).click()
    const importing = home.getByRole('button', { name: 'Import 1 Transaction' })
    await importing.click()
    await cancels('Import 1 Transaction', '$7.25 less')
    // The file still waits.
    await importing.click()
    await confirm('Import 1 Transaction')
    await changed('88.25', '$7.25 less')

    await sidebar(home).getByRole('button', { name: 'Scheduled' }).click()
    await home.getByRole('button', { name: 'Add Schedule…' }).click()
    const schedule = home.getByRole('dialog', { name: 'New Schedule' })
    await schedule.getByLabel('Description').fill('Fake Gym')
    await schedule.getByLabel('First date').fill('2026-05-20')
    await schedule.getByLabel('Account').selectOption('Fake Statement')
    await schedule.getByLabel('Amount').fill('47.13')
    await schedule.getByRole('radio', { name: 'After' }).check()
    await schedule.getByLabel('Times').fill('1')
    await schedule.getByRole('button', { name: 'Add Schedule' }).click()
    await cancels('Add Schedule', '$47.13 less')
    await schedule.getByRole('button', { name: 'Add Schedule' }).click()
    await confirm('Add Schedule')
    await expect(
      home.getByRole('table', { name: 'Schedules' }).getByText('Fake Gym'),
    ).toBeVisible()
    await openAccount()
    await changed('41.12', '$47.13 less')

    await sidebar(home).getByRole('button', { name: 'Settings' }).click()
    const statement = home
      .getByRole('listitem')
      .filter({ hasText: 'statement.csv' })
    const undo = async () => {
      await statement.getByRole('button', { name: 'Undo…' }).click()
      await home
        .getByRole('alertdialog', { name: 'Undo Import?' })
        .getByRole('button', { name: 'Undo Import' })
        .click()
    }
    await undo()
    await cancels('Undo Import', '$5.50 more')
    await undo()
    await confirm('Undo Import')
    await expect(statement).toHaveCount(0)
    await openAccount()
    await changed('46.62', '$5.50 more')
  },
)
