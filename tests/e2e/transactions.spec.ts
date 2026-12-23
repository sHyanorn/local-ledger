import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import type { SeedLedger } from '../../scripts/seed/generate'
import { isoDate } from '../../src/shared/dates'
import { formatAmount } from '../../src/shared/money'
import {
  expect,
  expectExited,
  ledgerTest as test,
  mainHeapSnapshot,
  rendererPid,
  replacedBy,
  sidebar,
  vaultHosts,
} from './fixtures'

/** Uncategorized and not one side of a seeded transfer, which the seed pairs. */
const SEEDED_TRANSFERS = new Set([
  'Transfer to Savings',
  'Transfer from Everyday',
  'Card Repayment 4417',
  'Payment Received, Thank You',
])
const needsCategory = (row: { category: string | null; description: string }) =>
  row.category === null && !SEEDED_TRANSFERS.has(row.description)

const table = (page: Page) => page.getByRole('table', { name: 'Transactions' })
const rows = (page: Page) => table(page).getByRole('rowgroup').getByRole('row')
const totals = (page: Page) => page.locator('.totals')
const n = (count: number) => count.toLocaleString('en-AU')

/** The seeded total of a set of rows, in one currency. */
const sum = (ledger: SeedLedger['transactions']) =>
  ledger.reduce((total, row) => total + row.amountCents, 0)

test('the newest come first, with totals kept apart by currency', async ({
  home,
  ledger,
}) => {
  const newest = ledger.transactions.at(-1)
  if (!newest) throw new Error('no transactions')
  await expect(rows(home).first()).toContainText(newest.description)
  const aud = ledger.transactions.filter((row) => row.account !== 'Travel Cash')
  await expect(totals(home)).toContainText(
    `${n(ledger.transactions.length)} transactions · ${formatAmount(sum(aud), 'AUD')} · `,
  )
})

test('scrolling to the end loads the next page', async ({ home, ledger }) => {
  await expect(rows(home)).toHaveCount(200)
  await table(home)
    .locator('.rows')
    .evaluate((list) => {
      list.scrollTop = list.scrollHeight
    })
  await expect(rows(home)).toHaveCount(400)
  expect(ledger.transactions.length).toBeGreaterThan(400)
})

test('search, category, account and period narrow the list', async ({
  home,
  ledger,
}) => {
  const all = ledger.transactions
  await home.getByRole('searchbox', { name: 'Search' }).fill('COFFEE')
  const coffee = all.filter((row) =>
    `${row.description} ${row.notes}`.toLowerCase().includes('coffee'),
  )
  await expect(totals(home)).toContainText(`${n(coffee.length)} transactions`)
  await home.getByRole('searchbox', { name: 'Search' }).fill('')

  await home.getByLabel('Category', { exact: true }).selectOption('none')
  const uncategorized = all.filter(needsCategory)
  await expect(totals(home)).toContainText(
    `${n(uncategorized.length)} transactions`,
  )
  await home
    .getByLabel('Category', { exact: true })
    .selectOption({ label: 'Food' })
  const food = all.filter((row) => row.category?.startsWith('Food'))
  await expect(totals(home)).toContainText(`${n(food.length)} transactions`)
  await home.getByLabel('Category', { exact: true }).selectOption('')

  await sidebar(home)
    .getByRole('button', { name: /^Travel Cash/ })
    .click()
  const travel = all.filter((row) => row.account === 'Travel Cash')
  await expect(totals(home)).toContainText(`${n(travel.length)} transactions`)
  // Only yuan: the account's own currency.
  await expect(totals(home)).not.toContainText('$')

  await sidebar(home).getByRole('button', { name: 'All Transactions' }).click()
  await home.getByLabel('Period').selectOption('this-month')
  const month = isoDate(new Date()).slice(0, 7)
  const thisMonth = all.filter((row) => row.date.startsWith(month))
  await expect(totals(home)).toContainText(
    `${n(thisMonth.length)} transactions`,
  )
  await home.getByLabel('Period').selectOption('custom')
  await home.getByLabel('From', { exact: true }).fill('1990-01-01')
  await home.getByLabel('To', { exact: true }).fill('1990-12-31')
  await expect(home.getByText('No matching transactions')).toBeVisible()
})

