import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import {
  chooseFile,
  expect,
  expectExited,
  ledgerTest,
  mainHeapSnapshot,
  rendererPid,
  replacedBy,
  sidebar,
  unlock,
  vaultHosts,
} from './fixtures'

const sample = (name: string) => resolve(__dirname, '../fixtures/csv', name)

const everydayId = (page: Page) =>
  page.evaluate(async () => {
    const accounts = await window.ledger.accounts.list()
    return accounts.find((account) => account.name === 'Everyday')!.id
  })

ledgerTest(
  'imports a file through the open dialog, and undoes it',
  async ({ app, home }) => {
    await chooseFile(app, null)
    expect(await home.evaluate(() => window.ledger.imports.open())).toEqual({
      ok: false,
      reason: 'cancelled',
    })

    await chooseFile(app, sample('anz.csv'))
    const accountId = await everydayId(home)
    const result = await home.evaluate(async (accountId) => {
      const { imports } = window.ledger
      const opened = await imports.open()
      if (!opened.ok) return opened
      const request = {
        id: opened.file.id,
        encoding: opened.file.encoding,
        mapping: opened.file.mapping!,
        targets: [{ key: '', accountId }],
      }
      const preview = await imports.preview(request)
      if (!preview.ok) return preview
      const committed = await imports.commit(
        request,
        preview.preview.rows.map((row) => row.index),
        [],
      )
      const batches = await imports.batches()
      const undone = await imports.undo(batches[0]!.id)
      return {
        file: { name: opened.file.fileName, template: opened.file.template },
        statuses: preview.preview.rows.map((row) => row.status),
        committed,
        batches: batches.map(({ fileName, count, edited }) => ({
          fileName,
          count,
          edited,
        })),
        undone,
        after: await imports.batches(),
      }
    }, accountId)
    expect(result).toEqual({
      file: { name: 'anz.csv', template: 'anz' },
      statuses: ['new', 'new', 'new'],
      committed: {
        ok: true,
        id: expect.any(Number),
        count: 3,
        paired: 0,
        balances: [],
      },
      batches: [{ fileName: 'anz.csv', count: 3, edited: 0 }],
      undone: { ok: true, count: 3, kept: 0 },
      after: [],
    })
  },
)

ledgerTest(
  'a lock drops the file waiting to be imported',
  async ({ app, home }) => {
    await chooseFile(app, sample('anz.csv'))
    const accountId = await everydayId(home)
    const request = await home.evaluate(async (accountId) => {
      const opened = await window.ledger.imports.open()
      if (!opened.ok) throw new Error(opened.reason)
      return {
        id: opened.file.id,
        encoding: opened.file.encoding,
        mapping: opened.file.mapping!,
        targets: [{ key: '', accountId }],
      }
    }, accountId)

    const locked = await replacedBy(app, () =>
      sidebar(home).getByRole('button', { name: 'Lock' }).click(),
    )
    const unlocked = await unlock(app, locked)
    expect(
      await unlocked.evaluate(
        (request) => window.ledger.imports.preview(request),
        request,
      ),
    ).toEqual({
      ok: false,
      reason: 'not-found',
    })
  },
)

