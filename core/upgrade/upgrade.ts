// Upgrading one file: verify it, write the new one beside it, check that, and only then move the old one to the system
// trash. Whatever fails, the old file stays; nothing is ever deleted for good.
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { isPageKeepZip } from '../convert/pagekeep.ts'
import type { Archive } from '../archive/reader.ts'
import type { Manifest } from '../manifest.ts'
import { openWsnp, verifyContents, verifySignature, type Issue, type SignatureInfo } from '../validate/index.ts'
import { buildUpgrade } from './build.ts'
import type { OfflineLibrary } from './library.ts'
import { planUpgrade } from './plan.ts'
import { KeyError, type Signer } from './signing-key.ts'
import type { CurrentSigner, ReaderOptions, Refusal } from './types.ts'

export interface Trust {
  ownFingerprint(): Promise<string | undefined>
  isTrusted(fingerprint: string): boolean
}

export interface UpgradeContext {
  library: OfflineLibrary
  generator: { name: string; version: string }
  trust: Trust
  /** The viewer's key, asked for only when there is something to sign. */
  signer(): Promise<Signer>
  /** Moves a file to the system trash (never deletes). */
  trash(path: string): Promise<void>
  /** Called before the old file is moved: what holds it open lets go. */
  release?(path: string): Promise<void>
  now?: () => Date
}

/** What a file is, before anything is done to it (its files' bytes are not read yet: that happens on upgrading). */
export type Inspection =
  | ({ status: 'refused' } & Refusal)
  | {
      status: 'ready' | 'current'
      title: string
      outdated: boolean
      reader: ReaderOptions | null
      signer: CurrentSigner
      /** The signer's fingerprint as people read it. */
      fingerprint?: string
      /** The SHA-256 of the manifest looked at: upgrading refuses a file that is no longer this one. */
      manifest: string
    }

export interface UpgradeRequest {
  /** From the inspection. */
  manifest: string
  /** The user accepted that the new signature attests only the upgrade (the file is unsigned or its signer not trusted). */
  acceptUntrusted: boolean
  options?: Partial<ReaderOptions>
}

export type UpgradeOutcome =
  | { state: 'upgraded' }
  | { state: 'current' }
  | ({ state: 'refused' } & Refusal)
  /**
   * Something went wrong and the old file is where it was, except for `rename`: then the old file is in the trash and
   * the new one is at `kept`.
   */
  | { state: 'failed'; step: 'consent' | 'changed' | 'key-unavailable' | 'key-locked' | 'write' | 'check' | 'trash' | 'rename'; detail?: string; kept?: string }

const sha256 = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex')

const issueText = (issues: Issue[]) => issues.slice(0, 3).map((i) => `${i.code}${i.path ? ` ${i.path}` : ''}`).join(', ')

type Opened = { ok: true; archive: Archive; manifest: Manifest; signature: SignatureInfo } | ({ ok: false } & Refusal)

/** The structure and the signature of a file, and why it is not upgraded when they fail. The caller closes `archive`. */
async function open(file: string): Promise<Opened> {
  if (await isPageKeepZip(file)) return { ok: false, reason: 'zip' }
  const result = await openWsnp(file)
  if (!result.ok) {
    const code = result.issues[0]?.code
    return { ok: false, reason: code === 'application' || code === 'protected' ? code : 'invalid', detail: issueText(result.issues) }
  }
  const signature = await verifySignature(result.archive)
  if (signature.state === 'invalid') {
    await result.archive.close()
    return { ok: false, reason: 'bad-signature', detail: signature.reason }
  }
  return { ok: true, archive: result.archive, manifest: result.manifest, signature }
}

async function signerOf(signature: SignatureInfo, trust: Trust): Promise<CurrentSigner> {
  if (signature.state !== 'valid') return 'unsigned'
  if (signature.fingerprint === (await trust.ownFingerprint())) return 'own'
  return trust.isTrusted(signature.fingerprint) ? 'trusted' : 'untrusted'
}

export async function inspectUpgrade(file: string, context: Pick<UpgradeContext, 'library' | 'trust'>): Promise<Inspection> {
  try {
    const opened = await open(file)
    if (!opened.ok) return { status: 'refused', reason: opened.reason, ...(opened.detail ? { detail: opened.detail } : {}) }
    const { archive, manifest, signature } = opened
    try {
      const plan = await planUpgrade(archive, manifest, context.library)
      if (!plan.ok) return { status: 'refused', reason: plan.reason, ...(plan.detail ? { detail: plan.detail } : {}) }
      return {
        status: plan.changed.size ? 'ready' : 'current',
        title: manifest.title,
        outdated: plan.outdated,
        reader: plan.reader,
        signer: await signerOf(signature, context.trust),
        ...(signature.state === 'valid' ? { fingerprint: signature.fingerprintShort } : {}),
        manifest: sha256(await archive.read('manifest.json')),
      }
    } finally {
      await archive.close()
    }
  } catch (err) {
    return { status: 'refused', reason: 'unreadable', detail: (err as Error).message }
  }
}

