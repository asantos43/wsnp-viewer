// The behaviour modules vendored from PageKeep (vendor/pagekeep-offline, written by scripts/sync-offline.mjs).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

export interface OfflineModule {
  name: string
  needed(html: string): boolean
  run: () => void
}

export interface OfflineLibrary {
  /** PageKeep's own function: the script for a page with this HTML, or '' when it needs none. */
  offlineScript(html: string): string
  /** The PageKeep the modules come from. */
  version: string
  commit: string
  /** Which options of the image reader the vendored module understands. */
  supports: { direction: boolean; pictureSides: boolean }
}

/**
 * Loads the modules from `dir`, as Node files and never through a bundler: PageKeep writes each module into a page with
 * `Function.prototype.toString()`, so the functions must be the source as it is for the viewer to write what PageKeep writes.
 */
export function loadOfflineLibrary(dir: string): OfflineLibrary {
  const index = path.resolve(dir, 'index.js')
  const loaded = createRequire(index)(index) as { OFFLINE_MODULES: readonly OfflineModule[]; offlineScript: (html: string) => string }
  const info = JSON.parse(fs.readFileSync(path.join(dir, 'VENDORED.json'), 'utf8')) as { version: string; commit: string }
  const sequence = loaded.OFFLINE_MODULES.find((m) => m.name === 'sequence')?.run.toString() ?? ''
  return {
    offlineScript: loaded.offlineScript,
    version: info.version,
    commit: info.commit,
    supports: { direction: sequence.includes('data.direction'), pictureSides: sequence.includes('data.pictureSides') },
  }
}