ledgerTest(
  'imports through the page, then undoes the import from Settings',
  async ({ app, home }) => {
    const nav = sidebar(home)
    await chooseFile(app, sample('westpac.csv'))
    await nav.getByRole('button', { name: /^Everyday/ }).click()
    await home.getByRole('button', { name: 'Import…' }).click()
    await expect(
      home.getByRole('heading', { name: 'Import westpac.csv' }),
    ).toBeVisible()

    // Nothing imports until an account takes some rows.
    const importButton = home.getByRole('button', { name: /^Import\b/ }).last()
    await expect(importButton).toBeDisabled()
    await home
      .getByRole('group', { name: 'Accounts' })
      .getByRole('combobox')
      .first()
      .selectOption({ label: 'Everyday' })
    const table = home.getByRole('table', { name: 'Rows to import' })
    await expect(table.getByRole('row')).toHaveCount(3)
    await expect(home.getByText('2 new transactions')).toBeVisible()

    // A row left unticked stays out.
    await table
      .getByRole('checkbox', { name: 'Import DEPOSIT FAKE EMPLOYER PTY LTD' })
      .uncheck()
    await home.getByRole('button', { name: 'Import 1 Transaction' }).click()
    await expect(home.getByRole('heading', { name: 'Everyday' })).toBeVisible()
    await home.getByRole('searchbox', { name: 'Search' }).fill('FAKE')
    const list = home.getByRole('table', { name: 'Transactions' })
    await expect(
      list.getByRole('row').filter({ hasText: 'FAKE MARKET STALL SYDNEY AU' }),
    ).toHaveCount(1)
    await expect(
      list.getByRole('row').filter({ hasText: 'DEPOSIT FAKE EMPLOYER' }),
    ).toHaveCount(0)

    await nav.getByRole('button', { name: 'Settings' }).click()
    await home.getByRole('button', { name: 'Undo…' }).click()
    const confirm = home.getByRole('alertdialog', { name: 'Undo Import?' })
    await expect(confirm).toContainText(
      '1 transaction from “westpac.csv” will be deleted.',
    )
    await confirm.getByRole('button', { name: 'Undo Import' }).click()
    await expect(home.getByRole('heading', { name: 'Imports' })).toHaveCount(0)
    await nav.getByRole('button', { name: /^Everyday/ }).click()
    await home.getByRole('searchbox', { name: 'Search' }).fill('FAKE')
    await expect(home.getByText('No matching transactions')).toBeVisible()
  },
)

ledgerTest(
  'counts the possible duplicates left out, and asks before importing without them',
  async ({ app, home }, testInfo) => {
    const accountId = await everydayId(home)
    await home.evaluate(async (accountId) => {
      await window.ledger.transactions.create({
        accountId,
        date: '2026-05-12',
        amountCents: -437,
        description: 'Fake Coffee',
        categoryId: null,
        notes: '',
        lines: [],
      })
    }, accountId)
    const path = testInfo.outputPath('bus.csv')
    writeFileSync(
      path,
      '13/05/2026,-4.37,Fake Bus Fare,100.00\n13/05/2026,-20.00,Fake Meal,100.00\n',
    )
    await chooseFile(app, path)
    await sidebar(home)
      .getByRole('button', { name: /^Everyday/ })
      .click()
    await home.getByRole('button', { name: 'Import…' }).click()
    await expect(
      home.getByText('1 possible duplicate not selected · -$4.37'),
    ).toBeVisible()
    // The transaction it resembles, with its amount.
    await expect(
      home
        .getByRole('table', { name: 'Rows to import' })
        .getByText('12 May 2026 · Fake Coffee · -$4.37'),
    ).toBeVisible()

    await home.getByRole('button', { name: 'Import 1 Transaction' }).click()
    const confirm = home.getByRole('alertdialog', {
      name: 'Skip Possible Duplicates?',
    })
    await expect(confirm).toContainText(
      '1 possible duplicate (-$4.37) will not be imported.',
    )
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await expect(confirm).toBeHidden()

    await home.getByRole('button', { name: 'Import 1 Transaction' }).click()
    await confirm.getByRole('button', { name: 'Import 1 Transaction' }).click()
    await expect(home.getByText('Imported 1 transaction.')).toBeVisible()
  },
)

