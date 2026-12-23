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
  'asks which is the month, and reads the next file of the header by the answer',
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
    ])
    await expect(table).toContainText('4 July 2031')
    await expect(question).toHaveCount(0)
    await expect(importButton(home)).toBeEnabled()
  },
)
