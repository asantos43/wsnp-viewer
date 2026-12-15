import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { richFiles, sha256, WSNP_TYPE, writeWsnp } from '../../fixtures/build.ts'
import { openProtectedBytes, partsOf, protectBytes } from '../../fixtures/protect.ts'
import { ed25519Signer, writeSignedWsnp } from '../../fixtures/sign.ts'
import { openArchive } from '../archive/reader.ts'
import { openWsnp, verifyContents, verifySignature } from '../validate/index.ts'
import { rewrite, type RewriteRequest, type RewriteResult } from './rewrite.ts'
import { MAX_ITERATIONS, WRITE_ITERATIONS } from './format.ts'
import { isAcceptablePassword, writeProtected } from './write.ts'

// Writing a protected file: the writer is read back by the independent reader of the fixtures (Web Crypto, straight from the spec), and the
// safe-write flow is tried with what can go wrong. The key derivation of a real write is 600 000 rounds, so these tests do a few of them.
const PASSWORD = 'correct horse battery staple'
const OTHER = 'another long password'
let dir: string
beforeAll(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsnp-write-'))))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
afterEach(() => vi.restoreAllMocks())
let counter = 0
const sub = (): string => {
  const d = path.join(dir, `d${counter++}`)
  fs.mkdirSync(d)
  return d
}
const names = (d: string): string[] => fs.readdirSync(d).sort()
const noTrash = async () => {
  throw new Error('nothing is trashed here')
}

async function plainWsnp(d: string, name = 'Page.wsnp'): Promise<string> {
  const file = path.join(d, name)
  await writeWsnp(file, richFiles(), { title: 'Secret harbor page' })
  return file
}
async function signedWsnp(d: string, name = 'Signed.wsnp'): Promise<string> {
  const file = path.join(d, name)
  await writeSignedWsnp(file, richFiles(), ed25519Signer(), { title: 'Signed harbor page' })
  return file
}
const ok = (result: RewriteResult): Extract<RewriteResult, { done: true }> => {
  if (!result.done) throw new Error(`${result.reason}: ${result.message ?? ''}`)
  return result
}
const run = (request: RewriteRequest, trash: (f: string) => Promise<void> = noTrash) => rewrite(request, { trash })

describe('writing a protected file', () => {
  it('writes the three entries, stored, in order, with the media type of the file inside, and the independent reader opens it', async () => {
    const d = sub()
    const plain = fs.readFileSync(await plainWsnp(d))
    const target = path.join(d, 'out.wsnp')
    await writeProtected({ plain: { bytes: plain }, target, password: PASSWORD, mediaType: WSNP_TYPE })
    const bytes = fs.readFileSync(target)
    const archive = await openArchive(target)
    expect(archive.entries.map((e) => [e.name, e.method])).toEqual([['mimetype', 0], ['encryption.json', 0], ['_wsnp/encrypted', 0]])
    expect((await archive.read('mimetype')).toString()).toBe(WSNP_TYPE)
    await archive.close()
    const { encryption } = partsOf(bytes)
    expect(encryption).toMatchObject({ encryption_version: '1.0', payload: '_wsnp/encrypted', payload_bytes: plain.length, kdf: { name: 'PBKDF2', hash: 'SHA-256' }, cipher: { name: 'AES-256-GCM', chunk_size: 2 ** 20 } })
    expect((encryption.kdf as { iterations: number }).iterations).toBeGreaterThanOrEqual(600_000)
    expect(Buffer.from((encryption.kdf as { salt: string }).salt, 'base64')).toHaveLength(16)
    expect(Buffer.from((encryption.cipher as { nonce_prefix: string }).nonce_prefix, 'base64')).toHaveLength(8)
    // Written here, read by a second implementation of the spec.
    expect((await openProtectedBytes(bytes, PASSWORD)).equals(plain)).toBe(true)
    // And by the viewer's own reader.
    const opened = await openWsnp(target, { password: PASSWORD })
    expect(opened.ok && opened.protected).toBe(true)
    if (opened.ok) await opened.archive.close()
  })

  it('draws a new salt and a new nonce prefix on every write, and the same file never encrypts the same way twice', async () => {
    const d = sub()
    const plain = fs.readFileSync(await plainWsnp(d))
    const seen = { salt: new Set<string>(), nonce: new Set<string>(), payload: new Set<string>() }
    for (let i = 0; i < 3; i++) {
      const target = path.join(d, `out${i}.wsnp`)
      await writeProtected({ plain: { bytes: plain }, target, password: PASSWORD, mediaType: WSNP_TYPE })
      const { encryption, payload } = partsOf(fs.readFileSync(target))
      seen.salt.add((encryption.kdf as { salt: string }).salt)
      seen.nonce.add((encryption.cipher as { nonce_prefix: string }).nonce_prefix)
      seen.payload.add(sha256(payload))
    }
    expect([seen.salt.size, seen.nonce.size, seen.payload.size]).toEqual([3, 3, 3])
  })

  it('splits a file into chunks of the size asked, the last one shorter, and an empty file is one empty chunk', async () => {
    const d = sub()
    for (const [size, chunk] of [[5000, 1024], [4096, 1024], [0, 1024], [1, 4096]] as const) {
      const plain = Buffer.alloc(size, 7)
      const target = path.join(d, `c${size}-${chunk}.wsnp`)
      await writeProtected({ plain: { bytes: plain }, target, password: PASSWORD, mediaType: WSNP_TYPE, chunkSize: chunk })
      const { encryption, payload } = partsOf(fs.readFileSync(target))
      expect(payload.length).toBe(size + 16 * Math.max(1, Math.ceil(size / chunk)))
      expect(encryption.payload_bytes).toBe(size)
      expect((await openProtectedBytes(fs.readFileSync(target), PASSWORD)).equals(plain)).toBe(true)
    }
  })

  it('reads a large file from the disk a chunk at a time, and writes what the memory version writes', async () => {
    const d = sub()
    const file = path.join(d, 'big.bin')
    const plain = Buffer.alloc(3 * 2 ** 20 + 123)
    for (let i = 0; i < plain.length; i += 4096) plain.writeUInt32LE(i / 4096, i)
    fs.writeFileSync(file, plain)
    const target = path.join(d, 'big.wsnp')
    await writeProtected({ plain: { file }, target, password: PASSWORD, mediaType: WSNP_TYPE, chunkSize: 2 ** 20 })
    expect((await openProtectedBytes(fs.readFileSync(target), PASSWORD)).equals(plain)).toBe(true)
  })

  it('takes the password as NFC: decomposed accents open with composed ones, as the reader does', async () => {
    const d = sub()
    const plain = Buffer.from('hello')
    const target = path.join(d, 'nfc.wsnp')
    await writeProtected({ plain: { bytes: plain }, target, password: 'café ça va'.normalize('NFD'), mediaType: WSNP_TYPE })
    expect((await openProtectedBytes(fs.readFileSync(target), 'café ça va')).equals(plain)).toBe(true)
  })

  it('refuses what the spec does not allow a writer: fewer than 600 000 rounds, more than 10 000 000, a short password, a chunk outside 1 KiB to 16 MiB', async () => {
    const d = sub()
    const base = { plain: { bytes: Buffer.from('x') }, target: path.join(d, 'x.wsnp'), password: PASSWORD, mediaType: WSNP_TYPE }
    await expect(writeProtected({ ...base, iterations: WRITE_ITERATIONS - 1 })).rejects.toThrow(RangeError)
    await expect(writeProtected({ ...base, iterations: 100_000 })).rejects.toThrow(RangeError)
    await expect(writeProtected({ ...base, iterations: MAX_ITERATIONS + 1 })).rejects.toThrow(RangeError)
    await expect(writeProtected({ ...base, password: 'short' })).rejects.toThrow(RangeError)
    await expect(writeProtected({ ...base, chunkSize: 512 })).rejects.toThrow(RangeError)
    await expect(writeProtected({ ...base, chunkSize: 17 * 2 ** 20 })).rejects.toThrow(RangeError)
    expect(names(d)).toEqual([])
    expect(isAcceptablePassword('1234567')).toBe(false)
    expect(isAcceptablePassword('12345678')).toBe(true)
    // Eight characters, not eight bytes: an accented letter is one, whether composed or not.
    expect(isAcceptablePassword('é'.repeat(7))).toBe(false)
    expect(isAcceptablePassword('é'.repeat(8))).toBe(true)
  })

  it('creates its file exclusively, with the owner only, and removes it when the write fails', async () => {
    const d = sub()
    const target = path.join(d, 'taken.wsnp')
    fs.writeFileSync(target, 'mine')
    await expect(writeProtected({ plain: { bytes: Buffer.from('x') }, target, password: PASSWORD, mediaType: WSNP_TYPE })).rejects.toThrow()
    expect(fs.readFileSync(target, 'utf8')).toBe('mine')
    const gone = path.join(d, 'gone.bin')
    fs.writeFileSync(gone, Buffer.alloc(3000, 1))
    const target2 = path.join(d, 'half.wsnp')
    // The file shrinks while it is being sealed: the write fails and leaves nothing.
    const real = fs.promises.open.bind(fs.promises)
    vi.spyOn(fs.promises, 'open').mockImplementation(async (...args: Parameters<typeof fs.promises.open>) => {
      const handle = await real(...args)
      fs.truncateSync(gone, 1500)
      return handle
    })
    await expect(writeProtected({ plain: { file: gone }, target: target2, password: PASSWORD, mediaType: WSNP_TYPE, chunkSize: 1024 })).rejects.toThrow()
    expect(fs.existsSync(target2)).toBe(false)
  })
})

describe('protecting a file', () => {
  it('writes a protected copy beside the original, which is not touched, and nothing else is left behind', async () => {
    const d = sub()
    const source = await plainWsnp(d)
    const before = fs.readFileSync(source)
    const result = ok(await run({ source, mode: 'protect', newPassword: PASSWORD, replace: false }))
    expect(result).toMatchObject({ path: path.join(d, 'Page (protected).wsnp'), replaced: false })
    expect(fs.readFileSync(source).equals(before)).toBe(true)
    expect(names(d)).toEqual(['Page (protected).wsnp', 'Page.wsnp'])
    expect((await openProtectedBytes(fs.readFileSync(result.path), PASSWORD)).equals(before)).toBe(true)
    // It asks for the password, and the content is not in the file.
    const locked = await openWsnp(result.path)
    expect(!locked.ok && locked.issues[0].code).toBe('protected')
    expect(fs.readFileSync(result.path).includes('Secret harbor page')).toBe(false)
  })

  it('never takes the name of a file that is there: the next one is numbered', async () => {
    const d = sub()
    const source = await plainWsnp(d)
    fs.writeFileSync(path.join(d, 'Page (protected).wsnp'), 'not mine to overwrite')
    const result = ok(await run({ source, mode: 'protect', newPassword: PASSWORD, replace: false }))
    expect(path.basename(result.path)).toBe('Page (protected) (2).wsnp')
    expect(fs.readFileSync(path.join(d, 'Page (protected).wsnp'), 'utf8')).toBe('not mine to overwrite')
  })

  it('moves the original to the trash only after the new file is on disk and reads back, and the new one takes its name', async () => {
    const d = sub()
    const source = await plainWsnp(d)
    const before = fs.readFileSync(source)
    const seen: string[] = []
    const result = ok(
      await run({ source, mode: 'protect', newPassword: PASSWORD, replace: true }, async (file) => {
        // At this moment the new file exists beside the original (under its working name) and reads back with the password.
        const part = names(d).find((n) => n.endsWith('.part'))!
        const verified = await openWsnp(path.join(d, part), { password: PASSWORD })
        seen.push(file, String(verified.ok))
        if (verified.ok) await verified.archive.close()
        fs.rmSync(file)
      }),
    )
    expect(seen).toEqual([source, 'true'])
    expect(result).toMatchObject({ path: source, replaced: true })
    expect(names(d)).toEqual(['Page.wsnp'])
    expect((await openProtectedBytes(fs.readFileSync(source), PASSWORD)).equals(before)).toBe(true)
  })

  it('keeps both files, and says so, when the trash cannot be used', async () => {
    const d = sub()
    const source = await plainWsnp(d)
    const result = ok(await run({ source, mode: 'protect', newPassword: PASSWORD, replace: true }, async () => Promise.reject(new Error('no trash'))))
    expect(result).toMatchObject({ replaced: false, note: 'trash-failed', path: path.join(d, 'Page (protected).wsnp') })
    expect(names(d)).toEqual(['Page (protected).wsnp', 'Page.wsnp'])
  })

  it('refuses a weak password, a file that is protected already, and a file that is not a snapshot, without writing anything', async () => {
    const d = sub()
    const source = await plainWsnp(d)
    expect(await run({ source, mode: 'protect', newPassword: 'short', replace: false })).toMatchObject({ done: false, reason: 'weak-password' })
    expect(await run({ source, mode: 'protect', replace: false })).toMatchObject({ done: false, reason: 'weak-password' })
    const locked = path.join(d, 'Locked.wsnp')
    fs.writeFileSync(locked, await protectBytes(fs.readFileSync(source), { password: PASSWORD }))
    expect(await run({ source: locked, mode: 'protect', newPassword: OTHER, replace: false })).toMatchObject({ done: false, reason: 'already-protected' })
    const junk = path.join(d, 'Junk.wsnp')
    fs.writeFileSync(junk, 'not a zip')
    expect(await run({ source: junk, mode: 'protect', newPassword: OTHER, replace: false })).toMatchObject({ done: false, reason: 'unreadable' })
    expect(names(d)).toEqual(['Junk.wsnp', 'Locked.wsnp', 'Page.wsnp'])
  })

  it('leaves the original untouched and nothing half-written when the write is interrupted', async () => {
    const d = sub()
    const source = await plainWsnp(d)
    const before = fs.readFileSync(source)
    // The move into place fails (the disk is full, the folder went away): the working file is removed.
    vi.spyOn(fs.promises, 'link').mockRejectedValue(Object.assign(new Error('disk'), { code: 'EIO' }))
    const failed = await run({ source, mode: 'protect', newPassword: PASSWORD, replace: false })
    expect(failed).toMatchObject({ done: false, reason: 'error' })
    vi.restoreAllMocks()
    expect(names(d)).toEqual(['Page.wsnp'])
    expect(fs.readFileSync(source).equals(before)).toBe(true)
    // The folder cannot be written to at all.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      fs.chmodSync(d, 0o555)
      try {
        expect(await run({ source, mode: 'protect', newPassword: PASSWORD, replace: false })).toMatchObject({ done: false, reason: 'error' })
      } finally {
        fs.chmodSync(d, 0o755)
      }
      expect(names(d)).toEqual(['Page.wsnp'])
    }
    // The trash worked but the rename into the old name did not: the new file stays where it is, under its own name.
    vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('rename'))
    const half = ok(await run({ source, mode: 'protect', newPassword: PASSWORD, replace: true }, async (file) => fs.rmSync(file)))
    expect(half).toMatchObject({ replaced: false, note: 'rename-failed', path: path.join(d, 'Page (protected).wsnp') })
    expect(names(d)).toEqual(['Page (protected).wsnp'])
  })
})

