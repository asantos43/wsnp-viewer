import crypto from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type FrameLocator, type Page } from '@playwright/test'
import { documentsOf } from '../core/upgrade/documents.ts'
import { openWsnp, verifyContents, verifySignature } from '../core/validate/index.ts'
import { checkSignature } from '../core/validate/signature.ts'
import { writeWsnp } from '../fixtures/build.ts'
import { capturedFiles, capturedOptions, OFFLINE_DIR, type CapturedPage, type Kind } from '../fixtures/captured.ts'
import { protectFile } from '../fixtures/protect.ts'
import { ed25519Signer, fingerprintHex, writeSignedWsnp } from '../fixtures/sign.ts'

// End-to-end: a .wsnp written by PageKeep receives the offline scripts the viewer carries. Synthetic captures whose scripts
// do nothing stand for old ones: they work only once upgraded. The viewer's key is kept with `--password-store=basic`, so
// the tests ask nothing of the keyring of whoever runs them, and the system trash is replaced by a folder of the test
// (one test, on Linux, uses the real one, in a data folder of its own). `WSNP_E2E_APP=<executable>` runs the same tests
// against a packaged application (scripts/package-smoke.mjs does).
const noSandbox = (process.env.CI || process.env.WSNP_E2E_NO_SANDBOX) && process.platform === 'linux' ? ['--no-sandbox'] : []
const capture = ed25519Signer(Buffer.alloc(32, 7))
let dir: string
let app: ElectronApplication | undefined

test.beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsnp-e2e-upgrade-'))))
test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

const trashed = () => path.join(dir, 'trash')
const sha = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

/** `trash`: what `shell.trashItem` does instead: move into the test's folder, fail, or (null) the system's own. */
async function launch(files: string[], trash: 'folder' | 'fails' | null = 'folder', env: Record<string, string> = {}): Promise<Page> {
  const packaged = process.env.WSNP_E2E_APP
  app = await electron.launch({
    ...(packaged ? { executablePath: path.resolve(packaged) } : {}),
    args: [...(packaged ? [] : ['.']), `--user-data-dir=${path.join(dir, 'profile')}`, '--password-store=basic', ...noSandbox, ...files],
    env: { ...process.env, ...env } as Record<string, string>,
  })
  if (trash)
    await app.evaluate(
      ({ shell }, { folder, fails }) => {
        const node = process.getBuiltinModule('node:fs')
        let count = 0
        shell.trashItem = async (file: string) => {
          if (fails) throw new Error('there is no trash here')
          node.mkdirSync(folder, { recursive: true })
          node.renameSync(file, `${folder}/${count++}.wsnp`)
        }
      },
      { folder: trashed(), fails: trash === 'fails' },
    )
  const page = await app.firstWindow()
  await page.getByTestId('titlebar').waitFor()
  return page
}

async function captured(kind: Kind, extra: CapturedPage & { signed?: boolean; name?: string } = {}): Promise<string> {
  const file = path.join(dir, extra.name ?? `${kind}.wsnp`)
  const files = capturedFiles(kind, { scripts: 'stale', ...extra })
  if (extra.signed) await writeSignedWsnp(file, files, capture, capturedOptions(kind))
  else await writeWsnp(file, files, capturedOptions(kind))
  return file
}

/** Everything in a file, after checking it as a reader would. */
async function read(file: string) {
  const opened = await openWsnp(file)
  if (!opened.ok) throw new Error(JSON.stringify(opened.issues))
  const { archive, manifest } = opened
  try {
    expect((await verifyContents(archive, manifest)).problems).toEqual([])
    const entries = new Map<string, Buffer>()
    for (const entry of archive.entries) entries.set(entry.name, await archive.read(entry.name))
    return { manifest, entries, signature: await verifySignature(archive) }
  } finally {
    await archive.close()
  }
}

/**
 * The script PageKeep's own modules write for a document: asked of a plain Node, because the test runner rewrites the
 * modules it loads, and they are written into pages from their own source.
 */
const pageKeepScript = (html: string) =>
  execFileSync(process.execPath, ['-e', "process.stdout.write(require(process.argv[1]).offlineScript(require('node:fs').readFileSync(0, 'utf8')))", path.join(OFFLINE_DIR, 'index.js')], { input: html }).toString()

