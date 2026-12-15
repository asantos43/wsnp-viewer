import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { capturedFiles, capturedOptions, OFFLINE_DIR } from '../../fixtures/captured.ts'
import { writeWsnp } from '../../fixtures/build.ts'
import { testVault } from '../../fixtures/vault.ts'
import { loadOfflineLibrary } from './library.ts'
import { FOLDER_LIMIT, UpgradeSession, wsnpFilesIn, type SessionContext } from './session.ts'
import { linuxProtection, SigningKey } from './signing-key.ts'

const library = loadOfflineLibrary(OFFLINE_DIR)
let dir: string
let trash: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsnp-session-'))
  trash = path.join(dir, 'trash')
  fs.mkdirSync(trash)
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function context(): SessionContext {
  const key = new SigningKey(path.join(dir, 'signing-key.json'), testVault())
  return {
    library,
    generator: { name: 'WSNP Viewer', version: '9.9.9' },
    trust: { ownFingerprint: () => key.fingerprint(), isTrusted: () => false },
    signer: () => key.signer(),
    keyProtection: () => key.protection(),
    trash: async (file) => fs.renameSync(file, path.join(trash, path.basename(file))),
  }
}

async function stale(name: string) {
  const file = path.join(dir, name)
  await writeWsnp(file, capturedFiles('linked', { scripts: 'stale' }), capturedOptions('linked'))
  return file
}

describe('the folder of an upgrade', () => {
  it('lists its .wsnp files by name, numbers in order, and not what is in its folders', async () => {
    for (const name of ['b10.wsnp', 'b2.wsnp', 'A.WSNP', 'note.txt', 'old.wsnpx']) fs.writeFileSync(path.join(dir, name), 'x')
    fs.mkdirSync(path.join(dir, 'inner.wsnp'))
    expect(await wsnpFilesIn(dir)).toEqual({ paths: ['A.WSNP', 'b2.wsnp', 'b10.wsnp'].map((n) => path.join(dir, n)), truncated: false })
    expect(await wsnpFilesIn(dir, 2)).toMatchObject({ truncated: true, paths: [path.join(dir, 'A.WSNP'), path.join(dir, 'b2.wsnp')] })
    expect(FOLDER_LIMIT).toBeGreaterThan(100)
  })
})

describe('an upgrade of several files', () => {
  it('says what each file is without naming a path, and a bad one does not stop the others', async () => {
    const good = await stale('good.wsnp')
    const bad = path.join(dir, 'bad.wsnp')
    fs.writeFileSync(bad, 'not a snapshot')
    const other = await stale('other.wsnp')
    const session = new UpgradeSession(context())
    const listing = await session.plan([good, bad, other])
    expect(listing.items.map((i) => [i.name, i.status])).toEqual([['good.wsnp', 'ready'], ['bad.wsnp', 'refused'], ['other.wsnp', 'ready']])
    expect(listing.keyProtection).toBe('os')
    expect(listing.supports).toEqual({ rtl: true, pictureSides: true })
    expect(JSON.stringify(listing)).not.toContain(dir)
    const before = fs.readFileSync(bad)
    const outcomes = []
    for (const item of listing.items) outcomes.push(await session.run(item.token, { acceptUntrusted: true }))
    expect(outcomes.map((o) => o.state)).toEqual(['upgraded', 'failed', 'upgraded'])
    expect(fs.readFileSync(bad)).toEqual(before)
    expect(fs.readdirSync(trash).sort()).toEqual(['good.wsnp', 'other.wsnp'])
  })

  it('keeps a file that asks for consent so that it can be asked again, and forgets one that was upgraded', async () => {
    const file = await stale('one.wsnp')
    const session = new UpgradeSession(context())
    const [item] = (await session.plan([file])).items
    expect(session.pathOf(item.token)).toBe(file)
    expect(await session.run(item.token, { acceptUntrusted: false })).toMatchObject({ state: 'failed', step: 'consent' })
    expect(await session.run(item.token, { acceptUntrusted: true })).toEqual({ state: 'upgraded' })
    expect(session.pathOf(item.token)).toBeUndefined()
    expect(await session.run(item.token, { acceptUntrusted: true })).toMatchObject({ state: 'failed', step: 'changed' })
  })

  it('forgets the files of an earlier look', async () => {
    const session = new UpgradeSession(context())
    const [first] = (await session.plan([await stale('first.wsnp')])).items
    await session.plan([await stale('second.wsnp')])
    expect(session.pathOf(first.token)).toBeUndefined()
    session.clear()
  })
})

describe('how a key is kept on Linux', () => {
  it('is weak without a keyring, whatever the backend says, and protected with one', () => {
    expect(linuxProtection('basic_text', Buffer.from('v10xxxx'))).toBe('weak')
    expect(linuxProtection('unknown', Buffer.from('v11xxxx'))).toBe('weak')
    expect(linuxProtection('gnome_libsecret', Buffer.from('v10xxxx'))).toBe('weak')
    expect(linuxProtection('gnome_libsecret', Buffer.from('v11xxxx'))).toBe('os')
    expect(linuxProtection('kwallet6', Buffer.from('v11xxxx'))).toBe('os')
  })
})
