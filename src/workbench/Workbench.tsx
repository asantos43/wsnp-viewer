import type { Chooser, OpenResult, OpenWithResult, RewriteMode, RewriteResult, SaveResult, UpgradeTarget } from '@core/api.ts'
import type { MessageKey } from '@/i18n/index.ts'
import { commandFor } from '@core/shortcuts.ts'
import type { UpgradeChoice, UpgradeListing, UpgradeOutcome } from '@core/upgrade/types.ts'
import { Allotment } from 'allotment'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { useI18n } from '@/i18n/context.tsx'
import { basename } from '@/lib/format.ts'
import { readStored, writeStored } from '@/lib/storage.ts'
import { refusalNotice } from '@/state/messages.ts'
import { useNotifications } from '@/state/notifications.ts'
import { empty, isHeldBack, isSnapshotTab, reduce, rekeyed, released, snapshotKey } from '@/state/workspace.ts'
import { emptyHistory, step, visit, type History } from '@/state/history.ts'
import { isSession, keyOfEntry, sessionOf, type Session } from '@/state/session.ts'
import { reopenSession, svgView } from '@/state/setting.ts'
import { ContextMenu, type ContextMenuState } from '@/components/ContextMenu.tsx'
import { shownSource } from '@/state/fileLanguage.ts'
import { LanguagePicker } from './LanguagePicker.tsx'
import { QuickOpen } from './QuickOpen.tsx'
import { forgetReads } from '@/views/FileView.tsx'
import { useTheme } from '@/theme/theme.ts'
import { readFrameMessage, wheelSteps } from '@core/frameScript.ts'
import { pruneZooms, stepTabZoom, tabZoomOf } from '@/state/tabZoom.ts'
import { viewZoom } from '@/state/viewZoom.ts'
import type { AppInfo } from '@core/api.ts'
import { innerPath } from '@core/vpath.ts'
import { fileTarget } from '@/find/types.ts'
import { shownText } from '@/state/shown.ts'
import { AboutDialog } from '@/components/AboutDialog.tsx'
import { OpenWithDialog } from '@/components/OpenWithDialog.tsx'
import { PasswordDialog } from '@/components/PasswordDialog.tsx'
import { ProtectDialog, type ProtectChoice } from '@/components/ProtectDialog.tsx'
import { ConfirmDialog } from '@/components/ConfirmDialog.tsx'
import { unprotected } from '@/state/unprotected.ts'
import { LinkTooltip, type LinkHover } from '@/components/LinkTooltip.tsx'
import { ActivityBar, type ViewId } from './ActivityBar.tsx'
import { EditorGroup } from './EditorGroup.tsx'
import { Notifications } from './Notifications.tsx'
import { SideBar } from './SideBar.tsx'
import { StatusBar } from './StatusBar.tsx'
import type { Signers } from './signature.ts'
import { TitleBar } from './TitleBar.tsx'
import { activeTabOf, canFind, canPrint, canSaveWsnp, printRequestOf, protectionOf, upgradeTargetOf, zoomTargetOf } from './availability.ts'
import { shortcut } from './commands.ts'
import { isMac, platform, type AppCommand, type Commands } from './commands.ts'
import { UpgradeDialog } from './UpgradeDialog.tsx'

const SIDE_BAR_WIDTH = 300
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean'
/** The `confirmed` argument for the main process: given (true) only for a protected snapshot, after the user said yes. */
const sure = (snapshotId: string | undefined): [] | [true] => (snapshotId && unprotected.is(snapshotId) ? [true] : [])

