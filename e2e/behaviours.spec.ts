import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type FrameLocator, type Page } from '@playwright/test'
import { actionFiles, BEHAVIOUR_PAGES, behaviourFiles, linkFiles, MARK, refreshFiles } from '../fixtures/behaviours.ts'
import { writeWsnp, type FixtureFile } from '../fixtures/build.ts'
import { takesMouse } from './frame.ts'

// End-to-end: no script a file carries runs, and the viewer's own code gives the page its standard behaviours and its basic actions (draft -01, Section 7).
const noSandbox = process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []
let dir: string
let app: ElectronApplication | undefined

test.beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsnp-e2e-behaviours-'))))
test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

async function open(files: FixtureFile[]): Promise<{ page: Page; frame: FrameLocator; go: (name: string) => Promise<void> }> {
  const file = path.join(dir, 'file.wsnp')
  await writeWsnp(file, files, { title: 'Subject' })
  app = await electron.launch({ args: ['.', `--user-data-dir=${path.join(dir, 'profile')}`, ...noSandbox, file] })
  const page = await app.firstWindow()
  const element = page.locator('iframe[title="Snapshot: Subject"]')
  const frame = page.frameLocator('iframe[title="Snapshot: Subject"]')
  await expect(frame.locator('body')).toBeVisible()
  await ready(frame)
  const go = async (name: string) => {
    await element.evaluate((el: HTMLIFrameElement, to) => void (el.src = new URL(to, el.src).href), `${name}.html`)
    await expect.poll(() => frame.locator('body').evaluate(() => [location.pathname, document.readyState])).toEqual([`/${name}.html`, 'complete'])
    await ready(frame)
  }
  return { page, frame, go }
}

/** The viewer's code is in the document, and the frame takes the mouse. */
async function ready(frame: FrameLocator): Promise<void> {
  await expect.poll(() => frame.locator('body').evaluate(() => '__wsnpReader' in window)).toBe(true)
  await takesMouse(frame)
}

const ran = (frame: FrameLocator) => frame.locator('html').getAttribute('data-file-script')
const clipboard = () => app!.evaluate(async ({ clipboard }) => await clipboard.readText())

