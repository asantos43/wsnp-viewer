import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { writeWsnp, type FixtureFile } from '../../fixtures/build.ts'
import { capturedFiles, capturedOptions, OFFLINE_DIR, staleScript, type CapturedPage, type Kind } from '../../fixtures/captured.ts'
import { protectFile, TEST_ITERATIONS } from '../../fixtures/protect.ts'
import { ed25519Signer, fingerprintHex, writeSignedWsnp } from '../../fixtures/sign.ts'
import { testVault } from '../../fixtures/vault.ts'
import { writeZip } from '../archive/writer.ts'
import { openWsnp, verifyContents, verifySignature } from '../validate/index.ts'
import { checkSignature } from '../validate/signature.ts'
import { loadOfflineLibrary } from './library.ts'
import { ORIGINAL_MANIFEST, ORIGINAL_SIGNATURE, readOrigin } from './origin.ts'
import { SigningKey } from './signing-key.ts'
import { inspectUpgrade, upgradeFile, type UpgradeContext, type UpgradeRequest } from './upgrade.ts'

const library = loadOfflineLibrary(OFFLINE_DIR)
const capture = ed25519Signer(Buffer.alloc(32, 7))

let dir: string
let trashed: string[]
let key: SigningKey
let context: UpgradeContext

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wsnp-upgrade-'))
  await fs.mkdir(path.join(dir, 'trash'))
  trashed = []
  key = new SigningKey(path.join(dir, 'data', 'signing-key.json'), testVault())
  context = {
    library,
    generator: { name: 'WSNP Viewer', version: '9.9.9' },
    trust: { ownFingerprint: () => key.fingerprint(), isTrusted: (f) => f === fingerprintHex(capture) },
    signer: () => key.signer(),
    trash: async (file) => {
      const kept = path.join(dir, 'trash', `${trashed.length}.wsnp`)
      await fs.rename(file, kept)
      trashed.push(kept)
    },
  }
})

afterEach(() => fs.rm(dir, { recursive: true, force: true }))

async function write(name: string, kind: Kind, page: CapturedPage & { signed?: boolean; files?: (files: FixtureFile[]) => FixtureFile[]; manifest?: Record<string, unknown> } = {}): Promise<string> {
  const file = path.join(dir, name)
  const files = (page.files ?? ((f) => f))(capturedFiles(kind, { scripts: 'stale', ...page }))
  const options = capturedOptions(kind, { manifest: page.manifest })
  if (page.signed) await writeSignedWsnp(file, files, capture, options)
  else await writeWsnp(file, files, options)
  return file
}

async function request(file: string, extra: Partial<UpgradeRequest> = {}): Promise<UpgradeRequest> {
  const found = await inspectUpgrade(file, context)
  if (found.status === 'refused') throw new Error(`refused: ${found.reason} ${found.detail ?? ''}`)
  return { manifest: found.manifest, acceptUntrusted: true, ...extra }
}

const manifestHash = async (file: string) => {
  const opened = await openWsnp(file)
  if (!opened.ok) return ''
  const hash = crypto.createHash('sha256').update(await opened.archive.read('manifest.json')).digest('hex')
  await opened.archive.close()
  return hash
}

const upgrade = async (file: string, extra: Partial<UpgradeRequest> = {}) => upgradeFile(file, await request(file, extra), context)

/** Everything in a file, after checking it as a reader would. */
async function read(file: string) {
  const opened = await openWsnp(file)
  if (!opened.ok) throw new Error(JSON.stringify(opened.issues))
  const { archive, manifest } = opened
  try {
    const entries = new Map<string, Buffer>()
    for (const entry of archive.entries) entries.set(entry.name, await archive.read(entry.name))
    const report = await verifyContents(archive, manifest)
    expect(report.problems).toEqual([])
    return { manifest, entries, signature: await verifySignature(archive), origin: await readOrigin(archive, manifest) }
  } finally {
    await archive.close()
  }
}

/** The folder holds the file and nothing half-written. */
const leftovers = async () => (await fs.readdir(dir)).filter((name) => name.endsWith('.part'))
const bytes = (file: string) => fs.readFile(file)

