import { writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { DEMO_PASSWORD } from '../../scripts/seed/demo'
import { listAccounts } from '../../src/main/ledger/accounts'
import { balanceOn, checkBalance } from '../../src/main/ledger/checks'
import { createSchedule } from '../../src/main/ledger/schedules'
import { deriveHere } from '../../src/main/vault/kdf'
import { Vault } from '../../src/main/vault/vault'
import { isoDate } from '../../src/shared/dates'
import type { ScheduleFields } from '../../src/shared/schedules'
import { formatDate } from '../../src/renderer/src/ledger/format'
import { FAST } from '../support/vault'
import {
  chooseFile,
  expect,
  ledgerTest,
  replacedBy,
  sidebar,
  unlock,
} from './fixtures'

/** The local date `days` days before today, or after it when negative. */
function daysAgo(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return isoDate(date)
}

const GYM: Omit<ScheduleFields, 'accountId'> = {
  description: 'Fake Gym',
  amountCents: -4713,
  categoryId: null,
  notes: '',
  unit: 'week',
  every: 1,
  firstDate: daysAgo(21),
  endDate: null,
  times: null,
}

const notice = (page: Page) =>
  page.getByRole('region', { name: 'Schedule notice' })
const gymRows = (page: Page) =>
  page
    .getByRole('table', { name: 'Transactions' })
    .getByRole('row')
    .filter({ hasText: 'Fake Gym' })
const gymSchedule = (page: Page) =>
  page
    .getByRole('table', { name: 'Schedules' })
    .getByRole('row')
    .filter({ hasText: 'Fake Gym' })

async function findGym(page: Page) {
  await sidebar(page).getByRole('button', { name: 'All Transactions' }).click()
  await page.getByRole('searchbox', { name: 'Search' }).fill('Fake Gym')
}

/**
 * The seeded vault with a weekly schedule from 21 days ago that has added
 * nothing yet, and its account checked to yesterday.
 */
const scheduledTest = ledgerTest.extend({
  ledger: async ({ ledger, userData }, provide) => {
    const vault = new Vault(userData, { derive: deriveHere, kdf: FAST })
    const opened = await vault.unlock(DEMO_PASSWORD)
    if (!opened.ok) throw new Error(`unlock: ${opened.reason}`)
    const db = vault.database()
    const everyday = listAccounts(db).find((a) => a.name === 'Everyday')!
    // Saved as on a day before its first, so the app adds the dates due.
    createSchedule(db, { ...GYM, accountId: everyday.id }, '2000-01-01')
    const yesterday = {
      id: everyday.id,
      date: daysAgo(1),
      bankCents: balanceOn(db, everyday.id, daysAgo(1))!,
    }
    checkBalance(db, yesterday, daysAgo(0))
    vault.lock()
    await provide(ledger)
  },
})

scheduledTest(
  'asks when more than three are due as the vault opens, and adds none again on the next',
  async ({ app, page }) => {
    const asked = await unlock(app, page)
    const question = (page: Page) =>
      page.getByRole('alertdialog', {
        name: 'Add 4 scheduled transactions?',
      })
    await expect(question(asked)).toContainText(
      `They are dated ${formatDate(daysAgo(21))} to ${formatDate(daysAgo(0))}.`,
    )
    await question(asked).getByRole('button', { name: 'Cancel' }).click()
    await expect(question(asked)).toBeHidden()
    await findGym(asked)
    await expect(gymRows(asked)).toHaveCount(0)

    const waiting = await replacedBy(app, () =>
      sidebar(asked).getByRole('button', { name: 'Lock' }).click(),
    )
    const home = await unlock(app, waiting)
    await question(home).getByRole('button', { name: 'Add' }).click()
    await expect(notice(home)).toContainText('Added 4 scheduled transactions.')
    // Three of them fall by yesterday, which was checked (D066).
    await expect(notice(home)).toContainText(
      new RegExp(
        `The balance of Everyday on ${formatDate(daysAgo(1))} is .+, \\$141\\.39 less than the bank’s\\.`,
      ),
    )
    await findGym(home)
    await expect(gymRows(home)).toHaveCount(4)

    const locked = await replacedBy(app, () =>
      sidebar(home).getByRole('button', { name: 'Lock' }).click(),
    )
    const again = await unlock(app, locked)
    await expect(sidebar(again)).toBeVisible()
    // The host answers in order, so the page's own call has finished.
    expect(await again.evaluate(() => window.ledger.schedules.post())).toEqual({
      added: 0,
      taken: 0,
      checks: [],
    })
    await expect(notice(again)).toHaveCount(0)
    await findGym(again)
    await expect(gymRows(again)).toHaveCount(4)
  },
)

ledgerTest(
  'a schedule made, edited and deleted leaves the transactions it added',
  async ({ app, home }) => {
    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById('scheduled')?.click()
    })
    await expect(home.getByText('No schedules')).toBeVisible()
    await home.getByRole('button', { name: 'Add Schedule…' }).click()
    const dialog = home.getByRole('dialog', { name: 'New Schedule' })
    await dialog.getByLabel('Description').fill('Fake Gym')
    await dialog.getByLabel('First date').fill(daysAgo(14))
    await dialog.getByLabel('Account').selectOption({ label: 'Everyday' })
    await dialog.getByLabel('Amount').fill('47.13')
    await dialog.getByLabel('Unit').selectOption('week')
    await expect(dialog.getByLabel('Times')).toBeDisabled()
    await expect(dialog.getByRole('status')).toHaveText(
      '3 transactions fall on or before today. Saving adds those the account does not already have.',
    )
    await dialog.getByRole('button', { name: 'Add Schedule' }).click()
    await expect(dialog).toBeHidden()
    await expect(notice(home)).toContainText('Added 3 scheduled transactions.')
    await expect(gymSchedule(home).getByRole('cell')).toHaveText([
      'Fake Gym',
      'Everyday',
      'Every week',
      formatDate(daysAgo(-7)),
      '-$47.13',
    ])

    await gymSchedule(home).getByRole('button', { name: 'Fake Gym' }).click()
    const editing = home.getByRole('dialog', { name: 'Edit Schedule' })
    await editing.getByLabel('Amount').fill('50')
    await editing.getByRole('button', { name: 'Save' }).click()
    await expect(gymSchedule(home)).toContainText('-$50.00')

    await gymSchedule(home).getByRole('button', { name: 'Fake Gym' }).click()
    await editing.getByRole('button', { name: 'Delete…' }).click()
    const confirm = home.getByRole('alertdialog', { name: 'Delete schedule?' })
    await expect(confirm).toContainText(
      '“Fake Gym” will be deleted. The transactions it added stay in the ledger.',
    )
    await confirm.getByRole('button', { name: 'Delete' }).click()
    await expect(home.getByText('No schedules')).toBeVisible()

    await findGym(home)
    await expect(gymRows(home)).toHaveCount(3)
    await expect(gymRows(home).filter({ hasText: '-$47.13' })).toHaveCount(3)
  },
)