describe('removing a password', () => {
  async function protectedCopy(_d: string, source: string): Promise<string> {
    return ok(await run({ source, mode: 'protect', newPassword: PASSWORD, replace: false })).path
  }

  it('says the password is wrong and writes nothing', async () => {
    const d = sub()
    const locked = await protectedCopy(d, await plainWsnp(d))
    const listing = names(d)
    for (const password of ['wrong password', '', PASSWORD.toUpperCase()]) {
      expect(await run({ source: locked, mode: 'remove', password, replace: false })).toMatchObject({ done: false, reason: 'wrong-password' })
    }
    expect(await run({ source: locked, mode: 'remove', replace: false })).toMatchObject({ done: false, reason: 'wrong-password' })
    expect(names(d)).toEqual(listing)
  })

  it('writes an unprotected copy that is the very file that was protected, and keeps the protected one', async () => {
    const d = sub()
    const source = await plainWsnp(d)
    const original = fs.readFileSync(source)
    const locked = await protectedCopy(d, source)
    const result = ok(await run({ source: locked, mode: 'remove', password: PASSWORD, replace: false }))
    expect(path.basename(result.path)).toBe('Page (protected) (unprotected).wsnp')
    expect(fs.readFileSync(result.path).equals(original)).toBe(true)
    expect(fs.existsSync(locked)).toBe(true)
    const opened = await openWsnp(result.path)
    expect(opened.ok && !opened.protected).toBe(true)
    if (opened.ok) await opened.archive.close()
  })

  it('moves the protected file to the trash only after the unprotected one was read back, and the new one takes its name', async () => {
    const d = sub()
    const source = await plainWsnp(d)
    const original = fs.readFileSync(source)
    const locked = await protectedCopy(d, source)
    let verifiedBeforeTrash = false
    const result = ok(
      await run({ source: locked, mode: 'remove', password: PASSWORD, replace: true }, async (file) => {
        const part = names(d).find((n) => n.endsWith('.part'))!
        const opened = await openWsnp(path.join(d, part))
        verifiedBeforeTrash = opened.ok && !opened.protected
        if (opened.ok) await opened.archive.close()
        fs.rmSync(file)
      }),
    )
    expect(verifiedBeforeTrash).toBe(true)
    expect(result).toMatchObject({ path: locked, replaced: true })
    expect(fs.readFileSync(locked).equals(original)).toBe(true)
  })

  it('takes the permissions of the file it came from, not the owner-only ones it was written with', async () => {
    if (process.platform === 'win32') return
    const d = sub()
    const locked = await protectedCopy(d, await plainWsnp(d))
    fs.chmodSync(locked, 0o640)
    const result = ok(await run({ source: locked, mode: 'remove', password: PASSWORD, replace: false }))
    expect(fs.statSync(result.path).mode & 0o777).toBe(0o640)
  })

  it('refuses a file that is not protected', async () => {
    const d = sub()
    expect(await run({ source: await plainWsnp(d), mode: 'remove', password: PASSWORD, replace: false })).toMatchObject({ done: false, reason: 'not-protected' })
  })
})

