// An upgrade of one or several files, as the interface asks for it: it looks at the files first, and then upgrades them one
// by one, naming each by the token it was given. The paths stay on this side.
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { KeyProtection, ReaderOptions, UpgradeChoice, UpgradeItem, UpgradeListing, UpgradeOutcome } from './types.ts'
import { inspectUpgrade, upgradeFile, type UpgradeContext } from './upgrade.ts'

/** A folder is upgraded this many files at a time, at most. */
export const FOLDER_LIMIT = 1000

/** The `.wsnp` files directly in a folder, by name. */
export async function wsnpFilesIn(folder: string, limit = FOLDER_LIMIT): Promise<{ paths: string[]; truncated: boolean }> {
  const names = (await fs.readdir(folder, { withFileTypes: true }))
    .filter((entry) => !entry.isDirectory() && /\.wsnp$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return { paths: names.slice(0, limit).map((name) => path.join(folder, name)), truncated: names.length > limit }
}

export interface SessionContext extends UpgradeContext {
  keyProtection(): Promise<KeyProtection>
}

export class UpgradeSession {
  private readonly context: SessionContext
  private readonly planned = new Map<string, { path: string; manifest: string }>()

  constructor(context: SessionContext) {
    this.context = context
  }

  private get supports(): ReaderOptions {
    const { direction, pictureSides } = this.context.library.supports
    return { rtl: direction, pictureSides }
  }

  /** Looks at the files, and forgets what was looked at before. */
  async plan(paths: string[], truncated = false): Promise<UpgradeListing> {
    this.planned.clear()
    const items: UpgradeItem[] = []
    // One at a time: each page is read into memory.
    for (const file of paths) {
      const inspection = await inspectUpgrade(file, this.context)
      const token = crypto.randomBytes(12).toString('hex')
      const name = path.basename(file)
      if (inspection.status === 'refused') items.push({ token, name, ...inspection })
      else {
        const { manifest, ...shown } = inspection
        this.planned.set(token, { path: file, manifest })
        items.push({ token, name, ...shown })
      }
    }
    return { items, keyProtection: await this.context.keyProtection(), supports: this.supports, truncated }
  }

  /** The file a token stands for. */
  pathOf(token: string): string | undefined {
    return this.planned.get(token)?.path
  }

  async run(token: string, choice: UpgradeChoice): Promise<UpgradeOutcome> {
    const planned = this.planned.get(token)
    if (!planned) return { state: 'failed', step: 'changed' }
    const outcome = await upgradeFile(planned.path, { ...choice, manifest: planned.manifest }, this.context)
    if (outcome.state === 'upgraded') this.planned.delete(token)
    return outcome
  }

  clear(): void {
    this.planned.clear()
  }
}
