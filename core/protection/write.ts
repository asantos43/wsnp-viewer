import crypto from 'node:crypto'
import fs from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import yazl from 'yazl'
import { ProtectionError } from './errors.ts'
import {
  additionalDataOf,
  chunkCount,
  CHUNK_SIZE,
  ENCRYPTION_ENTRY,
  ENCRYPTION_VERSION,
  encryptedSize,
  MAX_CHUNK_SIZE,
  MAX_ITERATIONS,
  MAX_PAYLOAD,
  MIN_CHUNK_SIZE,
  nonceOf,
  NONCE_PREFIX_BYTES,
  PAYLOAD_ENTRY,
  SALT_BYTES,
  TAG_BYTES,
  WRITE_ITERATIONS,
} from './format.ts'
import { deriveKey } from './read.ts'

/** The shortest password the viewer accepts for a new protection, counted in characters. */
export const MIN_PASSWORD_LENGTH = 8
/** A longer one is refused (a mistake, or something made to cost time); the reader takes the same limit. */
export const MAX_PASSWORD_LENGTH = 1024

/** Whether a password is acceptable for a new protection: at least 8 characters (of its NFC form), and not absurdly long. */
export const isAcceptablePassword = (password: string): boolean => {
  const length = [...password.normalize('NFC')].length
  return length >= MIN_PASSWORD_LENGTH && password.length <= MAX_PASSWORD_LENGTH
}

/** Where the plain file comes from: a file on disk (read a chunk at a time) or bytes in memory. */
export type Plain = { file: string } | { bytes: Buffer }

export interface ProtectOptions {
  plain: Plain
  /** Where the protected file is written (a name the caller owns: it is created, never overwritten). */
  target: string
  password: string
  /** What `mimetype` says, inside and out: the media type of the plain file (section 9.1). */
  mediaType: string
  /** At least 600 000 (the default) and at most 10 000 000. */
  iterations?: number
  chunkSize?: number
}

/** The ZIP of a protected file has no ZIP64: the three entries and their headers must fit in 4 GB less a few hundred bytes. */
const OVERHEAD = 1024

function encryptChunk(key: Buffer, noncePrefix: Buffer, index: number, last: boolean, plain: Buffer): Buffer {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonceOf(noncePrefix, index), { authTagLength: TAG_BYTES })
  cipher.setAAD(additionalDataOf(index, last))
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([body, cipher.getAuthTag()])
}

/** The plain file in pieces of exactly `chunkSize` bytes (the last one shorter): from memory, or from the disk without holding it all. */
async function* piecesOf(plain: Plain, payloadBytes: number, chunkSize: number): AsyncGenerator<Buffer> {
  const total = chunkCount(payloadBytes, chunkSize)
  if ('bytes' in plain) {
    for (let i = 0; i < total; i++) yield plain.bytes.subarray(i * chunkSize, Math.min((i + 1) * chunkSize, payloadBytes))
    return
  }
  const handle = await fs.promises.open(plain.file, 'r')
  try {
    let position = 0
    for (let i = 0; i < total; i++) {
      const want = Math.min(chunkSize, payloadBytes - position)
      const piece = Buffer.alloc(want)
      let filled = 0
      while (filled < want) {
        const { bytesRead } = await handle.read(piece, filled, want - filled, position + filled)
        if (bytesRead === 0) throw new Error('The file is shorter than it was a moment ago.')
        filled += bytesRead
      }
      position += want
      yield piece
    }
    // Longer than it was a moment ago: what was sealed is not what the file now holds.
    const { bytesRead } = await handle.read(Buffer.alloc(1), 0, 1, position)
    if (bytesRead !== 0) throw new Error('The file is longer than it was a moment ago.')
  } finally {
    await handle.close()
  }
}

/**
 * Writes a protected `.wsnp` (FORMAT.md section 9): `mimetype`, `encryption.json` and `_wsnp/encrypted`, in this order, all stored. The key is
 * PBKDF2-SHA-256 over the NFC password with at least 600 000 rounds and a new random salt, the chunks are AES-256-GCM sealed with a new random
 * nonce prefix, each bound to its place and to the last-chunk flag. A new salt and a new nonce prefix are drawn on every call, never reused.
 * The file on disk is created exclusively and with the owner's rights only; on any failure it is removed and the error thrown.
 */
export async function writeProtected(options: ProtectOptions): Promise<void> {
  const iterations = options.iterations ?? WRITE_ITERATIONS
  const chunkSize = options.chunkSize ?? CHUNK_SIZE
  if (!Number.isInteger(iterations) || iterations < WRITE_ITERATIONS || iterations > MAX_ITERATIONS) throw new RangeError(`A protected file is written with ${WRITE_ITERATIONS} to ${MAX_ITERATIONS} rounds.`)
  if (!Number.isInteger(chunkSize) || chunkSize < MIN_CHUNK_SIZE || chunkSize > MAX_CHUNK_SIZE) throw new RangeError('chunk_size is 1 KiB to 16 MiB.')
  if (!isAcceptablePassword(options.password)) throw new RangeError('The password is too short.')
  const payloadBytes = 'bytes' in options.plain ? options.plain.bytes.length : (await fs.promises.stat(options.plain.file)).size
  if (payloadBytes > MAX_PAYLOAD || encryptedSize(payloadBytes, chunkSize) + OVERHEAD > MAX_PAYLOAD) throw new ProtectionError('too-large', 'The file is too large to hold in a protected .wsnp (there is no ZIP64).')

  const salt = crypto.randomBytes(SALT_BYTES)
  const noncePrefix = crypto.randomBytes(NONCE_PREFIX_BYTES)
  const key = await deriveKey(options.password, { salt, iterations })
  const total = chunkCount(payloadBytes, chunkSize)
  const encryption = {
    encryption_version: ENCRYPTION_VERSION,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: salt.toString('base64') },
    cipher: { name: 'AES-256-GCM', chunk_size: chunkSize, nonce_prefix: noncePrefix.toString('base64') },
    payload: PAYLOAD_ENTRY,
    payload_bytes: payloadBytes,
  }
  async function* sealed(): AsyncGenerator<Buffer> {
    let index = 0
    for await (const piece of piecesOf(options.plain, payloadBytes, chunkSize)) {
      yield encryptChunk(key, noncePrefix, index, index === total - 1, piece)
      index++
    }
  }

  const mtime = new Date(Date.UTC(2026, 8, 29, 12, 0, 0))
  const zip = new yazl.ZipFile()
  zip.addBuffer(Buffer.from(options.mediaType, 'utf8'), 'mimetype', { compress: false, mtime })
  zip.addBuffer(Buffer.from(JSON.stringify(encryption), 'utf8'), ENCRYPTION_ENTRY, { compress: false, mtime })
  const payload = Readable.from(sealed())
  // yazl does not pass on an error of the stream it reads from: without this a failed read would leave the write waiting for ever.
  payload.on('error', (err) => (zip.outputStream as unknown as Readable).destroy(err))
  zip.addReadStream(payload, PAYLOAD_ENTRY, { compress: false, size: encryptedSize(payloadBytes, chunkSize), mtime })
  zip.end()
  // Created exclusively: a file that is there is never overwritten, and never removed by a failure of this write.
  const out = await fs.promises.open(options.target, 'wx', 0o600)
  try {
    await pipeline(zip.outputStream, out.createWriteStream())
  } catch (err) {
    await fs.promises.rm(options.target, { force: true })
    throw err
  } finally {
    key.fill(0)
  }
}