/** The new file as a reader sees it: it opens, it is signed by the viewer, and every file has the hash it lists. */
async function checkResult(file: string, fingerprint: string): Promise<string | undefined> {
  const opened = await open(file)
  if (!opened.ok) return `${opened.reason} ${opened.detail ?? ''}`.trim()
  try {
    if (opened.signature.state !== 'valid' || opened.signature.fingerprint !== fingerprint) return 'signature'
    const report = await verifyContents(opened.archive, opened.manifest)
    return report.problems.length ? issueText(report.problems) : undefined
  } finally {
    await opened.archive.close()
  }
}

export async function upgradeFile(file: string, request: UpgradeRequest, context: UpgradeContext): Promise<UpgradeOutcome> {
  // A link is followed: the file itself is replaced, and the link keeps pointing at it.
  let target: string
  let before: { size: number; mtimeMs: number; mode: number; ino: number }
  try {
    target = await fs.realpath(file)
    before = await fs.stat(target)
  } catch (err) {
    return { state: 'refused', reason: 'unreadable', detail: (err as Error).message }
  }
  const partial = `${target}.upgrade-${crypto.randomBytes(6).toString('hex')}.part`
  let keep = false
  try {
    const opened = await open(target)
    if (!opened.ok) return { state: 'refused', reason: opened.reason, ...(opened.detail ? { detail: opened.detail } : {}) }
    const { archive, manifest, signature } = opened
    let signer: Signer
    try {
      // Verified completely first: an altered file must never get a fresh signature.
      const report = await verifyContents(archive, manifest)
      if (report.problems.length) return { state: 'refused', reason: 'altered', detail: issueText(report.problems) }
      if (sha256(await archive.read('manifest.json')) !== request.manifest) return { state: 'failed', step: 'changed' }
      const current = await signerOf(signature, context.trust)
      if ((current === 'unsigned' || current === 'untrusted') && !request.acceptUntrusted) return { state: 'failed', step: 'consent' }
      const plan = await planUpgrade(archive, manifest, context.library, request.options)
      if (!plan.ok) return { state: 'refused', reason: plan.reason, ...(plan.detail ? { detail: plan.detail } : {}) }
      if (!plan.changed.size) return { state: 'current' }
      try {
        signer = await context.signer()
      } catch (err) {
        return { state: 'failed', step: err instanceof KeyError && err.code === 'unavailable' ? 'key-unavailable' : 'key-locked', detail: (err as Error).message }
      }
      try {
        // Made here, so that nothing that is already there is written over.
        await (await fs.open(partial, 'wx')).close()
        await buildUpgrade(archive, manifest, partial, { changed: plan.changed, generator: context.generator, scripts: context.library, signer, now: context.now?.() ?? new Date() })
        await fs.chmod(partial, before.mode & 0o777)
      } catch (err) {
        return { state: 'failed', step: 'write', detail: (err as Error).message }
      }
    } finally {
      await archive.close()
    }
    const problem = await checkResult(partial, signer.fingerprint).catch((err: Error) => err.message)
    if (problem) return { state: 'failed', step: 'check', detail: problem }
    const after = await fs.stat(target)
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) return { state: 'failed', step: 'changed' }

    try {
      await context.release?.(file)
      await context.trash(target)
    } catch (err) {
      return { state: 'failed', step: 'trash', detail: (err as Error).message }
    }
    // Renaming over something that is there would delete it for good: a trash that says it worked and left the file,
    // or a new file that took the name meanwhile (then the new one is kept beside it).
    const left = await fs.lstat(target).catch(() => undefined)
    if (left) {
      if (left.ino === before.ino) return { state: 'failed', step: 'trash' }
      keep = true
      return { state: 'failed', step: 'rename', kept: partial }
    }
    try {
      await fs.rename(partial, target)
    } catch (err) {
      keep = true
      return { state: 'failed', step: 'rename', detail: (err as Error).message, kept: partial }
    }
    return { state: 'upgraded' }
  } catch (err) {
    return { state: 'failed', step: 'write', detail: (err as Error).message }
  } finally {
    if (!keep) await fs.rm(partial, { force: true }).catch(() => undefined)
  }
}
