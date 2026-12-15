// Protected .wsnp files for the tests, written from Section 9 of the draft with Node's Web Crypto and nothing from core/protection:
// the reader is tested against a second, independent reading of the spec, not only against itself. All content is synthetic.
import fs from 'node:fs'
import { webcrypto } from 'node:crypto'
import { WSNP_TYPE, writeWsnp, type FixtureFile, type WsnpOptions } from './build.ts'
import { zipSync } from './zip.ts'

const { subtle } = webcrypto

export interface Protection {
  /** The password as typed; it is normalised to NFC as the spec says unless `rawPassword` is given. */
  password: string
  /** Bytes to derive the key from, as they are (to write a file with a key the reader will not guess). */
  rawPassword?: Buffer
  /** Few rounds keep the tests fast; the reader only refuses what is outside 100 000 to 10 000 000. */
  iterations?: number
  chunkSize?: number
  salt?: Buffer
  noncePrefix?: Buffer
  /** Fields of `encryption.json` to replace (`kdf`, `cipher` are merged one level down). */
  encryption?: Record<string, unknown>
  /** What `mimetype` says outside (default: the WSNP type). */
  mediaType?: string
}

export const TEST_ITERATIONS = 100_000

const be32 = (n: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}

export async function keyOf(password: string | Buffer, salt: Buffer, iterations: number): Promise<webcrypto.CryptoKey> {
  const bytes = typeof password === 'string' ? Buffer.from(password.normalize('NFC'), 'utf8') : password
  const base = await subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

/** The sealed chunks of `plain`, each `chunkSize + 16` bytes but the last. An empty file is one empty chunk. */
export async function sealChunks(plain: Buffer, key: webcrypto.CryptoKey, noncePrefix: Buffer, chunkSize: number): Promise<Buffer[]> {
  const count = Math.max(1, Math.ceil(plain.length / chunkSize))
  const out: Buffer[] = []
  for (let i = 0; i < count; i++) {
    const last = i === count - 1
    const iv = Buffer.concat([noncePrefix, be32(i)])
    const additionalData = Buffer.concat([be32(i), Buffer.from([last ? 1 : 0])])
    const sealed = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData, tagLength: 128 }, key, plain.subarray(i * chunkSize, (i + 1) * chunkSize))
    out.push(Buffer.from(sealed))
  }
  return out
}

/** A protected file as bytes, from the open file `plain` (a .wsnp already made). */
export interface Sealed {
  salt: Buffer
  noncePrefix: Buffer
  chunkSize: number
  iterations: number
  chunks: Buffer[]
  encryption: Record<string, unknown>
}

export async function seal(plain: Buffer, protection: Protection): Promise<Sealed> {
  const iterations = protection.iterations ?? TEST_ITERATIONS
  const chunkSize = protection.chunkSize ?? 1024 * 1024
  const salt = protection.salt ?? Buffer.from(webcrypto.getRandomValues(new Uint8Array(16)))
  const noncePrefix = protection.noncePrefix ?? Buffer.from(webcrypto.getRandomValues(new Uint8Array(8)))
  const key = await keyOf(protection.rawPassword ?? protection.password, salt, iterations)
  const chunks = await sealChunks(plain, key, noncePrefix, chunkSize)
  const extra = protection.encryption ?? {}
  const encryption = {
    encryption_version: '1.0',
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: salt.toString('base64'), ...(extra.kdf as object | undefined) },
    cipher: { name: 'AES-256-GCM', chunk_size: chunkSize, nonce_prefix: noncePrefix.toString('base64'), ...(extra.cipher as object | undefined) },
    payload: '_wsnp/encrypted',
    payload_bytes: plain.length,
    ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'kdf' && k !== 'cipher')),
  }
  return { salt, noncePrefix, chunkSize, iterations, chunks, encryption }
}

