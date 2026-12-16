import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type FrameLocator, type Locator, type Page } from '@playwright/test'
import { writeWsnp } from '../fixtures/build.ts'
import { triggerFiles } from '../fixtures/triggers.ts'
import { takesMouse } from './frame.ts'

// End-to-end: the four triggers of the basic actions (draft -01, Section 7.3) in the viewer. The pages are the examples of the draft and the cases around them;
// the input is the browser's own (keys, the mouse, a tap), because a change the page makes for itself applies nothing, as the draft requires.
const noSandbox = process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []
let dir: string
let app: ElectronApplication | undefined

test.beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsnp-e2e-triggers-'))))
test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

async function open(): Promise<{ page: Page; frame: FrameLocator; go: (name: string) => Promise<void> }> {
  const file = path.join(dir, 'file.wsnp')
  await writeWsnp(file, triggerFiles(), { title: 'Subject' })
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

/** The state of some elements by id: "h" for hidden, "v" for shown. */
const states = (frame: FrameLocator, ...ids: string[]) =>
  frame.locator('body').evaluate((_body, list) => list.map((id) => (document.getElementById(id)!.hidden ? 'h' : 'v')).join(''), ids)

const classes = (locator: Locator) => locator.evaluate((el) => el.className)

/** A tap of a finger, as the browser makes it from touch input (the touch events of the protocol, not a mouse). */
async function tap(page: Page, locator: Locator): Promise<void> {
  const box = (await locator.boundingBox())!
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const session = await page.context().newCDPSession(page)
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    await session.detach()
  }
}

test('the examples of the draft work: click, change, key and hover', async () => {
  const { page, frame, go } = await open()
  const on = (selector: string) => frame.locator(selector)

  await test.step('click', async () => {
    await go('click')
    await on('button:has-text("Details")').click()
    await expect(on('#more')).toBeVisible()
    await expect(on('button:has-text("Details")')).toHaveAttribute('aria-expanded', 'true')
    await on('button:has-text("Next")').click()
    expect(await states(frame, 'pics')).toBe('v')
    await expect(on('#pics img[alt="Two"]')).toBeVisible()
    await on('button:has-text("Back")').click()
    await expect(on('#pics img[alt="One"]')).toBeVisible()
  })

  await test.step('change: a select, with the value in the names', async () => {
    await go('change')
    // Nothing applied at load: what the page recorded is what it shows.
    expect(await states(frame, 'size-small', 'size-large', 'gift')).toBe('hhh')
    await on('#size').focus()
    await page.keyboard.press('ArrowDown')
    expect(await states(frame, 'size-small', 'size-large')).toBe('vh')
    await page.keyboard.press('ArrowDown')
    expect(await states(frame, 'size-small', 'size-large')).toBe('hv')
    // The first option has the value "": the name "size-" names nothing, only that action is skipped, and the two hides apply.
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    expect(await states(frame, 'size-small', 'size-large')).toBe('hh')
  })

  await test.step('change: a check box, and radios', async () => {
    await on('input[type=checkbox]').click()
    await expect(on('#gift')).toBeVisible()
    await on('input[type=checkbox]').click()
    await expect(on('#gift')).toBeHidden()
    await on('input[value=tea]').click()
    expect([await classes(on('#tea')), await classes(on('#coffee'))]).toEqual(['chosen', ''])
    await on('input[value=coffee]').click()
    expect([await classes(on('#tea')), await classes(on('#coffee'))]).toEqual(['', 'chosen'])
  })

  await test.step('key', async () => {
    await go('key')
    expect(await states(frame, 'help')).toBe('h')
    await on('#panel button').focus()
    await page.keyboard.press('ArrowRight')
    await expect(on('#pics img[alt="Two"]')).toBeVisible()
    await page.keyboard.press('ArrowLeft')
    await expect(on('#pics img[alt="One"]')).toBeVisible()
    await page.keyboard.press('h')
    await expect(on('#help')).toBeVisible()
    // The closest element with a binding for the key: the panel closes, and the help of the page stays.
    await page.keyboard.press('Escape')
    await expect(on('#panel')).toBeHidden()
    await expect(on('#help')).toBeVisible()
    // The focus left with the panel: the key reaches the page.
    await expect(on('#panel button')).not.toBeFocused()
    await page.keyboard.press('Escape')
    await expect(on('#help')).toBeHidden()
  })

  await test.step('hover: the pointer', async () => {
    await go('hover')
    await on('#products').hover()
    await expect(on('#sub')).toBeVisible()
    await expect(on('#products')).toHaveClass('open')
    await on('#sub a').first().hover()
    await expect(on('#sub')).toBeVisible()
    await on('span[data-wsnp-hover]').hover()
    await expect(on('#sub')).toBeHidden()
    await expect(on('#products')).not.toHaveClass('open')
    await expect(on('#note')).toBeVisible()
    await page.mouse.move(600, 400)
    await expect(on('#note')).toBeHidden()
  })

  await test.step('hover: the keyboard', async () => {
    // The text of a hover that cannot take the focus is given tabindex 0, and a link already can.
    await expect(on('span[data-wsnp-hover]')).toHaveAttribute('tabindex', '0')
    await expect(on('#products')).not.toHaveAttribute('tabindex')
    await on('#products').focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(on('#sub')).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(on('#sub')).toBeVisible()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(on('#sub')).toBeHidden()
    await expect(on('span[data-wsnp-hover]')).toBeFocused()
    await expect(on('#note')).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(on('#note')).toBeHidden()
  })
  expect(await ran(frame)).toBeNull()
})