/** Each offline script of a file is, byte for byte, what PageKeep writes for the document that loads it. */
function expectPageKeepScripts(entries: Map<string, Buffer>) {
  const documents = documentsOf(entries.get('index.html')!.toString())
  expect(documents.flatMap((d) => d.scripts).length).toBeGreaterThan(0)
  for (const document of documents) for (const script of document.scripts) expect(entries.get(script)!.toString()).toBe(pageKeepScript(document.html))
}

const frameOf = (page: Page, kind: Kind) => page.frameLocator(`iframe[title="Snapshot: Captured ${kind}"]`)
const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Upgrade' })
const rowOf = (page: Page, name: string) => dialogOf(page).getByRole('listitem', { name })
const picture = (frame: FrameLocator) => frame.locator('#picture')
/** A command of the menus, through the palette: the same on every system (macOS has its menu outside the window). */
async function command(page: Page, name: string) {
  await page.keyboard.press('ControlOrMeta+Shift+p')
  await page.getByRole('combobox', { name: 'Go to File' }).fill(`>${name}`)
  await page.keyboard.press('Enter')
}
/** File ▸ Upgrade… for the snapshot on screen. (Nothing over the page offers it: a click in the page leaves the keys with the page, so the tab is clicked first.) */
async function openUpgrade(page: Page) {
  await expect(page.getByRole('region', { name: 'Upgrade' })).toHaveCount(0)
  await page.getByRole('tab').first().click()
  await command(page, 'Upgrade…')
}
async function upgrade(page: Page, consent: boolean) {
  if (consent) await dialogOf(page).getByRole('checkbox', { name: /do not trust/ }).check()
  await dialogOf(page).getByRole('button', { name: 'Upgrade', exact: true }).click()
}
const close = (page: Page) => dialogOf(page).getByRole('button', { name: 'Close' }).click()

test('an outdated snapshot is upgraded from the menu, with no bar over the page: it gets the current scripts, this viewer’s signature and keeps the capture’s', async () => {
  const file = await captured('linked', { signed: true })
  const before = sha(file)
  const was = await read(file)
  const page = await launch([file])
  const frame = frameOf(page, 'linked')
  // The file's scripts do nothing, and would not run anyway: the viewer's own behaviour turns the page before any upgrade.
  await frame.locator('#next').click()
  await expect(picture(frame)).toHaveAttribute('src', /page2\.png/)
  await openUpgrade(page)
  await expect(rowOf(page, 'linked.wsnp')).toContainText('Newer scripts are available.')
  // Signed by a key the user has not said to trust: nothing happens without saying so.
  await expect(dialogOf(page).getByRole('button', { name: 'Upgrade', exact: true })).toBeDisabled()
  await upgrade(page, true)
  await expect(rowOf(page, 'linked.wsnp')).toContainText('Upgraded and signed')
  await close(page)

  await expect(page.getByRole('tab')).toHaveCount(1)
  await frame.locator('#next').click()
  await expect(picture(frame)).toHaveAttribute('src', /page2\.png/)
  await expect(page.getByRole('contentinfo')).toContainText('Upgraded here (original: unknown key)')
  await expect(page.getByRole('contentinfo')).toContainText('Intact')
  await page.getByRole('tab').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Show Metadata' }).click()
  const metadata = page.getByLabel('Metadata', { exact: true })
  await expect(metadata).toContainText('Original capture')
  await expect(metadata).toContainText('files of the original capture are exactly as captured')

  // On disk: a valid file signed by another key, holding the capture's manifest and signature byte for byte.
  const now = await read(file)
  expect(now.signature.state).toBe('valid')
  expect(now.signature.state === 'valid' && now.signature.fingerprint).not.toBe(fingerprintHex(capture))
  const original = now.entries.get('_wsnp/original/manifest.json')!
  expect(original).toEqual(was.entries.get('manifest.json'))
  expect(now.entries.get('_wsnp/original/signature.json')).toEqual(was.entries.get('signature.json'))
  expect(checkSignature(now.entries.get('_wsnp/original/signature.json')!, original)).toMatchObject({ state: 'valid', fingerprint: fingerprintHex(capture) })
  expectPageKeepScripts(now.entries)
  // The page is as it was, and the old file is in the trash.
  expect(now.entries.get('index.html')).toEqual(was.entries.get('index.html'))
  expect(fs.readdirSync(trashed())).toHaveLength(1)
  expect(sha(path.join(trashed(), '0.wsnp'))).toBe(before)
  expect(fs.readdirSync(dir).filter((name) => name.endsWith('.part'))).toEqual([])
})