ledgerTest(
  'the bank’s row of a scheduled transaction starts unselected in an import',
  async ({ app, home }, testInfo) => {
    await home.evaluate(async (gym) => {
      const accounts = await window.ledger.accounts.list()
      const everyday = accounts.find((a) => a.name === 'Everyday')!
      await window.ledger.schedules.create({ ...gym, accountId: everyday.id })
    }, GYM)
    const day = (iso: string) => iso.split('-').reverse().join('/')
    const path = testInfo.outputPath('gym.csv')
    // The last row's day, past the 12th, tells the date order.
    writeFileSync(
      path,
      [
        `${day(daysAgo(13))},-47.13,FAKE GYM DIRECT DEBIT,100.00`,
        `${day(daysAgo(13))},-23.71,Fake Meal,76.29`,
        '28/01/2020,-1.11,Fake Old Fee,75.18',
        '',
      ].join('\n'),
    )
    await chooseFile(app, path)
    await sidebar(home)
      .getByRole('button', { name: /^Everyday/ })
      .click()
    await home.getByRole('button', { name: 'Import…' }).click()
    await expect(
      home.getByText('1 possible duplicate not selected · -$47.13'),
    ).toBeVisible()
    await expect(
      home
        .getByRole('table', { name: 'Rows to import' })
        .getByText(`${formatDate(daysAgo(14))} · Fake Gym · -$47.13`),
    ).toBeVisible()
  },
)