ledgerTest(
  'compares the ledger’s balance with the one a bank file states, and one typed on the account page',
  async ({ app, home }, testInfo) => {
    await sidebar(home).getByRole('button', { name: 'Add Account' }).click()
    const account = home.getByRole('dialog', { name: 'New Account' })
    await account.getByLabel('Name').fill('Fake Statement')
    await account.getByLabel('Opening balance').fill('100')
    await account.getByRole('button', { name: 'Add Account' }).click()
    await expect(
      home.getByRole('heading', { name: 'Fake Statement' }),
    ).toBeVisible()

    // Newest first, with the balance after each row.
    const path = testInfo.outputPath('statement.csv')
    writeFileSync(
      path,
      '14/05/2026,-20.00,Fake Grocer,74.50\n13/05/2026,-5.50,Fake Cafe,94.50\n',
    )
    await chooseFile(app, path)
    await home.getByRole('button', { name: 'Import…' }).click()
    await home
      .getByRole('table', { name: 'Rows to import' })
      .getByRole('checkbox', { name: 'Import Fake Grocer' })
      .uncheck()
    await home.getByRole('button', { name: 'Import 1 Transaction' }).click()
    await expect(
      home.getByText(
        'Imported 1 transaction. The balance on 14 May 2026 is $94.50, $20.00 more than the bank’s.',
      ),
    ).toBeVisible()

    await home.getByRole('button', { name: 'Check Balance…' }).click()
    const check = home.getByRole('dialog', { name: 'Check Balance' })
    await check.getByRole('button', { name: 'Check' }).click()
    await expect(check.getByRole('alert')).toHaveText(
      'Enter the balance as an amount, such as 1250.00.',
    )
    await check.getByLabel('Bank balance').fill('94.50')
    await check.getByLabel('Date').fill('2026-05-13')
    await check.getByRole('button', { name: 'Check' }).click()
    await expect(check).toBeHidden()
    await expect(
      home.getByText('The balance on 13 May 2026 matches the bank’s: $94.50.'),
    ).toBeVisible()
  },
)

ledgerTest(
  'offers the opening balance of an older file imported after a newer one',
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

    await open('newer.csv', '02/06/2026,-20.00,Fake Grocer,74.50\n')
    await home
      .getByRole('checkbox', {
        name: 'Set the opening balance to $94.50 so the balance matches the bank’s',
      })
      .check()
    await home.getByRole('button', { name: 'Import 1 Transaction' }).click()
    await expect(heading).toBeVisible()

    await open('older.csv', '13/05/2026,-5.50,Fake Cafe,94.50\n')
    const opening = home.getByRole('checkbox', {
      name: 'Change the opening balance from $94.50 to $100.00 so the balance matches the bank’s',
    })
    await expect(opening).not.toBeChecked()
    await expect(
      home.getByText(
        'The balance on 13 May 2026 is $89.00, $5.50 less than the bank’s.',
      ),
    ).toBeVisible()
    await opening.check()
    await expect(
      home.getByText('The balance on 13 May 2026 matches the bank’s: $94.50.'),
    ).toBeVisible()
    await home.getByRole('button', { name: 'Import 1 Transaction' }).click()
    await expect(heading).toBeVisible()
    await expect(home.getByText('Checked to 2 June 2026.')).toBeVisible()
  },
)

ledgerTest(
  'shows the balance check before the import, and offers a new account the bank’s opening balance',
  async ({ app, home }, testInfo) => {
    await sidebar(home).getByRole('button', { name: 'Add Account' }).click()
    const account = home.getByRole('dialog', { name: 'New Account' })
    await account.getByLabel('Name').fill('Fake Statement')
    await account.getByRole('button', { name: 'Add Account' }).click()
    await expect(
      home.getByRole('heading', { name: 'Fake Statement' }),
    ).toBeVisible()
    const rows = home.getByRole('table', { name: 'Rows to import' })
    const opening = home.getByRole('checkbox', {
      name: /^Set the opening balance/,
    })

    // Newest first, from $100.00 before its first row.
    const first = testInfo.outputPath('first.csv')
    writeFileSync(
      first,
      '14/05/2026,-20.00,Fake Grocer,74.50\n13/05/2026,-5.50,Fake Cafe,94.50\n',
    )
    await chooseFile(app, first)
    await home.getByRole('button', { name: 'Import…' }).click()
    await expect(
      home.getByText(
        'The balance on 14 May 2026 is -$25.50, $100.00 less than the bank’s.',
      ),
    ).toBeVisible()
    await expect(opening).toHaveAccessibleName(
      'Set the opening balance to $100.00 so the balance matches the bank’s',
    )
    await expect(opening).not.toBeChecked()
    await rows.getByRole('checkbox', { name: 'Import Fake Grocer' }).uncheck()
    await expect(
      home.getByText(
        'The balance on 14 May 2026 is -$5.50, $80.00 less than the bank’s.',
      ),
    ).toBeVisible()
    await opening.check()
    await expect(
      home.getByText(
        'The balance on 14 May 2026 is $94.50, $20.00 more than the bank’s.',
      ),
    ).toBeVisible()
    await rows.getByRole('checkbox', { name: 'Import Fake Grocer' }).check()
    await expect(
      home.getByText('The balance on 14 May 2026 matches the bank’s: $74.50.'),
    ).toBeVisible()
    await home.getByRole('button', { name: 'Import 2 Transactions' }).click()
    await expect(
      home.getByText(
        'Imported 2 transactions. The balance on 14 May 2026 matches the bank’s: $74.50.',
      ),
    ).toBeVisible()
    await home.getByRole('button', { name: 'Edit Account…' }).click()
    const edit = home.getByRole('dialog', { name: 'Edit Account' })
    await expect(edit.getByLabel('Opening balance')).toHaveValue('100.00')
    await edit.getByRole('button', { name: 'Cancel' }).click()

    // The fare on 16 May looks like the one on 13 May, so it starts unselected.
    const second = testInfo.outputPath('second.csv')
    writeFileSync(
      second,
      '16/05/2026,-5.50,Fake Cafe,66.00\n15/05/2026,-3.00,Fake Bakery,71.50\n',
    )
    await chooseFile(app, second)
    await home.getByRole('button', { name: 'Import…' }).click()
    await expect(
      home.getByText(
        'The balance on 16 May 2026 is $71.50, $5.50 more than the bank’s.',
      ),
    ).toBeVisible()
    await expect(opening).toHaveCount(0)
    await rows.getByRole('checkbox', { name: 'Import Fake Cafe' }).check()
    await expect(
      home.getByText('The balance on 16 May 2026 matches the bank’s: $66.00.'),
    ).toBeVisible()
    await home.getByRole('button', { name: 'Import 2 Transactions' }).click()
    await expect(
      home.getByText(
        'Imported 2 transactions. The balance on 16 May 2026 matches the bank’s: $66.00.',
      ),
    ).toBeVisible()
  },
)

