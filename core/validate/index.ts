import { openArchive, openArchiveBuffer, ArchiveError, type Archive } from '../archive/reader.ts'
import { decryptProtected, ProtectionError, protectedParameters } from '../protection/read.ts'
import { WSNP_TYPE, WSNPX_TYPE, type Manifest } from '../manifest.ts'
import type { Issue, IssueCode } from './issues.ts'
import { SIGNATURE_ENTRY } from './signature.ts'
import { checkManifest, isFileRecord, isSafePath } from './structure.ts'

export type { Issue, IssueCode } from './issues.ts'
export { UNSUPPORTED } from './issues.ts'
export { verifyContents, type IntegrityReport, type VerifyOptions } from './integrity.ts'
export { verifySignature, type SignatureInfo } from './signature.ts'

export type OpenResult =
  /**
   * The structure passes (checklist steps 1 to 8, without reading the files' bytes). The caller closes `archive`. For a protected file
   * (`protected`), `archive` is the decrypted file, held in memory: the file on disk is already closed.
   */
  | { ok: true; archive: Archive; manifest: Manifest; protected?: true }
  /** Refused. `issues[0]` is the main reason; `omitted` counts the ones left out of a long list. */
  | { ok: false; issues: Issue[]; omitted: number }

const MAX_ISSUES = 50
/** FORMAT.md section 2: all the entries together, and manifest.json, uncompressed. */
const MAX_TOTAL_SIZE = 2 ** 32 - 1
const MAX_MANIFEST_SIZE = 64 * 2 ** 20
const ARCHIVE_CODES: Record<ArchiveError['code'], IssueCode> = {
  'not-zip': 'not-zip',
  zip64: 'zip64',
  encrypted: 'zip-encrypted',
  method: 'zip-method',
  'unsafe-path': 'unsafe-path',
  'missing-entry': 'not-zip',
  range: 'not-zip',
}

/** What a caller may give to open a protected file. The password is used for this call and is not kept. */
export interface OpenOptions {
  password?: string
}

const refuse = (issues: Issue[]): OpenResult => ({ ok: false, issues: issues.slice(0, MAX_ISSUES), omitted: Math.max(0, issues.length - MAX_ISSUES) })

/**
 * Opens a .wsnp and checks its structure, following the checklist of wsnp-format/FORMAT.md section 10 (steps 1 to 8) except
 * the files' bytes: sizes come from the ZIP directory, the SHA-256 of each file is checked later by `verifyContents`,
 * so a file of gigabytes opens at once. A `.wsnpx` is not opened, and the issue says so. A protected file (FORMAT.md section 9) is
 * refused as `protected` until the password is given; with it, the decrypted file (in memory, never on disk) goes through the same checks,
 * and a password that does not open it is refused as `wrong-password`.
 */
export async function openWsnp(path: string, options: OpenOptions = {}): Promise<OpenResult> {
  let archive: Archive
  try {
    archive = await openArchive(path)
  } catch (err) {
    if (err instanceof ArchiveError) return refuse([{ code: ARCHIVE_CODES[err.code], detail: err.message }])
    throw err
  }
  try {
    const result = await check(archive, options, false)
    if (result.ok) return result
    await archive.close()
    return result
  } catch (err) {
    await archive.close()
    throw err
  }
}

/** The local header at the start of the file: `PK\3\4`, method 0, a name of 8 bytes, no extra field, then `mimetype`. */
async function plainMimetypeHeader(archive: Archive): Promise<boolean> {
  const head = await archive.head(38)
  return head.length === 38 && head.readUInt32LE(0) === 0x04034b50 && head.readUInt16LE(8) === 0 && head.readUInt16LE(26) === 8 && head.readUInt16LE(28) === 0 && head.toString('latin1', 30, 38) === 'mimetype'
}

const PROTECTION_CODES = { layout: 'protected-layout', version: 'protected-version', iterations: 'protected-iterations', 'wrong-password': 'wrong-password', damaged: 'protected-damaged', 'too-large': 'too-large' } as const satisfies Record<ProtectionError['code'], IssueCode>

