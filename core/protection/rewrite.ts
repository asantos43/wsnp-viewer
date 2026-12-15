import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { openWsnp, verifySignature, type SignatureInfo } from '../validate/index.ts'
import { ProtectionError } from './errors.ts'
import { isAcceptablePassword, writeProtected } from './write.ts'

// Adding, removing and changing the password of a .wsnp (the viewer is where snapshots are protected, docs/VIEWER-GUIDELINES.md).
// The new file is written to a name of its own beside the old one, read back with the reader's own path and checked against what it was made from,
// and only then put in place; the old file is moved to the trash only if the user said so, and only after that. Nothing here logs or keeps a password.

export type RewriteMode = 'protect' | 'remove' | 'change'

export interface RewriteRequest {
  /** The `.wsnp` on disk. */
  source: string
  mode: RewriteMode
  /** The password the file has now: needed to remove or change it. */
  password?: string
  /** The password the new file will have: needed to protect or change. */
  newPassword?: string
  /** Move the old file to the trash once the new one is verified, and give the new one its name. Otherwise both stay. */
  replace: boolean
}

export type RewriteFailure =
  | 'wrong-password'
  | 'already-protected'
  | 'not-protected'
  | 'weak-password'
  | 'too-large'
  /** The file cannot be opened as a .wsnp (or, protected, is damaged). */
  | 'unreadable'
  /** What was written did not read back as what it was made from; it was removed. */
  | 'verify-failed'
  | 'error'
  /** Answered by the application before any file is touched: the snapshot is gone, was converted from a ZIP (it has no `.wsnp` of its own yet), or the user has not confirmed writing an unprotected copy. */
  | 'no-snapshot'
  | 'converted'
  | 'not-confirmed'

export type RewriteResult =
  /** `path` is the new file. `replaced`: the old file went to the trash and the new one took its name. `note`: the user asked for that and it could not be done, so both files stay. */
  | { done: true; path: string; replaced: boolean; note?: 'trash-failed' | 'rename-failed' }
  | { done: false; reason: RewriteFailure; message?: string }

export interface RewriteDeps {
  /** Moves a file to the system's trash. Electron's `shell.trashItem` in the application. */
  trash: (file: string) => Promise<void>
  /** Rounds of the new key, for tests of the writer's limits; at least 600 000 (the default). */
  iterations?: number
}

const sha256OfFile = (file: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    fs.createReadStream(file)
      .on('data', (piece) => hash.update(piece))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })

const sha256 = (bytes: Buffer): string => crypto.createHash('sha256').update(bytes).digest('hex')

class Failure extends Error {
  readonly reason: RewriteFailure

  constructor(reason: RewriteFailure, message?: string) {
    super(message)
    this.reason = reason
  }
}

/** A name beside `source` for the new file: `Name (protected).wsnp`, then `Name (protected) (2).wsnp`... that no file has. */
function freeName(source: string, tag: string): (n: number) => string {
  const ext = path.extname(source)
  const base = path.basename(source, ext)
  return (n) => path.join(path.dirname(source), `${base} (${tag})${n > 1 ? ` (${n})` : ''}${ext}`)
}

/** Moves `temp` to a name that does not exist (never over another file), trying the next name when one appeared meanwhile. */
async function moveToFreeName(temp: string, name: (n: number) => string): Promise<string> {
  for (let n = 1; n < 1000; n++) {
    const target = name(n)
    try {
      await fs.promises.link(temp, target)
      await fs.promises.unlink(temp)
      return target
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EEXIST') continue
      // A file system without hard links (FAT, some network shares): a check and a rename.
      if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV' || code === 'ENOSYS') {
        if (await fs.promises.access(target).then(() => true, () => false)) continue
        await fs.promises.rename(temp, target)
        return target
      }
      throw err
    }
  }
  throw new Failure('error', 'No free name for the new file.')
}

/** What a file must read back as, and the way to read it. */
interface Expectation {
  sha256: string
  signature: SignatureInfo
}

/**
 * Reads the new file the way the viewer opens any file, and checks it is what was meant: protected and not readable without the password, or
 * plain; byte for byte the file it was made from (so every file's hash and the signature are unchanged), and with the same signature state.
 */
async function verify(file: string, expected: Expectation, password: string | undefined): Promise<void> {
  const failed = (what: string) => new Failure('verify-failed', `The new file did not read back correctly (${what}).`)
  if (password !== undefined) {
    const locked = await openWsnp(file)
    if (locked.ok || locked.issues[0]?.code !== 'protected') {
      if (locked.ok) await locked.archive.close()
      throw failed('it is not protected')
    }
  }
  const opened = await openWsnp(file, password === undefined ? {} : { password })
  if (!opened.ok) throw failed(opened.issues[0]?.code ?? 'unreadable')
  try {
    if (Boolean(opened.protected) !== (password !== undefined)) throw failed('wrong kind')
    const digest = password === undefined ? await sha256OfFile(file) : sha256(opened.archive.bytes ?? Buffer.alloc(0))
    if (digest !== expected.sha256) throw failed('its content differs')
    if (JSON.stringify(await verifySignature(opened.archive)) !== JSON.stringify(expected.signature)) throw failed('its signature differs')
  } finally {
    await opened.archive.close()
  }
}