test('every behaviour document’s example works, and the script of the file does not run', async () => {
  const { page, frame, go } = await open(behaviourFiles(MARK))
  const on = (selector: string) => frame.locator(selector)
  const button = (name: string) => frame.getByRole('button', { name, exact: true })
  expect(Object.keys(BEHAVIOUR_PAGES)).toHaveLength(14)

  await test.step('tabs', async () => {
    await go('tabs')
    await frame.getByRole('tab', { name: 'Two' }).click()
    await expect(on('#two')).toBeVisible()
    await expect(on('#one')).toBeHidden()
    await expect(frame.getByRole('tab', { name: 'Two' })).toHaveAttribute('aria-selected', 'true')
    expect(await ran(frame)).toBeNull()
  })

  await test.step('disclosure', async () => {
    await go('disclosure')
    await button('Details').click()
    await expect(on('#more')).toBeVisible()
    await button('Details').click()
    await expect(on('#more')).toBeHidden()
    await frame.getByRole('link', { name: 'See the note' }).click()
    await expect(on('#note')).toBeVisible()
    await expect(button('Details')).toHaveAttribute('aria-expanded', 'true')
    // A link that is itself a control opens what it controls, once.
    await on('#control-link').click()
    await expect(on('#extra')).toBeVisible()
    await button('Expand all').click()
    await expect(on('#more')).toBeVisible()
  })

  await test.step('toggles', async () => {
    await go('toggles')
    await button('Details').click()
    await expect(on('#more')).toBeVisible()
    await expect(button('Details')).toHaveAttribute('aria-expanded', 'true')
    await button('Menu').click()
    await expect(frame.getByRole('link', { name: 'Entry' })).toBeVisible()
    await on('#outside').click()
    await expect(frame.getByRole('link', { name: 'Entry' })).toBeHidden()
  })

  await test.step('modal', async () => {
    await go('modal')
    await button('About').click()
    await expect(on('#about')).toBeVisible()
    await button('Close').click()
    await expect(on('#about')).toBeHidden()
    await button('About').click()
    await page.keyboard.press('Escape')
    await expect(on('#about')).toBeHidden()
  })

  await test.step('choices', async () => {
    await go('choices')
    await frame.getByLabel('Yes').check()
    await expect(frame.getByText('Then go on.')).toBeVisible()
    await expect(frame.getByLabel('Yes')).toBeChecked()
    await frame.getByLabel('No').check()
    await expect(frame.getByText('Come back later.')).toBeVisible()
    await expect(frame.getByText('Then go on.')).toHaveCount(0)
  })

  await test.step('choices of elements with a role, and a question an answer reveals', async () => {
    await go('choices-roles')
    await frame.getByRole('radio', { name: 'Red' }).click()
    await expect(frame.getByRole('radio', { name: 'Red' })).toHaveAttribute('aria-checked', 'true')
    await frame.getByLabel('Tell me more').check()
    await expect(frame.getByText('More about red.')).toBeVisible()
    await frame.getByRole('radio', { name: 'Blue' }).click()
    await expect(frame.getByRole('radio', { name: 'Red' })).toHaveAttribute('aria-checked', 'false')
    await expect(frame.getByText('Blue it is.')).toBeVisible()
  })

  await test.step('pager', async () => {
    await go('pager')
    await button('Next').click()
    await expect(frame.getByText('Second item')).toBeVisible()
    await button('Next').click()
    await expect(frame.getByText('Second item')).toBeVisible()
    await button('Previous').click()
    await expect(frame.getByText('First item')).toBeVisible()
  })

  await test.step('slider', async () => {
    await go('slider')
    await button('>').click()
    await expect(on('[data-snap-part="s1:1"]')).toHaveClass('slide active')
    await expect(on('[data-snap-part="s1:0"]')).toHaveClass('slide')
    // Only the attributes of the contract are applied, whatever the data names.
    await expect(on('[title]')).toHaveCount(0)
    await button('<').click()
    await expect(on('[data-snap-part="s1:0"]')).toHaveClass('slide active')
  })

  await test.step('sequence', async () => {
    await go('sequence')
    const picture = frame.getByRole('img', { name: 'Page' })
    await frame.getByRole('link', { name: 'Next' }).click()
    await expect(picture).toHaveAttribute('src', 'assets/images/page-2.png')
    await expect(on('[data-snap-seq-current]')).toHaveText('2')
    await page.keyboard.press('ArrowLeft')
    await expect(on('[data-snap-seq-current]')).toHaveText('1')
    await page.keyboard.press('ArrowRight')
    await expect(on('[data-snap-seq-current]')).toHaveText('2')
    // It does not turn on a click: the site did not.
    await picture.click()
    await expect(on('[data-snap-seq-current]')).toHaveText('2')
  })

  await test.step('sequence, right to left, the side of the picture deciding', async () => {
    await go('sequence-rtl')
    const picture = frame.getByRole('img', { name: 'Page' })
    const current = on('[data-snap-seq-current]')
    const box = (await picture.boundingBox())!
    const click = (side: 'left' | 'right') => picture.click({ position: { x: side === 'left' ? 10 : box.width - 10, y: box.height / 2 } })
    await click('left') // onward, right to left
    await expect(current).toHaveText('2')
    await click('right')
    await expect(current).toHaveText('1')
    await click('right') // none before the first
    await expect(current).toHaveText('1')
    await page.keyboard.press('ArrowLeft')
    await expect(current).toHaveText('2')
    await page.keyboard.press('ArrowRight')
    await expect(current).toHaveText('1')
    // The link around the picture is not followed; from the keyboard it goes on.
    await on('#around').focus()
    await page.keyboard.press('Enter')
    await expect(current).toHaveText('2')
    expect(await frame.locator('body').evaluate(() => location.pathname)).toBe('/sequence-rtl.html')
    await frame.getByLabel('Pages').selectOption('Page 3')
    await expect(current).toHaveText('3')
    await button('Go to').click()
    await frame.getByRole('spinbutton').fill('1')
    await frame.getByRole('spinbutton').press('Enter')
    await expect(current).toHaveText('1')
    await button('Wide').click()
    await expect(on('#modes')).toHaveClass('wide')
  })

  await test.step('sequence, with members the contract does not allow', async () => {
    await go('sequence-plain')
    await frame.getByRole('img', { name: 'Page' }).click()
    await expect(on('[data-snap-seq-current]')).toHaveText('1')
  })

  await test.step('lightbox', async () => {
    await go('lightbox')
    await frame.getByRole('link', { name: 'One' }).click()
    const overlay = frame.getByRole('dialog')
    await expect(overlay.getByText('One · 1 / 2')).toBeVisible()
    await page.keyboard.press('ArrowRight')
    await expect(overlay.getByText('Two · 2 / 2')).toBeVisible()
    await overlay.getByRole('button', { name: 'Previous' }).click()
    await expect(overlay.getByText('One · 1 / 2')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(overlay).toHaveCount(0)
    expect(await frame.locator('body').evaluate(() => location.pathname)).toBe('/lightbox.html')
  })

  await test.step('editors', async () => {
    await go('editors')
    await button('Copy').click()
    await expect.poll(clipboard).toBe('const answer = 42;')
    await button('Enable word wrap').click()
    await expect(on('pre')).toHaveCSS('white-space', 'pre-wrap')
    await button('Disable word wrap').click()
    await expect(on('pre')).toHaveCSS('white-space', 'pre')
  })

  await test.step('splitter', async () => {
    await go('splitter')
    const width = () => on('#left').evaluate((el) => Math.round(el.getBoundingClientRect().width))
    const before = await width()
    await frame.getByRole('separator').focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(width).toBe(before + 20)
    const handle = (await frame.getByRole('separator').boundingBox())!
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(handle.x + handle.width / 2 + 50, handle.y + handle.height / 2, { steps: 5 })
    await page.mouse.up()
    await expect.poll(width).toBe(before + 70)
  })

  expect(await ran(frame)).toBeNull()
})

test('a page that loads no script of _wsnp/ is given no behaviour', async () => {
  const { frame, go } = await open(behaviourFiles(MARK))
  await go('without')
  await frame.getByRole('tab', { name: 'Two' }).click()
  await expect(frame.locator('#two')).toBeHidden()
  await expect(frame.getByRole('tab', { name: 'Two' })).toHaveAttribute('aria-selected', 'false')
})

/** The browser cannot be driven: the main process answers for it, and keeps what it was asked. */
const stubBrowser = () =>
  app!.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __external: string[] }
    g.__external = []
    shell.openExternal = (async (url: string) => void g.__external.push(url)) as unknown as typeof shell.openExternal
  })