ledgerTest(
  'lists the transaction doubled in the ledger while the balance differs',
  async ({ app, home }, testInfo) => {
    await sidebar(home).getByRole('button', { name: 'Add Account' }).click()
    const account = home.getByRole('dialog', { name: 'New Account' })
    await account.getByLabel('Name').fill('Fake Statement')
    await account.getByLabel('Opening balance').fill('200')
    await account.getByRole('button', { name: 'Add Account' }).click()
    const heading = home.getByRole('heading', { name: 'Fake Statement' })
    await expect(heading).toBeVisible()
    const id = Number(
      await home.evaluate(async () => {
        const accounts = await window.ledger.accounts.list()
        return accounts.find(({ name }) => name === 'Fake Statement')?.id
      }),
    )
    // One purchase entered twice, and the bakery not at all.
    await home.evaluate(async (accountId) => {
      for (const notes of ['', 'again'])
        await window.ledger.transactions.create({
          accountId,
          date: '2026-05-14',
          amountCents: -7585,
          description: 'Fake Grocer',
          categoryId: null,
          notes,
          lines: [],
        })
    }, id)

    const path = testInfo.outputPath('may.csv')
    writeFileSync(
      path,
      '14/05/2026,-75.85,Fake Grocer,124.15\n15/05/2026,-12.00,Fake Bakery,112.15\n',
    )
    await chooseFile(app, path)
    await home.getByRole('button', { name: 'Import…' }).click()
    await expect(
      home.getByText(
        'The balance on 15 May 2026 is $36.30, $75.85 less than the bank’s.',
      ),
    ).toBeVisible()
    const group = home.getByRole('group').filter({
      hasText: '1 transaction in the ledger matches no row of the file',
    })
    await expect(group.getByRole('listitem')).toHaveText([
      '14 May 2026 · Fake Grocer · -$75.85',
    ])
    // Selected, the likely duplicate no longer answers for its match.
    await home.getByRole('checkbox', { name: 'Import Fake Grocer' }).check()
    await expect(
      home.getByText('2 transactions in the ledger match no row of the file'),
    ).toBeVisible()
    await home.getByRole('checkbox', { name: 'Import Fake Grocer' }).uncheck()
    await home.getByRole('button', { name: 'Cancel' }).click()

    await expect(heading).toBeVisible()
    await home.evaluate(async (accountId) => {
      const { rows } = await window.ledger.transactions.page({ accountId }, 10)
      const double = rows.find(({ notes }) => notes === 'again')
      if (double) await window.ledger.transactions.delete(double.id)
    }, id)
    await chooseFile(app, path)
    await home.getByRole('button', { name: 'Import…' }).click()
    await expect(
      home.getByText('The balance on 15 May 2026 matches the bank’s: $112.15.'),
    ).toBeVisible()
    await expect(home.getByText(/no row of the file/)).toHaveCount(0)
  },
)

