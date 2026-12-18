import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { DEMO_PASSWORD } from '../../scripts/seed/demo'
import { matchKey } from '../../src/main/ledger/match-key'
import { deriveHere, encodePassword } from '../../src/main/vault/kdf'
import { openKey } from '../../src/main/vault/keys'
import { newRecoveryKey, readRecovery } from '../../src/main/vault/recovery'
import { Vault } from '../../src/main/vault/vault'
import { parseVaultFile } from '../../src/main/vault/vault-file'
import { readRecoveryKey } from '../../src/shared/recovery-key'
import { appProcesses, encoded, scanProcesses } from '../support/memory'
import type { Needles, ProcessScan } from '../support/memory'
import { FAST } from '../support/vault'
import {
  cancelForm,
  chooseFile,
  createVault,
  expect,
  expectExited,
  ledgerTest as test,
  rendererPid,
  replacedBy,
  saveRecoveryKey,
  saveTo,
  test as setupTest,
  sidebar,
  vaultHosts,
} from './fixtures'

// Reads the memory of every process of the app, unlocked and after a lock,
// prints what each holds, and checks where the ledger's texts and key are
// found. Text that Playwright sends to a page crosses the main process, so
// the texts counted reach the app as a user's would: typed key by key, read
// from a file, or read from the seeded vault. The page sends back only
// counts. The recovery key typed on the locked page is the seeded vault's;
// a new one shown in Settings is read back one character code at a time.
const RECOVERY_KEY = newRecoveryKey()
test.use({ seedRecoveryKey: RECOVERY_KEY })

