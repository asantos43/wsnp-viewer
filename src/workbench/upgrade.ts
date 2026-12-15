import type { ReaderOptions, Refusal, UpgradeChoice, UpgradeItem, UpgradeOutcome } from '@core/upgrade/types.ts'
import type { Translate } from '@/i18n/index.ts'

// What the upgrade dialog decides and says, apart from how it is drawn.

/** The options of an image reader as they are ticked for a file: preset from the file. */
export const presetOptions = (item: UpgradeItem): ReaderOptions | null => (item.status === 'refused' ? null : item.reader)

export function optionsChanged(item: UpgradeItem, chosen: ReaderOptions | null, supports: ReaderOptions): boolean {
  const was = presetOptions(item)
  if (!was || !chosen) return false
  return (supports.rtl && chosen.rtl !== was.rtl) || (supports.pictureSides && chosen.pictureSides !== was.pictureSides)
}

/** There is something to do for this file: newer scripts, or an option the user changed. */
export const hasWork = (item: UpgradeItem, chosen: ReaderOptions | null, supports: ReaderOptions): boolean =>
  item.status === 'ready' || (item.status === 'current' && optionsChanged(item, chosen, supports))

/** The new signature would attest a file nobody the user trusts has signed: the user is asked first. */
export const needsConsent = (item: UpgradeItem): boolean => item.status !== 'refused' && (item.signer === 'unsigned' || item.signer === 'untrusted')

export function choiceFor(item: UpgradeItem, chosen: ReaderOptions | null, consent: boolean): UpgradeChoice {
  return { acceptUntrusted: needsConsent(item) && consent, ...(chosen ? { options: chosen } : {}) }
}

export const refusalText = (t: Translate, refusal: Refusal): string => t(`upgrade.refused.${refusal.reason}`, { detail: refusal.detail ?? '?' })

export function outcomeText(t: Translate, outcome: UpgradeOutcome): string {
  if (outcome.state === 'upgraded') return t('upgrade.done')
  if (outcome.state === 'current') return t('upgrade.upToDate')
  if (outcome.state === 'refused') return refusalText(t, outcome)
  return t(`upgrade.failed.${outcome.step}`, { detail: outcome.detail ?? '?', kept: outcome.kept ?? '?' })
}
