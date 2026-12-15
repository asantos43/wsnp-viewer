import crypto from 'node:crypto'
import { promisify } from 'node:util'
import type { Archive } from '../archive/reader.ts'
import { ProtectionError } from './errors.ts'
import { additionalDataOf, chunkCount, encryptedSize, ENCRYPTION_ENTRY, nonceOf, parseEncryption, passwordBytes, PAYLOAD_ENTRY, TAG_BYTES, type EncryptionParameters } from './format.ts'

export { ProtectionError } from './errors.ts'

const pbkdf2 = promisify(crypto.pbkdf2)
/** `encryption.json` holds parameters only: a few hundred bytes. */
const MAX_PARAMETERS = 64 * 2 ** 10

/** Whether an archive is a protected file (FORMAT.md section 10.1, step 3). */
export const isProtected = (archive: Archive): boolean => archive.get(ENCRYPTION_ENTRY) !== undefined

/**
 * The parameters of a protected file, after the checks that need no password: the layout of section 9.1 (exactly `mimetype`,
 * `encryption.json` and `_wsnp/encrypted`, in this order, all stored), the version and the number of rounds, and the size of the payload against
 * `payload_bytes` plus 16 bytes for each chunk (which a reader checks before it allocates anything for the decrypted file).
 * Throws a `ProtectionError` (`layout`, `version` or `iterations`).
 */
export async function protectedParameters(archive: Archive): Promise<EncryptionParameters> {
  const names = archive.entries.map((e) => e.name)
  if (names.length !== 3 || names[0] !== 'mimetype' || names[1] !== ENCRYPTION_ENTRY || names[2] !== PAYLOAD_ENTRY || archive.entries.some((e) => e.method !== 0)) {
    throw new ProtectionError('layout', 'A protected file holds exactly mimetype, encryption.json and _wsnp/encrypted, in this order, stored.')
  }
  if (archive.get(ENCRYPTION_ENTRY)!.size > MAX_PARAMETERS) throw new ProtectionError('layout', 'encryption.json is too large.')
  const parsed = parseEncryption((await archive.read(ENCRYPTION_ENTRY)).toString('utf8'))
  if (!parsed.ok) throw new ProtectionError(parsed.problem, `encryption.json cannot be used (${parsed.problem}).`)
  const { parameters } = parsed
  if (archive.get(PAYLOAD_ENTRY)!.size !== encryptedSize(parameters.payloadBytes, parameters.chunkSize)) {
    throw new ProtectionError('damaged', 'The size of _wsnp/encrypted is not payload_bytes plus 16 bytes for each chunk.')
  }
  return parameters
}

/** The key of a password: PBKDF2-SHA-256 over its NFC form in UTF-8. Runs on the thread pool, so the caller's thread is free meanwhile. */
export const deriveKey = (password: string, parameters: Pick<EncryptionParameters, 'salt' | 'iterations'>): Promise<Buffer> =>
  pbkdf2(passwordBytes(password), parameters.salt, parameters.iterations, 32, 'sha256')

/** Decrypts one chunk; throws when it does not authenticate. */
function decryptChunk(key: Buffer, parameters: EncryptionParameters, index: number, last: boolean, sealed: Buffer): Buffer {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonceOf(parameters.noncePrefix, index), { authTagLength: TAG_BYTES })
  decipher.setAAD(additionalDataOf(index, last))
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES))
  const body = sealed.subarray(0, sealed.length - TAG_BYTES)
  return Buffer.concat([decipher.update(body), decipher.final()])
}

/**
 * The open file inside a protected one, in memory (section 9.2): the encrypted entry is read as a stream, a chunk at a time, and each
 * chunk is authenticated with its place (the index and whether it is the last) before its bytes are kept, so chunks cannot be reordered,
 * dropped, repeated or the file cut short unnoticed. The result is never larger than `payload_bytes`, which the size of the entry was checked against.
 * A first chunk that does not authenticate is a wrong password; a later one is a damaged file.
 */
export async function decryptProtected(archive: Archive, password: string, signal?: AbortSignal): Promise<Buffer> {
  const parameters = await protectedParameters(archive)
  const { chunkSize, payloadBytes } = parameters
  const total = chunkCount(payloadBytes, chunkSize)
  const key = await deriveKey(password, parameters)
  try {
    const out = Buffer.allocUnsafe(payloadBytes)
    const stream = await archive.stream(PAYLOAD_ENTRY)
    let index = 0
    let pieces: Buffer[] = []
    let held = 0
    const sealedLength = (i: number) => (i < total - 1 ? chunkSize : payloadBytes - chunkSize * (total - 1)) + TAG_BYTES
    const take = (sealed: Buffer) => {
      const last = index === total - 1
      let plain: Buffer
      try {
        plain = decryptChunk(key, parameters, index, last, sealed)
      } catch {
        throw index === 0 ? new ProtectionError('wrong-password', 'The first chunk did not authenticate.') : new ProtectionError('damaged', `Chunk ${index} did not authenticate.`)
      }
      plain.copy(out, index * chunkSize)
      index++
    }
    try {
      for await (const piece of stream) {
        if (signal?.aborted) throw new ProtectionError('damaged', 'Cancelled.')
        pieces.push(piece as Buffer)
        held += (piece as Buffer).length
        // Whole chunks as soon as they are there; what is over stays for the next.
        while (index < total && held >= sealedLength(index)) {
          const want = sealedLength(index)
          const all = pieces.length === 1 ? pieces[0] : Buffer.concat(pieces)
          take(all.subarray(0, want))
          const rest = all.subarray(want)
          pieces = rest.length ? [rest] : []
          held = rest.length
        }
      }
    } catch (err) {
      if (err instanceof ProtectionError) throw err
      throw new ProtectionError('damaged', `The encrypted entry cannot be read (${(err as Error).message}).`)
    }
    if (index !== total || held !== 0) throw new ProtectionError('damaged', 'The encrypted entry is shorter or longer than its chunks.')
    return out
  } finally {
    key.fill(0)
  }
}
