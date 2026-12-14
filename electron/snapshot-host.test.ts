import { describe, expect, it, vi } from 'vitest'
import { SnapshotHost } from './snapshot-host.ts'
import { UI_ORIGIN } from './ui-protocol.ts'

vi.mock('electron', () => ({ app: { getVersion: () => '0.0.0' }, protocol: {}, webFrameMain: {} }))

type Details = { url: string; resourceType: string }
type Answer = { cancel?: boolean }
type Navigation = { url: string; isMainFrame: boolean; frame: null; preventDefault: () => void }

const host = () => new SnapshotHost(...([{}, {}, {}, () => undefined] as unknown as ConstructorParameters<typeof SnapshotHost>))

/** What the host's session answers to a request. */
function asked(details: Details): Answer {
  let filter!: (details: Details, callback: (answer: Answer) => void) => void
  host().bindSession({
    protocol: { handle: () => undefined },
    webRequest: { onBeforeRequest: (_: unknown, listener: typeof filter) => void (filter = listener) },
    setPermissionRequestHandler: () => undefined,
    setPermissionCheckHandler: () => undefined,
  } as unknown as Parameters<SnapshotHost['bindSession']>[0])
  let answer!: Answer
  filter(details, (a) => void (answer = a))
  return answer
}

/** Whether the host's navigation guard cancels a navigation of the window. */
function cancelled(url: string, isMainFrame: boolean): boolean {
  const on = new Map<string, (event: Navigation) => void>()
  host().guardNavigation({ webContents: { on: (name: string, listener: (event: Navigation) => void) => void on.set(name, listener), setWindowOpenHandler: () => undefined } } as unknown as Parameters<SnapshotHost['guardNavigation']>[0])
  const preventDefault = vi.fn()
  on.get('will-frame-navigate')!({ url, isMainFrame, frame: null, preventDefault })
  return preventDefault.mock.calls.length > 0
}

// The policies of the pages already stop these before the host is asked (e2e/frame-navigation.spec.ts): this is the layer under them.
describe('the interface is the window, never a frame in it', () => {
  const page = `${UI_ORIGIN}/index.html`

  it('gives a frame nothing of the interface, and the window all of it', () => {
    expect(asked({ url: page, resourceType: 'subFrame' })).toEqual({ cancel: true })
    for (const resourceType of ['mainFrame', 'script', 'stylesheet', 'xhr']) expect(asked({ url: page, resourceType }), resourceType).toEqual({})
  })

  it('cancels the navigation of a frame to the interface, a data: address or a blob:', () => {
    for (const url of [page, 'data:text/html,x', 'blob:null/1']) expect(cancelled(url, false), url).toBe(true)
    expect(cancelled(page, true)).toBe(false)
  })
})
