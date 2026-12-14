import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/**
 * On Linux, the end-to-end tests run on a virtual screen of their own (a headless mutter, GNOME's compositor), so that the application's windows do not
 * open over the work of whoever runs them. A program cannot ask Wayland to open its window behind the others, so the windows are not on the desktop at all.
 * The clipboard of that screen is its own too. `WSNP_E2E_SHOW=1` shows the windows on the desktop, as happens on a system without mutter.
 */
export default async function hiddenScreen(): Promise<(() => void) | void> {
  const runtime = process.env.XDG_RUNTIME_DIR
  if (process.platform !== 'linux' || process.env.WSNP_E2E_SHOW || !runtime) return
  if (['mutter', 'dbus-run-session'].some((command) => spawnSync(command, ['--help']).error)) {
    console.log('mutter or dbus-run-session is not installed: the windows of the tests open on the desktop.')
    return
  }

  const name = `wsnp-e2e-${process.pid}`
  // A session bus of its own keeps this mutter apart from the desktop's; a process group of its own lets all of it be ended at once.
  const compositor = spawn('dbus-run-session', ['--', 'mutter', '--headless', '--wayland', '--no-x11', '--virtual-monitor', '1920x1080', '--wayland-display', name], { detached: true, stdio: 'ignore' })
  const stop = () => {
    try {
      process.kill(-compositor.pid!, 'SIGTERM')
    } catch {
      // It has ended.
    }
  }
  process.once('exit', stop)

  for (let waited = 0; !fs.existsSync(path.join(runtime, name)); waited += 100) {
    if (waited >= 15_000 || compositor.exitCode !== null) {
      stop()
      throw new Error('The virtual screen did not start. Set WSNP_E2E_SHOW=1 to run the tests on the desktop.')
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  // What the application launched by the tests reads to choose its screen. Without DISPLAY it cannot fall back to the desktop through Xwayland.
  process.env.WAYLAND_DISPLAY = name
  process.env.XDG_SESSION_TYPE = 'wayland'
  delete process.env.DISPLAY
  return stop
}
