import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type FrameLocator } from '@playwright/test'
import { srcdocFiles, writeSampleWsnp, writeWsnp } from '../fixtures/build.ts'
import { startProbeServer } from '../prototype/harness.ts'
import { pdfInfo } from '../prototype/pdf-text.ts'

// End-to-end: frames that a page writes itself (`<iframe srcdoc>`, as PageKeep saves frames) take their files from the archive, and nothing else.
const noSandbox = process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []
let dir: string
let app: ElectronApplication | undefined

test.beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsnp-e2e-frames-'))))
test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

/** What the picture of another address does in a document: `loaded` or `refused`. */
const asks = (frame: FrameLocator, url: string) =>
  frame.locator('body').evaluate((_body, src) => new Promise<string>((resolve) => {
    const picture = new Image()
    picture.onload = () => resolve('loaded')
    picture.onerror = () => resolve('refused')
    picture.src = src
  }), url)

test('a srcdoc frame, and one inside it, take pictures and styles from their own snapshot only, on screen and in a PDF, and run no script of it', async () => {
  const other = path.join(dir, 'other.wsnp')
  await writeSampleWsnp(other, { title: 'Other', url: 'https://other.example/' })
  const file = path.join(dir, 'frames.wsnp')
  await writeWsnp(file, srcdocFiles(), { title: 'Frames', url: 'https://frames.example/' })
  const printed = path.join(dir, 'printed.pdf')
  const server = await startProbeServer()
  try {
    app = await electron.launch({ args: ['.', `--user-data-dir=${path.join(dir, 'profile')}`, ...noSandbox, other, file], env: { ...process.env, WSNP_PRINT_TO: printed } as Record<string, string> })
    const page = await app.firstWindow()
    await expect(page.getByRole('tab')).toHaveCount(2)
    const outer = page.frameLocator('iframe[title="Snapshot: Frames"]').frameLocator('#outer')
    const inner = outer.frameLocator('#inner')
    for (const frame of [outer, inner]) {
      // The picture and the style of the archive reach the frame; the script it asks for does not run.
      await expect.poll(() => frame.locator('#i').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(40)
      await expect(frame.locator('#p')).toHaveCSS('color', 'rgb(255, 0, 0)')
      await expect(frame.locator('#p')).toHaveText('static')
    }

    // Being written inside the page gives a frame nothing the page does not have: not another open snapshot, not the network.
    const theirs = await page.locator('iframe[title="Snapshot: Other"]').getAttribute('src')
    for (const frame of [outer, inner]) {
      expect(await asks(frame, new URL('assets/images/logo.png', theirs!).href)).toBe('refused')
      expect(await asks(frame, `${server.origin}/picture.png`)).toBe('refused')
    }
    expect(server.hits).toEqual([])
    // Its address may gain a fragment (`about:srcdoc#…`): it is still the same frame of the same page.
    await inner.locator('body').evaluate(() => void (location.hash = 'there'))
    expect(await asks(inner, 'assets/images/logo.png?again')).toBe('loaded')

    // The view that prints the page serves its frames too.
    await page.getByRole('navigation', { name: 'Activity Bar' }).getByRole('button', { name: 'Print…' }).click()
    const framesPrinted = async () => (fs.existsSync(printed) ? (await pdfInfo(fs.readFileSync(printed))).text.match(/styled\s+by\s+the\s+archive/g)?.length : 0)
    await expect.poll(() => framesPrinted().catch(() => 0)).toBe(2)
  } finally {
    await server.close()
  }
})