/** VS Code's layout: title bar, activity bar, side bar, editor group and status bar; and what ties them to the open snapshots. */
export function Workbench() {
  const { t } = useI18n()
  const { setting, setSetting } = useTheme()
  svgView.use()
  const { notifications, notify, dismiss } = useNotifications()
  const [ws, dispatch] = useReducer(reduce, empty)
  const [sideBarVisible, setSideBarVisible] = useState(() => readStored('sideBarVisible', true, isBoolean))
  const [sideBarWidth, setSideBarWidth] = useState(() => readStored('sideBarWidth', SIDE_BAR_WIDTH, isNumber))
  const [view, setView] = useState<ViewId>('snapshots')
  const [recent, setRecent] = useState<string[]>([])
  const [signers, setSigners] = useState<Signers>({})
  const [about, setAbout] = useState<{ info: AppInfo | null } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [find, setFind] = useState({ open: false, token: 0 })
  const [quick, setQuick] = useState<'files' | 'commands' | null>(null)
  const [pickingLanguage, setPickingLanguage] = useState(false)
  const shownFile = shownSource.use()
  const [history, setHistory] = useState<History>(emptyHistory)
  // The zoom of each tab (those that have one: a page of a snapshot, a text); a picture and a PDF keep their own.
  const [zooms, setZooms] = useState<Record<string, number>>({})
  const [chooser, setChooser] = useState<Chooser | null>(null)
  const [pageMenu, setPageMenu] = useState<ContextMenuState | null>(null)
  const [linkHover, setLinkHover] = useState<LinkHover | null>(null)
  // Protected files waiting for a password (the one asked now first), how the try in hand stands, and whether the user said yes to writing a protected snapshot out unprotected.
  const [locked, setLocked] = useState<string[]>([])
  const [unlocking, setUnlocking] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  const [confirming, setConfirming] = useState<{ snapshotId: string; resolve: (yes: boolean) => void } | null>(null)
  const giveUp = useRef(false)
  // Adding, removing or changing the password of the file of a snapshot: which, and how the try in hand stands.
  const [protecting, setProtecting] = useState<{ snapshotId: string; mode: RewriteMode; busy: boolean; error: string | null } | null>(null)
  // The session is written only once the last one has been read back.
  const sessionReady = useRef(false)
  const started = useRef(false)
  const api = window.wsnp

  const toggleSideBar = useCallback(() => setSideBarVisible((v) => !v), [])
  useEffect(() => writeStored('sideBarVisible', sideBarVisible), [sideBarVisible])
  useEffect(() => void (document.documentElement.dataset.platform = platform()), [])

  const reportSave = useCallback(
    (name: string, result: SaveResult) => {
      if (result.saved) notify({ level: 'info', text: t('file.saved', { name: basename(result.path) }) })
      else if (result.reason === 'error') notify({ level: 'error', text: t('file.saveFailed', { name: basename(name), message: result.message ?? '' }) })
    },
    [notify, t],
  )

  // ---- the signers the user trusts
  const refreshSigners = useCallback(() => void api?.signers.list().then(setSigners), [api])
  useEffect(refreshSigners, [refreshSigners])
  const trustSigner = useCallback((fingerprint: string, name?: string) => void api?.signers.trust(fingerprint, name).then(refreshSigners), [api, refreshSigners])
  const forgetSigner = useCallback((fingerprint: string) => void api?.signers.forget(fingerprint).then(refreshSigners), [api, refreshSigners])

  // ---- opening files: the picker, the recent list, a drop, and what the system asks for
  const refreshRecent = useCallback(() => void api?.recent.list().then(setRecent), [api])
  /** A file that was refused: a protected one asks for its password (once), anything else is said. */
  const refused = useCallback(
    (result: Extract<OpenResult, { ok: false }>) => {
      if (result.issues[0]?.code === 'protected') setLocked((queue) => (queue.includes(result.path) ? queue : [...queue, result.path]))
      else notify(refusalNotice(t, result))
    },
    [notify, t],
  )
  const handleResults = useCallback(
    (results: OpenResult[]) => {
      for (const result of results) {
        if (result.ok) {
          dispatch({ type: 'snapshot-opened', snapshot: result.snapshot })
          if (!result.already) void api?.verify(result.snapshot.id)
        } else refused(result)
      }
      if (results.length) refreshRecent()
    },
    [api, refused, refreshRecent],
  )
  /** Opens again the snapshots of a session, and the tabs in them in the order they had; a file that is gone is said, the rest still opens. */
  const restore = useCallback(
    async (session: Session | null) => {
      if (!api || !session?.tabs.length) return
      const paths = [...new Set(session.tabs.map((tab) => tab.snapshot))]
      const results = await api.openPaths(paths)
      const byPath = new Map<string, Extract<OpenResult, { ok: true }>>()
      results.forEach((result, i) => (result.ok ? byPath.set(paths[i], result) : refused(result)))
      const shown = new Set<string>()
      let activeKey: string | undefined
      session.tabs.forEach((entry, i) => {
        const opened = byPath.get(entry.snapshot)
        if (!opened) return
        const id = opened.snapshot.id
        if (!shown.has(entry.snapshot)) {
          shown.add(entry.snapshot)
          dispatch({ type: 'snapshot-opened', snapshot: opened.snapshot })
          if (!opened.already) void api.verify(id)
        }
        if (entry.kind === 'file') dispatch({ type: 'open-file', snapshotId: id, path: entry.file!, keep: true, ...(entry.size === undefined ? {} : { size: entry.size }) })
        else if (entry.kind === 'metadata') dispatch({ type: 'open-metadata', snapshotId: id })
        if (i === session.active) activeKey = keyOfEntry(entry, id)
      })
      if (activeKey) dispatch({ type: 'activate', key: activeKey })
      refreshRecent()
    },
    [api, refused, refreshRecent],
  )

  // ---- protected files: the password of the first one waiting is asked; each try goes to the main process, which keeps nothing of it
  const submitPassword = useCallback(
    async (password: string) => {
      const file = locked[0]
      if (!api || file === undefined) return
      giveUp.current = false
      setUnlocking({ busy: true, error: null })
      const result = await api.unlock(file, password).catch((): OpenResult => ({ ok: false, path: file, issues: [{ code: 'read-error' }], omitted: 0 }))
      if (giveUp.current) {
        // The dialog was cancelled while the key was being derived: what opened is closed again.
        if (result.ok && !result.already) void api.close(result.snapshot.id)
        return
      }
      if (!result.ok && result.issues[0]?.code === 'wrong-password') return setUnlocking({ busy: false, error: t('password.wrong') })
      setUnlocking({ busy: false, error: null })
      setLocked((queue) => queue.slice(1))
      handleResults([result])
    },
    [api, locked, handleResults, t],
  )
  const cancelPassword = useCallback(() => {
    giveUp.current = true
    setUnlocking({ busy: false, error: null })
    setLocked((queue) => queue.slice(1))
  }, [])

  // ---- adding, removing and changing a password: the new file is written and checked by the main process; this only asks, and then shows the result
  const askProtect = useCallback((snapshotId: string, mode: RewriteMode) => setProtecting({ snapshotId, mode, busy: false, error: null }), [])
  const submitProtect = useCallback(
    async (choice: ProtectChoice) => {
      if (!api || !protecting) return
      const { snapshotId, mode } = protecting
      const info = wsNow.current.snapshots[snapshotId]
      if (!info) return setProtecting(null)
      setProtecting({ snapshotId, mode, busy: true, error: null })
      // Removing a password writes an unprotected copy: pressing the button of this dialog, which says so, is the confirmation.
      const result = await api.protect(snapshotId, { mode, replace: choice.replace, ...(mode === 'protect' ? {} : { password: choice.password }), ...(mode === 'remove' ? {} : { newPassword: choice.newPassword }) }, mode === 'remove').catch((): RewriteResult => ({ done: false, reason: 'error' }))
      if (!result.done) {
        if (result.reason === 'wrong-password') return setProtecting({ snapshotId, mode, busy: false, error: t('password.wrong') })
        setProtecting(null)
        const reason = t(`protect.reason.${result.reason}` as MessageKey, { message: result.message ?? '' }).trim()
        return notify({ level: 'error', text: t('protect.failed', { reason }) })
      }
      setProtecting(null)
      const name = basename(result.path)
      if (!result.replaced) {
        notify({ level: result.note ? 'error' : 'info', text: t(result.note === 'trash-failed' ? 'protect.trashFailed' : result.note === 'rename-failed' ? 'protect.renameFailed' : 'protect.doneNew', { name }) })
        return
      }
      notify({ level: 'info', text: t('protect.doneReplaced', { name }) })
      // The old file is gone: its tabs close, and the new one opens in its place (a protected one with the password just given, which is then forgotten).
      for (const tab of wsNow.current.tabs.filter((x) => x.snapshotId === snapshotId)) dispatch({ type: 'close', key: tab.key })
      if (mode === 'remove') void api.openPaths([result.path]).then(handleResults)
      else void api.unlock(result.path, choice.newPassword).then((opened) => handleResults([opened]))
    },
    [api, protecting, handleResults, notify, t],
  )

  // ---- a protected snapshot is only written out unprotected when the user says so
  useEffect(
    () =>
      unprotected.set(
        (snapshotId) => (wsNow.current.snapshots[snapshotId]?.protected ? new Promise<boolean>((resolve) => setConfirming({ snapshotId, resolve })) : Promise.resolve(true)),
        (snapshotId) => Boolean(wsNow.current.snapshots[snapshotId]?.protected),
      ),
    [],
  )
  const answerConfirm = (yes: boolean) => {
    confirming?.resolve(yes)
    setConfirming(null)
  }

  useEffect(() => {
    if (!api) return
    const offOpened = api.onOpened(handleResults)
    const offIntegrity = api.onIntegrity((event) => dispatch({ type: 'integrity', event }))
    const offFile = api.onOpenFile(({ snapshotId, path }) => dispatch({ type: 'open-file', snapshotId, path, keep: false }))
    const offSaved = api.onSaved(({ name, result }) => reportSave(name, result))
    void api.ready().then(async (results) => {
      handleResults(results)
      // With no file asked for, the tabs of the last session come back (when the setting says so).
      // (Once: a change of language runs this effect again, and the session is not read twice.)
      if (!started.current) {
        started.current = true
        if (!reopenSession.get()) void api.session.save(null)
        else if (!results.length) await restore(await api.session.load().then((value) => (isSession(value) ? value : null)))
      }
      sessionReady.current = true
    })
    refreshRecent()
    return () => {
      offOpened()
      offIntegrity()
      offFile()
      offSaved()
    }
  }, [api, handleResults, refreshRecent, reportSave, restore])

  // The tabs are written as they change, so the next start (or the one after a crash) finds them; the setting off keeps nothing.
  useEffect(() => {
    if (!sessionReady.current) return
    void api?.session.save(reopenSession.get() ? sessionOf(ws) : null)
  }, [ws])

  // Closing the last tab of a snapshot lets the main process release its archive.
  const before = useRef(ws)
  useEffect(() => {
    for (const id of released(before.current, ws)) {
      void api?.close(id)
      forgetReads(id)
    }
    before.current = ws
  }, [ws, api])

  // ---- saving a file of a snapshot to disk
  const saveFile = useCallback(
    (snapshotId: string, path: string) => {
      void unprotected.ask(snapshotId).then((yes) => (yes ? api?.saveFileAs(snapshotId, path, ...sure(snapshotId)).then((result) => reportSave(path, result)) : undefined))
    },
    [api, reportSave],
  )
  /** Says how an "Open with…" ended; nothing when it worked or the user cancelled. */
  const reportOpenWith = useCallback(
    (name: string, result: OpenWithResult) => {
      if ('choose' in result) return
      if (result.opened) {
        if (!result.chooser) notify({ level: 'info', text: t('openWith.noChooser', { name }) })
      } else if (result.reason === 'unsafe') notify({ level: 'info', text: t('openWith.unsafe', { name }) })
      else if (result.reason !== 'cancelled') notify({ level: 'error', text: t('openWith.failed', { name, message: result.message ?? '' }) })
    },
    [notify, t],
  )
  /** The system asks which application should open a file of the snapshot (on Linux the viewer shows the choice itself). */
  const openWith = useCallback(
    (snapshotId: string, path: string) => {
      void unprotected.ask(snapshotId).then((yes) =>
        yes
          ? api?.openWith(snapshotId, path, ...sure(snapshotId)).then((result) => {
              if ('choose' in result) setChooser(result.choose)
              else reportOpenWith(basename(path), result)
            })
          : undefined,
      )
    },
    [api, reportOpenWith],
  )
  const copy = useCallback((text: string) => void api?.copyText(text), [api])
  const openExternal = useCallback((url: string) => void api?.openExternal(url), [api])

  // ---- copy, find and print: each acts on what the tab on screen shows
  const copySelection = useCallback(async () => {
    const tab = activeTabOf(wsNow.current)
    // The page of a snapshot is another process: it is asked for its own selection.
    if (tab && isSnapshotTab(tab) && !isHeldBack(wsNow.current, tab.snapshotId)) {
      await api?.copyFromPage(tab.snapshotId)
      return
    }
    const text = fileTarget.get()?.selectedText?.() || window.getSelection()?.toString() || ''
    if (text) await api?.copyText(text)
  }, [api])

  const printTab = useCallback(async () => {
    const request = printRequestOf(wsNow.current, () => shownText.get())
    if (!request || !api) return notify({ level: 'info', text: t('print.unsupported') })
    const owner = 'id' in request ? request.id : request.snapshotId
    if (owner && !(await unprotected.ask(owner))) return
    const result = await api.print(request, ...sure(owner))
    if (!result.printed && result.reason === 'error') notify({ level: 'error', text: t('print.failed', { message: result.message ?? '' }) })
    else if (!result.printed && result.reason === 'unsupported') notify({ level: 'info', text: t('print.unsupported') })
  }, [api, notify, t])

  const savePdfTab = useCallback(async () => {
    const request = printRequestOf(wsNow.current, () => shownText.get())
    if (!request || !api) return notify({ level: 'info', text: t('print.unsupported') })
    const owner = 'id' in request ? request.id : request.snapshotId
    if (owner && !(await unprotected.ask(owner))) return
    const result = await api.savePdf(request, ...sure(owner))
    if (result.saved) notify({ level: 'info', text: t('file.saved', { name: basename(result.path) }) })
    else if (result.reason === 'error') notify({ level: 'error', text: t('pdf.failed', { message: result.message ?? '' }) })
  }, [api, notify, t])

  /** A snapshot made from a ZIP saved by PageKeep, as a `.wsnp` file of its own. */
  const saveConverted = useCallback(
    async (snapshotId: string) => {
      const result = await api?.saveConverted(snapshotId)
      if (!result) return
      if (result.saved) notify({ level: 'info', text: t('file.saved', { name: basename(result.path) }) })
      else if (result.reason === 'error') notify({ level: 'error', text: t('converted.saveFailed', { message: result.message ?? '' }) })
    },
    [api, notify, t],
  )

  // ---- upgrading snapshots: the dialog, and showing the new file where the old one was
  const [upgrade, setUpgrade] = useState<{ request: number; listing: UpgradeListing | null } | null>(null)
  const upgradeRequest = useRef(0)
  const upgradeOpen = useRef(false)
  upgradeOpen.current = upgrade !== null
  const startUpgrade = useCallback(
    (target: UpgradeTarget) => {
      // One at a time: the list of an earlier look is forgotten by a new one.
      if (!api || upgradeOpen.current) return
      upgradeOpen.current = true
      const request = ++upgradeRequest.current
      setUpgrade({ request, listing: null })
      const shown = (listing: UpgradeListing | null) => request === upgradeRequest.current && setUpgrade(listing ? { request, listing } : null)
      void api.upgrade.plan(target).then(shown, (error: Error) => {
        shown(null)
        notify({ level: 'error', text: t('upgrade.planFailed', { message: error.message }) })
      })
    },
    [api, notify, t],
  )
  const closeUpgrade = useCallback(() => {
    upgradeRequest.current++
    setUpgrade(null)
  }, [])
  const runUpgrade = useCallback(
    async (token: string, choice: UpgradeChoice): Promise<UpgradeOutcome> => {
      const { outcome, reopened } = await api!.upgrade.run(token, choice)
      // The main process closed what showed the file, to replace it; the tabs now show what is there.
      for (const { old, result } of reopened) {
        if (!result.ok) {
          dispatch({ type: 'close', key: snapshotKey(old) })
          notify(refusalNotice(t, result))
          continue
        }
        const { id } = result.snapshot
        if (!wsNow.current.snapshots[old]) {
          // Closed meanwhile: nothing wants the new one.
          if (!result.already) void api!.close(id)
          continue
        }
        setZooms((all) => Object.fromEntries(Object.entries(all).map(([key, zoom]) => [rekeyed(key, old, id), zoom])))
        dispatch({ type: 'snapshot-replaced', oldId: old, snapshot: result.snapshot })
        if (!result.already) void api!.verify(id)
      }
      return outcome
    },
    [api, notify, t],
  )

  // ---- Go Back and Go Forward walk through the tabs visited
  const historyNow = useRef(history)
  historyNow.current = history
  const navigating = useRef(false)
  useEffect(() => {
    if (!ws.active) return
    if (navigating.current) {
      navigating.current = false
      return
    }
    setHistory((h) => visit(h, ws.active!))
  }, [ws.active])
  const go = useCallback((direction: 1 | -1) => {
    const current = wsNow.current
    const to = step(historyNow.current, direction, new Set(current.tabs.map((tab) => tab.key)), current.active)
    if (to === null) return
    navigating.current = true
    setHistory({ ...historyNow.current, at: to })
    dispatch({ type: 'activate', key: historyNow.current.list[to] })
  }, [])

  // ---- a right click in the page of a snapshot: the menu is the interface's, drawn where the click was
  useEffect(() => {
    if (!api) return
    return api.onPageContext(({ snapshotId, x, y, hasSelection }) => {
      const current = wsNow.current
      const tab = activeTabOf(current)
      if (!tab || !isSnapshotTab(tab) || tab.snapshotId !== snapshotId || isHeldBack(current, snapshotId)) return
      setPageMenu({
        x,
        y,
        label: t('menu.edit'),
        entries: [
          { id: 'selectAll', label: t('context.selectAll'), shortcut: shortcut('Ctrl+A'), run: () => void api.selectAllInPage(snapshotId) },
          { id: 'copy', label: t('menu.copy'), shortcut: shortcut('Ctrl+C'), disabled: !hasSelection, run: () => void api.copyFromPage(snapshotId) },
          { separator: true },
          { id: 'print', label: t('menu.print'), shortcut: shortcut('Ctrl+P'), run: () => void printTab() },
          { id: 'savePdf', label: t('menu.savePdf'), run: () => void savePdfTab() },
        ],
      })
    })
  }, [api, t, printTab, savePdfTab])

  // Find closes when another tab comes to the front: each tab has its own text to search.
  // (Only from one tab to another: the first tab coming up must not close a search just begun, which a fast key press can beat the effect to.)
  const lastActive = useRef<string | null>(null)
  useEffect(() => {
    if (lastActive.current !== null && lastActive.current !== ws.active) setFind((f) => (f.open ? { ...f, open: false } : f))
    lastActive.current = ws.active
  }, [ws.active])

  // ---- the zoom of the tab on screen: Ctrl+=, Ctrl+-, Ctrl+0 and Ctrl+wheel. The interface itself is never zoomed.
  const zoomTab = useCallback((direction: 1 | -1 | 0) => {
    const current = wsNow.current
    const target = zoomTargetOf(current)
    if (target === 'view') return direction === 0 ? viewZoom.get()?.reset() : viewZoom.get()?.step(direction)
    const key = current.active
    if (!target || !key) return
    setZooms((all) => {
      const next = direction === 0 ? 1 : stepTabZoom(tabZoomOf(all, key), direction)
      return next === tabZoomOf(all, key) ? all : { ...all, [key]: next }
    })
  }, [])
  useEffect(() => {
    setZooms((all) => pruneZooms(all, new Set(ws.tabs.map((tab) => tab.key))))
  }, [ws.tabs])
  // The wheel with Control held, and what a page of a snapshot (another process) posts of its own wheel and keys (core/frameScript.ts). Chromium's own zoom of
  // the window stays off. A picture and a PDF zoom around the pointer by themselves; a page that is not the one on screen is not heard.
  const wheelCarry = useRef(0)
  const zoomsNow = useRef(zooms)
  zoomsNow.current = zooms
  const zoomWheel = useCallback(
    (deltaY: number) => {
      const { steps, rest } = wheelSteps(wheelCarry.current, deltaY)
      wheelCarry.current = rest
      for (let i = 0; i < Math.abs(steps); i++) zoomTab(steps > 0 ? 1 : -1)
    },
    [zoomTab],
  )
  // A tooltip belongs to the page it came from: another tab, or a menu over the page, takes it away.
  useEffect(() => {
    setLinkHover(null)
  }, [ws.active, pageMenu])
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.deltaY) return
      event.preventDefault()
      if (zoomTargetOf(wsNow.current) !== 'view') zoomWheel(event.deltaY)
    }
    const onMessage = (event: MessageEvent) => {
      const message = readFrameMessage(event.data)
      const tab = activeTabOf(wsNow.current)
      if (!message || !tab || !isSnapshotTab(tab)) return
      const frame = document.getElementById(`frame-${tab.snapshotId}`) as HTMLIFrameElement | null
      if (!event.source || !frame || event.source !== frame.contentWindow) return
      if ('link' in message) {
        // The pointer is in the page's own pixels: the frame is scaled by the zoom of the tab, so its box on screen gives the way back to the window's.
        const box = frame.getBoundingClientRect()
        const zoom = tabZoomOf(zoomsNow.current, tab.key)
        setLinkHover(message.link === null ? null : { link: message.link, x: box.left + message.x * zoom, y: box.top + message.y * zoom })
      } else if ('wheel' in message) zoomWheel(message.wheel)
      else zoomTab(message.direction === 'in' ? 1 : message.direction === 'out' ? -1 : 0)
    }
    // The pointer over anything of the interface (not the frame, which does not tell the window of events in it) has left the link.
    const onOver = () => setLinkHover(null)
    window.addEventListener('wheel', onWheel, { capture: true, passive: false })
    window.addEventListener('message', onMessage)
    window.addEventListener('mouseover', onOver)
    return () => {
      window.removeEventListener('mouseover', onOver)
      window.removeEventListener('wheel', onWheel, { capture: true })
      window.removeEventListener('message', onMessage)
    }
  }, [zoomTab, zoomWheel])

  // ---- commands: from the menu, from the keyboard, and from the native menu of macOS
  const cycle = useRef<{ list: string[]; at: number } | null>(null)
  const wsNow = useRef(ws)
  wsNow.current = ws
  const run = useCallback(
    (command: AppCommand) => {
      const current = wsNow.current
      if (command === 'toggleSideBar') return toggleSideBar()
      if (command === 'openSettings') return dispatch({ type: 'open-settings' })
      if (command === 'showAbout') return void (api?.appInfo().then((info) => setAbout({ info })) ?? setAbout({ info: null }))
      if (command === 'zoomIn' || command === 'zoomOut' || command === 'zoomReset') return zoomTab(command === 'zoomIn' ? 1 : command === 'zoomOut' ? -1 : 0)
      if (command === 'openFile') return void api?.openDialog().then(handleResults)
      if (command === 'copy') return void copySelection()
      if (command === 'print') return void printTab()
      if (command === 'savePdf') return void savePdfTab()
      if (command === 'saveAsWsnp') return void (current.active && canSaveWsnp(current) ? saveConverted(activeTabOf(current)!.snapshotId) : undefined)
      if (command === 'protect' || command === 'removePassword' || command === 'changePassword') {
        const { canProtect, canUnprotect } = protectionOf(current)
        const id = activeTabOf(current)?.snapshotId
        if (id && (command === 'protect' ? canProtect : canUnprotect)) askProtect(id, command === 'protect' ? 'protect' : command === 'removePassword' ? 'remove' : 'change')
        return
      }
      if (command === 'upgrade') {
        const id = upgradeTargetOf(current)
        return id ? startUpgrade({ snapshot: id }) : undefined
      }
      if (command === 'upgradeFiles') return startUpgrade('files')
      if (command === 'upgradeFolder') return startUpgrade('folder')
      if (command === 'quickOpen') return current.snapshots && Object.keys(current.snapshots).length ? setQuick('files') : undefined
      if (command === 'commandPalette') return setQuick('commands')
      if (command === 'goBack') return go(-1)
      if (command === 'goForward') return go(1)
      if (command === 'find') return canFind(current) ? setFind((f) => ({ open: true, token: f.token + 1 })) : undefined
      if (command === 'closeEditor') return current.active ? dispatch({ type: 'close', key: current.active }) : undefined
      if (command === 'nextEditor') return dispatch({ type: 'step', direction: 1 })
      if (command === 'previousEditor') return dispatch({ type: 'step', direction: -1 })
      if (command === 'cycleEnd') {
        if (cycle.current) dispatch({ type: 'touch' })
        cycle.current = null
        return
      }
      if (command === 'cycleRecent' || command === 'cycleRecentBack') {
        const direction = command === 'cycleRecent' ? 1 : -1
        cycle.current ??= { list: current.recent.length ? current.recent : current.tabs.map((tab) => tab.key), at: 0 }
        const { list } = cycle.current
        if (list.length < 2) return
        cycle.current.at = (cycle.current.at + direction + list.length) % list.length
        return dispatch({ type: 'activate', key: list[cycle.current.at], transient: true })
      }
      const n = /^goToTab(\d)$/.exec(command)?.[1]
      if (n) {
        const tab = Number(n) === 9 ? current.tabs.at(-1) : current.tabs[Number(n) - 1]
        if (tab) dispatch({ type: 'activate', key: tab.key })
      }
    },
    [api, handleResults, toggleSideBar, copySelection, printTab, savePdfTab, saveConverted, startUpgrade, go, zoomTab, askProtect],
  )

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const command = commandFor({ key: event.key, control: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey, alt: event.altKey }, isMac())
      if (!command) return
      event.preventDefault()
      run(command)
    }
    // Ctrl+Tab ends when Control is let go, or when the window loses the focus.
    const onKeyUp = (event: KeyboardEvent) => (event.key === 'Control' || event.key === 'Meta') && run('cycleEnd')
    const onBlur = () => run('cycleEnd')
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    const off = api?.onCommand((command) => run(command as AppCommand))
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      off?.()
    }
  }, [api, run])

  // ---- dropping files on the window opens them; the window itself never navigates to them
  useEffect(() => {
    let depth = 0
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false
    const enter = (e: DragEvent) => hasFiles(e) && (depth++, setDragging(true))
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault()
    const leave = (e: DragEvent) => hasFiles(e) && ((depth = Math.max(0, depth - 1)) === 0 ? setDragging(false) : undefined)
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      const paths = [...(e.dataTransfer?.files ?? [])].map((f) => api?.pathForFile(f) ?? '').filter(Boolean)
      if (paths.length) void api?.openPaths(paths).then(handleResults)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [api, handleResults])

  const commands: Commands = useMemo(
    () => ({
      toggleSideBar,
      setTheme: setSetting,
      openFile: () => run('openFile'),
      print: () => run('print'),
      savePdf: () => run('savePdf'),
      saveAsWsnp: () => run('saveAsWsnp'),
      protect: () => run('protect'),
      removePassword: () => run('removePassword'),
      changePassword: () => run('changePassword'),
      upgrade: () => run('upgrade'),
      upgradeFiles: () => run('upgradeFiles'),
      upgradeFolder: () => run('upgradeFolder'),
      quickOpen: () => run('quickOpen'),
      commandPalette: () => run('commandPalette'),
      goBack: () => go(-1),
      goForward: () => go(1),
      copy: () => run('copy'),
      find: () => run('find'),
      openRecent: (path) => void api?.openPaths([path]).then(handleResults),
      clearRecent: () => void api?.recent.clear().then(refreshRecent),
      closeEditor: () => run('closeEditor'),
      closeAll: () => dispatch({ type: 'close-all' }),
      nextEditor: () => run('nextEditor'),
      previousEditor: () => run('previousEditor'),
      openSettings: () => run('openSettings'),
      showAbout: () => run('showAbout'),
      zoomIn: () => run('zoomIn'),
      zoomOut: () => run('zoomOut'),
      zoomReset: () => run('zoomReset'),
      canZoom: zoomTargetOf(ws) !== null,
      showMetadata: () => wsNow.current.selected && dispatch({ type: 'open-metadata', snapshotId: wsNow.current.selected }),
      hasEditor: ws.tabs.length > 0,
      canFind: canFind(ws),
      canPrint: canPrint(ws),
      canSaveWsnp: canSaveWsnp(ws),
      ...protectionOf(ws),
      canUpgrade: upgradeTargetOf(ws) !== undefined,
      hasSnapshots: Object.keys(ws.snapshots).length > 0,
      canGoBack: step(history, -1, new Set(ws.tabs.map((tab) => tab.key)), ws.active) !== null,
      canGoForward: step(history, 1, new Set(ws.tabs.map((tab) => tab.key)), ws.active) !== null,
      recent,
    }),
    [toggleSideBar, setSetting, run, api, handleResults, refreshRecent, ws, recent, savePdfTab, saveConverted, go, history],
  )

  const sideBarActions = useMemo(
    () => ({
      openFile: () => run('openFile'),
      openTreeFile: (snapshotId: string, path: string, keep: boolean) => dispatch({ type: 'open-file', snapshotId, path, keep }),
      saveFile,
      openWith,
      copy,
      openExternal,
      showMetadata: (snapshotId: string) => dispatch({ type: 'open-metadata', snapshotId }),
    }),
    [run, saveFile, openWith, copy, openExternal],
  )

  return (
    <div className="flex h-full flex-col">
      <TitleBar commands={commands} sideBarVisible={sideBarVisible} />
      <div className="flex min-h-0 flex-1">
        <ActivityBar
          active={view}
          sideBarVisible={sideBarVisible}
          onSelect={(next) => (next === view ? toggleSideBar() : (setView(next), setSideBarVisible(true)))}
          theme={setting}
          setTheme={setSetting}
          onOpenSettings={() => run('openSettings')}
          onOpenFile={() => run('openFile')}
          onPrint={() => run('print')}
          canPrint={canPrint(ws)}
        />
        <div className="min-w-0 flex-1">
          <Allotment onChange={(sizes) => sizes[0] && sideBarVisible && (setSideBarWidth(sizes[0]), writeStored('sideBarWidth', Math.round(sizes[0])))}>
            <Allotment.Pane preferredSize={sideBarWidth} minSize={170} maxSize={640} visible={sideBarVisible} snap>
              <SideBar ws={ws} dispatch={dispatch} actions={sideBarActions} signers={signers} />
            </Allotment.Pane>
            <Allotment.Pane minSize={200}>
              <EditorGroup zooms={zooms} onProtect={askProtect} onSaveConverted={(id) => void saveConverted(id)} onNotify={notify} onViewEntry={(snapshotId, zipPath, entry) => dispatch({ type: 'open-file', snapshotId, path: innerPath(zipPath, entry.name), keep: true, size: entry.size })} find={find} onCloseFind={() => setFind((f) => ({ ...f, open: false }))} ws={ws} dispatch={dispatch} onSaveFile={saveFile} onReveal={(id) => void api?.reveal(id)} onCopy={copy} onOpenExternal={openExternal} signers={signers} onTrust={trustSigner} onForget={forgetSigner} theme={setting} setTheme={setSetting} />
            </Allotment.Pane>
          </Allotment>
        </div>
      </div>
      <StatusBar
        zoom={tabZoomOf(zooms, ws.active)}
        showZoom={zoomTargetOf(ws) === 'page' || zoomTargetOf(ws) === 'text'}
        onResetZoom={() => zoomTab(0)}
        onZoom={zoomTab}
        ws={ws}
        signers={signers}
        onOpenSettings={() => run('openSettings')}
        onShowMetadata={() => ws.selected && dispatch({ type: 'open-metadata', snapshotId: ws.selected })}
        onOpenExternal={openExternal}
        onSelectLanguage={() => setPickingLanguage(true)}
        onShowIntegrity={() => {
          setSideBarVisible(true)
          setView('snapshots')
          if (ws.selected) dispatch({ type: 'activate', key: ws.tabs.find((tab) => tab.snapshotId === ws.selected && isSnapshotTab(tab))?.key ?? snapshotKey(ws.selected) })
        }}
      />
      {about ? <AboutDialog info={about.info} onClose={() => setAbout(null)} onOpenExternal={openExternal} onCopy={copy} /> : null}
      {locked.length ? <PasswordDialog key={locked[0]} name={basename(locked[0])} busy={unlocking.busy} error={unlocking.error} onSubmit={(password) => void submitPassword(password)} onCancel={cancelPassword} /> : null}
      {protecting ? (
        <ProtectDialog key={protecting.snapshotId + protecting.mode} mode={protecting.mode} name={basename(ws.snapshots[protecting.snapshotId]?.path ?? '')} busy={protecting.busy} error={protecting.error} onSubmit={(choice) => void submitProtect(choice)} onCancel={() => setProtecting(null)} />
      ) : null}
      {confirming ? (
        <ConfirmDialog title={t('unprotected.title')} body={t('unprotected.body', { name: basename(wsNow.current.snapshots[confirming.snapshotId]?.path ?? '') })} confirm={t('unprotected.confirm')} cancel={t('unprotected.cancel')} onConfirm={() => answerConfirm(true)} onCancel={() => answerConfirm(false)} />
      ) : null}
      {pickingLanguage && shownFile ? <LanguagePicker file={shownFile} onClose={() => setPickingLanguage(false)} /> : null}
      {quick ? (
        <QuickOpen
          start={quick}
          ws={ws}
          commands={commands}
          onClose={() => setQuick(null)}
          onOpen={(snapshotId, path) => {
            if (path === undefined) dispatch({ type: 'snapshot-opened', snapshot: ws.snapshots[snapshotId] })
            else dispatch({ type: 'open-file', snapshotId, path, keep: true })
          }}
        />
      ) : null}
      {chooser ? (
        <OpenWithDialog
          chooser={chooser}
          onCancel={() => {
            setChooser(null)
            void api?.openWithCancel(chooser.token)
          }}
          onChoose={(appId, always) => {
            setChooser(null)
            void api?.openWithApp(chooser.token, appId, always).then((result) => reportOpenWith(chooser.name, result))
          }}
        />
      ) : null}
      {upgrade ? <UpgradeDialog key={upgrade.request} listing={upgrade.listing} onRun={runUpgrade} onClose={closeUpgrade} /> : null}
      <ContextMenu menu={pageMenu} onClose={() => setPageMenu(null)} />
      <LinkTooltip hover={linkHover} />
      <Notifications notifications={notifications} onDismiss={dismiss} />
      {dragging ? (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center border-2 border-dashed border-focus bg-editor/80 text-[16px] text-fg">{t('dropzone.text')}</div>
      ) : null}
    </div>
  )
}