test('several files at once: every kind of reader works upgraded, and an altered file is refused and left as it was', async () => {
  const kinds: Kind[] = ['linked', 'stepped', 'pager', 'slider', 'lightbox', 'frame']
  const files: string[] = []
  for (const kind of kinds) files.push(await captured(kind))
  const bad = path.join(dir, 'altered.wsnp')
  await writeWsnp(bad, capturedFiles('linked', { scripts: 'stale' }), capturedOptions('linked', { listing: (listed) => void (listed[0].sha256 = '0'.repeat(64)) }))
  const badBefore = sha(bad)

  let page = await launch([])
  await app!.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: paths })) as unknown as typeof dialog.showOpenDialog
  }, [...files, bad])
  await command(page, 'Upgrade Files')
  await expect(dialogOf(page).getByRole('listitem')).toHaveCount(kinds.length + 1)
  await upgrade(page, true)
  await expect(dialogOf(page).getByRole('status')).toContainText(`${kinds.length} of ${kinds.length + 1}`)
  // Every byte is checked when its turn comes, and the one that fails gets no new signature.
  await expect(rowOf(page, 'altered.wsnp')).toContainText('it gets no new signature')
  for (const kind of kinds) await expect(rowOf(page, `${kind}.wsnp`)).toContainText('Upgraded and signed')
  expect(sha(bad)).toBe(badBefore)
  expect(fs.readdirSync(trashed())).toHaveLength(kinds.length)
  for (const file of files) expectPageKeepScripts((await read(file)).entries)

  await app!.close()
  page = await launch(files)
  await expect(page.getByRole('tab')).toHaveCount(kinds.length)
  const show = (kind: Kind) => page.getByRole('tab', { name: `Captured ${kind}` }).click()

  await show('linked')
  const linked = frameOf(page, 'linked')
  await linked.locator('#next').click()
  await expect(picture(linked)).toHaveAttribute('src', /page2\.png/)
  await linked.locator('#prev').click()
  await expect(picture(linked)).toHaveAttribute('src', /page1\.png/)

  await show('stepped')
  const stepped = frameOf(page, 'stepped')
  await stepped.locator('#next').click()
  await expect(picture(stepped)).toHaveAttribute('src', /page2\.png/)
  await stepped.locator('#pages').selectOption({ index: 2 })
  await expect(picture(stepped)).toHaveAttribute('src', /page3\.png/)

  await show('pager')
  await frameOf(page, 'pager').getByRole('button', { name: 'Next' }).click()
  await expect(frameOf(page, 'pager').locator('#item')).toHaveText('Item 2')

  await show('slider')
  await frameOf(page, 'slider').locator('#next').click()
  await expect(frameOf(page, 'slider').locator('#slide2')).toHaveClass('on')

  await show('lightbox')
  await frameOf(page, 'lightbox').locator('#thumb1').click()
  await expect(frameOf(page, 'lightbox').getByRole('dialog').locator('img')).toHaveAttribute('src', /page1\.png/)
  await frameOf(page, 'lightbox').getByRole('button', { name: 'Next' }).click()
  await expect(frameOf(page, 'lightbox').getByRole('dialog').locator('img')).toHaveAttribute('src', /page2\.png/)

  await show('frame')
  const inner = frameOf(page, 'frame').frameLocator('#inner')
  await inner.locator('#next').click()
  await expect(picture(inner)).toHaveAttribute('src', /page2\.png/)
})

