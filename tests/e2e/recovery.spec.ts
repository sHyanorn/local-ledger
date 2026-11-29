// The recovery key in the app: shown once at setup, used from the locked
// page, and created, replaced and removed in Settings (D050).
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { DEMO_PASSWORD } from '../../scripts/seed/demo'
import {
  cancelForm,
  createVault,
  expect,
  ledgerTest,
  lockScreen,
  PASSWORD,
  replacedBy,
  saveRecoveryKey,
  shownKey,
  sidebar,
  test,
  unlock,
} from './fixtures'

const vaultJson = (userData: string) =>
  JSON.parse(
    readFileSync(join(userData, 'vault', 'vault.json'), 'utf8'),
  ) as Record<string, unknown>

const checkKey = (page: Page, key: string) =>
  page.evaluate((key) => window.ledger.vault.checkRecoveryKey(key), key)

test('setup shows a recovery key, and creating the vault waits until it is saved', async ({
  app,
  page,
}) => {
  const key = await shownKey(page)
  await page.getByLabel('Master password').fill(PASSWORD)
  await page.getByLabel('Confirm password').fill(PASSWORD)
  const create = page.getByRole('button', { name: 'Create Vault' })
  await expect(create).toBeDisabled()
  await saveRecoveryKey(page)
  const home = await replacedBy(app, () => create.click())
  await sidebar(home).getByRole('button', { name: 'Settings' }).click()
  await expect(
    home.getByRole('button', { name: 'New Recovery Key…' }),
  ).toBeVisible()
  expect(await home.locator('body').textContent()).not.toContain(key)
  expect(await checkKey(home, key)).toEqual({ ok: true })
})

test('the locked page refuses a wrong key, then sets a new password with the right one', async ({
  app,
  page,
}) => {
  const NEW = 'a new fake passphrase for tests'
  const key = await shownKey(page)
  await createVault(app, page)
  const locked = await lockScreen(app)
  await locked.getByRole('button', { name: 'Use Recovery Key…' }).click()
  const dialog = locked.getByRole('dialog', { name: 'Use Recovery Key' })
  const keyField = dialog.getByLabel('Recovery key', { exact: true })
  await keyField.fill('AAAAA-AAAAA-AAAAA-AAAAA-AAAAAA')
  await dialog.getByRole('button', { name: 'Continue' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Wrong recovery key.')
  await expect(keyField).toHaveValue('')

  // As a user may type it: lower case, without hyphens.
  await keyField.fill(key.toLowerCase().replaceAll('-', ''))
  await dialog.getByRole('button', { name: 'Continue' }).click()
  await dialog.getByLabel('New master password').fill(NEW)
  await dialog.getByLabel('Confirm password').fill(NEW)
  const home = await replacedBy(app, () =>
    dialog.getByRole('button', { name: 'Set Password' }).click(),
  )
  await expect(
    home.getByRole('region', { name: 'Password notice' }),
  ).toBeVisible()
  // The key goes on working; the old password does not.
  expect(await checkKey(home, key)).toEqual({ ok: true })
  const again = await lockScreen(app)
  expect(
    await again.evaluate((old) => window.ledger.vault.unlock(old), PASSWORD),
  ).toEqual({ ok: false, reason: 'wrong-password' })
  await unlock(app, again, NEW)
})

test('a damaged record is reported by the dialog and pointed out after an unlock', async ({
  app,
  page,
  userData,
}) => {
  const key = await shownKey(page)
  await createVault(app, page)
  const locked = await lockScreen(app)
  const json = vaultJson(userData)
  writeFileSync(
    join(userData, 'vault', 'vault.json'),
    JSON.stringify({
      ...json,
      recovery: { ...(json.recovery as object), check: 'AAAA' },
    }),
  )
  await locked.getByRole('button', { name: 'Use Recovery Key…' }).click()
  const dialog = locked.getByRole('dialog', { name: 'Use Recovery Key' })
  await dialog.getByLabel('Recovery key', { exact: true }).fill(key)
  await dialog.getByRole('button', { name: 'Continue' }).click()
  await expect(dialog.getByRole('alert')).toHaveText(
    'The recovery key record in this vault is damaged.',
  )
  const relocked = await cancelForm(app, dialog)

  const home = await unlock(app, relocked, PASSWORD)
  const notice = home.getByRole('region', { name: 'Recovery key notice' })
  await expect(notice.getByRole('paragraph')).toHaveText(
    'The recovery key record in this vault is damaged. Make a new recovery key in Settings.',
  )
  // Settings replaces it, as it would a whole one.
  await sidebar(home).getByRole('button', { name: 'Settings' }).click()
  await expect(
    home.getByRole('button', { name: 'Remove Recovery Key…' }),
  ).toBeVisible()
})

ledgerTest(
  'Settings creates, replaces and removes the key, each under the master password',
  async ({ app, home, userData }) => {
    /**
     * Makes a change from Settings, first with a wrong password; returns the
     * page that replaces this one and the key shown, if any.
     */
    const change = async (page: Page, title: string, says?: string) => {
      await sidebar(page).getByRole('button', { name: 'Settings' }).click()
      await page.getByRole('button', { name: `${title}…` }).click()
      const dialog = page.getByRole('dialog', { name: title })
      if (says) await expect(dialog).toContainText(says)
      const removing = title === 'Remove Recovery Key'
      const submit = dialog.getByRole('button', {
        name: removing ? 'Remove Key' : 'Create Key',
      })
      const password = dialog.getByLabel('Master password')
      const key = removing ? null : await shownKey(dialog)
      if (!removing) {
        await password.fill(DEMO_PASSWORD)
        await expect(submit).toBeDisabled()
        await saveRecoveryKey(dialog)
      }
      await password.fill('not the fake passphrase')
      await submit.click()
      await expect(dialog.getByRole('alert')).toHaveText('Wrong password.')
      await password.fill(DEMO_PASSWORD)
      const next = await replacedBy(app, () => submit.click())
      // The page that follows opens Settings.
      await expect(
        next.getByRole('heading', { name: 'Settings', level: 1 }),
      ).toBeVisible()
      return { next, key }
    }

    expect(vaultJson(userData)).not.toHaveProperty('recovery')
    const created = await change(home, 'Create Recovery Key')
    expect(await checkKey(created.next, created.key!)).toEqual({ ok: true })

    const replaced = await change(
      created.next,
      'New Recovery Key',
      'The recovery key you have now stops opening this vault.',
    )
    expect(replaced.key).not.toBe(created.key)
    expect(await checkKey(replaced.next, created.key!)).toEqual({
      ok: false,
      reason: 'wrong-recovery-key',
    })
    expect(await checkKey(replaced.next, replaced.key!)).toEqual({ ok: true })

    const removed = await change(
      replaced.next,
      'Remove Recovery Key',
      'Without a recovery key, a forgotten password cannot be recovered.',
    )
    await expect(
      removed.next.getByRole('button', { name: 'Create Recovery Key…' }),
    ).toBeVisible()
    expect(vaultJson(userData)).not.toHaveProperty('recovery')
  },
)
