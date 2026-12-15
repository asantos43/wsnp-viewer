import crypto from 'node:crypto'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, webFrameMain, type IpcMainInvokeEvent, type Session, type WebContents, type WebFrameMain } from 'electron'
import type { AppInfo, IntegrityEvent, OpenResult, OpenWithResult, PrintRequest, PrintResult, ProtectionRequest, ReadResult, RewriteResult, SaveResult, UpgradeRun, ZipList } from '../core/api.ts'
import { openArchiveBuffer } from '../core/archive/reader.ts'
import { wsnpFilesIn } from '../core/upgrade/session.ts'
import type { UpgradeChoice, UpgradeListing } from '../core/upgrade/types.ts'
import { extractSelection, type ExtractResult } from '../core/extract.ts'
import { FRAME_SCRIPT } from '../core/frameScript.ts'
import { readerScript } from '../core/reader/script.ts'
import { BINARY_LIMIT, effectiveType, viewKind } from '../core/filekind.ts'
import { imageDocument, textDocument } from '../core/printHtml.ts'
import { rewrite } from '../core/protection/rewrite.ts'
import type { RecentFiles } from '../core/recent.ts'
import type { SessionStore } from '../core/session-store.ts'
import type { SignerStore } from '../core/signers.ts'
import { infoOf, SnapshotRegistry, type OpenOutcome } from '../core/snapshots.ts'
import { verifyContents } from '../core/validate/index.ts'
import { launchWith, linuxChoices, makeDefault, openWithDefault, openWithSystem } from './open-with.ts'
import { pdfOf, printContents, usingHtml } from './print.ts'
import { removeStaged, removeStagedSync, stageFile, sweepStaged } from '../core/stage.ts'
import { SCHEME, SnapshotView } from './snapshot-view.ts'
import { UI_ORIGIN } from './ui-protocol.ts'
import { Upgrades } from './upgrades.ts'

const WEB_LINK = /^(https?|mailto):/i
/** The most text the interface may put on the clipboard at once. */
const MAX_COPY = 16 * 2 ** 20
/** The longest password the interface may hand over (a password is a few words; this only stops a mistake from holding the key derivation for long). */
const MAX_PASSWORD = 1024

/**
 * The snapshot host of the interface: every open snapshot is an `<iframe sandbox>` of the window, loading `wsnp://<id>/`
 * from one shared session (docs/ARCHITECTURE.md, "Phase 1 spike results"). It answers for the snapshots' files, cancels
 * every request that is not the interface's own or a snapshot asking for itself, hands a clicked web link to the default
 * browser, and offers the interface what it may ask of the main process, over IPC that only the interface's own frame can use.
 */
export class SnapshotHost {
  readonly registry = new SnapshotRegistry({ generator: { name: 'WSNP Viewer', version: app.getVersion() }, ownFingerprint: () => this.upgrades?.ownFingerprint() ?? Promise.resolve(undefined) })
  /** Absent where no signing key has a place (the tests of the host). */
  private readonly upgrades?: Upgrades
  /** The snapshots closed by the upgrade that is running, so that their files are opened again. */
  private released: { id: string; path: string }[] = []
  /** Upgrades run one at a time: two of the same file must not cross. */
  private upgrading: Promise<unknown> = Promise.resolve()
  /** Requests cancelled below the page, for the tests and the log. */
  readonly blocked: string[] = []
  private readonly integrity = new Map<string, AbortController>()
  /** The folders of the copies handed to other applications, removed at quit. */
  private readonly staged = new Set<string>()
  /** The choices the interface is showing (Linux): the copy made for each, its type, and the desktop file of every application listed. */
  private readonly choosing = new Map<string, { dir: string; file: string; mime: string; apps: Map<string, string> }>()
  private pending: OpenResult[] = []
  private listening = false

  private readonly recent: RecentFiles
  private readonly signers: SignerStore
  private readonly openExternal: (url: string) => void
  private readonly trash: (file: string) => Promise<void>
  /** One change of protection at a time: they write beside the same file, and each derives a key. */
  private rewriting = false

  /** What the command line named is being opened: the interface is told what there is only when that is done. */
  startup: Promise<unknown> = Promise.resolve()
  private readonly session: SessionStore

  constructor(recent: RecentFiles, signers: SignerStore, session: SessionStore, openExternal: (url: string) => void = (url) => void shell.openExternal(url), signingKeyFile?: string, trash: (file: string) => Promise<void> = (file) => shell.trashItem(file)) {
    if (signingKeyFile) this.upgrades = new Upgrades(signingKeyFile, (fingerprint) => signers.isTrusted(fingerprint), (file) => this.releaseFile(file))
    this.recent = recent
    this.signers = signers
    this.session = session
    this.openExternal = openExternal
    this.trash = trash
  }

