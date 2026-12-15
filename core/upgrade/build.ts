// The upgraded file: the same archive with the changed entries, the record of the capture and a new signed manifest.
import crypto from 'node:crypto'
import type { Archive } from '../archive/reader.ts'
import { writeZip, type WriteEntry } from '../archive/writer.ts'
import { WSNP_TYPE, type Manifest, type ManifestFile } from '../manifest.ts'
import { SIGNATURE_ENTRY } from '../validate/signature.ts'
import { ORIGINAL_MANIFEST, ORIGINAL_SIGNATURE } from './origin.ts'
import type { Signer } from './signing-key.ts'

export interface BuildOptions {
  changed: ReadonlyMap<string, Buffer>
  generator: { name: string; version: string }
  /** The PageKeep whose scripts are written. */
  scripts: { version: string; commit: string }
  signer: Signer
  now: Date
}

const sha256 = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex')

/** Writes the upgraded copy of `archive` to `target`. `archive` has been verified. */
export async function buildUpgrade(archive: Archive, manifest: Manifest, target: string, options: BuildOptions): Promise<void> {
  const { changed } = options
  // The first upgrade keeps what the capture had; later ones keep that record as it is.
  const added = new Map<string, Buffer>()
  const first = !archive.get(ORIGINAL_MANIFEST)
  if (first) {
    added.set(ORIGINAL_MANIFEST, await archive.read('manifest.json'))
    if (archive.get(SIGNATURE_ENTRY)) added.set(ORIGINAL_SIGNATURE, await archive.read(SIGNATURE_ENTRY))
  }
  // (A `signature.json` under `original/` of a file never upgraded is not the record of anything.)
  const dropped = (name: string) => first && (name === ORIGINAL_MANIFEST || name === ORIGINAL_SIGNATURE)
  const record = (path: string, data: Buffer): ManifestFile => ({ path, media_type: 'application/json', bytes: data.length, sha256: sha256(data), source: 'generated' })

  const files = [
    ...manifest.files
      .filter((f) => !dropped(f.path))
      .map((f) => {
        const data = changed.get(f.path)
        return data ? { ...f, bytes: data.length, sha256: sha256(data) } : f
      }),
    ...[...added].map(([path, data]) => record(path, data)),
  ]
  const next = {
    ...manifest,
    format_version: '1.1',
    generator: options.generator,
    files,
    upgrade: { scripts: { name: 'PageKeep', version: options.scripts.version, commit: options.scripts.commit }, at: options.now.toISOString() },
  }
  const signed = Buffer.from(JSON.stringify(next, null, 2))

  const entries: WriteEntry[] = [
    { name: 'mimetype', data: WSNP_TYPE },
    { name: 'manifest.json', data: signed, compress: true },
    { name: SIGNATURE_ENTRY, data: options.signer.signatureFor(signed) },
  ]
  for (const entry of archive.entries) {
    if (entry.name === 'mimetype' || entry.name === 'manifest.json' || entry.name === SIGNATURE_ENTRY || dropped(entry.name)) continue
    const data = changed.get(entry.name)
    const compress = entry.method === 8
    entries.push(data ? { name: entry.name, data, compress } : { name: entry.name, data: () => archive.stream(entry.name), size: entry.size, compress })
  }
  for (const [name, data] of added) entries.push({ name, data, compress: true })
  await writeZip(target, entries)
}