test('a transaction is added, edited, recategorized in place and deleted', async ({
  home,
}) => {
  const balance = sidebar(home)
    .getByRole('button', { name: /^Everyday/ })
    .locator('.amount')
  const before = await balance.textContent()

  await sidebar(home)
    .getByRole('button', { name: /^Everyday/ })
    .click()
  await home.getByRole('button', { name: 'Add Transaction' }).click()
  const dialog = home.getByRole('dialog', { name: 'New Transaction' })
  await dialog.getByLabel('Description').fill('Fake Market Stall')
  await dialog.getByLabel('Amount').fill('-3')
  await dialog.getByRole('button', { name: 'Add Transaction' }).click()
  await expect(dialog.getByRole('alert')).toContainText('without a sign')
  await dialog.getByLabel('Amount').fill('12.50')
  await dialog
    .getByLabel('Category')
    .selectOption({ label: 'Food › Groceries' })
  await dialog.getByRole('button', { name: 'Add Transaction' }).click()
  await expect(dialog).toBeHidden()
  const added = rows(home).filter({ hasText: 'Fake Market Stall' })
  await expect(added).toContainText('-$12.50')
  await expect(balance).not.toHaveText(before ?? '')

  await added
    .getByRole('button', { name: 'Fake Market Stall', exact: true })
    .click()
  const edit = home.getByRole('dialog', { name: 'Edit Transaction' })
  await edit.getByText('Money in').click()
  await edit.getByLabel('Amount').fill('13.75')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(added).toContainText('$13.75')
  await expect(added.locator('.amount')).toHaveClass(/positive/)

  await added
    .getByRole('button', { name: /^Category of Fake Market Stall/ })
    .click()
  await added
    .getByRole('combobox', { name: 'Category of Fake Market Stall' })
    .selectOption('')
  // Saved: it survives a reload of the list.
  await sidebar(home).getByRole('button', { name: 'All Transactions' }).click()
  await sidebar(home)
    .getByRole('button', { name: /^Everyday/ })
    .click()
  await expect(
    added.getByRole('button', { name: /^Category of Fake Market Stall/ }),
  ).toHaveText('Uncategorized')

  await added
    .getByRole('button', { name: 'Fake Market Stall', exact: true })
    .click()
  await home.getByRole('button', { name: 'Delete…' }).click()
  const confirm = home.getByRole('alertdialog', { name: 'Delete transaction?' })
  await expect(confirm).toContainText('“Fake Market Stall” on')
  await confirm.getByRole('button', { name: 'Delete' }).click()
  await expect(added).toHaveCount(0)
  await expect(balance).toHaveText(before ?? '')
})

test('a change keeps the reader’s place, and focus goes back where it was', async ({
  home,
}) => {
  const list = table(home).locator('.rows')
  // The first page must be in before scrolling can ask for the next.
  await expect(rows(home)).toHaveCount(200)
  await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight
  })
  await expect(rows(home)).toHaveCount(400)
  // The seed follows today's date, and so do the paired transfers, which
  // have no category: take the first row from 250 on that has one.
  const index = await rows(home).evaluateAll((all) =>
    all.findIndex(
      (row, n) =>
        n >= 250 && row.querySelector('button[aria-label^="Category of "]'),
    ),
  )
  const row = rows(home).nth(index)
  await row.scrollIntoViewIfNeeded()
  const before = await list.evaluate((element) => element.scrollTop)
  const description = row.locator('.description button')
  await description.click()
  const dialog = home.getByRole('dialog', { name: 'Edit Transaction' })
  await dialog.getByLabel('Notes').fill('fake note')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect(description).toBeFocused()
  await expect(rows(home)).toHaveCount(400)
  // Within a row: off-screen rows have estimated heights.
  const after = await list.evaluate((element) => element.scrollTop)
  expect(Math.abs(after - before)).toBeLessThan(36)

  // Escape closes a dialog, and focus goes back to what opened it.
  await description.click()
  await expect(dialog).toBeVisible()
  await home.keyboard.press('Escape')
  await expect(description).toBeFocused()

  // A category picked in place keeps the focus on its cell.
  const cell = row.getByRole('button', { name: /^Category of / })
  await cell.click()
  await row.getByRole('combobox').selectOption('')
  await expect(row.getByRole('button', { name: /^Category of / })).toBeFocused()
})

