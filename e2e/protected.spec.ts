import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { actionFiles, behaviourFiles, MARK } from '../fixtures/behaviours.ts'
import { richFiles, type FixtureFile } from '../fixtures/build.ts'
import { writeProtectedWsnp } from '../fixtures/protect.ts'

// End-to-end: opening a password-protected file (FORMAT.md section 9). Like every end-to-end test, this runs on the hidden virtual screen
// (e2e/hidden-screen.ts), never over the desktop. The files are synthetic and the password is a test's own.
const noSandbox = process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []
const PASSWORD = 'correct horse battery staple'
const SECRET = 'Secret harbor page'
let dir: string
let app: ElectronApplication | undefined

test.beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsnp-e2e-protected-'))))
test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

const profile = () => path.join(dir, 'profile')
async function launch(...files: string[]): Promise<Page> {
  app = await electron.launch({ args: ['.', `--user-data-dir=${profile()}`, ...noSandbox, ...files] })
  const page = await app.firstWindow()
  await page.getByTestId('titlebar').waitFor()
  return page
}
async function protectedFile(name = 'Locked.wsnp') {
  const file = path.join(dir, name)
  await writeProtectedWsnp(file, richFiles(), { password: PASSWORD, iterations: 100_000 }, { title: SECRET, url: 'https://harbortimes.example/' })
  return file
}
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Password required' })
const tabs = (page: Page) => page.getByRole('tab')
const type = async (page: Page, password: string) => {
  await dialog(page).getByLabel('Password', { exact: true }).fill(password)
  await page.keyboard.press('Enter')
}
/** Every file under `root` that holds `text` (what a reader would find on disk). */
function filesWith(root: string, text: string): string[] {
  const found: string[] = []
  const walk = (d: string) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.isFile() && fs.statSync(p).size < 50 * 2 ** 20 && fs.readFileSync(p).includes(text)) found.push(p)
    }
  }
  walk(root)
  return found
}

test('a file given on the command line asks for its password and shows nothing of the page before it', async () => {
  const page = await launch(await protectedFile())
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page)).toContainText('Locked.wsnp is password-protected.')
  await expect(tabs(page)).toHaveCount(0)
  await expect(page.getByText(SECRET)).toHaveCount(0)
  await expect(page.getByText('harbortimes')).toHaveCount(0)
  // The field has the focus, and hides what is typed.
  await expect(dialog(page).getByLabel('Password', { exact: true })).toBeFocused()
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveAttribute('type', 'password')
})

test('a wrong password is said to be wrong and the dialog stays; the right one opens the page', async () => {
  const page = await launch(await protectedFile())
  await type(page, 'not the password')
  await expect(dialog(page).getByRole('alert')).toContainText('That password does not open this file')
  await expect(tabs(page)).toHaveCount(0)
  await expect(page.getByText(/damaged|broken/i)).toHaveCount(0)
  // Still focused and selected, ready for the next try.
  await expect(dialog(page).getByLabel('Password', { exact: true })).toBeFocused()
  await type(page, PASSWORD)
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByRole('tab', { selected: true })).toContainText(SECRET)
  await expect(page.locator('iframe[title^="Snapshot:"]')).toBeVisible()
  await expect(page.getByRole('contentinfo')).toContainText('Not signed')
})

