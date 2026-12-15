import { expect, type FrameLocator } from '@playwright/test'

/**
 * Waits until the frame of a page takes the mouse. It is another process: a click sent just after it has loaded can be lost before it reaches the page, and
 * a test clicks much sooner than a person does.
 */
export async function takesMouse(frame: FrameLocator): Promise<void> {
  const body = frame.locator('body')
  await body.evaluate((el) => el.addEventListener('mousemove', () => el.setAttribute('data-mouse', ''), { once: true }))
  let x = 0
  await expect
    .poll(async () => {
      await body.hover({ position: { x: (x++ % 20) + 1, y: 1 } })
      return body.getAttribute('data-mouse')
    })
    .toBe('')
}

/** Waits until the viewer's own script is in a page (core/reader): before that, a click on it is only the browser's. */
export async function readerIn(frame: FrameLocator): Promise<void> {
  await expect.poll(() => frame.locator('html').evaluate(() => '__wsnpReader' in window)).toBe(true)
}
