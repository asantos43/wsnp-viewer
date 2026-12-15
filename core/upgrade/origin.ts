// The record an upgrade keeps of the capture (the specification, "Upgrading a Snapshot"), and what may be said from it.
import type { Archive } from '../archive/reader.ts'
import type { Manifest } from '../manifest.ts'
import { checkSignature } from '../validate/signature.ts'
import type { OriginInfo } from './types.ts'

export const ORIGINAL_MANIFEST = '_wsnp/original/manifest.json'
export const ORIGINAL_SIGNATURE = '_wsnp/original/signature.json'

const MANIFEST_LIMIT = 64 * 2 ** 20
const SIGNATURE_LIMIT = 16 * 1024

/**
 * What the record lets a reader say, or undefined when the file has none. The earlier signer is named only when its
 * signature checks against the earlier manifest; a file "still as captured" is one the earlier manifest lists with the
 * path and SHA-256 the file lists now (which the integrity pass compares with the bytes).
 */
export async function readOrigin(archive: Archive, manifest: Manifest): Promise<OriginInfo | undefined> {
  const entry = archive.get(ORIGINAL_MANIFEST)
  if (!entry) return undefined
  const signed = archive.get(ORIGINAL_SIGNATURE)
  const wasSigned = signed !== undefined
  const unreadable: OriginInfo = { matching: 0, total: 0, wasSigned, unreadable: true }
  if (entry.size > MANIFEST_LIMIT) return unreadable
  const bytes = await archive.read(ORIGINAL_MANIFEST)
  let files: unknown[]
  try {
    const parsed = JSON.parse(bytes.toString('utf8')) as { files?: unknown } | null
    if (!Array.isArray(parsed?.files)) return unreadable
    files = parsed.files
  } catch {
    return unreadable
  }
  const now = new Map(manifest.files.map((f) => [f.path, f.sha256]))
  const matching = files.filter((f) => {
    const record = f as { path?: unknown; sha256?: unknown } | null
    return typeof record?.path === 'string' && typeof record.sha256 === 'string' && now.get(record.path) === record.sha256
  }).length
  const info: OriginInfo = { matching, total: files.length, wasSigned }
  if (signed && signed.size <= SIGNATURE_LIMIT) {
    const signature = checkSignature(await archive.read(ORIGINAL_SIGNATURE), bytes)
    if (signature.state === 'valid') info.signer = { fingerprint: signature.fingerprint, fingerprintShort: signature.fingerprintShort }
  }
  return info
}