test('a row recategorized out of the category shown leaves the list, and the totals follow', async ({
  home,
  ledger,
}) => {
  await home.getByLabel('Category', { exact: true }).selectOption('none')
  const uncategorized = ledger.transactions.filter(needsCategory)
  await expect(totals(home)).toContainText(
    `${n(uncategorized.length)} transactions`,
  )
  const first = rows(home).first()
  const description = await first.locator('.description button').textContent()
  await first.getByRole('button', { name: /^Category of / }).click()
  await first.getByRole('combobox').selectOption({ label: 'Travel' })
  await expect(totals(home)).toContainText(
    `${n(uncategorized.length - 1)} transactions`,
  )
  await expect(rows(home).first()).not.toContainText(description ?? '')
})

test('a transaction is split by keyboard, listed by each line, and made whole again', async ({
  home,
}) => {
  await sidebar(home)
    .getByRole('button', { name: /^Everyday/ })
    .click()
  await home.getByRole('button', { name: 'Add Transaction' }).click()
  const dialog = home.getByRole('dialog', { name: 'New Transaction' })
  const status = dialog.getByRole('status')
  await dialog.getByLabel('Description').fill('Fake Split Shop')
  await dialog.getByLabel('Amount').fill('100')
  await dialog
    .getByLabel('Category')
    .selectOption({ label: 'Food › Groceries' })
  await dialog.getByRole('button', { name: 'Split' }).click()
  // The first line keeps the category; the keyboard goes on at its amount.
  await expect(
    dialog.getByLabel('Category, line 1').locator('option:checked'),
  ).toHaveText('Food › Groceries')
  await expect(dialog.getByLabel('Amount, line 1')).toBeFocused()
  await home.keyboard.type('70')
  await expect(status).toHaveText('$30.00 left to assign.')
  await home.keyboard.press('Tab')
  await expect(dialog.getByLabel('Note, line 1')).toBeFocused()
  await home.keyboard.press('Tab')
  const second = dialog.getByLabel('Category, line 2')
  await expect(second).toBeFocused()
  await second.selectOption({ label: 'Shopping › Household' })
  await home.keyboard.press('Tab')
  await home.keyboard.type('40')
  await expect(status).toHaveText('$10.00 over the amount.')
  await home.keyboard.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText(
    'The lines must add up to the amount.',
  )

  await dialog.getByRole('button', { name: 'Add Line' }).click()
  await expect(dialog.getByLabel('Category, line 3')).toBeFocused()
  await dialog.getByRole('button', { name: 'Remove line 3' }).click()
  await expect(dialog.getByRole('button', { name: 'Add Line' })).toBeFocused()
  // Lines that reach the amount match it only once each has an amount.
  await dialog.getByLabel('Amount, line 1').fill('100')
  await dialog.getByLabel('Amount, line 2').fill('')
  await expect(status).toHaveText('Enter an amount for each line.')
  await dialog.getByLabel('Amount, line 1').fill('70')
  await dialog.getByLabel('Amount, line 2').fill('30')
  await expect(status).toHaveText('The lines match the amount.')
  await home.keyboard.press('Enter')
  await expect(dialog).toBeHidden()

  const added = rows(home).filter({ hasText: 'Fake Split Shop' })
  const cell = added.getByRole('button', {
    name: 'Split · 2 lines: Fake Split Shop',
  })
  await expect(cell).toHaveText('Split · 2 lines')
  await expect(added).toContainText('-$100.00')
  // Under a category, the row shows its part there, and says of what.
  await home
    .getByLabel('Category', { exact: true })
    .selectOption({ label: 'Shopping › Household' })
  await expect(added.locator('.amount')).toHaveText('-$30.00')
  await expect(
    added.getByRole('button', {
      name: 'Split · part of -$100.00: Fake Split Shop',
    }),
  ).toHaveText('Split · part of -$100.00')
  await home.getByLabel('Category', { exact: true }).selectOption('')

  // Made whole, it takes its first line's category.
  await cell.click()
  const edit = home.getByRole('dialog', { name: 'Edit Transaction' })
  await expect(edit.getByLabel('Amount, line 2')).toHaveValue('30.00')
  await expect(
    edit.getByRole('button', { name: /Pair as Transfer/ }),
  ).toHaveCount(0)
  await edit.getByRole('button', { name: 'Remove Split' }).click()
  const category = edit.getByRole('combobox', { name: 'Category', exact: true })
  await expect(category).toBeFocused()
  await expect(category.locator('option:checked')).toHaveText(
    'Food › Groceries',
  )
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()
  await expect(
    added.getByRole('button', { name: /^Category of Fake Split Shop/ }),
  ).toHaveText('Food › Groceries')
  await expect(added.locator('.amount')).toHaveText('-$100.00')
})