describe('upgrading a file', () => {
  test.each(['linked', 'stepped', 'pager', 'slider', 'lightbox', 'frame'] as const)('%s: the scripts are replaced, the page and its data are not', async (kind) => {
    const file = await write('a.wsnp', kind, { signed: true })
    const before = await read(file)
    const old = await bytes(file)
    expect(await inspectUpgrade(file, context)).toMatchObject({ status: 'ready', outdated: true, signer: 'trusted' })

    expect(await upgrade(file, { acceptUntrusted: false })).toEqual({ state: 'upgraded' })

    const after = await read(file)
    const current = new Map(capturedFiles(kind).map((f) => [f.path, f.data]))
    for (const [name, data] of before.entries) {
      if (name.startsWith('_wsnp/offline')) expect(after.entries.get(name)!.toString(), name).toBe(current.get(name))
      else if (name !== 'manifest.json' && name !== 'signature.json') expect(after.entries.get(name), name).toEqual(data)
    }
    expect(trashed).toHaveLength(1)
    expect(await bytes(trashed[0])).toEqual(old)
    expect(await leftovers()).toEqual([])
    expect(await inspectUpgrade(file, context)).toMatchObject({ status: 'current', outdated: false, signer: 'own' })
    expect(await upgrade(file)).toEqual({ state: 'current' })
    expect(trashed).toHaveLength(1)
  })

  test('keeps the capture byte for byte, and signs with the key of this viewer', async () => {
    const file = await write('a.wsnp', 'linked', { signed: true })
    const before = await read(file)
    await upgrade(file)
    const after = await read(file)

    expect(after.signature).toMatchObject({ state: 'valid', fingerprint: await key.fingerprint() })
    expect(after.entries.get(ORIGINAL_MANIFEST)).toEqual(before.entries.get('manifest.json'))
    expect(after.entries.get(ORIGINAL_SIGNATURE)).toEqual(before.entries.get('signature.json'))
    // The capture's signature still verifies, against the manifest as it was.
    expect(checkSignature(after.entries.get(ORIGINAL_SIGNATURE)!, after.entries.get(ORIGINAL_MANIFEST)!)).toMatchObject({ state: 'valid', fingerprint: fingerprintHex(capture) })
    for (const record of [ORIGINAL_MANIFEST, ORIGINAL_SIGNATURE]) {
      expect(after.manifest.files.find((f) => f.path === record)).toMatchObject({ media_type: 'application/json', source: 'generated' })
    }
    expect(after.manifest).toMatchObject({ format_version: '1.1', generator: { name: 'WSNP Viewer', version: '9.9.9' }, created: before.manifest.created, source: before.manifest.source })
    // Unchanged: everything listed but the script.
    expect(after.origin).toMatchObject({ total: before.manifest.files.length, matching: before.manifest.files.length - 1, signer: { fingerprint: fingerprintHex(capture) } })
  })

  test('an unsigned file needs the consent, and its record has no signature', async () => {
    const file = await write('a.wsnp', 'pager')
    const old = await bytes(file)
    expect(await inspectUpgrade(file, context)).toMatchObject({ status: 'ready', signer: 'unsigned' })
    expect(await upgrade(file, { acceptUntrusted: false })).toEqual({ state: 'failed', step: 'consent' })
    expect(await bytes(file)).toEqual(old)
    expect(trashed).toEqual([])

    expect(await upgrade(file)).toEqual({ state: 'upgraded' })
    const after = await read(file)
    expect(after.entries.has(ORIGINAL_SIGNATURE)).toBe(false)
    expect(after.origin!.signer).toBeUndefined()
  })

  test('a signature put under original/ of a file never upgraded is removed, not believed', async () => {
    const file = await write('a.wsnp', 'pager', { files: (files) => [...files, { path: ORIGINAL_SIGNATURE, type: 'application/json', data: '{"forged":true}', source: 'generated' }] })
    expect(await upgrade(file)).toEqual({ state: 'upgraded' })
    const after = await read(file)
    expect(after.entries.has(ORIGINAL_SIGNATURE)).toBe(false)
    expect(after.manifest.files.some((f) => f.path === ORIGINAL_SIGNATURE)).toBe(false)
  })

  test('an untrusted signer needs the consent', async () => {
    const file = await write('a.wsnp', 'pager', { signed: true })
    context.trust.isTrusted = () => false
    expect(await inspectUpgrade(file, context)).toMatchObject({ signer: 'untrusted' })
    expect(await upgrade(file, { acceptUntrusted: false })).toEqual({ state: 'failed', step: 'consent' })
  })

  test('a second upgrade keeps the first original, and the options go both ways', async () => {
    const file = await write('a.wsnp', 'stepped', { signed: true })
    const before = await read(file)
    await upgrade(file)
    const first = await read(file)

    expect(await upgrade(file, { options: { rtl: true, pictureSides: true }, acceptUntrusted: false })).toEqual({ state: 'upgraded' })
    const second = await read(file)
    expect(second.entries.get('index.html')!.toString()).toContain('"direction":"rtl","pictureSides":true')
    expect(second.entries.get(ORIGINAL_MANIFEST)).toEqual(before.entries.get('manifest.json'))
    expect(second.entries.get(ORIGINAL_SIGNATURE)).toEqual(first.entries.get(ORIGINAL_SIGNATURE))
    expect(second.origin).toMatchObject({ matching: before.manifest.files.length - 2, total: before.manifest.files.length })
    expect(await inspectUpgrade(file, context)).toMatchObject({ status: 'current', reader: { rtl: true, pictureSides: true } })

    expect(await upgrade(file, { options: { rtl: false, pictureSides: false } })).toEqual({ state: 'upgraded' })
    const third = await read(file)
    expect(third.entries.get('index.html')).toEqual(before.entries.get('index.html'))
    expect(third.entries.get(ORIGINAL_MANIFEST)).toEqual(before.entries.get('manifest.json'))
  })

  test('PageKeep and its version are read from the record once the viewer is the generator', async () => {
    const file = await write('a.wsnp', 'linked', { manifest: { generator: { name: 'PageKeep', version: '1.8.0' } } })
    await upgrade(file)
    expect((await read(file)).manifest.generator.name).toBe('WSNP Viewer')
    expect(await inspectUpgrade(file, context)).toMatchObject({ status: 'current' })
    const older = { ...context, library: { ...library, version: '1.7.0' } }
    expect(await inspectUpgrade(file, older)).toEqual({ status: 'refused', reason: 'newer', detail: '1.8.0' })
  })
})