test('the main process holds no ledger data or key but typed text and a page printed to PDF, and after a lock no other process holds any', async ({
  app,
  page,
  ledger,
  userData,
}, testInfo) => {
  test.setTimeout(600_000)
  // On Windows the process Playwright starts is the main process's parent.
  const mainPid = await app.evaluate(() => process.pid)

  // The recovery key, typed and checked; the dialog then closes, with a
  // new page.
  await page.getByRole('button', { name: 'Use Recovery Key…' }).click()
  const recovering = page.getByRole('dialog', { name: 'Use Recovery Key' })
  await recovering
    .getByLabel('Recovery key', { exact: true })
    .pressSequentially(RECOVERY_KEY)
  await recovering.getByRole('button', { name: 'Continue' }).click()
  await expect(recovering.getByLabel('New master password')).toBeVisible()
  const relocked = await cancelForm(app, recovering)

  await relocked.getByLabel('Master password').pressSequentially(DEMO_PASSWORD)
  const opened = await replacedBy(app, () =>
    relocked.getByRole('button', { name: 'Unlock' }).click(),
  )
  // Automatic backups on, so the host that ends at the lock saves one.
  await sidebar(opened).getByRole('button', { name: 'Settings' }).click()
  const backups = testInfo.outputPath('backups')
  mkdirSync(backups)
  await chooseFile(app, backups)
  const automatic = opened.getByRole('region', { name: 'Automatic Backups' })
  await automatic.getByRole('button', { name: 'Choose Folder…' }).click()
  await expect(automatic.getByRole('status')).toHaveText(
    /^Last automatic backup: /,
  )
  // A new recovery key, shown; the dialog closes without it.
  await opened.getByRole('button', { name: 'New Recovery Key…' }).click()
  const shownKey = await readKey(opened)
  const home = await cancelForm(app, opened)
  await sidebar(home).getByRole('button', { name: 'All Transactions' }).click()

  // Counted by their random part, which the app's lower-case copies keep.
  const typed = randomUUID()
  await home.getByRole('button', { name: 'Add Transaction' }).click()
  const dialog = home.getByRole('dialog', { name: 'New Transaction' })
  await dialog.getByLabel('Description').pressSequentially(`Typed ${typed}`)
  await dialog.getByLabel('Amount').fill('1')
  await dialog.getByRole('button', { name: 'Add Transaction' }).click()
  await expect(dialog).toBeHidden()

  // The printed row is alone in its month, so the PDF of that month, which
  // the main process prints, holds no other text counted.
  const imported = randomUUID()
  const printed = randomUUID()
  const csv = testInfo.outputPath('import.csv')
  writeFileSync(
    csv,
    `01/05/2026,"-1.00","Imported ${imported}"\n15/01/2019,"-1.00","Printed ${printed}"\n`,
  )
  await chooseFile(app, csv)
  const count = await home.evaluate(async () => {
    const { accounts, imports } = window.ledger
    const account = (await accounts.list()).find(
      ({ name }) => name === 'Everyday',
    )
    const opened = await imports.open()
    if (!account || !opened.ok) return 'not opened'
    const request = {
      id: opened.file.id,
      encoding: opened.file.encoding,
      mapping: opened.file.mapping!,
      targets: [{ key: '', accountId: account.id }],
    }
    await imports.preview(request)
    const committed = await imports.commit(request, [0, 1], [])
    return committed.ok ? committed.count : committed.reason
  })
  expect(count).toBe(2)
  const before = appProcesses(mainPid).map(({ pid }) => pid)
  await saveTo(app, testInfo.outputPath('statement.pdf'))
  expect(
    await home.evaluate(() =>
      window.ledger.export.save('2019-01', 'AUD', 'pdf'),
    ),
  ).toEqual({ ok: true })
  // Printing runs in processes of its own, which end once it is done.
  await expect
    .poll(() =>
      appProcesses(mainPid).filter(({ pid }) => !before.includes(pid)),
    )
    .toEqual([])

  const vault = parseVaultFile(
    readFileSync(join(userData, 'vault', 'vault.json'), 'utf8'),
  )
  if (!vault) throw new Error('no vault file')
  const sealingKey = await deriveHere(
    encodePassword(DEMO_PASSWORD),
    vault.kdf.salt,
    vault.kdf,
  )
  const key = await openKey(vault, DEMO_PASSWORD, deriveHere)
  if (!key) throw new Error('the data key did not open')
  const recovery = readRecovery(vault.recovery, vault.generation)
  if (recovery.state !== 'whole') throw new Error('no recovery record')
  const recoverySealingKey = await deriveHere(
    readRecoveryKey(RECOVERY_KEY)!,
    recovery.record.kdf.salt,
    recovery.record.kdf,
  )
  const hex = key.toString('hex')

  // Known to be in the main process, and in the page shown.
  const control = `Control ${randomUUID()}`
  await app.evaluate((_electron, value) => {
    Object.assign(globalThis, { memoryControl: value })
  }, control)
  const pageControl = `Page control ${randomUUID()}`

  const seeds = [...new Set(ledger.transactions.map((row) => row.description))]
  const needles: Needles = {
    ...encoded('control', control),
    ...encoded('page control', pageControl),
    ...encoded('typed', typed),
    ...encoded('imported', imported),
    ...encoded('printed', printed),
    ...encoded('password', DEMO_PASSWORD),
    'sealing key': Buffer.from(sealingKey),
    ...encoded('recovery key', RECOVERY_KEY),
    ...encoded('recovery key bare', RECOVERY_KEY.replaceAll('-', '')),
    'recovery sealing key': Buffer.from(recoverySealingKey),
    ...encoded('shown key', shownKey),
    ...encoded('shown key bare', shownKey.replaceAll('-', '')),
    'key raw': Buffer.from(key),
    // AES-256 key schedules keep one half of the key as it is.
    'key first half': Buffer.from(key.subarray(0, 16)),
    'key second half': Buffer.from(key.subarray(16)),
    ...encoded('key hex', hex),
    ...encoded("key x''", `x'${hex}'`),
  }
  seeds.forEach((description, index) => {
    Object.assign(needles, encoded(`seed ${index}`, description))
    // Rules and duplicate checks compare lower-case copies.
    if (matchKey(description) !== description) {
      Object.assign(
        needles,
        encoded(`seed ${index} key`, matchKey(description)),
      )
    }
  })
  key.fill(0)
  sealingKey.fill(0)
  recoverySealingKey.fill(0)

  const phases: Record<string, Phase> = {}
  const platform = `${process.platform} ${process.arch}`
  // Each phase is printed once read, so a step that fails later keeps it.
  console.log(
    `Memory, ${platform}, ${new Date().toISOString()}. Copies of each text as ascii/utf16, not counting those inside a longer text counted; seeds: how many of the ${seeds.length} descriptions have a copy in either case.`,
  )
  const measure = async (phase: string, shown: Page) => {
    await shown.evaluate((value) => {
      Object.assign(window, { memoryControl: value })
    }, pageControl)
    const pagePid = await rendererPid(app)
    const processes = appProcesses(mainPid)
    const metrics = await app.evaluate(({ app }) =>
      app.getAppMetrics().map(({ pid, type, memory }) => ({
        pid,
        type,
        workingSet: memory.workingSetSize * 1024,
      })),
    )
    const scans = scanProcesses(
      processes,
      needles,
      testInfo.outputPath('dumps'),
    ).map((scan) => ({
      ...scan,
      workingSet: metrics.find(({ pid }) => pid === scan.pid)?.workingSet,
    }))
    const main = scans.find(({ pid }) => pid === mainPid)!
    const renderer = scans.find(({ pid }) => pid === pagePid)
    const valid = {
      control: main.counts['control ascii']! > 0,
      pageControl: (renderer?.counts['page control ascii'] ?? 0) > 0,
      errors: scans.filter(({ error }) => error).length,
      unread: scans.reduce((sum, { unread }) => sum + (unread ?? 0), 0),
      // Processes Chromium counts that the walk by parent pid did not find.
      missed: metrics
        .filter(({ pid }) => !processes.some((found) => found.pid === pid))
        .map(({ pid, type }) => ({ pid, type })),
    }
    phases[phase] = { valid, pagePid, scans }
    console.log(
      [
        `${phase}: ${JSON.stringify(valid)}`,
        ...scans.map((scan) =>
          summary(scan, seeds.length, scan.pid === pagePid),
        ),
      ].join('\n'),
    )
    // A process that could not be read leaves nothing to check.
    expect(valid.errors, phase).toBe(0)
  }

  await measure('unlocked', home)
  const shown = await rendererPid(app)
  const [host] = await vaultHosts(app)
  const locked = await replacedBy(app, () =>
    sidebar(home).getByRole('button', { name: 'Lock' }).click(),
  )
  await expectExited(shown)
  await expectExited(host!)
  // The lock saved the changes since the backup Choose Folder made.
  expect(readdirSync(backups)).toHaveLength(2)
  await expect(locked.getByLabel('Master password')).toBeVisible()
  await app.evaluate(() => {
    process.getBuiltinModule('v8').setFlagsFromString('--expose-gc')
    ;(process.getBuiltinModule('vm').runInNewContext('gc') as () => void)()
  })
  await measure('locked, after a main GC', locked)
  await locked.waitForTimeout(30_000)
  await measure('30 s later', locked)

  const report = {
    when: new Date().toISOString(),
    platform,
    seeds: seeds.length,
    phases,
  }
  writeFileSync(
    testInfo.outputPath('memory.json'),
    JSON.stringify(report, null, 2),
  )

  for (const [phase, { valid }] of Object.entries(phases)) {
    expect(valid, phase).toEqual({
      control: true,
      pageControl: true,
      errors: 0,
      unread: 0,
      missed: [],
    })
  }
  // The host holds the ledger and its key while unlocked: the counts find
  // what the app keeps.
  const unlocked = phases.unlocked!.scans.find(({ pid }) => pid === host)!
  expect(held(unlocked.counts)).toEqual(
    expect.arrayContaining(['imported ascii', 'printed ascii', 'key raw']),
  )
  expect(seedsFound(unlocked.counts, seeds.length, 'ascii')).toBe(seeds.length)
  // The main process prints the page, and its copies of the typed text come
  // from Chromium or the test driver, not from the app's calls, which go to
  // the host.
  const residue = Object.entries(phases).flatMap(([phase, { scans }]) =>
    scans
      .filter(({ pid }) => pid === mainPid || phase !== 'unlocked')
      .flatMap(({ pid, type, counts }) =>
        held(counts)
          .filter((name) => pid !== mainPid || !/^(typed|printed) /.test(name))
          .map((name) => `${phase}: ${type} ${pid} holds ${name}`),
      ),
  )
  expect(residue).toEqual([])
})

