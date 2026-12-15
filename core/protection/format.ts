// Password protection, FORMAT.md section 9: the parameters of `encryption.json`, what a reader accepts of them, and the arithmetic of the chunks.
// Pure: no crypto and no files here, so the interface can share the types and the reader and the writer share the rules.

/** The three entries of a protected file, in this order, all stored (section 9.1). */
export const ENCRYPTION_ENTRY = 'encryption.json'
export const PAYLOAD_ENTRY = '_wsnp/encrypted'
export const ENCRYPTION_VERSION = '1.0'

export const SALT_BYTES = 16
export const NONCE_PREFIX_BYTES = 8
export const TAG_BYTES = 16
/** The default chunk of a writer: 1 MiB. A reader accepts 1 KiB to 16 MiB. */
export const CHUNK_SIZE = 2 ** 20
export const MIN_CHUNK_SIZE = 2 ** 10
export const MAX_CHUNK_SIZE = 16 * 2 ** 20
/** A reader refuses fewer rounds than this, or more than the maximum; a writer uses at least `WRITE_ITERATIONS`. */
export const MIN_ITERATIONS = 100_000
export const MAX_ITERATIONS = 10_000_000
export const WRITE_ITERATIONS = 600_000
/** The open file is a ZIP without ZIP64 (section 2): it cannot be larger than this, so neither can what is decrypted. */
export const MAX_PAYLOAD = 2 ** 32 - 1

export interface EncryptionParameters {
  iterations: number
  salt: Buffer
  chunkSize: number
  noncePrefix: Buffer
  payloadBytes: number
}

/** Why `encryption.json` cannot be used: the version, the number of rounds, or something else about its layout. */
export type ParametersProblem = 'version' | 'iterations' | 'layout'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function fixedBytes(v: unknown, length: number): Buffer | undefined {
  if (typeof v !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) return undefined
  const bytes = Buffer.from(v, 'base64')
  return bytes.length === length && bytes.toString('base64') === v ? bytes : undefined
}

/** The number of chunks of a payload of `payloadBytes` bytes: an empty file is one empty chunk (section 9.2). */
export const chunkCount = (payloadBytes: number, chunkSize: number): number => Math.max(1, Math.ceil(payloadBytes / chunkSize))

/** The size `_wsnp/encrypted` must have: the payload plus 16 bytes of tag for each chunk. */
export const encryptedSize = (payloadBytes: number, chunkSize: number): number => payloadBytes + TAG_BYTES * chunkCount(payloadBytes, chunkSize)

/**
 * The parameters of an `encryption.json`, or the reason a reader must refuse them. A major version other than 1 is refused (section 11);
 * so are fewer than 100 000 rounds and more than 10 000 000 (section 9.2).
 */
export function parseEncryption(text: string): { ok: true; parameters: EncryptionParameters } | { ok: false; problem: ParametersProblem } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, problem: 'layout' }
  }
  if (!isObject(raw)) return { ok: false, problem: 'layout' }
  if (typeof raw.encryption_version !== 'string' || !/^\d+\.\d+$/.test(raw.encryption_version)) return { ok: false, problem: 'layout' }
  if (raw.encryption_version.split('.')[0] !== '1') return { ok: false, problem: 'version' }
  const { kdf, cipher } = raw
  if (!isObject(kdf) || !isObject(cipher)) return { ok: false, problem: 'layout' }
  if (!isCount(kdf.iterations)) return { ok: false, problem: 'layout' }
  if (kdf.iterations < MIN_ITERATIONS || kdf.iterations > MAX_ITERATIONS) return { ok: false, problem: 'iterations' }
  const salt = fixedBytes(kdf.salt, SALT_BYTES)
  const noncePrefix = fixedBytes(cipher.nonce_prefix, NONCE_PREFIX_BYTES)
  const sizes = isCount(cipher.chunk_size) && cipher.chunk_size >= MIN_CHUNK_SIZE && cipher.chunk_size <= MAX_CHUNK_SIZE
  if (kdf.name !== 'PBKDF2' || kdf.hash !== 'SHA-256' || cipher.name !== 'AES-256-GCM' || !salt || !noncePrefix || !sizes) return { ok: false, problem: 'layout' }
  if (raw.payload !== PAYLOAD_ENTRY || !isCount(raw.payload_bytes) || raw.payload_bytes > MAX_PAYLOAD) return { ok: false, problem: 'layout' }
  return { ok: true, parameters: { iterations: kdf.iterations, salt, chunkSize: cipher.chunk_size as number, noncePrefix, payloadBytes: raw.payload_bytes } }
}

/** The nonce of chunk `index`: the prefix and the index as 4 bytes, big-endian. */
export function nonceOf(prefix: Buffer, index: number): Buffer {
  const nonce = Buffer.alloc(NONCE_PREFIX_BYTES + 4)
  prefix.copy(nonce)
  nonce.writeUInt32BE(index, NONCE_PREFIX_BYTES)
  return nonce
}

/** The additional data of chunk `index`: the index as 4 bytes, big-endian, then 1 for the last chunk and 0 for the others. */
export function additionalDataOf(index: number, last: boolean): Buffer {
  const data = Buffer.alloc(5)
  data.writeUInt32BE(index, 0)
  data[4] = last ? 1 : 0
  return data
}

/** The password as the key derivation takes it: Unicode Normalization Form C, then UTF-8 (section 9.2). */
export const passwordBytes = (password: string): Buffer => Buffer.from(password.normalize('NFC'), 'utf8')