const external = () => app!.evaluate(() => (globalThis as unknown as { __external: string[] }).__external)

test('a web link of the page opens in the browser when the user follows it, and frames written in the page have their actions', async () => {
  const { page, frame } = await open(linkFiles())
  await stubBrowser()
  const expected: string[] = []
  const opens = async (url: string, how: () => Promise<unknown>) => {
    await how()
    expected.push(url)
    await expect.poll(external).toEqual(expected)
  }
  await opens('https://example.com/more', () => frame.locator('#web').click())
  await opens('mailto:someone@example.com?subject=A%20b', () => frame.locator('#mail').click())
  await opens('https://example.com/around', () => frame.locator('#deep').click())
  await opens('https://example.com/more', async () => {
    await frame.locator('#web').focus()
    await page.keyboard.press('Enter')
  })
  await frame.frameLocator('#plain').locator('button').click()
  await expect(frame.frameLocator('#plain').locator('#x')).toBeVisible()
  await opens('https://example.com/blank', () => frame.locator('#blank').click())
  // What leads nowhere leaves the page where it is: a phone number, and any link of a frame written in the page.
  await frame.locator('#tel').click()
  await frame.frameLocator('#plain').locator('a').click()
  await page.waitForTimeout(700)
  expect(await external()).toEqual(expected)
  await expect(frame.locator('#web')).toBeVisible()
  await expect(frame.frameLocator('#plain').locator('a')).toBeVisible()
})

test('a page that leaves by itself opens nothing, right after a click or not', async () => {
  const { page, frame } = await open(refreshFiles('https://example.com/by-itself', 3))
  await stubBrowser()
  await page.waitForTimeout(2000)
  await frame.locator('button').click()
  await page.waitForTimeout(2500)
  expect(await external()).toEqual([])
})

test('a frame of one snapshot does not become a page of another', async () => {
  const mine = path.join(dir, 'file.wsnp')
  const other = path.join(dir, 'other.wsnp')
  await writeWsnp(mine, linkFiles(), { title: 'Subject' })
  await writeWsnp(other, behaviourFiles(MARK), { title: 'Other' })
  app = await electron.launch({ args: ['.', `--user-data-dir=${path.join(dir, 'profile')}`, ...noSandbox, other, mine] })
  const page = await app.firstWindow()
  await expect(page.getByRole('tab')).toHaveCount(2)
  const frame = page.frameLocator('iframe[title="Snapshot: Subject"]')
  await expect(frame.locator('#web')).toBeVisible()
  const theirs = (await page.locator('iframe[title="Snapshot: Other"]').getAttribute('src'))!
  // From the page: the reader cancels it, and the page stays.
  await frame.locator('body').evaluate((_body, url) => location.assign(url), theirs)
  await page.waitForTimeout(700)
  await expect(frame.locator('#web')).toBeVisible()
  // From a frame written in the page: the policy of the page refuses it.
  await frame.frameLocator('#plain').locator('body').evaluate((_body, url) => location.assign(url), theirs)
  await page.waitForTimeout(700)
  expect(page.frames().filter((f) => f.url() === theirs)).toHaveLength(1)
})

