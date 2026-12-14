import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type FrameLocator, type Page } from '@playwright/test'
import { navigationFiles, writeWsnp } from '../fixtures/build.ts'

// End-to-end: a snapshot's frame goes to the files of its snapshot and nowhere else (a click on a web link opens the browser: snapshots.spec.ts).
const noSandbox = process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []
let dir: string
let app: ElectronApplication | undefined

test.beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsnp-e2e-framenav-'))))
test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

async function open(): Promise<{ page: Page; frame: FrameLocator }> {
  const file = path.join(dir, 'places.wsnp')
  await writeWsnp(file, navigationFiles(), { title: 'Places' })
  app = await electron.launch({ args: ['.', `--user-data-dir=${path.join(dir, 'profile')}`, ...noSandbox, file] })
  const page = await app.firstWindow()
  const frame = page.frameLocator('iframe[title="Snapshot: Places"]')
  await expect(frame.locator('h1')).toHaveText('First')
  return { page, frame }
}

/** The ways a page has of taking its own frame somewhere without a click. Run inside the frame: `[way, url]`. */
const ways = ['a script', 'a link the script follows', 'a meta refresh']
function go(_: Element, [way, url]: string[]): void {
  if (way === 'a script') location.assign(url)
  else if (way === 'a meta refresh') document.head.append(Object.assign(document.createElement('meta'), { httpEquiv: 'refresh', content: `0;url=${url}` }))
  else {
    const a = Object.assign(document.createElement('a'), { href: url })
    document.body.append(a)
    a.click()
  }
}
const places = ['wsnp-ui://host/index.html', 'data:text/html,<h1>Elsewhere</h1>', 'blob:']

for (const way of ways) {
  test(`${way} cannot take the frame to the interface, a data: address or a blob:`, async () => {
    const { page, frame } = await open()
    const body = frame.locator('body')
    for (const place of places) {
      await body.evaluate(() => void Object.assign(window, { stayed: true }))
      // (A `blob:` address has to be made by the page it is opened from.)
      const url = place === 'blob:' ? await body.evaluate(() => URL.createObjectURL(new Blob(['<h1>Elsewhere</h1>'], { type: 'text/html' }))) : place
      await body.evaluate(go, [way, url])
      // (A navigation that was let through has left by now.)
      await page.waitForTimeout(700)
      expect(await body.evaluate(() => [location.protocol, document.querySelector('h1')?.textContent, (window as unknown as { stayed?: boolean }).stayed]), place).toEqual(['wsnp:', 'First', true])
    }
  })
}

test('the pages and the anchors of the snapshot are still reached, and a frame in the page stays where it is', async () => {
  const { page, frame } = await open()
  const inner = frame.frameLocator('#inner')
  await expect(inner.locator('h1')).toHaveText('Framed')
  await inner.locator('body').evaluate(() => location.assign('data:text/html,<h1>Elsewhere</h1>'))
  await page.waitForTimeout(700)
  await expect(inner.locator('h1')).toHaveText('Framed')

  await frame.locator('#down').evaluate((a: HTMLAnchorElement) => a.click())
  await expect.poll(() => frame.locator('body').evaluate(() => [location.hash, scrollY > 1000])).toEqual(['#end', true])
  await frame.locator('#next').evaluate((a: HTMLAnchorElement) => a.click())
  await expect(frame.locator('h1')).toHaveText('Second')
  await frame.locator('body').evaluate(() => history.back())
  await expect(frame.locator('h1')).toHaveText('First')
})
