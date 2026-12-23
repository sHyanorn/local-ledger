import type { Page } from '@playwright/test'
import { isoDate } from '../../src/shared/dates'
import { expect, ledgerTest, sidebar } from './fixtures'

const list = (page: Page) => page.getByRole('table', { name: 'Transactions' })

ledgerTest(
  'seeded transfers show as transfers, and can be split',
  async ({ home }) => {
    await sidebar(home)
      .getByRole('button', { name: /^Everyday/ })
      .click()
    await home
      .getByRole('searchbox', { name: 'Search' })
      .fill('Transfer to Savings')
    const row = list(home)
      .getByRole('row')
      .filter({ hasText: 'Transfer to Savings' })
      .first()
    const cell = row.getByRole('button', { name: /^Transfer · Savings: / })
    await expect(cell).toHaveText('Transfer · Savings')

    await cell.click()
    const dialog = home.getByRole('dialog', { name: 'Edit Transaction' })
    await expect(dialog).toContainText('Transfer with Savings')
    await dialog.getByRole('button', { name: 'Not a Transfer' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(row.getByRole('button', { name: /^Category of/ })).toHaveText(
      'Uncategorized',
    )

    // Split pairs are not offered again; pairing by hand still works.
    await row.getByRole('cell').nth(2).getByRole('button').click()
    await dialog.getByRole('button', { name: 'Pair as Transfer…' }).click()
    await dialog.getByRole('button', { name: 'Pair', exact: true }).click()
    await expect(
      row.getByRole('button', { name: /^Transfer · Savings: / }),
    ).toBeVisible()
  },
)

ledgerTest(
  'a pair with another candidate waits in Transfers',
  async ({ home }) => {
    // A second deposit of the same amount makes the next transfer ambiguous.
    await home.evaluate(async () => {
      const { accounts, transactions } = window.ledger
      const all = await accounts.list()
      const id = (name: string) =>
        all.find((account) => account.name === name)!.id
      const base = { categoryId: null, notes: '', lines: [] }
      await transactions.create({
        ...base,
        accountId: id('Everyday'),
        date: '2026-11-07',
        amountCents: -4321,
        description: 'Fake Move Out',
      })
      await transactions.create({
        ...base,
        accountId: id('Savings'),
        date: '2026-11-07',
        amountCents: 4321,
        description: 'Fake Move In',
      })
      await transactions.create({
        ...base,
        accountId: id('Credit Card'),
        date: '2026-11-08',
        amountCents: 4321,
        description: 'Fake Card Credit',
      })
    })
    const transfers = sidebar(home).getByRole('button', { name: /^Transfers/ })
    await transfers.click()
    const pairs = home
      .getByRole('list', { name: 'Possible transfers' })
      .getByRole('listitem')
    await expect(pairs).toHaveCount(2)
    await pairs
      .filter({ hasText: 'Fake Card Credit' })
      .getByRole('button', { name: /^Not a transfer:/ })
      .click()
    await expect(pairs).toHaveCount(1)
    await expect(transfers.getByLabel('1 to review')).toBeVisible()
    await pairs.getByRole('button', { name: /^Pair Fake Move Out/ }).click()
    await expect(home.getByText('No transfers to review')).toBeVisible()
    await expect(transfers.getByLabel(/to review/)).toHaveCount(0)
  },
)

ledgerTest(
  'the pages whose figures count possible transfers say so',
  async ({ home }) => {
    const open = (name: string) =>
      sidebar(home)
        .getByRole('button', { name: new RegExp(`^${name}`) })
        .click()
    const line = home.getByText(/possible transfers? still count/)
    await open('Overview')
    await expect(home.getByText('Income', { exact: true })).toBeVisible()
    await expect(line).toHaveCount(0)

    await home.evaluate(async (date) => {
      const { accounts, transactions } = window.ledger
      const all = await accounts.list()
      for (const cents of [4321, 8765])
        for (const [name, amountCents] of [
          ['Everyday', -cents],
          ['Savings', cents],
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
    for (const page of ['Reports', 'Budgets', 'Overview']) {
      await open(page)
      await expect(line).toHaveText(
        '2 possible transfers still count as income and spending.',
      )
    }
    await home.getByRole('button', { name: 'Review', exact: true }).click()
    const pair = home.getByRole('button', { name: /^Pair Fake Move/ })
    await expect(pair).toHaveCount(2)
    await pair.first().click()
    await expect(pair).toHaveCount(1)
    await open('Overview')
    await expect(line).toHaveText(
      '1 possible transfer still counts as income and spending.',
    )
    await open('Transfers')
    await pair.click()
    await expect(home.getByText('No transfers to review')).toBeVisible()
    for (const page of ['Reports', 'Budgets', 'Overview']) {
      await open(page)
      await expect(
        page === 'Budgets'
          ? home.getByRole('list', { name: /^Budgets for/ })
          : home.getByRole('heading', { name: /Spending$|^Recent/ }).first(),
      ).toBeVisible()
      await expect(line).toHaveCount(0)
    }
  },
)