/** A new password of random letters. */
const newPassword = () =>
  Array.from(randomBytes(24), (byte) =>
    String.fromCharCode(97 + (byte % 26)),
  ).join('')

/**
 * Types into an empty field, by key, with the window active. Text goes into
 * an empty field only, and a field that holds text gets no locator action,
 * so Playwright passes no preview of it through the main process.
 */
async function typeInto(
  app: ElectronApplication,
  shown: Page,
  field: Locator,
  text: string,
): Promise<void> {
  await activate(app)
  await field.focus()
  await shown.keyboard.type(text)
  // A count only: the field's text stays on the page.
  const length = await shown.evaluate(
    () => (document.activeElement as HTMLInputElement).value.length,
  )
  expect(length, 'typed into the field').toBe(text.length)
  await activate(app)
}

/**
 * The passwords typed that the main process holds a copy of, whole or
 * either half, after it has collected garbage. A control text put there
 * shows the read found its memory.
 */
async function passwordsInMain(
  app: ElectronApplication,
  typed: Record<string, string>,
  point: string,
  dumps: string,
): Promise<string[]> {
  const control = `Control ${randomUUID()}`
  const pid = await app.evaluate((_electron, value) => {
    Object.assign(globalThis, { memoryControl: value })
    process.getBuiltinModule('v8').setFlagsFromString('--expose-gc')
    ;(process.getBuiltinModule('vm').runInNewContext('gc') as () => void)()
    return process.pid
  }, control)
  // A copy overwritten from its start keeps its end, and one made while
  // the text was typed holds its start. The vault password's halves are
  // common words, " passphrase" among Chromium's own strings: it is
  // counted without its first and its last word.
  const needles: Needles = {
    ...encoded('control', control),
    ...encoded('vault password', DEMO_PASSWORD),
    ...encoded('vault password end', DEMO_PASSWORD.slice(5)),
    ...encoded('vault password start', DEMO_PASSWORD.slice(0, -11)),
  }
  for (const [name, text] of Object.entries(typed)) {
    const half = text.length / 2
    Object.assign(needles, encoded(name, text))
    Object.assign(needles, encoded(`${name} start`, text.slice(0, half)))
    Object.assign(needles, encoded(`${name} end`, text.slice(half)))
  }
  const [main] = scanProcesses([{ pid, type: 'main' }], needles, dumps)
  expect(main!.error, point).toBeUndefined()
  expect(main!.unread ?? 0, point).toBe(0)
  expect(main!.counts['control ascii'], point).toBeGreaterThan(0)
  return held(main!.counts)
}

