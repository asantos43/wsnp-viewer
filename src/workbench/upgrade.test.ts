import type { UpgradeItem } from '@core/upgrade/types.ts'
import { describe, expect, it } from 'vitest'
import { translator } from '@/i18n/index.ts'
import { choiceFor, hasWork, needsConsent, outcomeText, refusalText } from './upgrade.ts'

const t = translator('en')
const supports = { rtl: true, pictureSides: true }
const item = (extra: Partial<Extract<UpgradeItem, { status: 'ready' | 'current' }>> = {}): UpgradeItem => ({ token: 'k', name: 'a.wsnp', status: 'ready', title: 'A', outdated: true, reader: null, signer: 'own', ...extra })
const refused: UpgradeItem = { token: 'k', name: 'a.wsnp', status: 'refused', reason: 'altered', detail: 'index.html' }

describe('what there is to do for a file', () => {
  it('is something for newer scripts, and for a current file only when an option the modules support changed', () => {
    const was = { rtl: false, pictureSides: false }
    const current = item({ status: 'current', outdated: false, reader: was })
    expect(hasWork(item(), null, supports)).toBe(true)
    expect(hasWork(current, was, supports)).toBe(false)
    expect(hasWork(current, { ...was, rtl: true }, supports)).toBe(true)
    expect(hasWork(current, { ...was, pictureSides: true }, { ...supports, pictureSides: false })).toBe(false)
    expect(hasWork(refused, null, supports)).toBe(false)
  })
  it('asks before signing what nobody the user trusts has signed, and only then sends the consent', () => {
    expect(['own', 'trusted', 'untrusted', 'unsigned'].map((signer) => needsConsent(item({ signer: signer as 'own' })))).toEqual([false, false, true, true])
    expect(needsConsent(refused)).toBe(false)
    expect(choiceFor(item({ signer: 'unsigned' }), null, true)).toEqual({ acceptUntrusted: true })
    expect(choiceFor(item({ signer: 'unsigned' }), null, false)).toEqual({ acceptUntrusted: false })
    expect(choiceFor(item(), { rtl: true, pictureSides: false }, true)).toEqual({ acceptUntrusted: false, options: { rtl: true, pictureSides: false } })
  })
  it('says why in plain words, for a refusal and for each way of failing', () => {
    expect(refusalText(t, { reason: 'altered', detail: 'index.html' })).toContain('index.html')
    expect(outcomeText(t, { state: 'upgraded' })).toContain('signed with this viewer’s key')
    expect(outcomeText(t, { state: 'refused', reason: 'not-pagekeep', detail: 'Other 1.0' })).toContain('Other 1.0')
    expect(outcomeText(t, { state: 'failed', step: 'rename', kept: '/x/a.part' })).toContain('/x/a.part')
    expect(outcomeText(t, { state: 'failed', step: 'trash' })).not.toContain('{')
  })
})
