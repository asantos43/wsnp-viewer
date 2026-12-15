// The viewer's own signing key (wsnp-format/MANIFEST-SIGNING.md: each writer has its own key). Ed25519; the private half
// is kept encrypted by the system (the vault: Electron's safeStorage) and never leaves the process that signs.
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fingerprintOf } from '../validate/signature.ts'
import type { KeyProtection } from './types.ts'

/** What keeps a secret on this computer. */
export interface KeyVault {
  protection(): Promise<KeyProtection>
  encrypt(plain: string): Promise<Buffer>
  decrypt(data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}

/**
 * On Linux a system without a keyring still says it can encrypt, with a key built into the program: any program of the user
 * can then read the secret. `sample` is something the system has just encrypted: that key marks what it writes `v10`
 * (a keyring's writes `v11` or later), also when a keyring was chosen but did not answer.
 */
export function linuxProtection(backend: string, sample: Buffer): KeyProtection {
  return backend === 'basic_text' || backend === 'unknown' || sample.subarray(0, 3).toString('latin1') === 'v10' ? 'weak' : 'os'
}

export interface Signer {
  fingerprint: string
  /** `signature.json` for the bytes of a manifest. */
  signatureFor(manifest: Buffer): Buffer
}

export class KeyError extends Error {
  /** `unavailable`: the system offers nothing to keep a key with. `locked`: there is a key and it cannot be read. */
  readonly code: 'unavailable' | 'locked'
  constructor(code: KeyError['code'], message: string) {
    super(message)
    this.name = 'KeyError'
    this.code = code
  }
}

interface KeyFile {
  version: 1
  algorithm: 'Ed25519'
  /** The raw public key in base64: not a secret, so it can be recognised without opening the private half. */
  public_key: string
  /** How the private half was protected when it was made. */
  protection: 'os' | 'weak'
  private_key: string
}

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

export class SigningKey {
  private readonly file: string
  private readonly vault: KeyVault
  private loading?: Promise<Signer>

  constructor(file: string, vault: KeyVault) {
    this.file = file
    this.vault = vault
  }

  private async stored(): Promise<KeyFile | undefined> {
    let text: string
    try {
      text = await fs.readFile(this.file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw new KeyError('locked', (err as Error).message)
    }
    try {
      const raw = JSON.parse(text) as KeyFile
      if (raw.version === 1 && raw.algorithm === 'Ed25519' && Buffer.from(raw.public_key, 'base64').length === 32 && typeof raw.private_key === 'string' && (raw.protection === 'os' || raw.protection === 'weak')) return raw
    } catch {
      // below
    }
    // A key that cannot be read is never replaced: files signed with it would no longer be recognised.
    throw new KeyError('locked', `${this.file} is not a signing key this viewer can read.`)
  }

  /** The fingerprint of this viewer's key, when it has one. */
  async fingerprint(): Promise<string | undefined> {
    const key = await this.stored().catch(() => undefined)
    return key ? fingerprintOf(Buffer.from(key.public_key, 'base64')) : undefined
  }

  /** How the key is protected, or how a new one would be. */
  async protection(): Promise<KeyProtection> {
    return (await this.stored().catch(() => undefined))?.protection ?? this.vault.protection()
  }

  /** The key, made the first time it is needed. */
  signer(): Promise<Signer> {
    this.loading ??= this.load().catch((err: unknown) => {
      this.loading = undefined
      throw err
    })
    return this.loading
  }

  private async load(): Promise<Signer> {
    const protection = await this.vault.protection()
    const key = (await this.stored()) ?? (await this.create(protection))
    let privateKey: crypto.KeyObject
    try {
      const opened = await this.vault.decrypt(Buffer.from(key.private_key, 'base64'))
      privateKey = crypto.createPrivateKey({ key: Buffer.from(opened.result, 'base64'), format: 'der', type: 'pkcs8' })
      if (opened.shouldReEncrypt) await this.write({ ...key, private_key: (await this.vault.encrypt(opened.result)).toString('base64') }, 'w')
    } catch (err) {
      throw new KeyError('locked', `The signing key cannot be opened: ${(err as Error).message}`)
    }
    const publicKey = Buffer.from(key.public_key, 'base64')
    const derived = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
    if (!derived.equals(Buffer.concat([SPKI_PREFIX, publicKey]))) throw new KeyError('locked', 'The signing key does not match its public key.')
    return {
      fingerprint: fingerprintOf(publicKey),
      signatureFor: (manifest) =>
        Buffer.from(
          JSON.stringify({
            signature_version: '1.0',
            algorithm: 'Ed25519',
            public_key: key.public_key,
            signed: 'manifest.json',
            manifest_sha256: crypto.createHash('sha256').update(manifest).digest('hex'),
            signature: crypto.sign(null, manifest, privateKey).toString('base64'),
          }),
        ),
    }
  }

  private async create(protection: KeyProtection): Promise<KeyFile> {
    if (protection === 'none') throw new KeyError('unavailable', 'The system offers no way to keep a signing key.')
    const pair = crypto.generateKeyPairSync('ed25519')
    const secret = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
    let encrypted: Buffer
    try {
      encrypted = await this.vault.encrypt(secret)
    } catch (err) {
      throw new KeyError('unavailable', (err as Error).message)
    }
    const key: KeyFile = {
      version: 1,
      algorithm: 'Ed25519',
      public_key: pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'),
      protection,
      private_key: encrypted.toString('base64'),
    }
    await this.write(key, 'wx')
    return key
  }

  private async write(key: KeyFile, flag: 'w' | 'wx'): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true })
    await fs.writeFile(this.file, JSON.stringify(key), { mode: 0o600, flag })
  }
}
