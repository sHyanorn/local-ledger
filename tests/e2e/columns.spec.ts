// The three tables with a header above rows that scroll: the header stands
// over its columns, and in a narrow window the columns that say what a row
// is stay whole while the others go.
import { writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { chooseFile, expect, ledgerTest, sidebar } from './fixtures'

const WIDTHS = [1100, 900, 640] as const

/** What is wrong with the table's columns: a header off its cells by over a pixel, or a cell cut. */
const faults = (page: Page, name: string, whole: readonly string[]) =>
  page.getByRole('table', { name }).evaluate((table, whole) => {
    // The text's own box: a cell's may hold a button with padding.
    const text = (node: Element) => {
      const range = document.createRange()
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      range.selectNodeContents(walker.nextNode() ?? node)
      return range.getBoundingClientRect()
    }
    const shown = (row: Element, role: string) =>
      [...row.querySelectorAll<HTMLElement>(`[role="${role}"]`)].filter(
        (cell) => cell.offsetParent !== null,
      )
    const [head, ...rows] = [...table.querySelectorAll('[role="row"]')]
    const headers = shown(head!, 'columnheader')
    const found: string[] = []
    if (headers.length < whole.length) found.push('columns missing')
    for (const row of rows.slice(0, 20)) {
      const cells = shown(row, 'cell')
      if (cells.length !== headers.length) found.push('columns differ')
      headers.forEach((header, at) => {
        const label = header.textContent ?? ''
        const cell = cells[at]
        if (!label || !cell?.textContent) return
        const side = label === 'Amount' ? 'right' : 'left'
        const off = text(cell)[side] - text(header)[side]
        if (Math.abs(off) > 1) found.push(`${label} is off by ${off}`)
        if (!whole.includes(label)) return
        const box = cell.getBoundingClientRect()
        if (box.right > innerWidth) found.push(`${label} is out of view`)
        if (
          label === 'Description'
            ? box.width < 100
            : cell.scrollWidth > cell.clientWidth
        )
          found.push(`${label} is cut to ${box.width}`)
      })
    }
    for (const label of whole)
      if (!headers.some((header) => header.textContent === label))
        found.push(`no ${label}`)
    return [...new Set(found)]
  }, whole)

async function check(page: Page, name: string, whole: readonly string[]) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width === 640 ? 480 : 720 })
    expect(await faults(page, name, whole), `${width} wide`).toEqual([])
  }
}

ledgerTest('the transactions, of all accounts and of one', async ({ home }) => {
  const whole = ['Date', 'Description', 'Amount']
  await expect(
    home.getByRole('table', { name: 'Transactions' }).getByRole('row').nth(1),
  ).toBeVisible()
  await check(home, 'Transactions', whole)
  await home.setViewportSize({ width: 1100, height: 720 })
  await sidebar(home)
    .getByRole('button', { name: /^Everyday/ })
    .click()
  await expect(home.getByRole('heading', { name: 'Everyday' })).toBeVisible()
  await check(home, 'Transactions', whole)
})