// Types a new random password into the forms of the locked page and of
// Settings, by key, and closes each form: refused, cancelled, or done. The
// page empties the form and overwrites what Chromium and, on Windows, the
// system's text input kept, before it sends a password or closes; a form
// closes with a new page. After each new page and after a lock, the main
// process holds no copy of any of them, whole or either half. Windows takes
// typed text only while the window is active.
test('the main process keeps no password typed into a form once it has closed', async ({
  app,
  page,
}, testInfo) => {
  test.setTimeout(300_000)
  const typed: Record<string, string> = { 'recovery key': RECOVERY_KEY }
  /** A new password, recorded under this name. */
  const password = (name: string) => (typed[name] = newPassword())
  const type = (shown: Page, field: Locator, text: string) =>
    typeInto(app, shown, field, text)
  const refused = (shown: Page, message: string) =>
    shown.waitForFunction(
      (message) =>
        [...document.querySelectorAll('[role="alert"]')].some(
          (alert) => alert.textContent === message,
        ),
      message,
    )
  const found: string[] = []
  const measure = async (point: string) => {
    const names = await passwordsInMain(
      app,
      typed,
      point,
      testInfo.outputPath('dumps'),
    )
    found.push(...names.map((name) => `${point}: ${name}`))
  }

  // The locked page: a wrong recovery key, the right one, a new password
  // not confirmed; a wrong master password, then the right one.
  await page.getByRole('button', { name: 'Use Recovery Key…' }).click()
  let dialog = page.getByRole('dialog', { name: 'Use Recovery Key' })
  const keyField = dialog.getByLabel('Recovery key', { exact: true })
  await type(page, keyField, password('wrong key'))
  await dialog.getByRole('button', { name: 'Continue' }).click()
  await refused(page, 'Wrong recovery key.')
  await type(page, keyField, RECOVERY_KEY)
  await dialog.getByRole('button', { name: 'Continue' }).click()
  const newField = dialog.getByLabel('New master password')
  await newField.waitFor()
  await type(page, newField, password('recovered'))
  let shown = await cancelForm(app, dialog)
  await measure('recovery key cancelled')

  // Typed, not sent, and left for a form that closes before it asks for any.
  await type(
    shown,
    shown.getByLabel('Master password'),
    password('unlock left'),
  )
  await shown.getByRole('button', { name: 'Restore from Backup…' }).click()
  shown = await cancelForm(app, shown)
  await measure('restore cancelled on the locked page')

  const unlockField = shown.getByLabel('Master password')
  await type(shown, unlockField, password('wrong unlock'))
  await shown.getByRole('button', { name: 'Unlock' }).click()
  await refused(shown, 'Wrong password.')
  await type(shown, unlockField, DEMO_PASSWORD)
  shown = await replacedBy(app, () =>
    shown.getByRole('button', { name: 'Unlock' }).click(),
  )
  await measure('unlocked')

  // Back up: a wrong password, then the right one.
  await sidebar(shown).getByRole('button', { name: 'Settings' }).click()
  const backup = testInfo.outputPath('vault.llbackup')
  await saveTo(app, backup)
  await shown.getByRole('button', { name: 'Back Up…' }).click()
  dialog = shown.getByRole('dialog', { name: 'Back Up Vault' })
  const backupField = dialog.getByLabel('Master password')
  await type(shown, backupField, password('wrong backup'))
  await dialog.getByRole('button', { name: 'Back Up…' }).click()
  await refused(shown, 'Wrong password.')
  await type(shown, backupField, DEMO_PASSWORD)
  const backingUp = dialog.getByRole('button', { name: 'Back Up…' })
  shown = await replacedBy(app, () => backingUp.click())
  await measure('backed up')

  // A new recovery key: a wrong password, then cancelled.
  await shown.getByRole('button', { name: 'New Recovery Key…' }).click()
  dialog = shown.getByRole('dialog', { name: 'New Recovery Key' })
  await saveRecoveryKey(dialog)
  const keyPassword = dialog.getByLabel('Master password')
  await type(shown, keyPassword, password('wrong key password'))
  await dialog.getByRole('button', { name: 'Create Key' }).click()
  await refused(shown, 'Wrong password.')
  await type(shown, keyPassword, password('key password cancelled'))
  shown = await cancelForm(app, dialog)
  await measure('new recovery key cancelled')

  // Restore: a wrong backup password, then cancelled.
  await chooseFile(app, backup)
  await shown.getByRole('button', { name: 'Restore from Backup…' }).click()
  dialog = shown.getByRole('dialog', { name: 'Restore from Backup' })
  await dialog.getByRole('button', { name: 'Choose Backup…' }).click()
  const backupPassword = dialog.getByLabel('Backup password')
  await type(shown, backupPassword, password('wrong backup password'))
  await dialog.getByRole('button', { name: 'Open Backup' }).click()
  await refused(shown, 'Wrong password for this backup.')
  await type(shown, backupPassword, password('backup password cancelled'))
  shown = await cancelForm(app, dialog)
  await measure('restore cancelled')

  // Change the password: a wrong current one, then the change.
  await shown.getByRole('button', { name: 'Change Master Password…' }).click()
  await saveRecoveryKey(shown)
  const fields = ['Current password', 'New password', 'Confirm new password']
  const change = async (current: string, next: string) => {
    for (const [field, text] of [
      [fields[0]!, current],
      [fields[1]!, next],
      [fields[2]!, next],
    ] as const) {
      await type(shown, shown.getByLabel(field, { exact: true }), text)
    }
  }
  await change(password('wrong current'), password('refused new'))
  await shown.getByRole('button', { name: 'Change Password' }).click()
  await refused(shown, 'Wrong password.')
  await change(DEMO_PASSWORD, password('changed'))
  const changing = shown.getByRole('button', { name: 'Change Password' })
  shown = await replacedBy(app, () => changing.click())
  await measure('password changed')

  shown = await replacedBy(app, () =>
    sidebar(shown).getByRole('button', { name: 'Lock' }).click(),
  )
  await expect(shown.getByLabel('Master password')).toBeVisible()
  await measure('locked')
  console.log(`Passwords in the main process, ${process.platform}:`, found)
  expect(found).toEqual([])
})

