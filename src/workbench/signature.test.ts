import { describe, expect, it } from 'vitest'
import { translator } from '@/i18n/index.ts'
import { describeSignature } from './signature.ts'

const t = translator('en')
const FP = 'cd'.repeat(32)
const valid = { state: 'valid', algorithm: 'Ed25519', publicKey: 'AAAA', fingerprint: FP, fingerprintShort: 'CDCD-CDCD-CDCD-CDCD-CDCD-CDCD-CDCD-CDCD' } as const

describe('describeSignature', () => {
  it('says unsigned quietly: a notice, not an error', () => {
    expect(describeSignature(t, { state: 'unsigned' }, {})).toMatchObject({ level: 'unsigned', short: 'Not signed' })
  })
  it('says a key it does not know is new, and one the user trusts is trusted, by name when it has one', () => {
    expect(describeSignature(t, valid, {})).toMatchObject({ level: 'new', short: 'Signed (new key)' })
    expect(describeSignature(t, valid, { [FP]: {} })).toMatchObject({ level: 'trusted', short: 'Signed' })
    expect(describeSignature(t, valid, { [FP]: { name: 'Mine' } }).text).toContain('Signed by Mine (CDCD-')
    expect(describeSignature(t, valid, { [FP]: {} }).text).toContain('Signed by a key you trust')
  })
  it('does not trust a key because another is trusted', () => {
    expect(describeSignature(t, valid, { ['ef'.repeat(32)]: { name: 'Someone else' } }).level).toBe('new')
  })
  it('says why a signature does not check, in words for each reason', () => {
    for (const reason of ['manifest-mismatch', 'bad-signature', 'unreadable', 'unsupported'] as const) {
      const view = describeSignature(t, { state: 'invalid', reason }, {})
      expect(view.level).toBe('invalid')
      expect(view.text.length).toBeGreaterThan(20)
    }
    expect(describeSignature(t, { state: 'invalid', reason: 'manifest-mismatch' }, {}).text).toContain('edited after it was signed')
  })
  it('speaks Portuguese too', () => {
    expect(describeSignature(translator('pt-BR'), valid, {}).short).toBe('Assinado (chave nova)')
    expect(describeSignature(translator('pt-BR'), { state: 'unsigned' }, {}).short).toBe('Sem assinatura')
  })
})

describe('the signature of an upgrade made by this viewer', () => {
  const signer = { fingerprint: 'ef'.repeat(32), fingerprintShort: 'EFEF-EFEF' }
  const origin = { matching: 3, total: 4, wasSigned: true, signer }

  it('is never shown as a trusted capture, even when the user trusts the key', () => {
    const view = describeSignature(t, valid, { [FP]: { name: 'Mine' } }, { own: true })
    expect(view).toMatchObject({ level: 'own', short: 'Upgraded here' })
    expect(view.text).toContain('not where the page came from')
  })
  it('says beside it who signed the capture, as far as the record shows', () => {
    const about = { own: true as const, origin }
    expect(describeSignature(t, valid, {}, about).short).toContain('original: unknown key')
    expect(describeSignature(t, valid, { [signer.fingerprint]: { name: 'Ana' } }, about).short).toContain('original: Ana')
    expect(describeSignature(t, valid, { [signer.fingerprint]: {} }, about).short).toContain('original: trusted key')
    const none = { matching: 0, total: 0, wasSigned: false }
    expect(describeSignature(t, valid, {}, { own: true, origin: none }).short).toContain('original: not signed')
    expect(describeSignature(t, valid, {}, { own: true, origin: { ...none, wasSigned: true } }).short).toContain('original: no signer')
  })
  it('does not make a signature that fails look like its own', () => {
    expect(describeSignature(t, { state: 'invalid', reason: 'bad-signature' }, {}, { own: true }).level).toBe('invalid')
  })
})
