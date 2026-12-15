import dgram from 'node:dgram'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { webRtcFiles, webRtcScript, writeWsnp, type WebRtcTargets } from '../fixtures/build.ts'

// End-to-end: WebRTC is not a request, so neither the policy of a page nor the session's filter sees it. Nothing of it may leave.
const noSandbox = process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []
let dir: string
let app: ElectronApplication | undefined
const closers: (() => void)[] = []

test.beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsnp-e2e-webrtc-'))))
test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  for (const close of closers.splice(0)) close()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

/** Servers of this computer, one for each road out, that count what reaches them. */
async function listeners(): Promise<{ to: WebRtcTargets; heard: Record<keyof WebRtcTargets, number> }> {
  const heard = { stun: 0, turn: 0, peerUdp: 0, peerTcp: 0 }
  const udp = async (name: 'stun' | 'peerUdp') => {
    const socket = dgram.createSocket('udp4').on('message', () => void (heard[name] += 1))
    await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve))
    closers.push(() => socket.close())
    return `127.0.0.1:${socket.address().port}`
  }
  const tcp = async (name: 'turn' | 'peerTcp') => {
    const server = net.createServer((socket) => {
      heard[name] += 1
      socket.destroy()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    closers.push(() => server.close())
    return `127.0.0.1:${(server.address() as net.AddressInfo).port}`
  }
  return { heard, to: { stun: await udp('stun'), turn: await tcp('turn'), peerUdp: await udp('peerUdp'), peerTcp: await tcp('peerTcp') } }
}

const nothing = { stun: 0, turn: 0, peerUdp: 0, peerTcp: 0 }

// The viewer runs no script of a file, so the test makes the calls in the page itself, as a page that had a way to run one would.
async function call(page: Page, title: string, script: string): Promise<void> {
  const frame = page.frameLocator(`iframe[title="Snapshot: ${title}"]`)
  await expect(frame.frameLocator('#inner').locator('#p')).toHaveText('waiting')
  await expect(frame.locator('#p')).toHaveText('waiting')
  const top = (await (await page.locator(`iframe[title="Snapshot: ${title}"]`).elementHandle())!.contentFrame())!
  await expect.poll(() => top.childFrames().length).toBe(1)
  for (const each of [top, ...top.childFrames()]) await each.evaluate(script)
}

test('a page that uses WebRTC reaches no server, in a tab, in its frames and in the view that prints it', async () => {
  const shown = await listeners()
  const printing = await listeners()
  const file = path.join(dir, 'calls.wsnp')
  await writeWsnp(file, webRtcFiles(printing.to, shown.to), { title: 'Calls' })
  const printed = path.join(dir, 'printed.pdf')

  app = await electron.launch({ args: ['.', `--user-data-dir=${path.join(dir, 'profile')}`, ...noSandbox, file], env: { ...(process.env as Record<string, string>), WSNP_PRINT_TO: printed } })
  const page = await app.firstWindow()
  const frame = page.frameLocator('iframe[title="Snapshot: Calls"]')
  await call(page, 'Calls', webRtcScript(printing.to, shown.to))
  await expect(frame.locator('#p')).toHaveText('asked')
  await expect(frame.frameLocator('#inner').locator('#p')).toHaveText('asked')
  // (Nothing says when a packet that is not coming has not come: the first ones go out within a moment of being asked for.)
  await page.waitForTimeout(3000)
  expect(shown.heard).toEqual(nothing)

  // The view that prints is another one: the calls are made there too, in each of its frames, as they load.
  await app.evaluate(({ app: electronApp, webFrameMain }, script) => {
    const counted = globalThis as unknown as { calls: number }
    counted.calls = 0
    electronApp.on('web-contents-created', (_e, contents) => {
      contents.on('did-frame-finish-load', (_event, _isMain, processId, routingId) => {
        void webFrameMain.fromId(processId, routingId)?.executeJavaScript(`${script}\n1`).then(() => void (counted.calls += 1))
      })
    })
  }, webRtcScript(printing.to, shown.to))
  await page.getByRole('navigation', { name: 'Activity Bar' }).getByRole('button', { name: 'Print…' }).click()
  await expect.poll(() => fs.existsSync(printed)).toBe(true)
  expect(await app.evaluate(() => (globalThis as unknown as { calls: number }).calls)).toBeGreaterThan(0)
  await page.waitForTimeout(3000)
  expect(printing.heard).toEqual(nothing)
  expect(shown.heard).toEqual(nothing)
})

test('nor is the name of a server looked up, which would itself carry words out', async () => {
  // (`.invalid` is nobody's: a look-up that did go out would find nothing.)
  const name = (what: string) => `${what}.wsnp-test.invalid`
  const to = { stun: `${name('stun')}:3478`, turn: `${name('turn')}:3478`, peerUdp: `${name('peerudp')}:4000`, peerTcp: `${name('peertcp')}:4000` }
  const file = path.join(dir, 'names.wsnp')
  await writeWsnp(file, webRtcFiles(to, to), { title: 'Names' })
  const log = path.join(dir, 'net.json')

  app = await electron.launch({ args: ['.', `--user-data-dir=${path.join(dir, 'profile')}`, `--log-net-log=${log}`, '--net-log-capture-mode=Everything', ...noSandbox, file] })
  const page = await app.firstWindow()
  await call(page, 'Names', webRtcScript(to, to))
  await expect(page.frameLocator('iframe[title="Snapshot: Names"]').locator('#p')).toHaveText('asked')
  await page.waitForTimeout(3000)
  // (The log is complete once the application has gone.)
  await app.close()
  app = undefined
  const written = fs.readFileSync(log, 'utf8')
  expect(written.includes('"events"')).toBe(true)
  // What a resolver is asked, by Chromium's own client or by the system's.
  expect([...new Set(written.match(/"(qname|hostname)":"[^"]*wsnp-test[^"]*"/g))]).toEqual([])
})