ledgerTest(
  'says why a file cannot be imported',
  async ({ app, home }, testInfo) => {
    const broken = testInfo.outputPath('broken.csv')
    writeFileSync(broken, '01/05/2026,"-1.00,Fake\n')
    await chooseFile(app, broken)
    await home.getByRole('button', { name: 'Import…' }).click()
    const alert = home.getByRole('alertdialog', { name: 'Can’t Import File' })
    await expect(alert).toBeVisible()
    await expect(alert).toContainText('The file could not be read as CSV.')
    await alert.getByRole('button', { name: 'OK' }).click()

    // Only a regular file is read.
    await chooseFile(app, testInfo.outputDir)
    await home.getByRole('button', { name: 'Import…' }).click()
    await expect(alert).toContainText('The file could not be opened.')
    await alert.getByRole('button', { name: 'OK' }).click()
  },
)

ledgerTest(
  'after a lock, the vault host that read the files has ended, and no imported or waiting file text is reachable in the main process',
  async ({ app, home }, testInfo) => {
    const control = `Control ${randomUUID()}`
    await app.evaluate(
      (_electron, value) => {
        Object.assign(globalThis, { residueControl: value })
      },
      `${'-'.repeat(4096)}${control}`,
    )
    const imported = `Imported ${randomUUID()}`
    const waiting = `Waiting ${randomUUID()}`
    const file = (name: string, description: string) => {
      const path = testInfo.outputPath(name)
      writeFileSync(path, `01/05/2026,"-1.00","${description}"\n`)
      return path
    }
    const accountId = await everydayId(home)
    const open = async (path: string) => {
      await chooseFile(app, path)
      return home.evaluate(async (accountId) => {
        const opened = await window.ledger.imports.open()
        if (!opened.ok) throw new Error(opened.reason)
        return {
          id: opened.file.id,
          encoding: opened.file.encoding,
          mapping: opened.file.mapping!,
          targets: [{ key: '', accountId }],
        }
      }, accountId)
    }
    const request = await open(file('imported.csv', imported))
    const committed = await home.evaluate(async (request) => {
      const { imports } = window.ledger
      await imports.preview(request)
      return {
        result: await imports.commit(request, [0], []),
        batches: (await imports.batches()).length,
      }
    }, request)
    expect(committed).toMatchObject({
      result: { ok: true, count: 1 },
      batches: 1,
    })
    await open(file('waiting.csv', waiting))

    const shown = await rendererPid(app)
    const [host] = await vaultHosts(app)
    const locked = await replacedBy(app, () =>
      sidebar(home).getByRole('button', { name: 'Lock' }).click(),
    )
    await expectExited(shown)
    await expectExited(host!)
    await expect(locked.getByLabel('Master password')).toBeVisible()

    const snapshot = await mainHeapSnapshot(app, testInfo)
    expect(snapshot.includes(control), 'the control is found').toBe(true)
    expect(snapshot.includes(imported), 'imported text is reachable').toBe(
      false,
    )
    expect(snapshot.includes(waiting), 'waiting text is reachable').toBe(false)
  },
)

