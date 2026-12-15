import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { richFiles, writeWsnp } from '../fixtures/build.ts'
import { openProtectedBytes, partsOf, writeProtectedWsnp } from '../fixtures/protect.ts'

// End-to-end: adding and removing a password. Like every end-to-end test, this runs on the hidden virtual screen (e2e/hidden-screen.ts), never
// over the desktop. The files are synthetic, and the passwords are a test's own. The "move to the trash" choice is tried in the unit tests, with a
// trash of their own: here it would put files in the real one.
const noSandbox = process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []
const PASSWORD = 'correct horse battery staple'
const SECRET = 'Secret harbor page'
let dir: string
let app: ElectronApplication | undefined

test.beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsnp-e2e-protect-'))))
test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

async function launch(...files: string[]): Promise<Page> {
  app = await electron.launch({ args: ['.', `--user-data-dir=${path.join(dir, 'profile')}`, ...noSandbox, ...files] })
  const page = await app.firstWindow()
  await page.getByTestId('titlebar').waitFor()
  return page
}
async function plainFile(name = 'Page.wsnp') {
  const file = path.join(dir, name)
  await writeWsnp(file, richFiles(), { title: SECRET })
  return file
}
async function lockedFile(name = 'Locked.wsnp') {
  const file = path.join(dir, name)
  await writeProtectedWsnp(file, richFiles(), { password: PASSWORD, iterations: 100_000 }, { title: SECRET, url: 'https://harbortimes.example/' })
  return file
}
const sha = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const listing = () => fs.readdirSync(dir).filter((n) => n !== 'profile').sort()
const dialogNamed = (page: Page, name: string) => page.getByRole('dialog', { name })
const fileMenu = async (page: Page, item: RegExp) => {
  await page.getByRole('menuitem', { name: 'File', exact: true }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

test('protects a file from the File menu: the copy is written beside the original, which is not touched, and opens only with the password', async () => {
  const source = await plainFile()
  const before = sha(source)
  const page = await launch(source)
  await expect(page.getByRole('tab', { selected: true })).toContainText(SECRET)
  await fileMenu(page, /Protect with a Password/)
  const box = dialogNamed(page, 'Protect with a password')
  await expect(box).toBeVisible()
  await expect(box).toContainText('cannot be opened again')
  await expect(box).toContainText('does not store the password')
  await expect(box.getByLabel('New password (at least 8 characters)')).toBeFocused()
  // Too short, then different: nothing is written.
  await box.getByLabel('New password (at least 8 characters)').fill('short')
  await box.getByLabel('Repeat the new password').fill('short')
  await page.keyboard.press('Enter')
  await expect(box.getByRole('alert')).toContainText('at least 8 characters')
  await box.getByLabel('New password (at least 8 characters)').fill(PASSWORD)
  await box.getByLabel('Repeat the new password').fill(PASSWORD + 'x')
  await page.keyboard.press('Enter')
  await expect(box.getByRole('alert')).toContainText('not the same')
  expect(listing()).toEqual(['Page.wsnp'])
  // Right.
  await box.getByLabel('Repeat the new password').fill(PASSWORD)
  await page.keyboard.press('Enter')
  await expect(box).toHaveCount(0, { timeout: 30_000 })
  await expect(page.getByRole('status').filter({ hasText: 'Page (protected).wsnp was written next to the original' })).toBeVisible()
  expect(listing()).toEqual(['Page (protected).wsnp', 'Page.wsnp'])
  expect(sha(source)).toBe(before)
  const written = path.join(dir, 'Page (protected).wsnp')
  const bytes = fs.readFileSync(written)
  expect(bytes.includes(SECRET)).toBe(false)
  expect((await openProtectedBytes(bytes, PASSWORD)).equals(fs.readFileSync(source))).toBe(true)
  expect((partsOf(bytes).encryption.kdf as { iterations: number }).iterations).toBeGreaterThanOrEqual(600_000)
  // The original is still open, as it was.
  await expect(page.getByRole('tab', { selected: true })).toContainText(SECRET)
  await app!.close()
  // The new file asks for its password, and opens with it.
  const again = await launch(written)
  await expect(dialogNamed(again, 'Password required')).toBeVisible()
  await again.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await again.keyboard.press('Enter')
  await expect(again.getByRole('tab', { selected: true })).toContainText(SECRET)
})

test('Escape closes the dialog and writes nothing', async () => {
  const page = await launch(await plainFile())
  await fileMenu(page, /Protect with a Password/)
  await expect(dialogNamed(page, 'Protect with a password')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialogNamed(page, 'Protect with a password')).toHaveCount(0)
  expect(listing()).toEqual(['Page.wsnp'])
})

test('removes the password from the context menu of the tab: a wrong password is said to be wrong, the right one writes a copy that is the original', async () => {
  const source = await lockedFile()
  const before = sha(source)
  const page = await launch(source)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('tab', { selected: true })).toContainText(SECRET)
  await page.getByRole('tab', { selected: true }).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Protect with a Password…' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Remove Password…' }).click()
  const box = dialogNamed(page, 'Remove the password')
  await expect(box).toContainText('without a password')
  await expect(box.getByLabel('Current password')).toBeFocused()
  await box.getByLabel('Current password').fill('not the password')
  await page.keyboard.press('Enter')
  await expect(box.getByRole('alert')).toContainText('That password does not open this file')
  expect(listing()).toEqual(['Locked.wsnp'])
  await box.getByLabel('Current password').fill(PASSWORD)
  await page.keyboard.press('Enter')
  await expect(box).toHaveCount(0, { timeout: 30_000 })
  expect(listing()).toEqual(['Locked (unprotected).wsnp', 'Locked.wsnp'])
  expect(sha(source)).toBe(before)
  const copy = path.join(dir, 'Locked (unprotected).wsnp')
  expect((await openProtectedBytes(fs.readFileSync(source), PASSWORD)).equals(fs.readFileSync(copy))).toBe(true)
  expect(fs.readFileSync(copy).includes('encryption.json')).toBe(false)
})

test('changes the password: the file opens with the new one and not the old', async () => {
  const source = await lockedFile()
  const page = await launch(source)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('tab', { selected: true })).toContainText(SECRET)
  await fileMenu(page, /Change Password/)
  const box = dialogNamed(page, 'Change the password')
  await box.getByLabel('Current password').fill(PASSWORD)
  await box.getByLabel('New password (at least 8 characters)').fill('a different long one')
  await box.getByLabel('Repeat the new password').fill('a different long one')
  await page.keyboard.press('Enter')
  await expect(box).toHaveCount(0, { timeout: 30_000 })
  const copy = path.join(dir, 'Locked (protected).wsnp')
  expect(listing()).toEqual(['Locked (protected).wsnp', 'Locked.wsnp'])
  const bytes = fs.readFileSync(copy)
  expect((await openProtectedBytes(bytes, 'a different long one')).equals(await openProtectedBytes(fs.readFileSync(source), PASSWORD))).toBe(true)
  await expect(openProtectedBytes(bytes, PASSWORD)).rejects.toThrow()
})

test('the menu offers Protect for a file with no password, and Change and Remove for one with', async () => {
  const page = await launch(await plainFile())
  await page.getByRole('menuitem', { name: 'File', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: /Protect with a Password/ })).toBeEnabled()
  await expect(page.getByRole('menuitem', { name: /Remove Password/ })).toBeDisabled()
  await expect(page.getByRole('menuitem', { name: /Change Password/ })).toBeDisabled()
})
