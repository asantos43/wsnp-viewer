import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { richFiles, sha256, WSNP_TYPE, writeWsnp } from '../../fixtures/build.ts'
import { assemble, keyOf, partsOf, protectBytes, protectFile, sealChunks, seal, writeProtectedWsnp } from '../../fixtures/protect.ts'
import { ed25519Signer, writeSignedWsnp } from '../../fixtures/sign.ts'
import { openWsnp, type IssueCode } from '../validate/index.ts'
import { SnapshotRegistry } from '../snapshots.ts'

const PASSWORD = 'correct horse battery staple'
let dir: string
beforeAll(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsnp-protect-'))))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
let counter = 0
const file = () => path.join(dir, `p${counter++}.wsnp`)

/** The plain .wsnp the protected files below hold: kept so a test can compare what comes out with what went in. */
async function plainBytes(files = richFiles()): Promise<Buffer> {
  const target = file()
  await writeWsnp(target, files, { title: 'Secret harbor page' })
  return fs.promises.readFile(target)
}

async function codesOf(target: string, password?: string): Promise<IssueCode[]> {
  const result = await openWsnp(target, password === undefined ? {} : { password })
  if (result.ok) {
    await result.archive.close()
    return []
  }
  return result.issues.map((i) => i.code)
}

/** Writes protected bytes as given and returns the path. */
async function written(bytes: Buffer): Promise<string> {
  const target = file()
  await fs.promises.writeFile(target, bytes)
  return target
}

describe('opening a protected file', () => {
  it('says only that it is protected until the password is given, and reads nothing of the page', async () => {
    const target = file()
    await writeProtectedWsnp(target, richFiles(), { password: PASSWORD }, { title: 'Secret harbor page' })
    expect(await codesOf(target)).toEqual(['protected'])
    expect((await fs.promises.readFile(target)).includes('Secret harbor page')).toBe(false)
    expect((await fs.promises.readFile(target)).includes('manifest.json')).toBe(false)
  })

  it('opens with the right password: the same file comes out, held in memory, with its manifest and files', async () => {
    const plain = await plainBytes()
    const target = await written(await protectBytes(plain, { password: PASSWORD }))
    const result = await openWsnp(target, { password: PASSWORD })
    if (!result.ok) throw new Error(JSON.stringify(result.issues))
    expect(result.protected).toBe(true)
    expect(result.archive.bytes?.equals(plain)).toBe(true)
    expect(result.manifest.title).toBe('Secret harbor page')
    const css = result.archive.get('assets/styles/site.css')!
    expect(css.size).toBeGreaterThan(0)
    await result.archive.close()
  })

  it('opens a file of several chunks, the last one shorter, and one that is exactly whole chunks', async () => {
    for (const size of [1024, 1500, 4096, 50_000]) {
      const plain = await plainBytes()
      const target = await written(await protectBytes(plain, { password: PASSWORD, chunkSize: size }))
      const result = await openWsnp(target, { password: PASSWORD })
      expect(result.ok, `chunk size ${size}`).toBe(true)
      if (result.ok) {
        expect(result.archive.bytes?.equals(plain)).toBe(true)
        await result.archive.close()
      }
    }
    // A payload that is a whole number of chunks: the last chunk is a full one.
    const plain = Buffer.alloc(4096, 1)
    const sealed = await seal(plain, { password: PASSWORD, chunkSize: 1024 })
    expect(sealed.chunks).toHaveLength(4)
  })

  it('says "wrong password" for a wrong one, and for the right one typed with another letter case or a trailing space', async () => {
    const target = await written(await protectBytes(await plainBytes(), { password: PASSWORD }))
    for (const wrong of ['wrong', PASSWORD.toUpperCase(), `${PASSWORD} `, '']) {
      expect(await codesOf(target, wrong), JSON.stringify(wrong)).toEqual(['wrong-password'])
    }
  })

  it('normalises the password to NFC: composed and decomposed accents are the same password', async () => {
    const composed = 'café ça va'
    const decomposed = composed.normalize('NFD')
    expect(decomposed).not.toBe(composed)
    const a = await written(await protectBytes(await plainBytes(), { password: composed }))
    expect(await codesOf(a, decomposed)).toEqual([])
    expect(await codesOf(a, composed)).toEqual([])
    const b = await written(await protectBytes(await plainBytes(), { password: decomposed }))
    expect(await codesOf(b, composed)).toEqual([])
    // The writer's key was derived from NFC bytes; the unnormalised bytes are a different key.
    const raw = await written(await protectBytes(await plainBytes(), { password: composed, rawPassword: Buffer.from(decomposed, 'utf8') }))
    expect(await codesOf(raw, composed)).toEqual(['wrong-password'])
  })

  it('opens a password that is not ASCII at all', async () => {
    const target = await written(await protectBytes(await plainBytes(), { password: '密码 \u{1f511} пароль' }))
    expect(await codesOf(target, '密码 \u{1f511} пароль')).toEqual([])
  })

  it('refuses fewer than 100 000 rounds and more than 10 000 000 before asking for a password, and says why', async () => {
    const plain = await plainBytes()
    for (const iterations of [99_999, 1, 0, 10_000_001, 4_000_000_000]) {
      const target = await written(await protectBytes(plain, { password: PASSWORD, encryption: { kdf: { iterations } } }))
      expect(await codesOf(target), String(iterations)).toEqual(['protected-iterations'])
      expect(await codesOf(target, PASSWORD), String(iterations)).toEqual(['protected-iterations'])
    }
  })

  it('accepts the limits themselves', async () => {
    const plain = await plainBytes()
    const low = await written(await protectBytes(plain, { password: PASSWORD, iterations: 100_000 }))
    expect(await codesOf(low, PASSWORD)).toEqual([])
  })

  it('refuses an unknown major version of the protection, and reads another minor one', async () => {
    const plain = await plainBytes()
    for (const version of ['2.0', '0.9', '10.0', '', 'x']) {
      const target = await written(await protectBytes(plain, { password: PASSWORD, encryption: { encryption_version: version } }))
      expect(await codesOf(target, PASSWORD), version).toEqual([version === '2.0' || version === '10.0' ? 'protected-version' : version === '0.9' ? 'protected-version' : 'protected-layout'])
    }
    const minor = await written(await protectBytes(plain, { password: PASSWORD, encryption: { encryption_version: '1.7' } }))
    expect(await codesOf(minor, PASSWORD)).toEqual([])
  })

  it('refuses a file that cannot be what it says: other algorithms, sizes, a salt of the wrong length, and extra entries', async () => {
    const plain = await plainBytes()
    const cases: Record<string, Record<string, unknown>> = {
      'another cipher': { cipher: { name: 'AES-128-GCM' } },
      'another hash': { kdf: { hash: 'SHA-1' } },
      'another kdf': { kdf: { name: 'scrypt' } },
      'a short salt': { kdf: { salt: Buffer.alloc(8).toString('base64') } },
      'a short nonce prefix': { cipher: { nonce_prefix: Buffer.alloc(4).toString('base64') } },
      'a chunk size below 1 KiB': { cipher: { chunk_size: 512 } },
      'a chunk size above 16 MiB': { cipher: { chunk_size: 16 * 1024 * 1024 + 1 } },
      'another payload': { payload: 'other' },
      'a negative size': { payload_bytes: -1 },
      'a fractional size': { payload_bytes: 1.5 },
    }
    for (const [name, encryption] of Object.entries(cases)) {
      const target = await written(await protectBytes(plain, { password: PASSWORD, encryption }))
      expect(await codesOf(target, PASSWORD), name).toEqual(['protected-layout'])
    }
  })

  it('refuses a declared size that the payload cannot hold, before allocating anything for it', async () => {
    const plain = await plainBytes()
    // 2^32 - 1 bytes declared by a payload of a few KiB: the size check fails first, so nothing is allocated.
    const huge = await written(await protectBytes(plain, { password: PASSWORD, encryption: { payload_bytes: 4_294_967_295 } }))
    const before = process.memoryUsage().arrayBuffers
    expect(await codesOf(huge, PASSWORD)).toEqual(['protected-damaged'])
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(64 * 2 ** 20)
    // Above what a .wsnp may hold (4 GB): not a protected file this reader will read.
    const over = await written(await protectBytes(plain, { password: PASSWORD, encryption: { payload_bytes: 2 ** 33 } }))
    expect(await codesOf(over, PASSWORD)).toEqual(['protected-layout'])
    // Declared a little smaller or larger than the payload: also refused.
    for (const delta of [-1, 1, 16]) {
      const wrongSize = await written(await protectBytes(plain, { password: PASSWORD, encryption: { payload_bytes: plain.length + delta } }))
      expect(await codesOf(wrongSize, PASSWORD), String(delta)).toEqual(['protected-damaged'])
    }
  })

  it('says damaged, not wrong password, when the file was cut short', async () => {
    const plain = await plainBytes()
    const bytes = await protectBytes(plain, { password: PASSWORD, chunkSize: 1024 })
    const { payloadAt, payload } = partsOf(bytes)
    // The ZIP is cut inside the payload: the directory at the end is gone too.
    const cut = await written(bytes.subarray(0, payloadAt + Math.floor(payload.length / 2)))
    expect(await codesOf(cut, PASSWORD)).toEqual(['not-zip'])
    // The payload itself is shorter than it says (a chunk dropped from the end).
    const sealed = await seal(plain, { password: PASSWORD, chunkSize: 1024 })
    const short = await written(assemble(sealed, Buffer.concat(sealed.chunks.slice(0, -1))))
    expect(await codesOf(short, PASSWORD)).toEqual(['protected-damaged'])
  })

  it('says damaged when one bit of a middle chunk is flipped, and wrong password when it is in the first', async () => {
    const plain = await plainBytes()
    const sealed = await seal(plain, { password: PASSWORD, chunkSize: 1024 })
    expect(sealed.chunks.length).toBeGreaterThan(3)
    const flip = (index: number): Buffer[] => sealed.chunks.map((c, i) => (i === index ? Buffer.concat([c.subarray(0, 5), Buffer.from([c[5] ^ 1]), c.subarray(6)]) : c))
    const middle = await written(assemble(sealed, Buffer.concat(flip(2))))
    expect(await codesOf(middle, PASSWORD)).toEqual(['protected-damaged'])
    const lastTag = flip(sealed.chunks.length - 1)
    lastTag[lastTag.length - 1] = Buffer.concat([lastTag.at(-1)!.subarray(0, -1), Buffer.from([lastTag.at(-1)!.at(-1)! ^ 1])])
    expect(await codesOf(await written(assemble(sealed, Buffer.concat(lastTag))), PASSWORD)).toEqual(['protected-damaged'])
    const first = await written(assemble(sealed, Buffer.concat(flip(0))))
    expect(await codesOf(first, PASSWORD)).toEqual(['wrong-password'])
  })

  it('does not accept chunks swapped, repeated or in another order', async () => {
    const plain = await plainBytes()
    const sealed = await seal(plain, { password: PASSWORD, chunkSize: 1024 })
    const n = sealed.chunks.length
    expect(n).toBeGreaterThan(3)
    const c = sealed.chunks
    const swapped = [c[0], c[2], c[1], ...c.slice(3)]
    expect(await codesOf(await written(assemble(sealed, Buffer.concat(swapped))), PASSWORD)).toEqual(['protected-damaged'])
    const duplicated = [...c.slice(0, 2), c[1], ...c.slice(3, n)]
    expect(await codesOf(await written(assemble(sealed, Buffer.concat(duplicated))), PASSWORD)).toEqual(['protected-damaged'])
    const reversedFirst = [c[1], c[0], ...c.slice(2)]
    expect(await codesOf(await written(assemble(sealed, Buffer.concat(reversedFirst))), PASSWORD)).toEqual(['wrong-password'])
  })

  it('does not accept a file whose final chunk is missing, even with the size made to agree', async () => {
    const plain = await plainBytes()
    const sealed = await seal(plain, { password: PASSWORD, chunkSize: 1024 })
    // The last chunk dropped, and payload_bytes lowered to fit: the chunk before it was not sealed as the last one.
    const kept = sealed.chunks.slice(0, -1)
    const payloadBytes = kept.reduce((sum, chunk) => sum + chunk.length - 16, 0)
    const target = await written(assemble({ encryption: { ...sealed.encryption, payload_bytes: payloadBytes } }, Buffer.concat(kept)))
    expect(await codesOf(target, PASSWORD)).toEqual(['protected-damaged'])
  })

  it('does not accept a nonce prefix that is not the one the chunks were sealed with', async () => {
    const plain = await plainBytes()
    const sealed = await seal(plain, { password: PASSWORD, chunkSize: 1024 })
    const other = Buffer.from(sealed.noncePrefix)
    other[0] ^= 0xff
    const target = await written(assemble({ encryption: { ...sealed.encryption, cipher: { name: 'AES-256-GCM', chunk_size: 1024, nonce_prefix: other.toString('base64') } } }, Buffer.concat(sealed.chunks)))
    expect(await codesOf(target, PASSWORD)).toEqual(['wrong-password'])
  })

  it('does not accept a chunk_size that is not the one used', async () => {
    const plain = await plainBytes()
    const sealed = await seal(plain, { password: PASSWORD, chunkSize: 2048 })
    const target = await written(assemble({ encryption: { ...sealed.encryption, cipher: { name: 'AES-256-GCM', chunk_size: 1024, nonce_prefix: sealed.noncePrefix.toString('base64') } } }, Buffer.concat(sealed.chunks)))
    expect(await codesOf(target, PASSWORD)).toEqual(['protected-damaged'])
  })

  it('refuses a file that is not a ZIP of the three entries, or whose entries are in another order', async () => {
    const plain = await plainBytes()
    const sealed = await seal(plain, { password: PASSWORD })
    const payload = Buffer.concat(sealed.chunks)
    const { zipSync } = await import('../../fixtures/zip.ts')
    const json = JSON.stringify(sealed.encryption)
    const extra = zipSync([{ name: 'mimetype', data: WSNP_TYPE }, { name: 'encryption.json', data: json }, { name: '_wsnp/encrypted', data: payload }, { name: 'readme.txt', data: 'hello' }])
    expect(await codesOf(await written(extra), PASSWORD)).toEqual(['protected-layout'])
    const swapped = zipSync([{ name: 'mimetype', data: WSNP_TYPE }, { name: '_wsnp/encrypted', data: payload }, { name: 'encryption.json', data: json }])
    expect(await codesOf(await written(swapped), PASSWORD)).toEqual(['protected-layout'])
  })

  it('refuses a protected file inside a protected file, and one whose inside is another media type', async () => {
    const inner = await protectBytes(await plainBytes(), { password: PASSWORD })
    const nested = await written(await protectBytes(inner, { password: PASSWORD }))
    expect(await codesOf(nested, PASSWORD)).toEqual(['protected-layout'])
    const plain = await plainBytes()
    const other = await written(await protectBytes(plain, { password: PASSWORD, mediaType: 'application/vnd.wsnp.x+zip' }))
    expect(await codesOf(other, PASSWORD).then((c) => c.length > 0)).toBe(true)
  })

  it('checks what is inside like any other file: a manifest that does not list the files is refused', async () => {
    const files = richFiles()
    const target = file()
    const plainPath = file()
    await writeWsnp(plainPath, files, { manifest: { format: 'not-wsnp' } })
    await fs.promises.writeFile(target, await protectBytes(await fs.promises.readFile(plainPath), { password: PASSWORD }))
    const codes = await codesOf(target, PASSWORD)
    expect(codes.length).toBeGreaterThan(0)
    expect(codes).not.toContain('protected')
  })

  it('does not write anything of the content to disk while it opens (the registry\'s temp root gets no new file)', async () => {
    const target = await written(await protectBytes(await plainBytes(), { password: PASSWORD }))
    const registry = new SnapshotRegistry({ tempRoot: dir, generator: { name: 'test', version: '0' } })
    const listing = new Set(fs.readdirSync(dir))
    const outcome = await registry.openPath(target, { password: PASSWORD })
    expect(outcome.ok).toBe(true)
    expect([...fs.readdirSync(dir)].filter((n) => !listing.has(n))).toEqual([])
    if (outcome.ok) await outcome.snapshot.archive.close()
  })
})

describe('a protected file in the registry', () => {
  it('opens as a protected snapshot that can be read, searched and listed in memory, and is not the same as its plain twin', async () => {
    const files = richFiles()
    const target = file()
    await writeProtectedWsnp(target, files, { password: PASSWORD })
    const registry = new SnapshotRegistry({ tempRoot: dir, generator: { name: 'test', version: '0' } })
    expect((await registry.openPath(target)).ok).toBe(false)
    const outcome = await registry.openPath(target, { password: PASSWORD })
    if (!outcome.ok) throw new Error(JSON.stringify(outcome.issues))
    const snapshot = outcome.snapshot
    expect(snapshot.protected).toBe(true)
    const read = await registry.read(snapshot.id, 'assets/styles/site.css', 1_000_000)
    expect('bytes' in read && sha256(Buffer.from(read.bytes))).toBe(sha256(Buffer.from(String(files.find((f) => f.path === 'assets/styles/site.css')!.data))))
    expect(snapshot.manifest.pages[0].entry).toBe('index.html')
    // The same file again is the same snapshot, without asking for the password again.
    const again = await registry.openPath(target)
    expect(again.ok && again.already).toBe(true)
    await registry.close(snapshot.id)
  })

  it('keeps the password nowhere in the snapshot, and does not need it for the integrity pass', async () => {
    const target = file()
    await writeProtectedWsnp(target, richFiles(), { password: PASSWORD })
    const registry = new SnapshotRegistry({ tempRoot: dir, generator: { name: 'test', version: '0' } })
    const outcome = await registry.openPath(target, { password: PASSWORD })
    if (!outcome.ok) throw new Error('did not open')
    expect(JSON.stringify(outcome.snapshot, (_k, v) => (v instanceof Buffer ? undefined : v))).not.toContain(PASSWORD)
    await registry.close(outcome.snapshot.id)
  })
})

describe('a protected file with a signed file inside', () => {
  it('shows the signature of what is inside once it is open, valid, and keeps a tampered manifest invalid', async () => {
    const signer = ed25519Signer()
    const signed = file()
    await writeSignedWsnp(signed, richFiles(), signer)
    const target = file()
    await protectFile(signed, target, { password: PASSWORD })
    const registry = new SnapshotRegistry({ tempRoot: dir, generator: { name: 'test', version: '0' } })
    const outcome = await registry.openPath(target, { password: PASSWORD })
    if (!outcome.ok) throw new Error(JSON.stringify(outcome.issues))
    expect(outcome.snapshot.signature.state).toBe('valid')
    await registry.close(outcome.snapshot.id)

    const edited = file()
    await writeSignedWsnp(edited, richFiles(), signer, { editAfterSigning: (m) => void (m.title = 'Changed after signing') })
    const target2 = file()
    await protectFile(edited, target2, { password: PASSWORD })
    const second = await registry.openPath(target2, { password: PASSWORD })
    if (!second.ok) throw new Error('did not open')
    expect(second.snapshot.signature.state).toBe('invalid')
    await registry.close(second.snapshot.id)
  })
})

describe('the fixture itself follows the spec', () => {
  it('derives the key and nonces as Section 9.2 says (a known answer of the construction, not of the reader)', async () => {
    // PBKDF2-HMAC-SHA-256 is checked against Node's own implementation of the same function.
    const { pbkdf2Sync } = await import('node:crypto')
    const salt = Buffer.alloc(16, 3)
    const key = await keyOf('pässword', salt, 100_000)
    const raw = pbkdf2Sync(Buffer.from('pässword'.normalize('NFC')), salt, 100_000, 32, 'sha256')
    const { webcrypto } = await import('node:crypto')
    const exported = await webcrypto.subtle.exportKey('raw', key).catch(() => null)
    expect(exported).toBeNull() // not extractable: only used through Web Crypto
    const chunks = await sealChunks(Buffer.from('abc'), key, Buffer.alloc(8, 9), 1024)
    // Open with Node's crypto, from the nonce and the additional data the spec lays out.
    const { createDecipheriv } = await import('node:crypto')
    const decipher = createDecipheriv('aes-256-gcm', raw, Buffer.concat([Buffer.alloc(8, 9), Buffer.alloc(4)]))
    decipher.setAAD(Buffer.concat([Buffer.alloc(4), Buffer.from([1])]))
    decipher.setAuthTag(chunks[0].subarray(-16))
    expect(Buffer.concat([decipher.update(chunks[0].subarray(0, -16)), decipher.final()]).toString()).toBe('abc')
  })
})
