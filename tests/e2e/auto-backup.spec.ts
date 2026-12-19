import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
} from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { DEMO_PASSWORD } from '../../scripts/seed/demo'
import { deriveHere } from '../../src/main/vault/kdf'
import { Vault } from '../../src/main/vault/vault'
import { FAST } from '../support/vault'
import {
  chooseFile,
  expect,
  expectDialogsAsked,
  expectExited,
  launch,
  ledgerTest as test,
  lockScreen,
  replacedBy,
  saveRecoveryKey,
  sidebar,
  unlock,
  vaultHosts,
} from './fixtures'

/** The folder's backups, oldest first. */
const backups = (folder: string) =>
  readdirSync(folder)
    .filter((name) => name.endsWith('.llbackup'))
    .sort()

/**
 * Turns automatic backups on in a new folder from the bar the first page
 * after an unlock shows, and returns the folder.
 */
async function turnOn(
  app: ElectronApplication,
  home: Page,
  folder: string,
): Promise<string> {
  mkdirSync(folder)
  await home
    .getByRole('region', { name: 'Backup suggestion' })
    .getByRole('button', { name: 'Turn On…' })
    .click()
  const section = home.getByRole('region', { name: 'Automatic Backups' })
  await chooseFile(app, folder)
  await section.getByRole('button', { name: 'Choose Folder…' }).click()
  await expect(section.getByRole('status')).toHaveText(
    /^Last automatic backup: /,
  )
  expect(backups(folder)).toHaveLength(1)
  return folder
}

/** Each account's name and balance. */
const balances = (page: Page) =>
  page.evaluate(async () =>
    (await window.ledger.accounts.list()).map(({ name, balanceCents }) => ({
      name,
      balanceCents,
    })),
  )

test('the backup a lock saves restores on a new computer with every balance', async ({
  app,
  home,
}, testInfo) => {
  const folder = await turnOn(app, home, testInfo.outputPath('backups'))
  const atFirst = await balances(home)
  await sidebar(home).getByRole('button', { name: 'All Transactions' }).click()
  await home.getByRole('button', { name: 'Add Transaction' }).click()
  const dialog = home.getByRole('dialog', { name: 'New Transaction' })
  await dialog.getByLabel('Description').fill('Fake Added Before The Lock')
  await dialog.getByLabel('Amount').fill('12.34')
  await dialog.getByRole('button', { name: 'Add Transaction' }).click()
  await expect(dialog).toBeHidden()
  const atLock = await balances(home)
  expect(atLock).not.toEqual(atFirst)

  const [host] = await vaultHosts(app)
  await replacedBy(app, () =>
    sidebar(home).getByRole('button', { name: 'Lock' }).click(),
  )
  await expectExited(host!)
  const saved = backups(folder)
  expect(saved).toHaveLength(2)

  const fresh = await launch(testInfo.outputPath('fresh-user-data'))
  try {
    const setup = await fresh.firstWindow()
    await setup.getByRole('button', { name: 'Restore from Backup…' }).click()
    const restoring = setup.getByRole('dialog', {
      name: 'Restore from Backup',
    })
    // On a new computer the folder the backup names is not there.
    const moved = testInfo.outputPath('moved.llbackup')
    renameSync(join(folder, saved[1]!), moved)
    rmSync(folder, { recursive: true })
    await chooseFile(fresh, moved)
    await restoring.getByRole('button', { name: 'Choose Backup…' }).click()
    await restoring.getByLabel('Backup password').fill(DEMO_PASSWORD)
    await restoring.getByRole('button', { name: 'Open Backup' }).click()
    await saveRecoveryKey(restoring)
    const restored = await replacedBy(fresh, () =>
      restoring.getByRole('button', { name: 'Restore' }).click(),
    )
    await expect(sidebar(restored)).toBeVisible()
    expect(await balances(restored)).toEqual(atLock)
    await expect(
      restored
        .getByRole('region', { name: 'Backup notice' })
        .getByRole('paragraph'),
    ).toHaveText(
      `Automatic backup not saved: the folder ${folder} is not there.`,
    )
    await expectDialogsAsked(fresh)
  } finally {
    await fresh.close()
  }
})