  /** Serves `wsnp://<id>/…` from the session and cancels what must not leave. */
  bindSession(ses: Session): void {
    ses.protocol.handle(SCHEME, async (request) => {
      const url = new URL(request.url)
      const res = await this.registry.serve(url.hostname, url.pathname, request.headers.get('range'))
      const body: BodyInit | null = res.body instanceof Readable ? (Readable.toWeb(res.body) as ReadableStream) : res.body ? new Uint8Array(res.body) : null
      return new Response(body, { status: res.status, headers: res.headers })
    })
    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      // The interface is the window itself, never a frame in it: a frame that asks for it gets nothing.
      const ofInterface = details.url.startsWith(`${UI_ORIGIN}/`) && details.resourceType !== 'subFrame'
      if (ofInterface || /^(data|blob|devtools):/.test(details.url)) return callback({})
      const wanted = /^wsnp:\/\/([^/]+)\//.exec(details.url)?.[1]
      if (wanted && this.registry.has(wanted)) {
        // For a frame's own navigation the requesting frame is the new frame (no address yet): its parent asked.
        const asking = details.resourceType === 'subFrame' ? details.frame?.parent : details.frame
        const fromInterface = details.resourceType === 'subFrame' && (asking?.url ?? '').startsWith(`${UI_ORIGIN}/`)
        // A frame written in the page (`srcdoc`) has no address of its own: it asks as the document that holds it.
        let holder = asking
        while (holder?.url.startsWith('about:srcdoc')) holder = holder.parent
        const fromItself = (holder?.url ?? '').startsWith(`${SCHEME}://${wanted}/`)
        if (fromInterface || fromItself) return callback({})
      }
      this.blocked.push(`${details.resourceType} ${details.url}`)
      callback({ cancel: true })
    })
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
  }

  /** The snapshot a frame is of: the one whose page it is, or is written in (`srcdoc`). */
  private snapshotOf(frame: WebFrameMain | null | undefined): string | undefined {
    for (let f = frame; f; f = f.parent) {
      const id = /^wsnp:\/\/([^/]+)\//.exec(f.url)?.[1]
      if (id) return id
      if (!/^(about:(srcdoc|blank)([?#].*)?)?$/.test(f.url)) return undefined
    }
    return undefined
  }

  /**
   * The reader's own script in a document of a snapshot (core/reader): the basic actions and the standard behaviours. It is put in as soon as the
   * document is there, and once: the script itself looks for that. Nothing of the file runs (the policy refuses it).
   */
  private equip(frame: WebFrameMain | null | undefined): void {
    try {
      if (!frame || !/^(wsnp:\/\/|about:srcdoc)/.test(frame.url)) return
      const snapshot = this.registry.get(this.snapshotOf(frame) ?? '')
      if (!snapshot) return
      const files = snapshot.archive.entries.map((e) => e.name).filter((name) => name.startsWith('_wsnp/'))
      void frame.executeJavaScript(readerScript({ host: snapshot.id, files })).catch(() => undefined)
    } catch {
      // The frame went away while it was asked.
    }
  }

  /**
   * Links. The window never leaves the interface, and a snapshot's frame never leaves its snapshot: a web link the user clicks goes to the default
   * browser, anything else the page does on its own is dropped. A web address is opened only when it is the one of the link the reader's script saw
   * clicked (core/reader/clicks.js): a page that goes somewhere by itself, right after a click or not, opens nothing.
   */
  guardNavigation(win: BrowserWindow): void {
    const wc = win.webContents
    const clicked = (frame: WebFrameMain | null | undefined): Promise<boolean> => (frame ? frame.executeJavaScript('navigator.userActivation.isActive').then(Boolean, () => false) : Promise.resolve(false))
    const clickedLink = (frame: WebFrameMain | null | undefined): Promise<unknown> => (frame ? frame.executeJavaScript('window.__wsnpClicked?.()').catch(() => null) : Promise.resolve(null))
    const handle = (url: string, event: Electron.Event | undefined, frame: WebFrameMain | null | undefined, initiator: WebFrameMain | null | undefined, isMainFrame: boolean) => {
      // (Only the window itself may go to the interface: a frame that asks for it is like any other stray navigation.)
      if (isMainFrame && url.startsWith(`${UI_ORIGIN}/`)) return
      if (url.startsWith(`${SCHEME}://`)) {
        // A frame of one snapshot never becomes a page of another. The window itself (no parent) says where its frames go.
        const from = initiator ?? frame
        const home = from?.parent ? (this.snapshotOf(from) ?? this.snapshotOf(frame)) : undefined
        if (home && new URL(url).hostname !== home) {
          event?.preventDefault()
          this.blocked.push(`navigation ${url}`)
          return
        }
        return this.handleFileLink(win, url, event, frame, clicked)
      }
      event?.preventDefault()
      void (!isMainFrame && WEB_LINK.test(url) ? clickedLink(initiator ?? frame) : Promise.resolve(null)).then((link) => {
        if (typeof link === 'string' && URL.canParse(link) && URL.canParse(url) && new URL(link).href === new URL(url).href) this.openExternal(url)
        else this.blocked.push(`navigation ${url}`)
      })
    }
    // What a click does in a page of a snapshot (core/reader): as soon as each document is there, and again when it has loaded, in case the first was missed.
    wc.on('frame-created', (_event, { frame }) => {
      frame?.on('dom-ready', () => this.equip(frame))
    })
    // The zoom keys and the wheel with Control held, in the page of a snapshot (another process): a small script posts them to the interface (core/frameScript.ts).
    wc.on('did-frame-finish-load', (_event, isMainFrame, processId, routingId) => {
      if (isMainFrame) return
      const frame = webFrameMain.fromId(processId, routingId)
      this.equip(frame)
      if (frame?.url.startsWith(`${SCHEME}://`) && this.registry.has(new URL(frame.url).hostname)) void frame.executeJavaScript(FRAME_SCRIPT).catch(() => undefined)
    })
    // A right click in a snapshot's page is another process's event: the interface draws the menu, at the place the main process says.
    wc.on('context-menu', (_event, params) => {
      const id = /^wsnp:\/\/([^/]+)\//.exec(params.frame?.url ?? params.frameURL ?? '')?.[1]
      if (!id || !this.registry.has(id)) return
      const zoom = wc.getZoomFactor() || 1
      win.webContents.send('wsnp:page-context', { snapshotId: id, x: Math.round(params.x / zoom), y: Math.round(params.y / zoom), hasSelection: params.selectionText.length > 0 })
    })
    wc.on('will-frame-navigate', (event) => handle(event.url, event, event.frame, event.initiator, event.isMainFrame))
    wc.on('will-redirect', (event) => handle(event.url, event, event.frame, event.initiator, event.isMainFrame))
    wc.setWindowOpenHandler(({ url }) => {
      handle(url, undefined, null, null, false)
      return { action: 'deny' }
    })
  }

  /**
   * A link inside a snapshot to another of its files. A page stays in its frame; anything else (a PDF, a ZIP, a picture, a
   * text) is not shown in the frame: what a tab can show opens in one, and the rest is offered with Save As, as the guidelines ask.
   */
  private handleFileLink(win: BrowserWindow, url: string, event: Electron.Event | undefined, frame: WebFrameMain | null | undefined, clicked: (f: WebFrameMain | null | undefined) => Promise<boolean>): void {
    const target = new URL(url)
    const snapshot = this.registry.get(target.hostname)
    if (!snapshot) return
    let name: string
    try {
      name = decodeURIComponent(target.pathname).replace(/^\/+/, '')
    } catch {
      return
    }
    const type = snapshot.types.get(name)
    if (!name || name === snapshot.manifest.pages[0].entry || !snapshot.archive.get(name) || /^(text\/html|application\/xhtml\+xml)\b/.test(type ?? '')) return
    event?.preventDefault()
    void clicked(frame).then(async (yes) => {
      if (!yes || win.isDestroyed()) return
      const kind = viewKind(type, name, snapshot.archive.get(name)!.size)
      if (kind === 'other') win.webContents.send('wsnp:saved', { name, result: await this.save(win, snapshot.id, name) })
      else win.webContents.send('wsnp:open-file', { snapshotId: snapshot.id, path: name })
    })
  }

  /** Opens files and reports each outcome; a file already open is not opened again. */
  async openPaths(paths: string[], password?: string): Promise<OpenResult[]> {
    const results: OpenResult[] = []
    for (const file of paths) {
      const outcome: OpenOutcome = await this.registry.openPath(file, password === undefined ? {} : { password }).catch((err: Error) => ({ ok: false as const, path: file, issues: [{ code: 'read-error' as const, path: path.basename(file), detail: err.message }], omitted: 0 }))
      if (outcome.ok) {
        this.recent.add(outcome.snapshot.path)
        results.push({ ok: true, snapshot: infoOf(outcome.snapshot), already: outcome.already })
      } else results.push(outcome)
    }
    return results
  }

  /** Files the system asked for: shown at once when the interface is listening, kept for it otherwise. */
  async openFromSystem(win: BrowserWindow | undefined, paths: string[]): Promise<void> {
    if (!paths.length) return
    const results = await this.openPaths(paths)
    if (this.listening && win && !win.isDestroyed()) {
      win.webContents.send('wsnp:opened', results)
      if (win.isMinimized()) win.restore()
      win.focus()
    } else this.pending.push(...results)
  }

  /**
   * Adds, removes or changes the password of the file a snapshot was opened from. The new file is written beside it and verified before anything else happens
   * (core/protection/rewrite.ts); the passwords are used for this call and not kept. Removing a password writes an unprotected copy: without the user's yes
   * (`confirmed`, the dialog the interface showed) nothing is written.
   */
  private async protect(id: string, request: ProtectionRequest, confirmed: boolean): Promise<RewriteResult> {
    const snapshot = this.registry.get(id)
    if (!snapshot) return { done: false, reason: 'no-snapshot' }
    if (snapshot.converted) return { done: false, reason: 'converted' }
    if (request.mode === 'remove' && !confirmed) return { done: false, reason: 'not-confirmed' }
    if (Boolean(snapshot.protected) !== (request.mode !== 'protect')) return { done: false, reason: request.mode === 'protect' ? 'already-protected' : 'not-protected' }
    if (this.rewriting) return { done: false, reason: 'error', message: 'Another change of password is still running.' }
    this.rewriting = true
    try {
      return await rewrite({ source: snapshot.file, mode: request.mode, replace: request.replace, ...(request.password === undefined ? {} : { password: request.password }), ...(request.newPassword === undefined ? {} : { newPassword: request.newPassword }) }, { trash: this.trash })
    } finally {
      this.rewriting = false
    }
  }

  /** Whether a file of this snapshot may be written unprotected now: the snapshot is not protected, or the user said yes to this. */
  private mayWriteOut(id: string | undefined, confirmed: unknown): boolean {
    return confirmed === true || !(id && this.registry.get(id)?.protected)
  }

  private requestSnapshot(request: PrintRequest): string | undefined {
    return 'id' in request ? request.id : request.snapshotId
  }

  async save(win: BrowserWindow, id: string, name: string, confirmed?: boolean): Promise<SaveResult> {
    if (!this.mayWriteOut(id, confirmed)) return { saved: false, reason: 'protected' }
    const stream = await this.registry.stream(id, name)
    if (!stream) return { saved: false, reason: 'error', message: 'The file is not in the snapshot.' }
    const picked = await dialog.showSaveDialog(win, { defaultPath: path.basename(name) })
    if (picked.canceled || !picked.filePath) {
      stream.destroy()
      return { saved: false, reason: 'cancelled' }
    }
    try {
      await pipeline(stream, fs.createWriteStream(picked.filePath))
      return { saved: true, path: picked.filePath }
    } catch (err) {
      return { saved: false, reason: 'error', message: (err as Error).message }
    }
  }

  /** The top frame of a snapshot's page in the window (a frame of the page itself is not it). */
  private pageFrame(win: BrowserWindow, id: string): WebFrameMain | undefined {
    const top = win.webContents.mainFrame
    return top.frames.find((f) => f.url.startsWith(`${SCHEME}://${id}/`))
  }

  /** What the page has selected, to the clipboard. The page itself is asked: the frame is another process, and the menu has the focus. */
  private async copyFromPage(win: BrowserWindow, id: string): Promise<boolean> {
    const text = await this.pageFrame(win, id)?.executeJavaScript('String(getSelection())').catch(() => '')
    if (typeof text !== 'string' || !text) return false
    clipboard.writeText(text.slice(0, MAX_COPY))
    return true
  }

  /** Text search inside the page: the browser's own `find`, run in the page's frame, which selects the match and scrolls to it. */
  private async findInPage(win: BrowserWindow, id: string, query: string, options: { caseSensitive: boolean; backwards: boolean; reset: boolean; count: boolean }): Promise<{ found: boolean; count: number }> {
    const frame = this.pageFrame(win, id)
    if (!frame || !query) {
      await frame?.executeJavaScript('getSelection()?.removeAllRanges()').catch(() => undefined)
      return { found: false, count: 0 }
    }
    const args = JSON.stringify({ q: query, cs: options.caseSensitive, back: options.backwards, reset: options.reset, count: options.count })
    const script = `((a) => {
      if (a.reset) getSelection()?.removeAllRanges()
      const found = window.find(a.q, a.cs, a.back, true, false, false, false)
      let count = 0
      if (a.count) {
        const text = document.body?.innerText ?? ''
        const hay = a.cs ? text : text.toLowerCase()
        const needle = a.cs ? a.q : a.q.toLowerCase()
        for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) count++
      }
      return { found, count }
    })(${args})`
    const result: unknown = await frame.executeJavaScript(script).catch(() => undefined)
    const r = result as { found?: unknown; count?: unknown } | undefined
    return { found: r?.found === true, count: typeof r?.count === 'number' ? r.count : 0 }
  }

  /**
   * Shows what a tab shows to `use` (the system's print, or a PDF), in a view that is never the interface and never shown: a page, or an
   * HTML file of the snapshot, is loaded from a view of its own with the same isolation and no network as a tab; a text or a picture is a
   * static page in a window with no script.
   */
  private async render<T>(win: BrowserWindow, request: PrintRequest, use: (wc: WebContents) => Promise<T>): Promise<{ value: T } | { failed: PrintResult }> {
    try {
      if (request.kind === 'text') return { value: await usingHtml(textDocument((request.name ?? request.title).slice(0, 300), request.text), use) }
      const snapshot = this.registry.get(request.id)
      if (!snapshot) return { failed: { printed: false, reason: 'error', message: 'The snapshot is closed.' } }
      if (request.kind === 'image') {
        const type = effectiveType(snapshot.types.get(request.path), request.path)
        if (!/^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)$/.test(type)) return { failed: { printed: false, reason: 'unsupported' } }
        const read = await this.registry.read(snapshot.id, request.path, BINARY_LIMIT)
        if (!('bytes' in read)) return { failed: { printed: false, reason: 'error', message: read.error } }
        return { value: await usingHtml(imageDocument(path.basename(request.path), type, read.bytes), use) }
      }
      // An HTML file is shown as the page it is, from the archive; one inside a ZIP of the snapshot is not in it.
      if (request.kind === 'html' && (!snapshot.archive.get(request.path) || !/^(text\/html|application\/xhtml\+xml)\b/.test(effectiveType(snapshot.types.get(request.path), request.path)))) return { failed: { printed: false, reason: 'unsupported' } }
      const view = await SnapshotView.open(snapshot.archive.bytes ? await openArchiveBuffer(snapshot.archive.bytes, snapshot.path) : snapshot.file, { sandbox: true, openExternal: () => undefined, show: false, ...(request.kind === 'html' ? { entry: request.path } : {}) })
      try {
        return { value: await use(view.webContents) }
      } finally {
        await view.close().catch(() => undefined)
        if (!win.isDestroyed()) win.focus()
      }
    } catch (err) {
      return { failed: { printed: false, reason: 'error', message: (err as Error).message } }
    }
  }

  private async print(win: BrowserWindow, request: PrintRequest, confirmed?: boolean): Promise<PrintResult> {
    if (!this.mayWriteOut(this.requestSnapshot(request), confirmed)) return { printed: false, reason: 'protected' }
    const done = await this.render(win, request, printContents)
    return 'value' in done ? done.value : done.failed
  }

  /** The name a PDF is offered under: the title of the page, or the name of the file. */
  private pdfName(request: PrintRequest): string {
    const snapshot = 'id' in request ? this.registry.get(request.id) : undefined
    const base = request.kind === 'snapshot' ? (snapshot?.manifest.title ?? '') || path.basename(snapshot?.path ?? '', path.extname(snapshot?.path ?? '')) : request.kind === 'text' ? (request.name ?? request.title) : path.basename(request.path)
    const clean = [...base.replace(/\.[A-Za-z0-9]{1,5}$/, '')].map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? ' ' : ch)).join('').replace(/ +/g, ' ').trim().slice(0, 120)
    return `${clean || 'snapshot'}.pdf`
  }

  /** Asks where, then writes the PDF of what `print` would print. */
  private async savePdf(win: BrowserWindow, request: PrintRequest, confirmed?: boolean): Promise<SaveResult> {
    if (!this.mayWriteOut(this.requestSnapshot(request), confirmed)) return { saved: false, reason: 'protected' }
    const picked = await dialog.showSaveDialog(win, { defaultPath: this.pdfName(request), filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (picked.canceled || !picked.filePath) return { saved: false, reason: 'cancelled' }
    const target = /\.pdf$/i.test(picked.filePath) ? picked.filePath : `${picked.filePath}.pdf`
    const done = await this.render(win, request, pdfOf)
    if ('failed' in done) return { saved: false, reason: 'error', message: done.failed.printed ? undefined : (done.failed.message ?? done.failed.reason) }
    try {
      await fs.promises.writeFile(target, done.value)
      return { saved: true, path: target }
    } catch (err) {
      return { saved: false, reason: 'error', message: (err as Error).message }
    }
  }

  /** The `.wsnp` made from a PageKeep ZIP, once it has passed the checks of the format: only then is it offered to be saved. */
  private async saveConverted(win: BrowserWindow, id: string): Promise<SaveResult> {
    const snapshot = this.registry.get(id)
    const checked = await this.registry.checkedConversion(id)
    if ('error' in checked || !snapshot) return { saved: false, reason: 'error', message: 'This snapshot was not converted from a ZIP.' }
    if ('problems' in checked) return { saved: false, reason: 'error', message: `The converted file did not pass the checks of the format (${checked.problems.map((p) => `${p.code}${p.path ? ` ${p.path}` : ''}`).join(', ')}), so it is not saved.` }
    const base = path.basename(snapshot.path, path.extname(snapshot.path))
    const picked = await dialog.showSaveDialog(win, { defaultPath: path.join(path.dirname(snapshot.path), `${base}.wsnp`), filters: [{ name: 'WSNP snapshot', extensions: ['wsnp'] }] })
    if (picked.canceled || !picked.filePath) return { saved: false, reason: 'cancelled' }
    const target = /\.wsnp$/i.test(picked.filePath) ? picked.filePath : `${picked.filePath}.wsnp`
    try {
      // To a temporary name beside the target and then into place, so a failed write never leaves half a file where a snapshot was.
      const partial = `${target}.${process.pid}.part`
      await fs.promises.copyFile(checked.file, partial)
      await fs.promises.rename(partial, target)
      return { saved: true, path: target }
    } catch (err) {
      return { saved: false, reason: 'error', message: (err as Error).message }
    }
  }

  /**
   * Hands a read-only copy of a file to an application the user picks. On Windows and macOS that is the system's own dialog. On Linux the viewer shows
   * the choice itself (`linuxChoices`: the desktop's chooser would open behind the window on Wayland) and waits for `openWithApp` or `openWithCancel`.
   */
  private async openWith(id: string, name: string, confirmed?: boolean): Promise<OpenWithResult> {
    if (!this.mayWriteOut(id, confirmed)) return { opened: false, reason: 'protected' }
    const staged = await stageFile(this.registry, id, name, os.tmpdir()).catch((err: Error) => ({ error: 'error' as const, message: err.message }))
    if ('error' in staged) return { opened: false, reason: staged.error === 'risky' ? 'unsafe' : staged.error === 'no-file' ? 'no-file' : 'error', ...('message' in staged ? { message: staged.message } : {}) }
    this.staged.add(staged.dir)
    const discard = async () => {
      this.staged.delete(staged.dir)
      await removeStaged(staged.dir)
    }
    if (process.platform === 'linux' && !process.env.WSNP_OPEN_WITH_LOG) {
      const choices = await linuxChoices(staged.file)
      if (!choices || !choices.apps.length) {
        const outcome = await openWithDefault(staged.file)
        if (!outcome.opened) await discard()
        return outcome
      }
      const token = crypto.randomBytes(12).toString('hex')
      this.choosing.set(token, { dir: staged.dir, file: staged.file, mime: choices.mime, apps: new Map(choices.apps.map((a) => [a.id, a.file])) })
      return { choose: { token, name: path.basename(staged.file), mime: choices.mime, mimeLabel: choices.mimeLabel, apps: choices.apps.map((a) => ({ id: a.id, name: a.name, recommended: a.recommended, ...(a.iconUrl ? { iconUrl: a.iconUrl } : {}) })) } }
    }
    const outcome = await openWithSystem(staged.file)
    // A copy nobody opened is not kept.
    if (!outcome.opened) await discard()
    return outcome
  }

  /** The application picked in the viewer's own chooser: only one the chooser listed, and only for the copy made for it. */
  private async openWithApp(token: string, appId: string, always: boolean): Promise<OpenWithResult> {
    const choice = this.choosing.get(token)
    const desktopFile = choice?.apps.get(appId)
    if (!choice || !desktopFile) return { opened: false, reason: 'no-file' }
    this.choosing.delete(token)
    const outcome = await launchWith(desktopFile, choice.file)
    if (outcome.opened && always) await makeDefault(choice.mime, appId)
    if (!outcome.opened) {
      this.staged.delete(choice.dir)
      await removeStaged(choice.dir)
    }
    return outcome
  }

  private async openWithCancel(token: string): Promise<void> {
    const choice = this.choosing.get(token)
    if (!choice) return
    this.choosing.delete(token)
    this.staged.delete(choice.dir)
    await removeStaged(choice.dir)
  }

  /** At quit (synchronously: the application does not wait): the copies handed to other applications go. */
  cleanup(): void {
    for (const dir of this.staged) removeStagedSync(dir)
    this.staged.clear()
  }

  private async closeSnapshot(id: string): Promise<void> {
    this.integrity.get(id)?.abort()
    this.integrity.delete(id)
    await this.registry.close(id)
  }

  /** Closes the snapshot that shows `file`, which is about to be replaced. */
  private async releaseFile(file: string): Promise<void> {
    const real = (name: string) => fs.promises.realpath(name).catch(() => name)
    const target = await real(file)
    for (const id of this.registry.ids) {
      const snapshot = this.registry.get(id)
      // A converted ZIP is read from its own temporary copy: replacing a file does not touch it.
      if (!snapshot || snapshot.converted || (await real(snapshot.path)) !== target) continue
      this.released.push({ id, path: snapshot.path })
      await this.closeSnapshot(id)
    }
  }

  private async planUpgrade(win: BrowserWindow, target: unknown): Promise<UpgradeListing | null> {
    if (!this.upgrades) return null
    if (target === 'files') {
      const picked = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'WSNP snapshot', extensions: ['wsnp'] }] })
      return picked.canceled ? null : this.upgrades.plan(picked.filePaths)
    }
    if (target === 'folder') {
      const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
      if (picked.canceled) return null
      const found = await wsnpFilesIn(picked.filePaths[0]).catch(() => ({ paths: [], truncated: false }))
      return this.upgrades.plan(found.paths, found.truncated)
    }
    const id = (target as { snapshot?: unknown } | null)?.snapshot
    const snapshot = typeof id === 'string' ? this.registry.get(id) : undefined
    return snapshot ? this.upgrades.plan([snapshot.path]) : null
  }

  private runUpgrade(token: unknown, choice: unknown): Promise<UpgradeRun> {
    const next = this.upgrading.then(async (): Promise<UpgradeRun> => {
      const c = (choice ?? {}) as { acceptUntrusted?: unknown; options?: { rtl?: unknown; pictureSides?: unknown } }
      if (!this.upgrades || typeof token !== 'string') return { outcome: { state: 'failed', step: 'changed' }, reopened: [] }
      const options: UpgradeChoice['options'] = {
        ...(typeof c.options?.rtl === 'boolean' ? { rtl: c.options.rtl } : {}),
        ...(typeof c.options?.pictureSides === 'boolean' ? { pictureSides: c.options.pictureSides } : {}),
      }
      this.released = []
      const outcome = await this.upgrades.run(token, { acceptUntrusted: c.acceptUntrusted === true, options })
      const reopened: UpgradeRun['reopened'] = []
      for (const closed of this.released.splice(0)) {
        const [result] = await this.openPaths([closed.path])
        reopened.push({ old: closed.id, result })
      }
      return { outcome, reopened }
    })
    this.upgrading = next.catch(() => undefined)
    return next
  }

  /** At start: the copies an earlier session left (a crash), a day old or more. */
  sweepOldCopies(): Promise<number> {
    return sweepStaged(os.tmpdir(), 24 * 3_600_000)
  }

  private async verify(win: BrowserWindow, id: string): Promise<void> {
    const snapshot = this.registry.get(id)
    if (!snapshot) return
    this.integrity.get(id)?.abort()
    const controller = new AbortController()
    this.integrity.set(id, controller)
    const send = (event: IntegrityEvent) => !win.isDestroyed() && win.webContents.send('wsnp:integrity', event)
    let last = 0
    const report = await verifyContents(snapshot.archive, snapshot.manifest, {
      signal: controller.signal,
      onProgress: (done, total) => {
        const now = Date.now()
        if (now - last > 100) {
          last = now
          send({ id, state: 'running', done, total })
        }
      },
    })
    if (this.integrity.get(id) === controller) this.integrity.delete(id)
    if (!report.aborted) send({ id, state: 'done', report })
  }

  /** IPC for the interface. Only the window's own top frame may call: a snapshot's frame has no preload, and is refused anyway. */
  registerIpc(getWindow: () => BrowserWindow | undefined): void {
    const fromInterface = (event: IpcMainInvokeEvent) => {
      const win = getWindow()
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || !event.senderFrame.url.startsWith(`${UI_ORIGIN}/`)) throw new Error('refused')
      return win
    }
    const handle = <A extends unknown[], R>(channel: string, fn: (win: BrowserWindow, ...args: A) => R | Promise<R>) =>
      ipcMain.handle(channel, (event, ...args) => fn(fromInterface(event), ...(args as A)))
    const isPaths = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 100 && v.every((p) => typeof p === 'string' && p.length < 4096)

    handle('wsnp:ready', async () => {
      // The files of the command line first: an interface that asks before they are open would take the list for empty and reopen the last session.
      await this.startup
      this.listening = true
      const results = this.pending
      this.pending = []
      return results
    })
    handle('wsnp:open-dialog', async (win) => {
      const picked = await dialog.showOpenDialog(win, {
        properties: ['openFile', 'multiSelections'],
        // A .wsnp, or an older ZIP saved by PageKeep (opened converted); the first filter is what is shown first.
        filters: [{ name: 'WSNP snapshots and PageKeep ZIP files', extensions: ['wsnp', 'zip'] }, { name: 'WSNP snapshot', extensions: ['wsnp'] }, { name: 'PageKeep ZIP', extensions: ['zip'] }, { name: 'All files', extensions: ['*'] }],
      })
      return picked.canceled ? [] : this.openPaths(picked.filePaths)
    })
    handle('wsnp:open-paths', (_win, paths: unknown) => (isPaths(paths) ? this.openPaths(paths) : []))
    handle('wsnp:close', async (_win, id: unknown) => {
      if (typeof id === 'string') await this.closeSnapshot(id)
    })
    handle('wsnp:upgrade-plan', (win, target: unknown) => this.planUpgrade(win, target))
    handle('wsnp:upgrade-run', (_win, token: unknown, choice: unknown) => this.runUpgrade(token, choice))
    handle('wsnp:read-file', async (_win, id: unknown, name: unknown): Promise<ReadResult> => {
      if (typeof id !== 'string' || typeof name !== 'string') return { error: 'no-file' }
      const read = await this.registry.read(id, name, BINARY_LIMIT)
      return 'bytes' in read ? { bytes: new Uint8Array(read.bytes) } : read
    })
    handle('wsnp:unlock', async (_win, file: unknown, password: unknown): Promise<OpenResult> => {
      if (typeof file !== 'string' || typeof password !== 'string' || !password || password.length > MAX_PASSWORD) return { ok: false, path: typeof file === 'string' ? file : '', issues: [{ code: 'wrong-password' }], omitted: 0 }
      const [result] = await this.openPaths([file], password)
      return result
    })
    handle('wsnp:protect', (_win, id: unknown, request: unknown, confirmed: unknown): Promise<RewriteResult> | RewriteResult => {
      const r = request as Partial<ProtectionRequest> | null
      const text = (v: unknown) => v === undefined || (typeof v === 'string' && v.length <= MAX_PASSWORD)
      if (typeof id !== 'string' || !r || typeof r !== 'object' || !(r.mode === 'protect' || r.mode === 'remove' || r.mode === 'change') || typeof r.replace !== 'boolean' || !text(r.password) || !text(r.newPassword)) return { done: false, reason: 'error' }
      return this.protect(id, { mode: r.mode, replace: r.replace, ...(r.password === undefined ? {} : { password: r.password }), ...(r.newPassword === undefined ? {} : { newPassword: r.newPassword }) }, confirmed === true)
    })
    handle('wsnp:save-as', (win, id: unknown, name: unknown, confirmed: unknown): Promise<SaveResult> | SaveResult =>
      typeof id === 'string' && typeof name === 'string' ? this.save(win, id, name, confirmed === true) : { saved: false, reason: 'error' })
    handle('wsnp:verify', (win, id: unknown) => (typeof id === 'string' ? this.verify(win, id) : undefined))
    handle('wsnp:open-external', (_win, url: unknown) => {
      if (typeof url === 'string' && WEB_LINK.test(url)) this.openExternal(url)
    })
    handle('wsnp:copy', (_win, text: unknown) => {
      if (typeof text === 'string' && text.length <= MAX_COPY) clipboard.writeText(text)
    })
    handle('wsnp:zip-list', async (_win, id: unknown, zipPath: unknown): Promise<ZipList> => {
      if (typeof id !== 'string' || typeof zipPath !== 'string') return { error: 'no-file' }
      const zip = await this.registry.zipAt(id, zipPath)
      return 'error' in zip ? zip : { entries: [...zip.entries], truncated: zip.truncated }
    })
    handle('wsnp:zip-extract', async (win, id: unknown, zipPath: unknown, names: unknown, options: unknown): Promise<ExtractResult> => {
      if (typeof id !== 'string' || typeof zipPath !== 'string' || !Array.isArray(names) || names.length > 50_000 || !names.every((n) => typeof n === 'string')) return { error: 'no-file' }
      if (!this.mayWriteOut(id, (options as { confirmed?: unknown } | null)?.confirmed)) return { error: 'protected' }
      return extractSelection(this.registry, id, zipPath, names as string[], {
        file: async (defaultName) => {
          const picked = await dialog.showSaveDialog(win, { defaultPath: defaultName })
          return picked.canceled ? undefined : picked.filePath
        },
        folder: async () => {
          const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Extract Here' })
          return picked.canceled ? undefined : picked.filePaths[0]
        },
      }, { folder: (options as { folder?: unknown } | null)?.folder === true })
    })
    handle('wsnp:page-copy', (win, id: unknown) => (typeof id === 'string' ? this.copyFromPage(win, id) : false))
    handle('wsnp:page-find', (win, id: unknown, query: unknown, options: unknown) => {
      const o = (options ?? {}) as Record<string, unknown>
      if (typeof id !== 'string' || typeof query !== 'string' || query.length > 1000) return { found: false, count: 0 }
      return this.findInPage(win, id, query, { caseSensitive: o.caseSensitive === true, backwards: o.backwards === true, reset: o.reset === true, count: o.count === true })
    })
    handle('wsnp:page-select-all', async (win, id: unknown) => {
      if (typeof id === 'string') await this.pageFrame(win, id)?.executeJavaScript('(() => { const s = getSelection(); s?.removeAllRanges(); if (document.body) s?.selectAllChildren(document.body) })()').catch(() => undefined)
    })
    handle('wsnp:page-find-clear', async (win, id: unknown) => {
      if (typeof id === 'string') await this.findInPage(win, id, '', { caseSensitive: false, backwards: false, reset: true, count: false })
    })
    const asPrintRequest = (request: unknown): PrintRequest | null => {
      const r = request as Record<string, unknown> | null
      if (r?.kind === 'snapshot' && typeof r.id === 'string') return { kind: 'snapshot', id: r.id }
      if ((r?.kind === 'image' || r?.kind === 'html') && typeof r.id === 'string' && typeof r.path === 'string') return { kind: r.kind, id: r.id, path: r.path }
      if (r?.kind === 'text' && typeof r.title === 'string' && typeof r.text === 'string' && r.text.length <= MAX_COPY) return { kind: 'text', title: r.title, text: r.text, ...(typeof r.name === 'string' ? { name: r.name.slice(0, 300) } : {}), ...(typeof r.snapshotId === 'string' ? { snapshotId: r.snapshotId } : {}) }
      return null
    }
    handle('wsnp:print', (win, request: unknown, confirmed: unknown): Promise<PrintResult> | PrintResult => {
      const valid = asPrintRequest(request)
      return valid ? this.print(win, valid, confirmed === true) : { printed: false, reason: 'unsupported' }
    })
    handle('wsnp:save-pdf', (win, request: unknown, confirmed: unknown): Promise<SaveResult> | SaveResult => {
      const valid = asPrintRequest(request)
      return valid ? this.savePdf(win, valid, confirmed === true) : { saved: false, reason: 'error', message: 'This cannot be saved as a PDF.' }
    })
    handle('wsnp:save-converted', (win, id: unknown): Promise<SaveResult> | SaveResult => (typeof id === 'string' ? this.saveConverted(win, id) : { saved: false, reason: 'error' }))
    handle('wsnp:open-with', (_win, id: unknown, name: unknown, confirmed: unknown): Promise<OpenWithResult> | OpenWithResult => (typeof id === 'string' && typeof name === 'string' ? this.openWith(id, name, confirmed === true) : { opened: false, reason: 'no-file' }))
    handle('wsnp:open-with-app', (_win, token: unknown, appId: unknown, always: unknown): Promise<OpenWithResult> | OpenWithResult => (typeof token === 'string' && typeof appId === 'string' ? this.openWithApp(token, appId, always === true) : { opened: false, reason: 'no-file' }))
    handle('wsnp:open-with-cancel', (_win, token: unknown) => (typeof token === 'string' ? this.openWithCancel(token) : undefined))
    handle('wsnp:reveal', (_win, id: unknown) => {
      const snapshot = typeof id === 'string' ? this.registry.get(id) : undefined
      if (snapshot) shell.showItemInFolder(snapshot.path)
    })
    handle('wsnp:signers-list', () => Object.fromEntries(Object.entries(this.signers.list()).map(([fingerprint, s]) => [fingerprint, { name: s.name }])))
    handle('wsnp:signers-trust', (_win, fingerprint: unknown, name: unknown) => {
      if (typeof fingerprint === 'string') this.signers.trust(fingerprint, typeof name === 'string' ? name : undefined)
    })
    handle('wsnp:signers-forget', (_win, fingerprint: unknown) => {
      if (typeof fingerprint === 'string') this.signers.forget(fingerprint)
    })
    handle('wsnp:app-info', (): AppInfo => {
      // The licence and the notices are files of the installation (resources/), or of the repository when it runs from source.
      const read = (file: string) => {
        try {
          return fs.readFileSync(path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), file), 'utf8').slice(0, 4 * 2 ** 20)
        } catch {
          return ''
        }
      }
      return { name: app.getName(), version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, platform: process.platform, arch: process.arch, licence: read(app.isPackaged ? 'LICENSE.md' : 'LICENSE'), notices: read('THIRD-PARTY-NOTICES.md') }
    })
    handle('wsnp:session-load', () => this.session.load())
    handle('wsnp:session-save', (_win, value: unknown) => this.session.save(value))
    handle('wsnp:recent-list', () => this.recent.list())
    handle('wsnp:recent-clear', () => this.recent.clear())
  }
}