describe('a file that is not upgraded stays as it is', () => {
  async function untouched(file: string, reason: string, extra: Partial<UpgradeRequest> = {}): Promise<void> {
    const old = await bytes(file)
    expect(await inspectUpgrade(file, context)).toMatchObject({ status: 'refused', reason })
    const manifest = await manifestHash(file)
    expect(await upgradeFile(file, { manifest, acceptUntrusted: true, ...extra }, context)).toMatchObject({ state: 'refused', reason })
    expect(await bytes(file)).toEqual(old)
    expect(trashed).toEqual([])
    expect(await leftovers()).toEqual([])
  }

  test('altered: a file does not have its hash', async () => {
    const file = path.join(dir, 'altered.wsnp')
    const files = capturedFiles('linked', { scripts: 'stale' })
    await writeSignedWsnp(file, files, capture, capturedOptions('linked'))
    // One picture is another one: the manifest and its signature are intact.
    const opened = await openWsnp(file)
    if (!opened.ok) throw new Error('fixture')
    const entries = []
    for (const e of opened.archive.entries) entries.push({ name: e.name, data: await opened.archive.read(e.name) })
    await opened.archive.close()
    const picture = entries.find((e) => e.name === 'assets/images/page2.png')!
    picture.data[picture.data.length - 1] ^= 1
    await writeZip(file, entries)

    const old = await bytes(file)
    const found = await request(file)
    expect(await upgradeFile(file, found, context)).toMatchObject({ state: 'refused', reason: 'altered' })
    expect(await bytes(file)).toEqual(old)
    expect(trashed).toEqual([])
    expect(await leftovers()).toEqual([])
  })

  test('the manifest was edited after signing', async () => {
    const file = path.join(dir, 'a.wsnp')
    await writeSignedWsnp(file, capturedFiles('linked', { scripts: 'stale' }), capture, { ...capturedOptions('linked'), editAfterSigning: (m) => (m.title = 'Another') })
    await untouched(file, 'bad-signature')
  })

  test('not from PageKeep, converted, or from a newer PageKeep', async () => {
    await untouched(await write('other.wsnp', 'linked', { manifest: { generator: { name: 'Other tool', version: '1' } } }), 'not-pagekeep')
    await untouched(await write('converted.wsnp', 'linked', { manifest: { converted_from: { format: 'pagekeep-zip' } } }), 'converted')
    await untouched(await write('newer.wsnp', 'linked', { manifest: { generator: { name: 'PageKeep', version: '99.0' } } }), 'newer')
  })

  test('a script whose modules would be lost, or that is not PageKeep\'s', async () => {
    const replace = (data: string) => (files: FixtureFile[]) => files.map((f) => (f.path === '_wsnp/offline.js' ? { ...f, data } : f))
    await untouched(await write('lost.wsnp', 'pager', { files: replace(staleScript(library.offlineScript('<html aria-expanded data-snap-pager>'))) }), 'modules-lost')
    await untouched(await write('unknown.wsnp', 'pager', { files: replace('alert(1)') }), 'unknown-script')
  })

  test('not a valid file, or a PageKeep ZIP', async () => {
    const broken = path.join(dir, 'broken.wsnp')
    await fs.writeFile(broken, 'not a zip')
    await untouched(broken, 'invalid')
    const zip = path.join(dir, 'a.zip')
    await writeZip(zip, [{ name: 'page.html', data: '<!-- Saved by PageKeep from https://reader.example on 2026 --><html></html>' }])
    expect(await inspectUpgrade(zip, context)).toMatchObject({ status: 'refused' })
  })

  test('a password-protected file is refused as that, whatever the password, and left as it is', async () => {
    const plain = await write('plain.wsnp', 'pager')
    const locked = path.join(dir, 'locked.wsnp')
    await protectFile(plain, locked, { password: 'a long enough password', iterations: TEST_ITERATIONS })
    const before = await fs.readFile(locked)
    expect(await inspectUpgrade(locked, context)).toMatchObject({ status: 'refused', reason: 'protected' })
    expect(await upgradeFile(locked, { manifest: 'x', acceptUntrusted: true }, context)).toMatchObject({ state: 'refused', reason: 'protected' })
    expect((await fs.readFile(locked)).equals(before)).toBe(true)
    expect(await fs.readdir(dir)).not.toContainEqual(expect.stringMatching(/\.part$/))
  })

  test('changed since it was looked at', async () => {
    const file = await write('a.wsnp', 'pager')
    const found = await request(file)
    await write('a.wsnp', 'slider')
    expect(await upgradeFile(file, found, context)).toEqual({ state: 'failed', step: 'changed' })
    expect(trashed).toEqual([])
  })

  test.each([
    ['the key cannot be had', 'key-unavailable', (c: UpgradeContext) => { c.signer = () => new SigningKey(path.join(dir, 'other-key.json'), testVault('none')).signer() }],
    ['the trash fails', 'trash', (c: UpgradeContext) => { c.trash = async () => { throw new Error('no trash here') } }],
    ['the trash leaves the file', 'trash', (c: UpgradeContext) => { c.trash = async () => undefined }],
    ['the file cannot be let go of', 'trash', (c: UpgradeContext) => { c.release = async () => { throw new Error('in use') } }],
    ['the signature of the copy does not check', 'check', (c: UpgradeContext) => {
      c.signer = async () => {
        const real = await key.signer()
        return { fingerprint: real.fingerprint, signatureFor: () => real.signatureFor(Buffer.from('something else')) }
      }
    }],
  ] as const)('%s: the old file is where it was', async (_name, step, arrange) => {
    const file = await write('a.wsnp', 'linked', { signed: true })
    const old = await bytes(file)
    const found = await request(file)
    arrange(context)
    expect(await upgradeFile(file, found, context)).toMatchObject({ state: 'failed', step })
    expect(await bytes(file)).toEqual(old)
    expect(await leftovers()).toEqual([])
  })

  test('another file takes the name: it is not written over, and the new one is kept', async () => {
    const file = await write('a.wsnp', 'linked')
    const found = await request(file)
    const trash = context.trash
    context.trash = async (target) => {
      await trash(target)
      await fs.writeFile(target, 'someone else')
    }
    const outcome = await upgradeFile(file, found, context)
    expect(outcome).toMatchObject({ state: 'failed', step: 'rename' })
    expect(await fs.readFile(file, 'utf8')).toBe('someone else')
    expect((await read((outcome as { kept: string }).kept)).manifest.generator.name).toBe('WSNP Viewer')
  })

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('the rename fails: the new file is kept, the old one is in the trash', async () => {
    const folder = path.join(dir, 'sub')
    await fs.mkdir(folder)
    await fs.rename(await write('a.wsnp', 'linked'), path.join(folder, 'a.wsnp'))
    const file = path.join(folder, 'a.wsnp')
    const found = await request(file)
    const trash = context.trash
    context.trash = async (target) => {
      await trash(target)
      await fs.chmod(folder, 0o500)
    }
    try {
      const outcome = await upgradeFile(file, found, context)
      expect(outcome).toMatchObject({ state: 'failed', step: 'rename' })
      expect(await fs.readdir(folder)).toEqual([path.basename((outcome as { kept: string }).kept)])
      expect(trashed).toHaveLength(1)
    } finally {
      await fs.chmod(folder, 0o700)
    }
  })
})