test('the reader options are written when ticked and removed when unticked; the first capture stays through a second upgrade', async () => {
  const file = await captured('linked')
  const was = await read(file)
  const page = await launch([file])
  const frame = frameOf(page, 'linked')

  await command(page, 'Upgrade…')
  const row = rowOf(page, 'linked.wsnp')
  await expect(row).toContainText('Newer scripts are available.')
  await row.getByRole('checkbox', { name: 'Reads right to left' }).check()
  await row.getByRole('checkbox', { name: 'Clicking the right half goes back' }).check()
  await upgrade(page, true)
  await expect(row).toContainText('Upgraded and signed')
  await close(page)
  const first = await read(file)
  expect(first.entries.get('index.html')!.toString()).toContain('"direction":"rtl"')
  expect(first.entries.get('index.html')!.toString()).toContain('"pictureSides":true')

  // Right to left: the Left arrow goes on, and so does a click on the left half of the picture.
  await picture(frame).click({ position: { x: 30, y: 200 } })
  await expect(picture(frame)).toHaveAttribute('src', /page2\.png/)
  await picture(frame).click({ position: { x: 270, y: 200 } })
  await expect(picture(frame)).toHaveAttribute('src', /page1\.png/)
  await picture(frame).press('ArrowLeft')
  await expect(picture(frame)).toHaveAttribute('src', /page2\.png/)

  // Up to date now: only the options are left to change.
  await openUpgrade(page)
  await expect(rowOf(page, 'linked.wsnp')).toContainText('Already up to date.')
  await expect(dialogOf(page).getByRole('button', { name: 'Upgrade', exact: true })).toBeDisabled()
  await rowOf(page, 'linked.wsnp').getByRole('checkbox', { name: 'Clicking the right half goes back' }).uncheck()
  await rowOf(page, 'linked.wsnp').getByRole('checkbox', { name: 'Reads right to left' }).uncheck()
  // Its own signature now: nothing to confirm.
  await expect(dialogOf(page).getByRole('checkbox', { name: /do not trust/ })).toHaveCount(0)
  await upgrade(page, false)
  await expect(rowOf(page, 'linked.wsnp')).toContainText('Upgraded and signed')
  const second = await read(file)
  expect(second.entries.get('index.html')!.toString()).not.toContain('"direction"')
  expect(second.entries.get('index.html')!.toString()).not.toContain('"pictureSides"')
  expect(second.entries.get('_wsnp/original/manifest.json')).toEqual(was.entries.get('manifest.json'))
})

test('a password-protected file is refused with its reason, also when it is open and unlocked, and is left as it is', async () => {
  const plain = await captured('linked', { name: 'plain.wsnp' })
  const locked = path.join(dir, 'locked.wsnp')
  await protectFile(plain, locked, { password: 'a long enough password', iterations: 100_000 })
  fs.rmSync(plain)
  const before = sha(locked)
  const page = await launch([locked])
  const dialog = page.getByRole('dialog', { name: 'Password required' })
  await dialog.getByLabel('Password', { exact: true }).fill('a long enough password')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('tab', { name: 'Captured linked' })).toBeVisible()
  // The page of an unlocked file works with the viewer's own behaviour, as any file does.
  const frame = frameOf(page, 'linked')
  await frame.locator('#next').click()
  await expect(picture(frame)).toHaveAttribute('src', /page2\.png/)
  await openUpgrade(page)
  await expect(rowOf(page, 'locked.wsnp')).toContainText('Password-protected: an upgrade does not work on protected files')
  await expect(dialogOf(page).getByRole('button', { name: 'Upgrade', exact: true })).toBeDisabled()
  await dialogOf(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(dialogOf(page)).toHaveCount(0)
  expect(sha(locked)).toBe(before)
  expect(fs.existsSync(trashed())).toBe(false)
  expect(fs.readdirSync(dir).filter((n) => n.endsWith('.part'))).toEqual([])
})

test('when the old file cannot be moved to the trash, it stays as it is and nothing is left beside it', async () => {
  const file = await captured('linked')
  const before = sha(file)
  const page = await launch([file], 'fails')
  await openUpgrade(page)
  await upgrade(page, true)
  await expect(rowOf(page, 'linked.wsnp')).toContainText('could not be moved to the system trash')
  await close(page)
  expect(sha(file)).toBe(before)
  expect(fs.readdirSync(dir).filter((name) => name !== 'profile')).toEqual(['linked.wsnp'])
  // The snapshot is still open.
  await expect(page.getByRole('tab')).toHaveCount(1)
  await expect(frameOf(page, 'linked').locator('h1')).toHaveText('Captured linked')
})

test('the old file goes to the system trash', async () => {
  test.skip(process.platform !== 'linux' || Boolean(spawnSync('gio', ['--version']).error), 'the trash of the test is the freedesktop one, through gio')
  // Not in the temporary folder: there is no trash for a memory file system. The data folder, and so the trash, is the test's own.
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(os.homedir(), '.cache'), { recursive: true })
  dir = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'wsnp-e2e-upgrade-'))
  const data = path.join(dir, 'data')
  const file = await captured('linked')
  const before = sha(file)
  const page = await launch([file], null, { XDG_DATA_HOME: data })
  await openUpgrade(page)
  await upgrade(page, true)
  await expect(rowOf(page, 'linked.wsnp')).toContainText('Upgraded and signed')
  expect(sha(path.join(data, 'Trash', 'files', 'linked.wsnp'))).toBe(before)
  expect(sha(file)).not.toBe(before)
})