/** The ZIP of a protected file: `mimetype`, `encryption.json`, `_wsnp/encrypted`, all stored, in that order. */
export function assemble(sealed: Pick<Sealed, 'encryption'>, payload: Buffer, mediaType: string = WSNP_TYPE): Buffer {
  return zipSync([
    { name: 'mimetype', data: mediaType },
    { name: 'encryption.json', data: JSON.stringify(sealed.encryption, null, 2) },
    { name: '_wsnp/encrypted', data: payload },
  ])
}

export async function protectBytes(plain: Buffer, protection: Protection): Promise<Buffer> {
  const sealed = await seal(plain, protection)
  return assemble(sealed, Buffer.concat(sealed.chunks), protection.mediaType)
}

/** Writes `files` as an ordinary .wsnp (to `path`.plain, removed) and then as a protected one at `path`. */
export async function writeProtectedWsnp(path: string, files: FixtureFile[], protection: Protection, options: WsnpOptions = {}): Promise<Buffer> {
  const plainPath = `${path}.plain`
  await writeWsnp(plainPath, files, options)
  const plain = await fs.promises.readFile(plainPath)
  await fs.promises.rm(plainPath)
  await fs.promises.writeFile(path, await protectBytes(plain, protection))
  return plain
}

/** Protects a .wsnp that exists already (a signed one, say), keeping its bytes as they are inside. */
export async function protectFile(from: string, to: string, protection: Protection): Promise<Buffer> {
  const plain = await fs.promises.readFile(from)
  await fs.promises.writeFile(to, await protectBytes(plain, protection))
  return plain
}

/** The parts of a protected file, read back with a few lines of ZIP parsing through the central directory (every entry is stored): for the tests that cut and flip bytes in it. */
export function partsOf(file: Buffer): { encryption: Record<string, unknown>; payload: Buffer; payloadAt: number } {
  let end = file.length - 22
  while (end >= 0 && file.readUInt32LE(end) !== 0x06054b50) end--
  const count = file.readUInt16LE(end + 10)
  const entries = new Map<string, { at: number; size: number }>()
  for (let i = 0, at = file.readUInt32LE(end + 16); i < count; i++) {
    const size = file.readUInt32LE(at + 20)
    const nameLength = file.readUInt16LE(at + 28)
    const name = file.toString('utf8', at + 46, at + 46 + nameLength)
    const local = file.readUInt32LE(at + 42)
    entries.set(name, { at: local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28), size })
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32)
  }
  const enc = entries.get('encryption.json')!
  const payload = entries.get('_wsnp/encrypted')!
  return { encryption: JSON.parse(file.toString('utf8', enc.at, enc.at + enc.size)) as Record<string, unknown>, payload: file.subarray(payload.at, payload.at + payload.size), payloadAt: payload.at }
}

/** Reads a protected file the way the spec says (Web Crypto only), and returns the open file; throws when it does not open. For the writer's tests. */
export async function openProtectedBytes(file: Buffer, password: string): Promise<Buffer> {
  const { encryption, payload } = partsOf(file)
  const kdf = encryption.kdf as { iterations: number; salt: string }
  const cipher = encryption.cipher as { chunk_size: number; nonce_prefix: string }
  const key = await keyOf(password, Buffer.from(kdf.salt, 'base64'), kdf.iterations)
  const prefix = Buffer.from(cipher.nonce_prefix, 'base64')
  const sealedSize = cipher.chunk_size + 16
  const count = Math.max(1, Math.ceil(payload.length / sealedSize))
  const out: Buffer[] = []
  for (let i = 0; i < count; i++) {
    const last = i === count - 1
    const piece = payload.subarray(i * sealedSize, (i + 1) * sealedSize)
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv: Buffer.concat([prefix, be32(i)]), additionalData: Buffer.concat([be32(i), Buffer.from([last ? 1 : 0])]), tagLength: 128 }, key, piece)
    out.push(Buffer.from(plain))
  }
  const whole = Buffer.concat(out)
  if (whole.length !== encryption.payload_bytes) throw new Error('payload_bytes does not match')
  return whole
}