test('quitting the app saves a backup of the changes since the last', async ({
  app,
  home,
  ledger,
}, testInfo) => {
  const folder = await turnOn(app, home, testInfo.outputPath('backups'))
  await home.evaluate(() =>
    window.ledger.accounts.create({
      name: 'Fake Added Before Quitting',
      type: 'cash',
      currency: 'AUD',
      openingBalanceCents: 0,
    }),
  )
  await app.close()
  const saved = backups(folder)
  expect(saved).toHaveLength(2)
  mkdirSync(testInfo.outputPath('check'))
  const checker = new Vault(testInfo.outputPath('check'), {
    derive: deriveHere,
    kdf: FAST,
  })
  const checked = await checker.checkBackup(
    readFileSync(join(folder, saved[1]!)),
    DEMO_PASSWORD,
  )
  if (!checked.ok) throw new Error(checked.reason)
  checker.discardBackup(checked.staged)
  expect(checked.staged.summary.accounts).toBe(ledger.accounts.length + 1)
})

test('Settings says changes are only on this computer while automatic backups are off', async ({
  app,
  home,
}, testInfo) => {
  const off = 'Changes since your last backup are only on this computer.'
  await sidebar(home).getByRole('button', { name: 'Settings' }).click()
  const section = home.getByRole('region', { name: 'Automatic Backups' })
  const status = section.getByRole('status')
  await expect(status).toHaveText(off)

  const folder = testInfo.outputPath('backups')
  mkdirSync(folder)
  await chooseFile(app, folder)
  await section.getByRole('button', { name: 'Choose Folder…' }).click()
  await expect(status).toHaveText(/^Last automatic backup: /)
  await expect(home.getByText(off)).toBeHidden()

  await section.getByRole('button', { name: 'Turn Off' }).click()
  await expect(status).toHaveText(off)
})

test('the overview reminds while automatic backups are off or the newest is more than 30 days old', async ({
  app,
  home,
}, testInfo) => {
  const reminder = (page: Page) =>
    page.getByRole('region', { name: 'Backup reminder' })
  // Hidden once the page has what the open's backup gave.
  const expectNoReminder = async (page: Page) => {
    await page.evaluate(() => window.ledger.backup.auto())
    await expect(reminder(page)).toBeHidden()
  }
  const lockAndUnlock = async () => {
    const [host] = await vaultHosts(app)
    const locked = await lockScreen(app)
    await expectExited(host!)
    return unlock(app, locked)
  }

  await sidebar(home).getByRole('button', { name: 'Overview' }).click()
  await expect(reminder(home)).toHaveText(/^Automatic backups are off\./)
  await reminder(home).getByRole('button', { name: 'Open Settings' }).click()
  const section = home.getByRole('region', { name: 'Automatic Backups' })
  const folder = testInfo.outputPath('backups')
  mkdirSync(folder)
  await chooseFile(app, folder)
  await section.getByRole('button', { name: 'Choose Folder…' }).click()
  await expect(section.getByRole('status')).toHaveText(
    /^Last automatic backup: /,
  )
  await sidebar(home).getByRole('button', { name: 'Overview' }).click()
  await expectNoReminder(home)

  // The newest backup, which holds the database, as if saved 31 days ago.
  const [saved] = backups(folder)
  const monthAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000)
  utimesSync(join(folder, saved!), monthAgo, monthAgo)
  const later = await lockAndUnlock()
  expect(backups(folder)).toEqual([saved])
  await expect(reminder(later)).toHaveText(
    /^The newest automatic backup is more than 30 days old\./,
  )

  // A change, and the backup the next lock saves.
  await later.evaluate(() =>
    window.ledger.accounts.create({
      name: 'Fake Added Before The Lock',
      type: 'cash',
      currency: 'AUD',
      openingBalanceCents: 0,
    }),
  )
  const backedUp = await lockAndUnlock()
  expect(backups(folder)).toHaveLength(2)
  await expectNoReminder(backedUp)
})