// The setup page stays when its Restore form closes, since a new page would
// show a new recovery key. While it stays, the buffers the page shares with
// the main process for messages can still hold what was typed (seen in 1
// run of 5 on Linux), so what the main process holds then is printed only;
// once setup has created the vault and its page is replaced, the main
// process holds no copy of the password typed into Restore.
setupTest(
  'the main process keeps no password typed into Restore at setup once it has closed',
  async ({ app, page }, testInfo) => {
    const source = new Vault(testInfo.outputPath('backup-source'), {
      derive: deriveHere,
      kdf: FAST,
    })
    const sourcePassword = newPassword()
    expect(await source.create(sourcePassword, null)).toEqual({ ok: true })
    const made = await source.backup(sourcePassword)
    source.lock()
    if (!made.ok) throw new Error(made.reason)
    const backup = testInfo.outputPath('setup.llbackup')
    writeFileSync(backup, made.file)

    const typed = { 'backup password': newPassword() }
    await chooseFile(app, backup)
    await page.getByRole('button', { name: 'Restore from Backup…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Restore from Backup' })
    await dialog.getByRole('button', { name: 'Choose Backup…' }).click()
    await typeInto(
      app,
      page,
      dialog.getByLabel('Backup password'),
      typed['backup password'],
    )
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    const dumps = testInfo.outputPath('dumps')
    console.log(
      `Passwords in the main process with the setup page shown, ${process.platform}:`,
      await passwordsInMain(app, typed, 'restore cancelled', dumps),
    )
    // Not the fixtures' password: it holds the words the vault password's
    // needles look for.
    await createVault(app, page, newPassword())
    expect(await passwordsInMain(app, typed, 'vault created', dumps)).toEqual(
      [],
    )
  },
)