ledgerTest(
  'a CSV file dropped on the window opens in the import page',
  async ({ home }) => {
    const text = readFileSync(sample('commbank.csv'), 'utf8')
    const drop = (name: string, content: string | number) =>
      home.evaluate(
        ([name, content]) => {
          const bytes =
            typeof content === 'number'
              ? new Uint8Array(content)
              : new TextEncoder().encode(content)
          const transfer = new DataTransfer()
          transfer.items.add(new File([bytes], name, { type: 'text/csv' }))
          const target = document.querySelector('.ledger')!
          for (const type of ['dragenter', 'dragover', 'drop']) {
            target.dispatchEvent(
              new DragEvent(type, {
                dataTransfer: transfer,
                bubbles: true,
                cancelable: true,
              }),
            )
          }
        },
        [name, content] as const,
      )

    // Over the limit: refused in the page, and by the main process too.
    await drop('huge.csv', 10 * 1024 * 1024 + 1)
    await expect(home.getByRole('region', { name: 'Notice' })).toContainText(
      'larger than 10 MB',
    )
    expect(
      await home.evaluate(() =>
        window.ledger.imports
          .drop('huge.csv', new Uint8Array(10 * 1024 * 1024 + 1))
          .catch((error: Error) => error.message),
      ),
    ).toMatch(/invalid-argument/)

    await drop('../../dropped bank.csv', text)
    await expect(
      home.getByRole('heading', { name: 'Import dropped bank.csv' }),
    ).toBeVisible()
  },
)

ledgerTest(
  'an OFX file imports through the same page, and only once',
  async ({ app, home }) => {
    // A new account, so no seeded transaction is a likely duplicate.
    await sidebar(home).getByRole('button', { name: 'Add Account' }).click()
    const dialog = home.getByRole('dialog', { name: 'New Account' })
    await dialog.getByLabel('Name').fill('Fake Bank')
    await dialog.getByRole('button', { name: 'Add Account' }).click()
    await expect(home.getByRole('heading', { name: 'Fake Bank' })).toBeVisible()

    const ofx = resolve(__dirname, '../fixtures/ofx/bank-102.ofx')
    await chooseFile(app, ofx)
    await home.getByRole('button', { name: 'Import…' }).click()
    await expect(
      home.getByRole('heading', { name: 'Import bank-102.ofx' }),
    ).toBeVisible()
    await expect(home.getByText('OFX format')).toBeVisible()
    await expect(home.getByRole('button', { name: 'Columns…' })).toHaveCount(0)
    await expect(home.getByText('8 new transactions')).toBeVisible()
    // The statement's closing balance.
    await expect(
      home.getByText(
        'The balance on 31 May 2026 matches the bank’s: $2,268.75.',
      ),
    ).toBeVisible()
    await home.getByRole('button', { name: 'Import 8 Transactions' }).click()
    await expect(
      home.getByText(
        'Imported 8 transactions. The balance on 31 May 2026 matches the bank’s: $2,268.75.',
      ),
    ).toBeVisible()
    await expect(home.getByRole('heading', { name: 'Fake Bank' })).toBeVisible()
    await expect(
      home.getByRole('table', { name: 'Transactions' }).getByText('CAFÉ FAKE'),
    ).toBeVisible()

    await chooseFile(app, ofx)
    await home.getByRole('button', { name: 'Import…' }).click()
    await expect(
      home.getByText('0 new transactions · 8 rows already imported'),
    ).toBeVisible()
    await expect(
      home.getByRole('button', { name: /^Import\b/ }).last(),
    ).toBeDisabled()
  },
)

ledgerTest(
  'a long file previews only the rows in view, and every row stays reachable',
  async ({ app, home }, testInfo) => {
    const path = testInfo.outputPath('long.csv')
    const lines = Array.from(
      { length: 3000 },
      (_, index) =>
        `${String((index % 28) + 1).padStart(2, '0')}/03/2025,-1.${String(index % 100).padStart(2, '0')},Fake Long ${index},100.00`,
    )
    writeFileSync(path, `${lines.join('\n')}\n`)
    await chooseFile(app, path)
    await home.getByRole('button', { name: 'Import…' }).click()
    await home
      .locator('label.inline-field select')
      .selectOption({ label: 'Everyday' })
    const table = home.getByRole('table', { name: 'Rows to import' })
    await expect(table).toHaveAttribute('aria-rowcount', '3001')
    await expect(
      home.getByRole('button', { name: 'Import 3,000 Transactions' }),
    ).toBeVisible()
    // Far fewer rows are drawn than the file holds.
    const drawn = await table.locator('.rows [role=row]').count()
    expect(drawn).toBeGreaterThan(10)
    expect(drawn).toBeLessThan(200)

    // The last row is reached by scrolling, and its box works.
    await table.locator('.rows').evaluate((list) => {
      list.scrollTop = list.scrollHeight
    })
    const last = table.getByRole('checkbox', { name: 'Import Fake Long 2999' })
    await expect(last).toBeChecked()
    await expect(
      last.locator('xpath=ancestor::*[@role="row"]'),
    ).toHaveAttribute('aria-rowindex', '3001')
    await last.uncheck()
    await expect(
      home.getByRole('button', { name: 'Import 2,999 Transactions' }),
    ).toBeVisible()
  },
)