test('many transactions are given a category at once, those not loaded too, and put back', async ({
  home,
  ledger,
}) => {
  const all = ledger.transactions
  const header = home.getByRole('checkbox', {
    name: 'Select all matching transactions',
  })
  const bar = home.getByRole('region', { name: 'Selection' })
  const done = home.getByRole('region', { name: 'Category change' })
  const uncategorized = `${n(all.filter(needsCategory).length)} transactions`
  const filter = home.getByLabel('Category', { exact: true })
  await expect(bar).toHaveCount(0)

  // All that match, of which the list has loaded only the first 200.
  await expect(totals(home)).toContainText(`${n(all.length)} transactions`)
  await header.click()
  await expect(bar).toContainText(`${n(all.length)} selected`)
  await rows(home).nth(3).getByRole('checkbox').click()
  await expect(bar).toContainText(`${n(all.length - 1)} selected`)
  await expect(header).toBeChecked({ indeterminate: true })
  await rows(home).nth(3).getByRole('checkbox').click()
  await expect(header).toBeChecked()
  const set = bar.getByRole('button', { name: 'Set Category' })
  await expect(set).toBeDisabled()
  await bar
    .getByLabel('Category for the selection')
    .selectOption({ label: 'Travel' })
  await set.click()
  await expect(done).toContainText(/^[\d,]+ transactions set to Travel\./)
  await expect(bar).toHaveCount(0)
  await filter.selectOption({ label: 'Travel' })
  await expect(totals(home)).not.toContainText(uncategorized)
  await filter.selectOption('none')
  await expect(home.getByText('No matching transactions')).toBeVisible()

  await done.getByRole('button', { name: 'Undo' }).click()
  await expect(done).toContainText(/^[\d,]+ transactions put back\.×?$/)
  await expect(totals(home)).toContainText(uncategorized)
  await expect(header).toBeFocused()
})

