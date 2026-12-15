import type { OriginInfo } from '@core/upgrade/types.ts'
import type { SignatureInfo } from '@core/validate/signature.ts'
import type { Translate } from '@/i18n/index.ts'

export type Signers = Record<string, { name?: string }>

export interface SignatureView {
  /**
   * `unsigned` is a quiet notice, `new` asks the user to decide, `invalid` holds the snapshot back, `own` is an upgrade
   * this viewer made: it says nothing about where the page came from, so it is never shown as a trusted capture.
   */
  level: 'trusted' | 'new' | 'unsigned' | 'invalid' | 'own'
  icon: string
  /** One or two words, for the status bar. */
  short: string
  /** The sentence for the metadata view. */
  text: string
}

/** Who signed the capture an upgraded file was made from, as far as its record lets a reader say (see core/upgrade/origin.ts). */
export function describeOriginalSigner(t: Translate, origin: OriginInfo, signers: Signers): { short: string; text: string } {
  const { signer } = origin
  if (!signer) {
    const key = !origin.wasSigned && !origin.unreadable ? 'unsigned' : 'none'
    return { short: t(`origin.short.${key}`), text: t(`origin.signer.${key}`) }
  }
  const trusted = signers[signer.fingerprint]
  const params = { fingerprint: signer.fingerprintShort }
  if (trusted?.name) return { short: trusted.name, text: t('origin.signer.named', { ...params, name: trusted.name }) }
  return trusted ? { short: t('origin.short.trusted'), text: t('origin.signer.trusted', params) } : { short: t('origin.short.unknown'), text: t('origin.signer.unknown', params) }
}

/**
 * What a signature means to the user: who signed, whether the viewer has been told to trust them, and whether the manifest
 * is intact. `about` says whether the signature is this viewer's own, and what the file keeps of an earlier capture.
 */
export function describeSignature(t: Translate, info: SignatureInfo, signers: Signers, about: { own?: true; origin?: OriginInfo } = {}): SignatureView {
  if (info.state === 'unsigned') return { level: 'unsigned', icon: 'unverified', short: t('status.unsigned'), text: t('metadata.unsigned') }
  if (info.state === 'invalid') return { level: 'invalid', icon: 'error', short: t('status.invalid'), text: t(`signature.invalid.${info.reason}`) }
  if (about.own) {
    const original = about.origin && describeOriginalSigner(t, about.origin, signers)
    const text = t('signature.signedOwn', { fingerprint: info.fingerprintShort })
    return {
      level: 'own',
      icon: 'key',
      short: original ? t('signature.shortOwnOriginal', { original: original.short }) : t('signature.shortOwn'),
      text: original ? `${text} ${t('signature.originalSigner', { original: original.text })}` : text,
    }
  }
  const trusted = signers[info.fingerprint]
  if (!trusted) return { level: 'new', icon: 'shield', short: t('signature.shortNew'), text: t('signature.signedNew', { fingerprint: info.fingerprintShort }) }
  return {
    level: 'trusted',
    icon: 'verified',
    short: t('signature.shortTrusted'),
    text: trusted.name ? t('signature.signedKnown', { name: trusted.name, fingerprint: info.fingerprintShort }) : t('signature.signedTrusted', { fingerprint: info.fingerprintShort }),
  }
}