ledgerTest(
  'the column wizard reads amounts with a decimal comma when asked',
  async ({ app, home }, testInfo) => {
    const path = testInfo.outputPath('decimal-comma.csv')
    writeFileSync(
      path,
      '03/05/2026;-12,50;Fake Comma Bakery\n04/05/2026;1.250,00 €;Fake Comma Pay\n',
    )
    await chooseFile(app, path)
    await home.getByRole('button', { name: 'Import…' }).click()
    await home
      .locator('label.inline-field select')
      .selectOption({ label: 'Everyday' })
    const summary = home.locator('.import-summary')
    await expect(summary).toHaveText('0 new transactions · 2 rows not readable')
    await home.getByLabel('Amounts use a decimal comma').check()
    await expect(summary).toHaveText('2 new transactions')
    const table = home.getByRole('table', { name: 'Rows to import' })
    await expect(table).toContainText('1,250.00')
  },
)

ledgerTest(
  'undoing an import keeps the rows a later import also held, and says so',
  async ({ home }) => {
    // Two overlapping files, imported as the import view would.
    const counts = await home.evaluate(async () => {
      const { accounts, imports } = window.ledger
      const everyday = (await accounts.list()).find(
        (account) => account.name === 'Everyday',
      )!
      const bring = async (name: string, days: number[]) => {
        const lines = days.map(
          (day) => `2031-02-0${day},-${day}.00,FAKE UNDO ${day}`,
        )
        const opened = await imports.drop(
          name,
          new TextEncoder().encode(
            ['Date,Amount,Description', ...lines].join('\n'),
          ),
        )
        if (!opened.ok) throw new Error(opened.reason)
        const request = {
          id: opened.file.id,
          encoding: opened.file.encoding,
          mapping: opened.file.mapping!,
          targets: [{ key: '', accountId: everyday.id }],
        }
        const preview = await imports.preview(request)
        if (!preview.ok) throw new Error(preview.reason)
        const done = await imports.commit(
          request,
          preview.preview.rows
            .filter((row) => row.status === 'new')
            .map((row) => row.index),
          [],
        )
        if (!done.ok) throw new Error(done.reason)
        return done.count
      }
      return [
        await bring('first.csv', [1, 2, 3]),
        await bring('second.csv', [2, 3, 4]),
      ]
    })
    expect(counts).toEqual([3, 1])

    const nav = sidebar(home)
    await nav.getByRole('button', { name: 'Settings' }).click()
    const imports = home.getByRole('region', { name: 'Imports' })
    await imports
      .getByRole('listitem')
      .filter({ hasText: 'first.csv' })
      .getByRole('button', { name: 'Undo…' })
      .click()
    const confirm = home.getByRole('alertdialog', { name: 'Undo Import?' })
    await expect(confirm).toContainText(
      '1 transaction from “first.csv” will be deleted. 2 others stay, because a later import also contained them.',
    )
    await confirm.getByRole('button', { name: 'Undo Import' }).click()
    await expect(
      imports.getByRole('listitem').filter({ hasText: 'second.csv' }),
    ).toContainText('3 transactions')
    await expect(imports.getByRole('listitem')).toHaveCount(1)

    await nav.getByRole('button', { name: /^Everyday/ }).click()
    await home.getByRole('searchbox', { name: 'Search' }).fill('FAKE UNDO')
    const list = home.getByRole('table', { name: 'Transactions' })
    await expect(
      list.getByRole('row').filter({ hasText: 'FAKE UNDO' }),
    ).toHaveCount(3)
    await expect(
      list.getByRole('row').filter({ hasText: 'FAKE UNDO 1' }),
    ).toHaveCount(0)
  },
)