/**
 * Protects, unprotects or changes the password of `request.source`. The old file is never touched until the new one is written, read back and
 * verified; any failure removes the file that was being written and leaves the old one as it was.
 */
export async function rewrite(request: RewriteRequest, deps: RewriteDeps): Promise<RewriteResult> {
  const { source, mode } = request
  const wants = (password: string | undefined) => typeof password === 'string' && password.length > 0
  const dir = path.dirname(source)
  const temp = path.join(dir, `.${path.basename(source)}.${crypto.randomBytes(6).toString('hex')}.part`)
  let kept = false
  try {
    if ((mode === 'protect' || mode === 'change') && !(wants(request.newPassword) && isAcceptablePassword(request.newPassword!))) throw new Failure('weak-password')
    if ((mode === 'remove' || mode === 'change') && !wants(request.password)) throw new Failure('wrong-password')

    // What the old file is, opened the way the viewer opens it.
    const first = await openWsnp(source, mode === 'protect' ? {} : { password: request.password })
    if (!first.ok) {
      const code = first.issues[0]?.code
      if (code === 'protected' && mode === 'protect') throw new Failure('already-protected')
      if (code === 'wrong-password') throw new Failure('wrong-password')
      throw new Failure('unreadable', code)
    }
    let plain: { file: string } | { bytes: Buffer }
    let expected: Expectation
    let mediaType: string
    try {
      if (Boolean(first.protected) !== (mode !== 'protect')) throw new Failure(mode === 'protect' ? 'already-protected' : 'not-protected')
      mediaType = (await first.archive.read('mimetype')).toString('utf8')
      const signature = await verifySignature(first.archive)
      if (mode === 'protect') {
        plain = { file: source }
        expected = { sha256: await sha256OfFile(source), signature }
      } else {
        plain = { bytes: first.archive.bytes ?? Buffer.alloc(0) }
        expected = { sha256: sha256(plain.bytes), signature }
      }
    } finally {
      // The decrypted bytes stay referenced by `plain` until the new file is written; nothing else of them is kept.
      await first.archive.close()
    }

    // The new file, beside the old one under a name of its own.
    const mode0 = (await fs.promises.stat(source)).mode & 0o777
    const password = mode === 'remove' ? undefined : request.newPassword
    if (password === undefined) await fs.promises.writeFile(temp, (plain as { bytes: Buffer }).bytes, { flag: 'wx', mode: 0o600 })
    else await writeProtected({ plain, target: temp, password, mediaType, ...(deps.iterations ? { iterations: deps.iterations } : {}) })
    await verify(temp, expected, password)
    await fs.promises.chmod(temp, mode0)

    // Into place.
    if (request.replace) {
      let trashed = false
      try {
        await deps.trash(source)
        trashed = true
      } catch {
        // The old file stays where it is, and the new one beside it.
      }
      if (trashed) {
        try {
          await fs.promises.rename(temp, source)
          kept = true
          return { done: true, path: source, replaced: true }
        } catch {
          const moved = await moveToFreeName(temp, freeName(source, mode === 'remove' ? 'unprotected' : 'protected'))
          kept = true
          return { done: true, path: moved, replaced: false, note: 'rename-failed' }
        }
      }
      const moved = await moveToFreeName(temp, freeName(source, mode === 'remove' ? 'unprotected' : 'protected'))
      kept = true
      return { done: true, path: moved, replaced: false, note: 'trash-failed' }
    }
    const moved = await moveToFreeName(temp, freeName(source, mode === 'remove' ? 'unprotected' : 'protected'))
    kept = true
    return { done: true, path: moved, replaced: false }
  } catch (err) {
    if (err instanceof Failure) return { done: false, reason: err.reason, ...(err.message ? { message: err.message } : {}) }
    if (err instanceof ProtectionError) return { done: false, reason: err.code === 'wrong-password' ? 'wrong-password' : err.code === 'too-large' ? 'too-large' : 'unreadable', message: err.message }
    return { done: false, reason: 'error', message: (err as Error).message }
  } finally {
    // Whatever was being written goes, on any failure: no half-written file, and no unprotected copy of a protected one.
    if (!kept) await fs.promises.rm(temp, { force: true }).catch(() => {})
  }
}
