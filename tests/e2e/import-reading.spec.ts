// CSV files of banks the app does not know, whose rows could be read the
// wrong way round: the page says so before the import.
import { writeFileSync } from 'node:fs'
import type { Page, TestInfo } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { chooseFile, expect, ledgerTest, sidebar } from './fixtures'

/** Opens the file in the import page of the account Everyday. */
async function open(
  app: ElectronApplication,
  home: Page,
  testInfo: TestInfo,
  name: string,
  lines: string[],
) {
  const path = testInfo.outputPath(name)
  writeFileSync(path, lines.join('\n'))
  await sidebar(home)
    .getByRole('button', { name: /^Everyday/ })
    .click()
  await chooseFile(app, path)
  await home.getByRole('button', { name: 'Import…' }).click()
  await expect(
    home.getByRole('heading', { name: `Import ${name}` }),
  ).toBeVisible()
}

const importButton = (home: Page) =>
  home.getByRole('button', { name: /^Import \d+ Transaction/ })

ledgerTest(
  'asks which is the month, for each file whose dates leave it open',
  async ({ app, home }, testInfo) => {
    await open(app, home, testInfo, 'june.csv', [
      'Date,Description,Amount',
      '06/04/2031,Fake Order Cafe,-12.50',
      '06/05/2031,Fake Order Books,-20.00',
    ])
    const question = home.getByRole('group', {
      name: '06/04/2031: 6 April or 4 June?',
    })
    await expect(question).toBeVisible()
    await expect(importButton(home)).toBeDisabled()
    await question.getByText('4 June', { exact: true }).click()
    const table = home.getByRole('table', { name: 'Rows to import' })
    await expect(table).toContainText('4 June 2031')
    await expect(importButton(home)).toBeEnabled()
    await importButton(home).click()
    await expect(home.getByText('Imported 2 transactions.')).toBeVisible()

    await open(app, home, testInfo, 'july.csv', [
      'Date,Description,Amount',
      '07/04/2031,Fake Order Fuel,-60.00',
      '07/28/2031,Fake Order Books,-20.00',
    ])
    await expect(table).toContainText('4 July 2031')
    await expect(importButton(home)).toBeEnabled()

    await open(app, home, testInfo, 'august.csv', [
      'Date,Description,Amount',
      '08/04/2031,Fake Order Fuel,-60.00',
    ])
    await expect(
      home.getByRole('group', { name: '08/04/2031: 8 April or 4 August?' }),
    ).toBeVisible()
    await expect(importButton(home)).toBeDisabled()
  },
)

ledgerTest(
  'takes money out from a column that says debit or credit, and lets the user drop it',
  async ({ app, home }, testInfo) => {
    await open(app, home, testInfo, 'typed.csv', [
      'Date,Description,Type,Amount',
      '13/04/2031,Fake Typed Cafe,Debit,12.50',
      '14/04/2031,Fake Typed Rent,Debit,900.00',
      '15/04/2031,Fake Typed Pay,Credit,2000.00',
    ])
    const table = home.getByRole('table', { name: 'Rows to import' })
    await expect(table).toContainText('-$12.50')
    await expect(table).toContainText('-$900.00')
    await home.getByRole('button', { name: 'Columns…' }).click()
    const direction = home.getByLabel('Debit or credit')
    await expect(direction).toHaveValue('2')
    const positive = home.getByLabel('Money out is positive')
    await expect(positive).toHaveCount(0)

    await direction.selectOption('By the sign')
    await expect(home.getByText('Every row is money in.')).toBeVisible()
    await expect(table).not.toContainText('-$')
    // The setting is beside the line as well as under Columns….
    await home.getByRole('button', { name: 'Columns…' }).click()
    await positive.check()
    await expect(home.getByText('Every row is money out.')).toBeVisible()
    await expect(table).toContainText('-$2,000.00')
    await home.getByRole('button', { name: 'Columns…' }).click()

    await direction.selectOption('3 · Type')
    await expect(table).toContainText('-$12.50')
    await importButton(home).click()
    await expect(home.getByText('Imported 3 transactions.')).toBeVisible()
    await home.getByRole('searchbox', { name: 'Search' }).fill('Fake Typed')
    await expect(home.getByText('$1,087.50')).toBeVisible()
  },
)