test('rows are selected by keyboard, a range with Shift, and another filter starts with none', async ({
  home,
}) => {
  const box = (at: number) => rows(home).nth(at).getByRole('checkbox')
  const header = home.getByRole('checkbox', {
    name: 'Select all matching transactions',
  })
  const bar = home.getByRole('region', { name: 'Selection' })
  await expect(box(0)).toHaveAccessibleName(/^Select .+, \d+ \w+ \d{4}, .+\d$/)
  await box(1).focus()
  await home.keyboard.press('Space')
  await expect(bar).toContainText('1 selected')
  await box(4).focus()
  await home.keyboard.press('Shift+Space')
  await expect(bar).toContainText('4 selected')
  await box(0).click({ modifiers: ['Shift'] })
  await expect(bar).toContainText('5 selected')
  // The bar keeps its count and buttons in view in the smallest window.
  await home.setViewportSize({ width: 640, height: 480 })
  expect(
    await bar.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(0)
  await home.setViewportSize({ width: 1100, height: 720 })
  // Two quick clicks on a box do not open the transaction.
  await box(6).dblclick()
  await expect(home.getByRole('dialog')).toHaveCount(0)
  await expect(bar).toContainText('5 selected')

  await home.keyboard.press('Escape')
  await expect(bar).toHaveCount(0)
  await expect(header).toBeFocused()

  const period = home.getByLabel('Period')
  await box(0).check()
  await period.selectOption('this-year')
  await expect(bar).toHaveCount(0)
  // Nor does the first filter bring its selection back, or the row that a
  // range would start from.
  await period.selectOption('all')
  await expect(box(0)).toBeEnabled()
  await expect(bar).toHaveCount(0)
  await box(5).click({ modifiers: ['Shift'] })
  await expect(bar).toContainText('1 selected')

  // Undo goes with the account it was offered in.
  await bar
    .getByLabel('Category for the selection')
    .selectOption({ label: 'Travel' })
  await bar.getByRole('button', { name: 'Set Category' }).click()
  const done = home.getByRole('region', { name: 'Category change' })
  await expect(done).toBeVisible()
  await period.selectOption('this-year')
  await expect(done).toBeVisible()
  await sidebar(home)
    .getByRole('button', { name: /^Everyday/ })
    .click()
  await expect(home.getByRole('heading', { name: 'Everyday' })).toBeVisible()
  await expect(done).toHaveCount(0)
})

test('a change answered after another account was opened leaves that account as it is', async ({
  home,
  ledger,
}) => {
  const open = (name: string) =>
    sidebar(home)
      .getByRole('button', { name: new RegExp(`^${name}`) })
      .click()
  const count = (name: string) =>
    ledger.transactions.filter((row) => row.account === name).length
  const done = home.getByRole('region', { name: 'Category change' })
  await open('Everyday')
  await expect(totals(home)).toContainText(
    `${n(count('Everyday'))} transactions`,
  )
  await home
    .getByRole('checkbox', { name: 'Select all matching transactions' })
    .check()
  await home
    .getByLabel('Category for the selection')
    .selectOption({ label: 'Travel' })
  // Both clicks in one task, so the answer always comes after the second.
  await home.evaluate(() => {
    const button = (text: string) =>
      [...document.querySelectorAll('button')].find((node) =>
        node.textContent?.startsWith(text),
      )!
    button('Set Category').click()
    button('Savings').click()
  })
  await expect(home.getByRole('heading', { name: 'Savings' })).toBeVisible()
  // The sidebar's figures load again once the change was answered.
  await home.waitForTimeout(1_000)
  await expect(totals(home)).toContainText(
    `${n(count('Savings'))} transactions`,
  )
  await expect(done).toHaveCount(0)

  // Its Undo waits in the account it was made in.
  await open('Everyday')
  await expect(done).toContainText('set to Travel.')
  await expect(totals(home)).toContainText(
    `${n(count('Everyday'))} transactions`,
  )
})

test('a transaction opens as it is stored, also while the list is behind', async ({
  home,
}) => {
  const row = rows(home)
    .filter({ has: home.getByRole('button', { name: /^Category of / }) })
    .first()
  await expect(row).toBeVisible()
  // The list shows a change made here only once it loads again, as it does
  // for a moment after the category of many is set.
  const change = (lines: boolean) =>
    home.evaluate(async (lines) => {
      const { categories, transactions } = window.ledger
      const travel = (await categories.list()).find(
        ({ name }) => name === 'Travel',
      )!.id
      const page = await transactions.page({}, 200)
      const { id, accountId, date, amountCents } = page.rows.find(
        (found) => found.transferAccountId === null && !found.lines.length,
      )!
      await transactions.update({
        id,
        accountId,
        date,
        amountCents,
        description: 'Fake Kiosk',
        categoryId: lines ? null : travel,
        notes: 'Fake receipt',
        lines: lines
          ? [
              {
                amountCents: amountCents + 1,
                categoryId: travel,
                note: 'Fake',
              },
              { amountCents: -1, categoryId: null, note: '' },
            ]
          : [],
      })
    }, lines)
  const open = async () => {
    await row.getByRole('button').first().click()
    const dialog = home.getByRole('dialog', { name: 'Edit Transaction' })
    await expect(dialog.getByLabel('Description')).toHaveValue('Fake Kiosk')
    await expect(dialog.getByLabel('Notes')).toHaveValue('Fake receipt')
    return dialog
  }

  await change(false)
  await expect(row).not.toContainText('Fake Kiosk')
  const dialog = await open()
  await expect(
    dialog.getByLabel('Category').locator('option:checked'),
  ).toHaveText('Travel')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  await change(true)
  await open()
  await expect(dialog.getByLabel('Note, line 1')).toHaveValue('Fake')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect(rows(home).filter({ hasText: 'Fake Kiosk' })).toContainText(
    'Split · 2 lines',
  )
})

for (const answered of ['before', 'after'] as const)
  test(`a category changed while another account loads is shown, answered just ${answered} the load ends`, async ({
    home,
  }) => {
    // The newest row of Everyday that has a category; the edit below finds
    // the same one.
    await rows(home)
      .filter({ hasText: 'Everyday' })
      .getByRole('button', { name: /^Category of / })
      .first()
      .click()
    await expect(rows(home).getByRole('combobox')).toBeVisible()
    await home.evaluate(async (answered) => {
      const { accounts, transactions } = window.ledger
      const everyday = (await accounts.list()).find(
        ({ name }) => name === 'Everyday',
      )!
      const page = await transactions.page({ accountId: everyday.id }, 200)
      const { id, date, amountCents, categoryId, notes, lines } =
        page.rows.find((found) => found.categoryId !== null)!
      const fields = { date, amountCents, categoryId, notes, lines }
      // The list does not show this edit until it loads.
      await transactions.update(
        { id, accountId: everyday.id, ...fields, description: 'Fake Kiosk' },
        false,
      )
      const select = document.querySelector<HTMLSelectElement>('.rows select')!
      ;[...document.querySelectorAll('button')]
        .find((node) => node.textContent?.startsWith('Everyday'))!
        .click()
      // The host answers calls in the order they are made. A load asks for
      // the rows, then for the totals: by now for the rows, and for the
      // totals once a call made after that is answered.
      await Promise.resolve()
      if (answered === 'after') await transactions.page({}, 1)
      select.value = ''
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }, answered)
    await expect(home.getByRole('heading', { name: 'Everyday' })).toBeVisible()
    await expect(rows(home).filter({ hasText: 'Fake Kiosk' })).toContainText(
      'Uncategorized',
    )
  })

for (const [width, height, columns] of [
  [900, 720, ['Date', 'Description', 'Category', 'Amount']],
  [640, 480, ['Date', 'Description', 'Amount']],
] as const)
  test(`at ${width} wide the list shows date, description and amount whole`, async ({
    home,
  }) => {
    await home.setViewportSize({ width, height })
    await expect(rows(home).first()).toBeVisible()
    await expect(
      table(home).getByRole('columnheader').filter({ hasText: /./ }),
    ).toHaveText([...columns])
    const misplaced = await table(home).evaluate((node) =>
      [...node.querySelectorAll('.rows .tr')].slice(0, 30).flatMap((row) => {
        const [description, amount, date] = [
          '.description',
          '.amount',
          '.date',
        ].map((name) => row.querySelector<HTMLElement>(name)!)
        const right = row.getBoundingClientRect().right
        return description!.clientWidth < 100 ||
          amount!.getBoundingClientRect().right > right ||
          right > innerWidth ||
          amount!.scrollWidth > amount!.clientWidth ||
          date!.scrollWidth > date!.clientWidth
          ? [row.textContent]
          : []
      }),
    )
    expect(misplaced).toEqual([])
  })

test('the split dialog fits the smallest window without scrolling sideways', async ({
  app,
  home,
}) => {
  await app.evaluate(({ BaseWindow }) => {
    const window = BaseWindow.getAllWindows()[0]!
    const [width, height] = window.getMinimumSize()
    window.setSize(width!, height!)
  })
  await home.getByRole('button', { name: 'Add Transaction' }).click()
  const dialog = home.getByRole('dialog', { name: 'New Transaction' })
  await dialog.getByLabel('Amount').fill('100')
  await dialog.getByRole('button', { name: 'Split' }).click()
  // A third line has a Remove button.
  await dialog.getByRole('button', { name: 'Add Line' }).click()
  await expect(
    dialog.getByRole('button', { name: 'Remove line 3' }),
  ).toBeVisible()
  // The dialog, and anything in it that scrolls, holds its content's width.
  const overflowing = await dialog.evaluate((element) =>
    [element, ...element.querySelectorAll('*')]
      .filter(
        (node) =>
          node === element ||
          ['auto', 'scroll'].includes(getComputedStyle(node).overflowX),
      )
      .filter((node) => node.scrollWidth > node.clientWidth)
      .map(
        (node) =>
          `${node.tagName} ${node.className}: ${node.scrollWidth} > ${node.clientWidth}`,
      ),
  )
  expect(overflowing).toEqual([])
})

test('after a lock, no transaction text stays in a page or its vault host, nor is reachable in the main process', async ({
  app,
  home,
}, testInfo) => {
  // Planted before, and long: found past where snapshots used to cut strings.
  const control = `Control ${randomUUID()}`
  await app.evaluate(
    (_electron, value) => {
      Object.assign(globalThis, { residueControl: value })
    },
    `${'-'.repeat(4096)}${control}`,
  )
  const marker = `Residue ${randomUUID()}`
  await home.getByRole('button', { name: 'Add Transaction' }).click()
  const dialog = home.getByRole('dialog', { name: 'New Transaction' })
  await dialog.getByLabel('Description').fill(marker)
  await dialog.getByLabel('Amount').fill('1')
  await dialog.getByRole('button', { name: 'Add Transaction' }).click()
  await expect(rows(home).first()).toContainText(marker)

  const shown = await rendererPid(app)
  const [host] = await vaultHosts(app)
  const locked = await replacedBy(app, () =>
    sidebar(home).getByRole('button', { name: 'Lock' }).click(),
  )
  await expectExited(shown)
  await expectExited(host!)
  await expect(locked.getByLabel('Master password')).toBeVisible()
  expect(await locked.content()).not.toContain(marker)

  // The vault host read the text and has ended; the main process only
  // passed it a port. A heap snapshot collects garbage first, so it holds
  // only what is still reachable. It does not hold the contents of Buffers
  // and other binary arrays; SECURITY_DESIGN says so.
  // Booleans, so a failure does not print a snapshot of many megabytes.
  const snapshot = await mainHeapSnapshot(app, testInfo)
  expect(snapshot.includes(control), 'the control is found').toBe(true)
  expect(snapshot.includes(marker), 'the transaction is reachable').toBe(false)
})