describe("the viewer's signing key", () => {
  test('is made once, kept unreadable to others, and never stored as it is', async () => {
    const file = path.join(dir, 'data', 'signing-key.json')
    expect(await key.fingerprint()).toBeUndefined()
    const made = await key.signer()
    const stored = JSON.parse(await fs.readFile(file, 'utf8')) as { public_key: string; private_key: string }
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    expect(Buffer.from(stored.private_key, 'base64').toString()).not.toContain('MC4CAQAwBQYDK2Vw')
    expect(made.fingerprint).toBe(crypto.createHash('sha256').update(Buffer.from(stored.public_key, 'base64')).digest('hex'))

    const again = new SigningKey(file, testVault())
    expect((await again.signer()).fingerprint).toBe(made.fingerprint)
    expect(await again.fingerprint()).toBe(made.fingerprint)
    const manifest = Buffer.from('{}')
    expect(checkSignature(made.signatureFor(manifest), manifest)).toMatchObject({ state: 'valid', fingerprint: made.fingerprint })
  })

  test('a key that cannot be opened is never replaced', async () => {
    const file = path.join(dir, 'data', 'signing-key.json')
    await key.signer()
    const stored = await fs.readFile(file)
    const other = { ...testVault(), decrypt: async () => { throw new Error('locked keyring') } }
    await expect(new SigningKey(file, other).signer()).rejects.toMatchObject({ code: 'locked' })
    expect(await fs.readFile(file)).toEqual(stored)
    await fs.writeFile(file, 'broken')
    await expect(new SigningKey(file, testVault()).signer()).rejects.toMatchObject({ code: 'locked' })
    expect(await fs.readFile(file, 'utf8')).toBe('broken')
  })

  test('says how it is protected', async () => {
    const weak = new SigningKey(path.join(dir, 'weak.json'), testVault('weak'))
    expect(await weak.protection()).toBe('weak')
    await weak.signer()
    // It stays what it was made as.
    expect(await new SigningKey(path.join(dir, 'weak.json'), testVault('os')).protection()).toBe('weak')
    await expect(new SigningKey(path.join(dir, 'none.json'), testVault('none')).signer()).rejects.toMatchObject({ code: 'unavailable' })
  })
})