ledgerTest(
  'reads money out written below zero, and names the rows left out after the import',
  async ({ app, home }, testInfo) => {
    await open(app, home, testInfo, 'below.csv', [
      'Date,Description,Credit,Debit',
      '13/04/2031,Fake Below Cafe,,-24.00',
      '14/04/2031,Fake Below Pay,100.00,',
      '15/04/2031,Fake Below Gap,,pending',
    ])
    await expect(
      home.getByText('2 new transactions · 1 row not readable'),
    ).toBeVisible()
    await importButton(home).click()
    await expect(
      home.getByText(
        'Imported 2 transactions. 1 row could not be read and was left out.',
      ),
    ).toBeVisible()
    await home.getByRole('searchbox', { name: 'Search' }).fill('Fake Below')
    await expect(home.getByText('$76.00')).toBeVisible()
  },
)

ledgerTest(
  'finds the table below an account’s name and a period, and says how much it skips',
  async ({ app, home }, testInfo) => {
    await open(app, home, testInfo, 'named.csv', [
      'Account,Fake Everyday',
      'Period,01/04/2031 to 30/04/2031',
      '',
      'Date,Description,Amount',
      '13/04/2031,Fake Named Cafe,-12.50',
      '14/04/2031,Fake Named Books,-20.00',
    ])
    await expect(
      home.getByText('2 new transactions · 3 lines skipped'),
    ).toBeVisible()
    await home.getByRole('button', { name: 'Columns…' }).click()
    const skip = home.getByRole('spinbutton', { name: 'Lines to skip' })
    await expect(skip).toHaveValue('3')
    await home.getByLabel('First row names the columns').uncheck()
    await skip.fill('5')
    await expect(
      home.getByText('1 new transaction · 5 lines skipped'),
    ).toBeVisible()
  },
)

ledgerTest(
  'compares the balance column of a bank it does not know, and offers its opening balance',
  async ({ app, home }, testInfo) => {
    await sidebar(home).getByRole('button', { name: 'Add Account' }).click()
    const dialog = home.getByRole('dialog', { name: 'New Account' })
    await dialog.getByLabel('Name').fill('Fake Running')
    await dialog.getByRole('button', { name: 'Add Account' }).click()
    const heading = home.getByRole('heading', { name: 'Fake Running' })
    await expect(heading).toBeVisible()
    const path = testInfo.outputPath('running.csv')
    writeFileSync(
      path,
      [
        'Date,Description,Amount,Running Balance,Status',
        '13/04/2031,Fake Running Interest,1.44,12501.44,Posted',
        '14/04/2031,Fake Running Transfer,9250.00,21751.44,Posted',
        '15/04/2031,Fake Running Hotel,-300.00,,Pending',
      ].join('\n'),
    )
    await chooseFile(app, path)
    await home.getByRole('button', { name: 'Import…' }).click()
    const check = home.getByText(
      'The balance on 14 Apr 2031 is $9,251.44, $12,500.00 less than the bank’s.',
    )
    await expect(check).toBeVisible()
    await expect(
      home.getByText('1 row left out, not posted: pending'),
    ).toBeVisible()
    // A card's balance can follow purchases above zero too.
    await expect(home.getByText('Every row is money in.')).toBeVisible()
    await home.getByRole('button', { name: 'Columns…' }).click()
    const column = home.getByRole('combobox', { name: 'Balance' })
    await expect(column).toHaveValue('3')
    await column.selectOption('None')
    await expect(check).toHaveCount(0)
    await column.selectOption('4 · Running Balance')
    await home
      .getByRole('checkbox', {
        name: 'Set the opening balance to $12,500.00 so the balance matches the bank’s',
      })
      .check()
    await importButton(home).click()
    await expect(
      home.getByText(
        'Imported 2 transactions. The balance on 14 Apr 2031 matches the bank’s: $21,751.44.',
      ),
    ).toBeVisible()
  },
)

ledgerTest(
  'says which amounts it reads and which fees it does not, and leaves another currency out',
  async ({ app, home }, testInfo) => {
    await open(app, home, testInfo, 'abroad.csv', [
      'Date,Description,Transaction Amount,Fee,Billing Amount',
      '27/04/2031,Fake Abroad Hotel,"-15,000.00",3.00,-150.00',
      '28/04/2031,Fake Abroad Cafe,-12.50,0.00,-12.50',
      '29/04/2031,Fake Abroad Shop,-8.00,0.00,-€8.00',
    ])
    await expect(
      home.getByText(
        'Amounts are read from Billing Amount; the file also has Transaction Amount.',
      ),
    ).toBeVisible()
    await expect(
      home.getByText(
        '1 row has a fee in the column Fee, which is not taken off.',
      ),
    ).toBeVisible()
    await expect(
      home.getByText('2 new transactions · 1 row not readable'),
    ).toBeVisible()
    await home.getByText('1 row not readable', { exact: true }).click()
    await expect(
      home.getByText('Line 4: “-€8.00” is not the account’s currency'),
    ).toBeVisible()
  },
)
