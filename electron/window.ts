import path from 'node:path'
import { app, BrowserWindow, ipcMain, session } from 'electron'
import { sealContents, sealSession } from './seal.ts'
import { UI_SCHEME } from './snapshot-view.ts'
import type { SnapshotHost } from './snapshot-host.ts'
import { installShortcuts } from './shortcuts.ts'
import { serveUi, UI_ORIGIN } from './ui-protocol.ts'

export const PARTITION = 'persist:ui'
const TITLE_BAR_HEIGHT = 30
/** The sessions that have their handlers, each with the moment it is closed to the network. */
const bound = new WeakMap<Electron.Session, Promise<void>>()
const COLOR = /^#[0-9a-f]{6}$/i

/** Dark+ colours, used until the interface tells the window which theme it is in. */
const FIRST_COLORS = { color: '#3C3C3C', symbolColor: '#CCCCCC', background: '#1E1E1E' }

/** The colours of the window buttons follow the theme. Only the sender's own window is touched. */
function handleTitleBarColors(): void {
  ipcMain.on('wsnp:title-bar', (event, colors: unknown) => {
    const c = colors as { color?: unknown; symbolColor?: unknown } | null
    if (typeof c?.color !== 'string' || typeof c.symbolColor !== 'string' || !COLOR.test(c.color) || !COLOR.test(c.symbolColor)) return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || process.platform === 'darwin') return
    win.setTitleBarOverlay({ color: c.color, symbolColor: c.symbolColor, height: TITLE_BAR_HEIGHT })
    win.setBackgroundColor(c.color)
  })
}

export function createMainWindow(host: SnapshotHost): BrowserWindow {
  const root = path.join(app.getAppPath(), 'dist')
  const ses = session.fromPartition(PARTITION)
  // The handlers belong to the session, which outlives a window (macOS opens a new one on activate): bind them once.
  let sealed = bound.get(ses)
  if (!sealed) {
    sealed = sealSession(ses)
    bound.set(ses, sealed)
    ses.protocol.handle(UI_SCHEME, (request) => serveUi(root, request.url))
    host.bindSession(ses)
    handleTitleBarColors()
  }

  const mac = process.platform === 'darwin'
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 640,
    minHeight: 400,
    show: false,
    title: 'WSNP Viewer',
    backgroundColor: FIRST_COLORS.background,
    ...(mac ? {} : { icon: path.join(app.getAppPath(), 'build', 'icon.png') }),
    titleBarStyle: 'hidden',
    ...(mac
      ? { trafficLightPosition: { x: 12, y: 8 } }
      : { titleBarOverlay: { color: FIRST_COLORS.color, symbolColor: FIRST_COLORS.symbolColor, height: TITLE_BAR_HEIGHT } }),
    webPreferences: {
      partition: PARTITION,
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  })
  win.setMenuBarVisibility(false)
  sealContents(win.webContents)
  // The interface itself is never zoomed (each tab has its own zoom): a level kept from an earlier version is cleared, and Chromium's own zoom is off.
  win.webContents.on('dom-ready', () => {
    win.webContents.setZoomLevel(0)
    void win.webContents.setVisualZoomLevelLimits(1, 1)
  })
  host.guardNavigation(win)
  installShortcuts(win)
  win.once('ready-to-show', () => win.show())
  // Nothing is shown before the session is closed to the network.
  void sealed.then(() => (win.isDestroyed() ? undefined : win.loadURL(`${UI_ORIGIN}/index.html`)))
  return win
}