describe('changing a password', () => {
  it('writes a file that opens with the new password and not the old, with a salt and nonce of their own', async () => {
    const d = sub()
    const source = await plainWsnp(d)
    const original = fs.readFileSync(source)
    const locked = ok(await run({ source, mode: 'protect', newPassword: PASSWORD, replace: false })).path
    expect(await run({ source: locked, mode: 'change', password: 'nope nope nope', newPassword: OTHER, replace: false })).toMatchObject({ done: false, reason: 'wrong-password' })
    expect(await run({ source: locked, mode: 'change', password: PASSWORD, newPassword: 'short', replace: false })).toMatchObject({ done: false, reason: 'weak-password' })
    const changed = ok(await run({ source: locked, mode: 'change', password: PASSWORD, newPassword: OTHER, replace: false }))
    const bytes = fs.readFileSync(changed.path)
    expect((await openProtectedBytes(bytes, OTHER)).equals(original)).toBe(true)
    await expect(openProtectedBytes(bytes, PASSWORD)).rejects.toThrow()
    const a = partsOf(fs.readFileSync(locked)).encryption
    const b = partsOf(bytes).encryption
    expect((a.kdf as { salt: string }).salt).not.toBe((b.kdf as { salt: string }).salt)
    expect((a.cipher as { nonce_prefix: string }).nonce_prefix).not.toBe((b.cipher as { nonce_prefix: string }).nonce_prefix)
  })
})