test('change: names made from the value, what is skipped, what is ignored, and what is not a change of the user', async () => {
  const { page, frame, go } = await open()
  const on = (selector: string) => frame.locator(selector)
  await go('change-more')
  expect(await states(frame, 'pa', 'pb', 'p', 'm1', 'mb', 'u1', 'tx', 'ta', 'outer', 'inner', 'rs', 'sc')).toBe('hhhvhvhhhhhh')

  await test.step('a name built from the value that is not a name, or names nothing, skips only its action', async () => {
    await on('#s').focus()
    await page.keyboard.press('ArrowDown') // b
    expect(await states(frame, 'pa', 'pb', 'p')).toBe('hvh')
    await page.keyboard.press('ArrowDown') // "": the name "p"
    expect(await states(frame, 'pa', 'pb', 'p')).toBe('hhv')
    // A ";" or a white space in the value does not make a name: the traps of those names stay as recorded, and the hides apply.
    for (const trap of ['px;y', 'pa b', 'pa b']) {
      await page.keyboard.press('ArrowDown')
      expect(await states(frame, 'pa', 'pb', trap), JSON.stringify(trap)).toBe('hhh')
    }
    // (What it shows stays: the list does not hide "p".)
    expect(await states(frame, 'p')).toBe('v')
    await page.keyboard.press('ArrowDown') // q: a name that is valid and names nothing
    expect(await states(frame, 'pa', 'pb')).toBe('hh')
  })

  await test.step('a name without the value that names nothing ignores the whole list, and so does an unknown action', async () => {
    await on('#missing').focus()
    await page.keyboard.press('ArrowDown')
    expect(await states(frame, 'm1', 'mb')).toBe('vh')
    await on('#unknown').focus()
    await page.keyboard.press('ArrowDown')
    expect(await states(frame, 'u1')).toBe('v')
  })

  await test.step('swap: the second target comes from the value, must be a template, and the copy is inert', async () => {
    await on('#by-value').focus()
    await page.keyboard.press('ArrowDown')
    await expect(on('#region b')).toHaveText('B')
    // An element that exists and is not a template ignores the list: the region keeps what it has.
    await page.keyboard.press('ArrowDown')
    await expect(on('#region b')).toHaveText('B')
    expect(await on('#region').evaluate((r) => ({ active: r.querySelectorAll('script').length, handlers: r.querySelectorAll('[onclick]').length }))).toEqual({ active: 0, handlers: 0 })
    await on('#region #q').click()
    expect(await ran(frame)).toBeNull()
  })

  await test.step('a text field and a text area change when the user leaves them with a new value', async () => {
    await on('#text').focus()
    await page.keyboard.type('x')
    expect(await states(frame, 'tx')).toBe('h')
    await page.keyboard.press('Tab')
    expect(await states(frame, 'tx')).toBe('v')
    await on('#area').focus()
    await page.keyboard.type('x')
    await page.keyboard.press('Tab')
    expect(await states(frame, 'ta')).toBe('v')
  })

  await test.step('the value of a check box is its attribute, or "on", checked or not', async () => {
    await on('#box1').click()
    expect(await classes(on('#v1'))).toBe('on')
    await on('#box1').click()
    expect(await classes(on('#v1'))).toBe('')
    await on('#box2').click()
    expect(await classes(on('#on'))).toBe('on')
  })

  await test.step('the closest element with the attribute wins', async () => {
    await on('#nested').click()
    expect(await states(frame, 'outer', 'inner')).toBe('hv')
  })

  await test.step('click and change on one control are independent', async () => {
    await on('#both').click()
    expect(await classes(on('#both-target'))).toBe('a b')
  })

  await test.step('a reset and a change the page makes itself apply nothing', async () => {
    await on('#reset-box').click()
    expect(await states(frame, 'rs')).toBe('v')
    await on('#reset').click()
    expect(await on('#reset-box').evaluate((el: HTMLInputElement) => el.checked)).toBe(false)
    expect(await states(frame, 'rs')).toBe('v')
    await on('#scripted').evaluate((el: HTMLInputElement) => {
      el.checked = true
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(await states(frame, 'sc')).toBe('h')
  })

  await test.step('{value} is for the change lists: a click list names the element as written', async () => {
    await on('#click-value').click()
    expect(await states(frame, 'p{value}')).toBe('v')
    expect(await ran(frame)).toBeNull()
  })
  await page.waitForTimeout(100)
})

test('key: fields, links and buttons, modifiers, repeats, the closest binding, and what the syntax refuses', async () => {
  const { page, frame, go } = await open()
  const on = (selector: string) => frame.locator(selector)
  const press = (key: string) => page.keyboard.press(key)

  await test.step('what the key does for itself, and what a binding cancels', async () => {
    await go('key-more')
    // A handler of the page, after the reader's: what it sees is what the reader let through.
    await frame.locator('body').evaluate(() => {
      const seen: [string, boolean][] = []
      Object.assign(window, { seen })
      window.addEventListener('keydown', (e) => seen.push([e.key, e.defaultPrevented]), true)
    })
    const seen = () => frame.locator('body').evaluate(() => (window as unknown as { seen: [string, boolean][] }).seen.splice(0))
    const shown = () => states(frame, 'a', 'b', 'd', 'esc', 'bt', 'op')

    // Fields: only Escape.
    for (const field of ['#field', '#area', '#editable']) {
      await on(field).focus()
      await page.keyboard.type('a')
      await press('Enter')
      await press('1')
      expect(await shown(), field).toBe('hhhhhh')
    }
    expect(await on('#field').inputValue()).toBe('a1')
    await on('#select').focus()
    await press('ArrowDown')
    await press('a')
    expect(await on('#select').inputValue()).toBe('2')
    expect(await states(frame, 'g1', 'g2', 'd')).toBe('vhh')
    await on('#field').focus()
    await press('Escape')
    expect(await shown()).toBe('hhhvhh')
    await seen()

    // A button and an operable element keep Enter and Space, a link its Enter.
    await on('#button').focus()
    await press('Enter')
    await expect(on('#bt')).toBeVisible()
    await on('#operable').focus()
    await press('Space')
    await expect(on('#op')).toBeVisible()
    await on('#link').focus()
    await press('Enter')
    await expect.poll(() => frame.locator('body').evaluate(() => location.hash)).toBe('#after')
    expect(await states(frame, 'a', 'b')).toBe('hh')
    await on('#button').focus()
    await press('Space')
    expect(await states(frame, 'b')).toBe('h')

    // Modifiers: nothing applies, and the key does what it does.
    await on('#plain').focus()
    await seen()
    await press('Control+a')
    await press('Shift+ArrowDown')
    await press('Alt+a')
    expect(await states(frame, 'd', 'g2')).toBe('hh')
    expect((await seen()).every(([, prevented]) => !prevented)).toBe(true)

    // A key whose list cannot be applied: nothing applies and the key is the page's.
    await press('q')
    expect(await seen()).toEqual([['q', false]])

    // The binding applies and no other handler takes the key (that it cancels what the key does is looked at below, on a page that does not move).
    await press('1')
    expect(await states(frame, 'g1')).toBe('h')
    await press('a')
    await press('Space')
    await press('Enter')
    expect(await states(frame, 'd', 'b', 'a')).toBe('vvv')
    expect(await seen()).toEqual([])
    // (Every item is hidden now: "next" shows the first.)
    await press('ArrowDown')
    expect(await states(frame, 'g1', 'g2')).toBe('vh')
    await press('ArrowDown')
    expect(await states(frame, 'g1', 'g2')).toBe('hv')
  })

  await test.step('a repeat cancels the key and applies nothing again', async () => {
    await go('key-repeat')
    await on('#plain').focus()
    await page.keyboard.down('ArrowDown')
    await page.keyboard.down('ArrowDown')
    await page.keyboard.down('ArrowDown')
    await page.keyboard.up('ArrowDown')
    expect(await frame.locator('#g > i').evaluateAll((items) => items.map((i) => (i as HTMLElement).hidden))).toEqual([true, false, true])
    expect(await on('body').evaluate(() => window.scrollY)).toBe(0)
    await press('ArrowDown')
    expect(await frame.locator('#g > i').evaluateAll((items) => items.map((i) => (i as HTMLElement).hidden))).toEqual([true, true, false])
  })

  await test.step('the closest element with a binding for the key, an invalid value is passed over, and a list that cannot apply stops there', async () => {
    await go('key-nested')
    await on('#stuck').focus()
    await press('Escape')
    expect(await states(frame, 'o')).toBe('v')
    await on('#in').focus()
    await press('Enter')
    expect(await states(frame, 'n', 'm')).toBe('vh')
    await press('x')
    expect(await states(frame, 'm')).toBe('v')
    await on('#bad').focus()
    await press('Enter')
    expect(await states(frame, 'nb')).toBe('h')
    await press('Escape')
    expect(await states(frame, 'o')).toBe('h')
  })

  await test.step('a key set, and a list that is not applied in part', async () => {
    await go('key-sets')
    await on('#plain').focus()
    await press('Enter')
    expect([await states(frame, 'a', 'b'), await classes(on('#c'))]).toEqual(['vh', 'on'])
    await press('a')
    expect(await states(frame, 'd')).toBe('v')
    await go('key-all-or-nothing')
    await on('#plain').focus()
    await press('a')
    expect(await states(frame, 'a')).toBe('h')
    await press('b')
    expect(await states(frame, 'b')).toBe('v')
  })

  await test.step('a value that does not match the syntax is ignored whole', async () => {
    await go('key-invalid')
    await on('#plain').focus()
    await press('a')
    expect(await states(frame, 'a')).toBe('h')
  })
  expect(await ran(frame)).toBeNull()
})

test('hover: the pointer, the keyboard, the facts it put back, and the lists it ignores', async () => {
  const { page, frame, go } = await open()
  const on = (selector: string) => frame.locator(selector)

  await test.step('a hover applies when it begins, once, and puts back in reverse when it ends', async () => {
    await go('hover-more')
    expect(await states(frame, 'a', 't', 'v')).toBe('hvv')
    await on('#h').hover()
    await expect(on('#a')).toBeVisible()
    expect(await states(frame, 'a', 't', 'v', 'g1', 'g2')).toBe('vhhhv')
    expect(await classes(on('#c'))).toBe('x on')
    await expect(on('#h')).toHaveAttribute('aria-expanded', 'true')
    // It does not apply again while the pointer stays: what the page does to the target meanwhile is left.
    await on('#a').evaluate((el) => void ((el as HTMLElement).hidden = true))
    const box = (await on('#h').boundingBox())!
    await page.mouse.move(box.x + 10, box.y + 10)
    await page.mouse.move(box.x + 20, box.y + 20)
    expect(await states(frame, 'a')).toBe('h')
    await on('#a').evaluate((el) => void ((el as HTMLElement).hidden = false))
    await on('#far').hover()
    await expect(on('#h')).toHaveAttribute('aria-expanded', 'false')
    expect(await states(frame, 'a', 't', 'v', 'g1', 'g2')).toBe('hvvvh')
    expect(await classes(on('#c'))).toBe('x')
    await on('#h').hover()
    await expect(on('#a')).toBeVisible()
    await on('#far').hover()
    await expect(on('#a')).toBeHidden()
  })

  await test.step('what a hover did not change is not undone, and a list that cannot be applied does nothing', async () => {
    await go('hover-lists')
    await on('#already').hover()
    await on('#clash').hover()
    await expect(on('#taken')).toBeVisible()
    expect(await classes(on('#flag'))).toBe('on')
    await on('#hider').click()
    await expect(on('#taken')).toBeHidden()
    await on('#far').hover()
    await expect(on('#taken')).toBeHidden()
    expect(await classes(on('#flag'))).toBe('')
    expect(await states(frame, 'shown')).toBe('v')
    expect(await classes(on('#has'))).toBe('on')
    for (const id of ['swap', 'bad', 'gone']) {
      await on(`#${id}`).hover()
      expect(await states(frame, 'sw', 'b1', 'g1'), id).toBe('hhh')
      // (A list that is valid and names nothing is still a hover: it is given the focus. One that is not valid is none.)
      if (id === 'gone') await expect(on(`#${id}`)).toHaveAttribute('tabindex', '0')
      else await expect(on(`#${id}`)).not.toHaveAttribute('tabindex')
    }
    expect(await on('#r').textContent()).toBe('old')
  })

  await test.step('the keyboard: the focus, shown by the browser as it does for a key, holds it', async () => {
    await go('hover-keyboard')
    await on('#first').focus()
    await page.keyboard.press('Tab')
    await expect(on('#in')).toBeFocused()
    await expect(on('#a')).toBeVisible()
    expect(await classes(on('#c'))).toBe('on')
    await page.keyboard.press('Tab')
    await expect(on('#in2')).toBeFocused()
    await expect(on('#a')).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(on('#after')).toBeFocused()
    await expect(on('#a')).toBeHidden()
    expect(await classes(on('#c'))).toBe('')
    // The focus a click gives does not hold it: only the pointer did.
    await on('#cf').click()
    await expect(on('#f')).toBeVisible()
    await on('#far').hover()
    await expect(on('#f')).toBeHidden()
  })

  await test.step('a key of the page can end what a hover shows, and what it ended is not put back', async () => {
    await go('hover-escape')
    await on('#h').hover()
    await expect(on('#a')).toBeVisible()
    await on('#h a').focus()
    await page.keyboard.press('Escape')
    await expect(on('#a')).toBeHidden()
    await on('#far').hover()
    await expect(on('#a')).toBeHidden()
  })
  expect(await ran(frame)).toBeNull()
})

test('hover: tabindex 0 where the element cannot take the focus, a touch tap', async () => {
  const { page, frame, go } = await open()
  const on = (selector: string) => frame.locator(selector)

  await test.step('tabindex', async () => {
    await go('hover-tabindex')
    const tabindex = (id: string) => on(`#${id}`).getAttribute('tabindex')
    await expect(on('#plain')).toHaveAttribute('tabindex', '0')
    await expect(on('#hidden-inside')).toHaveAttribute('tabindex', '0')
    await expect(on('#late')).toHaveAttribute('tabindex', '0')
    // Something the element holds can take the focus, a link is a focusable element, an explicit tabindex is the author's, an invalid list is no hover.
    expect(await Promise.all(['holds', 'buttons', 'link', 'invalid', 'with-swap'].map(tabindex))).toEqual([null, null, null, null, null])
    expect(await tabindex('minus')).toBe('-1')
    // What a swap puts in is looked at too.
    await on('#reveal').click()
    await expect(on('#made')).toHaveAttribute('tabindex', '0')
    await on('#made').focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(on('#a')).toBeVisible()
  })

  await test.step('a tap holds a hover until a tap lands outside, and a button inside does its own action too', async () => {
    await go('hover-tap')
    await tap(page, on('#inside'))
    await expect(on('#a')).toBeVisible()
    expect(await classes(on('#c'))).toBe('on')
    // A touch is not a pointer entering: the mouse leaving does not end it.
    await page.mouse.move(700, 500)
    await expect(on('#a')).toBeVisible()
    await tap(page, on('#far'))
    await expect(on('#a')).toBeHidden()
    expect(await classes(on('#c'))).toBe('')
    await tap(page, on('#tap-button'))
    await expect(on('#b1')).toBeVisible()
    await expect(on('#b2')).toBeVisible()
    await tap(page, on('#far'))
    await expect(on('#b1')).toBeHidden()
    await expect(on('#b2')).toBeVisible()
  })
})

test('an unknown trigger or value leaves the page as recorded, and srcdoc frames: the limitation stays', async () => {
  const { page, frame, go } = await open()
  const on = (selector: string) => frame.locator(selector)

  await test.step('unknown', async () => {
    await go('unknown')
    await on('#b').click()
    await on('#d').hover()
    await on('#plain').focus()
    await page.keyboard.press('x')
    await page.keyboard.press('Tab')
    expect(await states(frame, 'a')).toBe('h')
    // The trigger it knows still works beside the one it does not.
    await on('#c').click()
    expect(await states(frame, 'a')).toBe('v')
  })

  await test.step('a frame written in the page has the triggers, one that is sandboxed without scripts has none', async () => {
    await go('limits')
    await on('#d').hover()
    await expect(on('#a')).toBeVisible()
    await on('#inline').scrollIntoViewIfNeeded()
    await frame.frameLocator('#inline').locator('#h').hover()
    await expect(frame.frameLocator('#inline').locator('#x')).toBeVisible()
    await frame.frameLocator('#boxed').locator('#h').hover()
    await page.waitForTimeout(300)
    await expect(frame.frameLocator('#boxed').locator('#x')).toBeHidden()
  })
})