test('Cancel and Escape close the dialog and open nothing', async () => {
  const page = await launch(await protectedFile())
  await dialog(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(tabs(page)).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await app!.evaluate(({ dialog: d }, file) => {
    d.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as unknown as typeof d.showOpenDialog
  }, path.join(dir, 'Locked.wsnp'))
  await page.getByRole('navigation', { name: 'Activity Bar' }).getByRole('button', { name: 'Open File…' }).click()
  await expect(dialog(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(tabs(page)).toHaveCount(0)
})

test('opening through the file dialog works the same, and the password is typed in a form that Enter submits', async () => {
  const page = await launch()
  await app!.evaluate(({ dialog: d }, file) => {
    d.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as unknown as typeof d.showOpenDialog
  }, await protectedFile('Picked.wsnp'))
  await page.getByRole('navigation', { name: 'Activity Bar' }).getByRole('button', { name: 'Open File…' }).click()
  await expect(dialog(page)).toContainText('Picked.wsnp')
  await type(page, PASSWORD)
  await expect(page.getByRole('tab', { selected: true })).toContainText(SECRET)
})

test('what is open from an unlocked file is not remembered by name, nothing of it is left in the profile, and the next start asks again', async () => {
  const file = await protectedFile()
  let page = await launch(file)
  await type(page, PASSWORD)
  await expect(page.getByRole('tab', { selected: true })).toContainText(SECRET)
  await page.getByRole('treeitem', { name: 'assets' }).click()
  await page.getByRole('treeitem', { name: 'styles' }).click()
  await page.getByRole('treeitem', { name: 'site.css' }).dblclick()
  await expect(page.getByRole('tab', { name: /site\.css/ })).toBeVisible()
  // What was open is written down as the app runs, but not what is inside the file.
  await expect.poll(() => fs.existsSync(path.join(profile(), 'session.json'))).toBe(true)
  const session = fs.readFileSync(path.join(profile(), 'session.json'), 'utf8')
  expect(session).not.toContain('site.css')
  expect(session).not.toContain(PASSWORD)
  await app!.close()
  app = undefined
  // Nothing of the content or the password is anywhere in the profile or beside the file.
  expect(filesWith(profile(), PASSWORD)).toEqual([])
  expect(filesWith(profile(), SECRET)).toEqual([])
  expect(fs.readdirSync(dir).sort()).toEqual(['Locked.wsnp', 'profile'])
  page = await launch()
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page)).toContainText('Locked.wsnp')
  await type(page, PASSWORD)
  await expect(page.getByRole('tab', { selected: true })).toContainText(SECRET)
})

test('Save As of the content of an unlocked file asks first, and writes nothing if the answer is no', async () => {
  const file = await protectedFile()
  const page = await launch(file)
  await type(page, PASSWORD)
  await page.getByRole('treeitem', { name: 'assets' }).click()
  await page.getByRole('treeitem', { name: 'styles' }).click()
  const target = path.join(dir, 'copy.css')
  await app!.evaluate(({ dialog: d }, to) => {
    d.showSaveDialog = (async () => ({ canceled: false, filePath: to })) as unknown as typeof d.showSaveDialog
  }, target)
  await page.getByRole('treeitem', { name: 'site.css' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Save As/ }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Save an unprotected copy?' })
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toHaveCount(0)
  expect(fs.existsSync(target)).toBe(false)
  await page.getByRole('treeitem', { name: 'site.css' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Save As/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Continue' }).click()
  await expect.poll(() => fs.existsSync(target)).toBe(true)
})

async function openUnlocked(files: FixtureFile[]) {
  const file = path.join(dir, 'Locked.wsnp')
  await writeProtectedWsnp(file, files, { password: PASSWORD, iterations: 100_000 }, { title: 'Subject' })
  const page = await launch(file)
  await type(page, PASSWORD)
  const element = page.locator('iframe[title="Snapshot: Subject"]')
  const frame = page.frameLocator('iframe[title="Snapshot: Subject"]')
  await expect(frame.locator('body')).toBeVisible()
  await expect.poll(() => frame.locator('body').evaluate(() => '__wsnpReader' in window)).toBe(true)
  return { page, element, frame }
}

test('an unlocked file is shown like any other: no script of the file runs, and the viewer’s own behaviours and basic actions work', async () => {
  const { element, frame } = await openUnlocked(behaviourFiles(MARK))
  const ran = () => frame.locator('html').getAttribute('data-file-script')
  await element.evaluate((el: HTMLIFrameElement) => void (el.src = new URL('tabs.html', el.src).href))
  await expect.poll(() => frame.locator('body').evaluate(() => [location.pathname, document.readyState, '__wsnpReader' in window])).toEqual(['/tabs.html', 'complete', true])
  // The page is given the policy that allows no script, and the tabs are the viewer's own.
  await expect(frame.locator('#one')).toBeVisible()
  await frame.getByRole('tab', { name: 'Two' }).click()
  await expect(frame.locator('#two')).toBeVisible()
  await expect(frame.locator('#one')).toBeHidden()
  expect(await ran()).toBeNull()
})

test('the basic actions of an unlocked file work and none of its scripts runs', async () => {
  const { page, frame } = await openUnlocked(actionFiles())
  await frame.locator('#js-link').click()
  await frame.locator('button', { hasText: /^A handler$/ }).click()
  await page.waitForTimeout(500)
  expect(await frame.locator('html').getAttribute('data-file-script')).toBeNull()
  await frame.locator('button', { hasText: /^Details$/ }).click()
  await expect(frame.locator('#more')).toBeVisible()
  await frame.locator('button', { hasText: /^Details$/ }).click()
  await expect(frame.locator('#more')).toBeHidden()
})