ledgerTest(
  'the rows to import, of one account and of several',
  async ({ app, home }, testInfo) => {
    const whole = ['Date', 'Description', 'Amount']
    await sidebar(home)
      .getByRole('button', { name: /^Everyday/ })
      .click()
    const rows = Array.from({ length: 40 }, (_, at) => at % 28)
    const one = testInfo.outputPath('one.csv')
    writeFileSync(
      one,
      rows
        .map(
          (day, at) =>
            `${String(day + 1).padStart(2, '0')}/05/2026,-${1000 + at}.50,Fake Market Stall ${at} Newtown NSW,9.00`,
        )
        .join('\n'),
    )
    await chooseFile(app, one)
    await home.getByRole('button', { name: 'Import…' }).click()
    await expect(home.getByText('40 new transactions')).toBeVisible()
    await check(home, 'Rows to import', whole)
    // Five rows fit below the summary, with the page scrolled to them, and
    // the button that imports them stays in view.
    const table = home.getByRole('table', { name: 'Rows to import' })
    await table.locator('.rows').evaluate((node) => node.scrollIntoView(false))
    const room = await table.locator('.rows').evaluate((node) => {
      const rows = node.getBoundingClientRect()
      const page = node.closest('.content')!.getBoundingClientRect()
      const bar = node.closest('.content')!.querySelector('.toolbar')!
      return (
        Math.min(rows.bottom, page.bottom) -
        Math.max(rows.top, bar.getBoundingClientRect().bottom)
      )
    })
    expect(room).toBeGreaterThanOrEqual(5 * 35)
    await expect(
      home.getByRole('button', { name: 'Import 40 Transactions' }),
    ).toBeInViewport({ ratio: 1 })
    // A longer description takes two lines in the smallest window, whole: no
    // third line, and neither wider than the cell nor reaching past the row.
    // A font's glyph box can be higher than its line, so what is measured is
    // the baseline and the depth below it that letters reach.
    const descriptions = await table
      .locator('.rows .description')
      .evaluateAll((cells) =>
        cells.map((cell) => {
          const range = document.createRange()
          range.selectNodeContents(cell)
          const lines = [...range.getClientRects()]
          const box = cell.getBoundingClientRect()
          const style = getComputedStyle(cell)
          const context = document.createElement('canvas').getContext('2d')!
          context.font = `${style.fontSize} ${style.fontFamily}`
          const {
            fontBoundingBoxDescent: deep,
            actualBoundingBoxDescent: ink,
          } = context.measureText('gjpqy')
          return {
            text: cell.textContent,
            lines: new Set(lines.map(({ top }) => Math.round(top))).size,
            // From the lowest ink of the last line to the end of the cell.
            below:
              box.bottom -
              (Math.max(...lines.map(({ bottom }) => bottom)) - deep + ink),
            beside: box.right - Math.max(...lines.map(({ right }) => right)),
            scrollHeight: cell.scrollHeight,
            clientHeight: cell.clientHeight,
            font: context.font,
          }
        }),
      )
    expect(descriptions.length).toBeGreaterThan(0)
    expect(descriptions.some(({ lines }) => lines === 2)).toBe(true)
    // The numbers show in a failure, which so far only one system had.
    expect(
      descriptions.filter(
        ({ lines, below, beside }) => lines > 2 || below < 0 || beside < -1,
      ),
    ).toEqual([])
    await home.setViewportSize({ width: 1100, height: 720 })
    await home.getByRole('button', { name: 'Cancel' }).click()

    const several = testInfo.outputPath('several.csv')
    writeFileSync(
      several,
      [
        'Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial',
        ...rows.map(
          (day, at) =>
            `000${at % 2},${String(day + 1).padStart(2, '0')}/05/2026,Fake Market Stall ${at},${1000 + at}.50,,9.00,,`,
        ),
      ].join('\n'),
    )
    await chooseFile(app, several)
    await home.getByRole('button', { name: 'Import…' }).click()
    const accounts = home.getByRole('group', { name: 'Accounts' })
    await accounts
      .getByRole('combobox')
      .first()
      .selectOption({ label: 'Everyday' })
    await accounts
      .getByRole('combobox')
      .last()
      .selectOption({ label: 'Savings' })
    await expect(home.getByText('40 new transactions')).toBeVisible()
    await check(home, 'Rows to import', whole)
  },
)

ledgerTest('the schedules', async ({ home }) => {
  await home.evaluate(async () => {
    const [account] = await window.ledger.accounts.list()
    await window.ledger.schedules.create({
      accountId: account!.id,
      description: 'Fake Rent',
      amountCents: -210_000,
      categoryId: null,
      notes: '',
      unit: 'month',
      every: 1,
      firstDate: '2030-01-31',
      endDate: null,
      times: null,
    })
  })
  await sidebar(home).getByRole('button', { name: 'Scheduled' }).click()
  await expect(home.getByText('Fake Rent')).toBeVisible()
  await check(home, 'Schedules', ['Description', 'Next', 'Amount'])
})