/** A protected file: without the password it is only said to be protected; with it, the decrypted file is checked like any other. */
async function unlock(outer: Archive, type: string, options: OpenOptions): Promise<OpenResult> {
  let bytes: Buffer
  try {
    await protectedParameters(outer)
    if (options.password === undefined) return refuse([{ code: 'protected' }])
    bytes = await decryptProtected(outer, options.password)
  } catch (err) {
    if (err instanceof ProtectionError) return refuse([{ code: PROTECTION_CODES[err.code], detail: err.message }])
    if (err instanceof ArchiveError) return refuse([{ code: 'protected-damaged', detail: err.message }])
    throw err
  }
  let inner: Archive
  try {
    inner = await openArchiveBuffer(bytes, outer.path)
  } catch (err) {
    if (err instanceof ArchiveError) return refuse([{ code: 'protected-damaged', detail: err.message }])
    throw err
  }
  try {
    const result = await check(inner, options, type)
    if (!result.ok) {
      await inner.close()
      return result
    }
    await outer.close()
    return { ...result, protected: true }
  } catch (err) {
    await inner.close()
    throw err
  }
}

/** `outer` is the media type of the protected file this one was decrypted from: it has to be the same (section 9.1). */
async function check(archive: Archive, options: OpenOptions, outer: string | false): Promise<OpenResult> {
  // 1. the first entry is `mimetype`, stored, with no extra field (and so its text is where FORMAT.md section 3 says).
  const first = archive.entries[0]
  if (first?.name !== 'mimetype' || first.method !== 0 || !(await plainMimetypeHeader(archive))) return refuse([{ code: 'first-entry' }])
  if (first.size > 256) return refuse([{ code: 'not-wsnp' }])
  const type = (await archive.read('mimetype')).toString('latin1')
  // 2. the media type
  if (type === WSNPX_TYPE) return refuse([{ code: 'application' }])
  if (type !== WSNP_TYPE) return refuse([{ code: 'not-wsnp', detail: type.slice(0, 80) }])
  // 3. a protected file (FORMAT.md section 9) is recognised by `encryption.json`
  if (outer !== false && type !== outer) return refuse([{ code: 'protected-layout', detail: 'The media type inside is not the one outside.' }])
  if (archive.get('encryption.json')) return outer === false ? unlock(archive, type, options) : refuse([{ code: 'protected-layout', detail: 'A protected file inside a protected file.' }])

  // the size limits (FORMAT.md section 2), in the sizes the ZIP declares; the reader never gives more than those
  if (archive.entries.reduce((total, entry) => total + entry.size, 0) > MAX_TOTAL_SIZE) return refuse([{ code: 'too-large' }])

  // 4. and 5. the manifest
  if (!archive.get('manifest.json')) return refuse([{ code: 'no-manifest' }])
  if (archive.get('manifest.json')!.size > MAX_MANIFEST_SIZE) return refuse([{ code: 'too-large', path: 'manifest.json' }])
  let raw: unknown
  try {
    raw = JSON.parse((await archive.read('manifest.json')).toString('utf8'))
  } catch {
    return refuse([{ code: 'manifest-json' }])
  }
  const { manifest, issues } = checkManifest(raw)
  if (!manifest) return refuse(issues)

  // 6. every entry name follows section 5 and is unique when case is ignored (methods and encryption were checked opening the archive)
  const seen = new Set<string>()
  for (const entry of archive.entries) {
    if (!isSafePath(entry.name)) issues.push({ code: 'unsafe-path', path: entry.name })
    const folded = entry.name.toLowerCase()
    if (seen.has(folded)) issues.push({ code: 'path-clash', path: entry.name })
    seen.add(folded)
  }
  // 7. every entry but `mimetype` and `manifest.json` is listed, every listed file is there with the size the manifest says
  const listed = new Map<string, number>()
  for (const record of manifest.files) {
    if (!isFileRecord(record)) {
      issues.push({ code: 'file-record', path: typeof (record as { path?: unknown })?.path === 'string' ? (record as { path: string }).path : undefined })
      continue
    }
    listed.set(record.path, record.bytes)
    const entry = archive.get(record.path)
    if (!entry) issues.push({ code: 'file-missing', path: record.path })
    else if (entry.size !== record.bytes) issues.push({ code: 'size-mismatch', path: record.path, detail: `${entry.size} in the file, ${record.bytes} in the manifest` })
  }
  for (const entry of archive.entries) {
    if (entry.name !== 'mimetype' && entry.name !== 'manifest.json' && entry.name !== SIGNATURE_ENTRY && !listed.has(entry.name)) issues.push({ code: 'entry-not-listed', path: entry.name })
  }
  // 8. the page and the preview
  const page = manifest.pages[0].entry
  if (!archive.get(page)) issues.push({ code: 'page-missing', path: page })
  if (manifest.preview !== undefined && !archive.get(manifest.preview)) issues.push({ code: 'preview-missing', path: manifest.preview })

  return issues.length ? refuse(issues) : { ok: true, archive, manifest }
}
