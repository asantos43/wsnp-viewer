import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { OFFLINE_DIR } from '../../fixtures/captured.ts'
import { loadOfflineLibrary } from './library.ts'

const record = JSON.parse(fs.readFileSync(path.join(OFFLINE_DIR, 'VENDORED.json'), 'utf8')) as { commit: string; version: string; files: Record<string, string> }

describe('the vendored PageKeep modules', () => {
  test('are the files that were vendored, byte for byte', () => {
    const present = fs.readdirSync(OFFLINE_DIR).filter((name) => name !== 'VENDORED.json')
    expect(present.sort()).toEqual(Object.keys(record.files).sort())
    for (const name of present) {
      expect(crypto.createHash('sha256').update(fs.readFileSync(path.join(OFFLINE_DIR, name))).digest('hex'), name).toBe(record.files[name])
    }
    execFileSync(process.execPath, [fileURLToPath(new URL('../../scripts/sync-offline.mjs', import.meta.url)), '--check'], { stdio: 'pipe' })
  })

  test('are written into a script as the source of their files', () => {
    const library = loadOfflineLibrary(OFFLINE_DIR)
    const script = library.offlineScript('<html aria-expanded role="tab" data-snap-choices data-snap-pager id="snap-sequence" data-snap-slider data-resize-handle data-snap-editor data-snap-lightbox data-toggle="modal" data-toggle="tab">')
    const modules = fs.readdirSync(OFFLINE_DIR).filter((name) => name.endsWith('.js') && name !== 'index.js')
    expect(modules.length).toBeGreaterThan(8)
    for (const name of modules) {
      const source = fs.readFileSync(path.join(OFFLINE_DIR, name), 'utf8')
      const body = source.slice(source.indexOf('export function ') + 'export '.length).trimEnd()
      expect(script, name).toContain(`(${body})();`)
    }
    expect(library.version).toBe(record.version)
    expect(library.commit).toBe(record.commit)
    expect(library.supports).toEqual({ direction: true, pictureSides: true })
  })
})