/**
 * Makes the window the active one and its page the focused view, as a click
 * would: Windows' text input takes typed text only from an active window.
 */
async function activate(app: ElectronApplication): Promise<void> {
  const focused = await app.evaluate(({ BaseWindow, WebContentsView }) => {
    const [window] = BaseWindow.getAllWindows()
    window!.focus()
    const view = window!.contentView.children.at(-1)
    if (!(view instanceof WebContentsView)) return false
    view.webContents.focus()
    return window!.isFocused() && view.webContents.isFocused()
  })
  if (process.platform === 'win32') expect(focused, 'page active').toBe(true)
}

/**
 * The recovery key the page shows, read there one character code at a time:
 * Playwright's messages cross the main process, and a locator that finds
 * the key's element sends back a preview of its text.
 */
async function readKey(page: Page): Promise<string> {
  await page.waitForFunction(
    () => document.querySelector('.recovery-key .key')?.textContent?.length,
  )
  const codes: number[] = []
  for (let index = 0; index < 30; index++) {
    codes.push(
      await page.evaluate(
        (index) =>
          document
            .querySelector('.recovery-key .key')!
            .textContent!.charCodeAt(index),
        index,
      ),
    )
  }
  return String.fromCharCode(...codes)
}

interface Phase {
  valid: Record<string, unknown>
  pagePid: number
  scans: (ProcessScan & { workingSet?: number })[]
}

/** The needles a process holds a copy of, but for the test's own controls. */
const held = (counts: ProcessScan['counts']) =>
  Object.keys(counts).filter(
    (name) => counts[name]! > 0 && !/^(page )?control /.test(name),
  )

/** How many seed descriptions have a copy in either case. */
const seedsFound = (
  counts: ProcessScan['counts'],
  seeds: number,
  encoding: string,
) =>
  Array.from({ length: seeds }).filter(
    (_, index) =>
      counts[`seed ${index} ${encoding}`]! +
        (counts[`seed ${index} key ${encoding}`] ?? 0) >
      0,
  ).length

/** One line per process: the copies of each text, ascii/utf16. */
function summary(
  scan: ProcessScan & { workingSet?: number },
  seeds: number,
  page: boolean,
): string {
  const { counts } = scan
  const pair = (name: string) =>
    `${counts[`${name} ascii`]}/${counts[`${name} utf16`]}`
  const found = (encoding: string) => seedsFound(counts, seeds, encoding)
  const mb = (bytes = 0) => (bytes / 2 ** 20).toFixed(1)
  const name = `  ${scan.type}${page ? ' (page shown)' : ''} ${scan.pid}:`
  if (scan.error) return `${name} error ${scan.error}`
  return [
    name,
    `read ${mb(scan.bytes)} MB${scan.unread === undefined ? '' : `, unread ${mb(scan.unread)} MB`}${scan.compressed === undefined ? '' : `, compressed ${scan.compressed / 1024} KB`}, working set ${mb(scan.workingSet)} MB;`,
    `control ${pair('control')}, page control ${pair('page control')},`,
    `typed ${pair('typed')}, imported ${pair('imported')}, printed ${pair('printed')}, seeds ${found('ascii')}/${found('utf16')},`,
    `password ${pair('password')}, sealing key ${counts['sealing key']},`,
    `recovery key ${pair('recovery key')}, bare ${pair('recovery key bare')}, sealing key ${counts['recovery sealing key']}, shown ${pair('shown key')}, bare ${pair('shown key bare')},`,
    `key raw ${counts['key raw']}, halves ${counts['key first half']}/${counts['key second half']}, hex ${pair('key hex')}, x'' ${pair("key x''")}`,
  ].join(' ')
}