describe('the round trip', () => {
  it('unprotected, protected and unprotected again is the same file: every hash and the signature are unchanged', async () => {
    const d = sub()
    const source = await signedWsnp(d)
    const original = fs.readFileSync(source)
    const sign = async (file: string) => {
      const opened = await openWsnp(file)
      if (!opened.ok) throw new Error('did not open')
      try {
        return { signature: await verifySignature(opened.archive), report: await verifyContents(opened.archive, opened.manifest), manifest: JSON.stringify(opened.manifest) }
      } finally {
        await opened.archive.close()
      }
    }
    const first = await sign(source)
    expect(first.signature.state).toBe('valid')
    expect(first.report.problems).toEqual([])
    const locked = ok(await run({ source, mode: 'protect', newPassword: PASSWORD, replace: false })).path
    const lockedOpen = await openWsnp(locked, { password: PASSWORD })
    if (!lockedOpen.ok) throw new Error('did not open')
    expect((await verifySignature(lockedOpen.archive)).state).toBe('valid')
    await lockedOpen.archive.close()
    const back = ok(await run({ source: locked, mode: 'remove', password: PASSWORD, replace: false })).path
    expect(fs.readFileSync(back).equals(original)).toBe(true)
    const last = await sign(back)
    expect(last).toEqual(first)
  })

  it('keeps a signed manifest that was edited after signing not valid: protecting does not heal it', async () => {
    const d = sub()
    const file = path.join(d, 'Edited.wsnp')
    await writeSignedWsnp(file, richFiles(), ed25519Signer(), { title: 'Edited', editAfterSigning: (m) => void (m.title = 'Changed after signing') })
    const locked = ok(await run({ source: file, mode: 'protect', newPassword: PASSWORD, replace: false })).path
    const opened = await openWsnp(locked, { password: PASSWORD })
    if (!opened.ok) throw new Error('did not open')
    expect((await verifySignature(opened.archive)).state).toBe('invalid')
    await opened.archive.close()
  })
})
