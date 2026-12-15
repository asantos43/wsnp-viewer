// What an upgrade of an open file would change, or why there is none. Nothing is written here.
import type { Archive } from '../archive/reader.ts'
import type { Manifest, ManifestFile } from '../manifest.ts'
import { documentsOf, editReader, OFFLINE_SCRIPT } from './documents.ts'
import type { OfflineLibrary } from './library.ts'
import { ORIGINAL_MANIFEST } from './origin.ts'
import type { ReaderOptions, Refusal } from './types.ts'

/** A page bigger than this is not read into memory to be upgraded. */
const PAGE_LIMIT = 64 * 2 ** 20

export interface UpgradeChanges {
  ok: true
  /** The image reader's options as the file has them; null when it has no image reader. */
  reader: ReaderOptions | null
  /** New content by path: offline scripts, and the page when the reader's options change. Empty: nothing to upgrade. */
  changed: Map<string, Buffer>
  /** The file's offline scripts are not the ones the vendored modules write. */
  outdated: boolean
}

export type UpgradePlan = UpgradeChanges | ({ ok: false } & Refusal)

const refuse = (reason: Refusal['reason'], detail?: string): UpgradePlan => ({ ok: false, reason, ...(detail ? { detail } : {}) })

/** The modules a script of PageKeep says it has, in its first line. */
export function modulesOf(script: string): string[] | null {
  const found = /^\/\* PageKeep: local scripts that restore this page's (.+?) offline\./.exec(script)
  return found ? found[1].split(', ') : null
}

/** Whether version `a` is after version `b`; a version that is not numbers and dots counts as after. */
export function isNewer(a: string, b: string): boolean {
  if (!/^\d+(\.\d+)*$/.test(a)) return true
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  }
  return false
}

interface Described {
  generator?: { name?: unknown; version?: unknown }
  converted_from?: unknown
}

/** The manifest of the capture: the one kept by the first upgrade, or the file's own. */
async function captureManifest(archive: Archive, manifest: Manifest): Promise<Described | null> {
  const kept = archive.get(ORIGINAL_MANIFEST)
  if (!kept) return manifest
  if (kept.size > PAGE_LIMIT) return null
  try {
    const parsed: unknown = JSON.parse((await archive.read(ORIGINAL_MANIFEST)).toString('utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Described) : null
  } catch {
    return null
  }
}

export async function planUpgrade(archive: Archive, manifest: Manifest, library: OfflineLibrary, want: Partial<ReaderOptions> = {}): Promise<UpgradePlan> {
  const capture = await captureManifest(archive, manifest)
  if (!capture) return refuse('bad-record')
  if (capture.converted_from !== undefined || manifest.converted_from !== undefined) return refuse('converted')
  const generator = capture.generator
  if (generator?.name !== 'PageKeep') return refuse('not-pagekeep', typeof generator?.name === 'string' ? generator.name.slice(0, 80) : undefined)

  // Never a downgrade: not of what PageKeep captured, nor of what an earlier upgrade wrote.
  const upgraded = (manifest as Manifest & { upgrade?: { scripts?: { version?: unknown } } }).upgrade?.scripts?.version
  for (const version of [generator.version, upgraded, manifest.generator.name === 'PageKeep' ? manifest.generator.version : undefined]) {
    if (version !== undefined && (typeof version !== 'string' || isNewer(version, library.version))) return refuse('newer', String(version).slice(0, 40))
  }

  const pagePath = manifest.pages[0].entry
  if ((archive.get(pagePath)?.size ?? 0) > PAGE_LIMIT) return refuse('too-large', pagePath)
  const bytes = await archive.read(pagePath)
  const original = bytes.toString('utf8')
  const before = editReader(original)
  if (before.reader?.rtl && !library.supports.direction) return refuse('unsupported-option', 'direction')
  if (before.reader?.pictureSides && !library.supports.pictureSides) return refuse('unsupported-option', 'pictureSides')
  const wanted: Partial<ReaderOptions> = { ...(library.supports.direction ? { rtl: want.rtl } : {}), ...(library.supports.pictureSides ? { pictureSides: want.pictureSides } : {}) }
  const page = editReader(original, wanted).html

  const changed = new Map<string, Buffer>()
  if (page !== original) {
    // A page that is not UTF-8 would not survive being written back.
    if (!Buffer.from(original).equals(bytes)) return refuse('unreadable', pagePath)
    changed.set(pagePath, Buffer.from(page))
  }

  let outdated = false
  const scripts: ManifestFile[] = manifest.files.filter((f) => OFFLINE_SCRIPT.test(f.path))
  const documents = scripts.length ? documentsOf(page) : []
  for (const script of scripts) {
    const users = documents.filter((d) => d.scripts.includes(script.path))
    if (!users.length) {
      // A script nothing loads is left as it is; one the page names, in a place not understood, is not guessed about.
      if (page.includes(script.path)) return refuse('unreferenced', script.path)
      continue
    }
    if ((archive.get(script.path)?.size ?? 0) > PAGE_LIMIT) return refuse('too-large', script.path)
    const old = (await archive.read(script.path)).toString('utf8')
    const had = modulesOf(old)
    if (!had) return refuse('unknown-script', script.path)
    const next = library.offlineScript(users.map((d) => d.html).join('\n'))
    const has = new Set(modulesOf(next) ?? [])
    const lost = had.filter((name) => !has.has(name))
    if (lost.length) return refuse('modules-lost', lost.join(', '))
    if (next !== old) {
      changed.set(script.path, Buffer.from(next))
      outdated = true
    }
  }
  return { ok: true, reader: before.reader, changed, outdated }
}