test('no script of a file runs, in any form, and the basic actions work as written', async () => {
  const { page, frame } = await open(actionFiles())
  const on = (selector: string) => frame.locator(selector)
  // (Not by role: the form of the page shadows DOM methods with the names of its controls, which the test tool’s own walk does not survive.)
  const button = (name: string) => frame.locator('button', { hasText: new RegExp(`^${name}$`) })

  await test.step('nothing the file carries has run', async () => {
    await on('#js-link').click()
    await button('A handler').click()
    await page.waitForTimeout(500)
    expect(await ran(frame)).toBeNull()
    for (const inner of page.frames().filter((f) => f !== page.mainFrame())) {
      expect(await inner.evaluate(() => document.documentElement.getAttribute('data-file-script')), inner.url()).toBeNull()
    }
  })

  await test.step('toggle, and aria-expanded', async () => {
    await button('Details').click()
    await expect(on('#more')).toBeVisible()
    await expect(button('Details')).toHaveAttribute('aria-expanded', 'true')
    await button('Details').click()
    await expect(on('#more')).toBeHidden()
    await expect(button('Details')).toHaveAttribute('aria-expanded', 'false')
  })

  await test.step('next and previous', async () => {
    const shown = () => on('#pics').evaluate((el) => Array.from(el.querySelectorAll(':scope > span:not([hidden])'), (s) => s.textContent).join())
    await button('Back').click()
    expect(await shown()).toBe('one')
    await button('Forward').click()
    expect(await shown()).toBe('two')
    await button('Forward').click()
    await button('Forward').click()
    expect(await shown()).toBe('three')
    await button('Back').click()
    expect(await shown()).toBe('two')
  })

  await test.step('a list of actions', async () => {
    await button('Several').click()
    await expect(on('#a')).toBeVisible()
    await expect(on('#b')).toBeHidden()
    await expect(on('#c')).toHaveClass('on flip')
    await button('Names').click()
    await expect(on('[id="héllo"]')).toBeVisible()
    await expect(on('[id="日本"]')).toBeVisible()
  })

  await test.step('all or nothing', async () => {
    for (const id of ['#half', '#unknown', '#nbsp']) await on(id).click()
    await button('Missing template').click()
    await expect(on('#a2')).toBeHidden()
    await expect(on('#c')).toHaveClass('on flip')
  })

  await test.step('links and forms', async () => {
    const at = () => frame.locator('body').evaluate(() => [location.pathname, location.hash])
    await on('#good-link').click()
    await expect(on('#a2')).toBeVisible()
    expect(await at()).toEqual(['/', ''])
    await on('#bad-link').click()
    await expect.poll(at).toEqual(['/', '#end'])
    await frame.locator('body').evaluate(() => history.replaceState(null, '', location.pathname))
    await on('#inside-link').click()
    await expect.poll(at).toEqual(['/', '#end'])
    await expect(on('#a3')).toBeHidden()
    // With the mouse itself, for the same reason as above.
    await on('#submit').scrollIntoViewIfNeeded()
    const box = (await on('#submit').boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(on('#in-form')).toBeVisible()
    expect(await at()).toEqual(['/', '#end'])
  })

  await test.step('keyboard', async () => {
    await expect(on('#plain')).toHaveAttribute('tabindex', '0')
    await expect(on('#not-operable')).not.toHaveAttribute('tabindex')
    await on('#plain').focus()
    await page.keyboard.press('Enter')
    await expect(on('#by-key')).toBeVisible()
    await page.keyboard.press('Space')
    await expect(on('#by-key')).toBeHidden()
    await on('#box').focus()
    await page.keyboard.press('Space')
    await expect(on('#extra')).toBeVisible()
  })

  await test.step('a label of a check box with actions applies them once', async () => {
    await frame.getByText('Tell me more', { exact: true }).click()
    await expect(on('#extra')).toBeHidden()
  })

  await test.step('swap puts in an inert copy', async () => {
    await button('Put in').click()
    await expect(on('#swapped')).toBeVisible()
    const inside = () => on('#region').evaluate((region) => ({
      active: region.querySelectorAll('script, base, meta, object, embed').length,
      handlers: Array.from(region.querySelectorAll('*')).filter((el) => Array.from(el.attributes).some((a) => a.name.startsWith('on'))).length,
      nested: region.querySelector('template')!.content.querySelectorAll('script, [onclick]').length,
    }))
    expect(await inside()).toEqual({ active: 0, handlers: 0, nested: 0 })
    await expect(on('#new-plain')).toHaveAttribute('tabindex', '0')
    await button('Again').focus()
    await page.keyboard.press('Enter')
    // The element with the same id has the focus.
    await expect(button('Again')).toBeFocused()
    expect(await ran(frame)).toBeNull()
  })

  await test.step('a frame written in the page has its actions too, and runs nothing', async () => {
    const inline = frame.frameLocator('#inline')
    await inline.locator('button').click()
    await expect(inline.locator('#x')).toBeVisible()
    expect(await ran(inline)).toBeNull()
    expect(await ran(frame)).toBeNull()
  })
})
