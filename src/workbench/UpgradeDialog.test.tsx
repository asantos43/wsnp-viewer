// @vitest-environment happy-dom
import type { UpgradeItem, UpgradeListing, UpgradeOutcome } from '@core/upgrade/types.ts'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/i18n/context.tsx'
import { UpgradeDialog } from './UpgradeDialog.tsx'

const ready = (name: string, extra: Record<string, unknown> = {}): UpgradeItem => ({ token: name, name, status: 'ready', title: `Title of ${name}`, outdated: true, reader: null, signer: 'own', ...extra }) as UpgradeItem
const listing = (items: UpgradeItem[], extra: Partial<UpgradeListing> = {}): UpgradeListing => ({ items, keyProtection: 'os', supports: { rtl: true, pictureSides: true }, truncated: false, ...extra })

function show(value: UpgradeListing | null, onRun: (token: string) => Promise<UpgradeOutcome> = async () => ({ state: 'upgraded' })) {
  const run = vi.fn(onRun)
  const onClose = vi.fn()
  render(
    <I18nProvider language="en">
      <UpgradeDialog listing={value} onRun={run} onClose={onClose} />
    </I18nProvider>,
  )
  return { run, onClose }
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const row = (name: string) => within(screen.getByRole('listitem', { name }))
const box = (name: RegExp) => screen.getByRole<HTMLInputElement>('checkbox', { name })
const start = () => act(async () => void fireEvent.click(button('Upgrade')))

afterEach(cleanup)

describe('UpgradeDialog', () => {
  it('waits while the files are looked at, and can be left', () => {
    const { onClose } = show(null)
    expect(screen.getByRole('dialog').textContent).toContain('Checking')
    expect(button('Upgrade').disabled).toBe(true)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('gives a result for each file of a batch: the bad one is said to be so and is not run', async () => {
    const bad: UpgradeItem = { token: 'bad', name: 'bad.wsnp', status: 'refused', reason: 'altered', detail: 'index.html' }
    const { run } = show(listing([ready('a.wsnp'), bad, ready('b.wsnp')]))
    expect(row('bad.wsnp').getByText(/index\.html/)).toBeTruthy()
    await start()
    expect(run.mock.calls.map((c) => c[0])).toEqual(['a.wsnp', 'b.wsnp'])
    expect(row('a.wsnp').getByText(/^Upgraded/)).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('2 of 2')
    expect(button('Close')).toBeTruthy()
  })

  it('offers the reader options only for a file with an image reader, preset from the file', async () => {
    const reader = ready('manga.wsnp', { status: 'current', outdated: false, reader: { rtl: true, pictureSides: false } })
    const { run } = show(listing([reader, ready('page.wsnp', { signer: 'own' })]))
    expect(row('page.wsnp').queryByRole('checkbox')).toBeNull()
    expect(box(/right to left/i).checked).toBe(true)
    expect(box(/right half/i).checked).toBe(false)
    // Right to left, the halves are mirrored: the box says the side that goes back in this file.
    expect(screen.queryByRole('checkbox', { name: /left half/i })).toBeNull()
    fireEvent.click(box(/right half/i))
    await start()
    expect(run.mock.calls[0]).toEqual(['manga.wsnp', { acceptUntrusted: false, options: { rtl: true, pictureSides: true } }])
  })

  it('leaves a current file alone until an option changes', () => {
    show(listing([ready('manga.wsnp', { status: 'current', outdated: false, reader: { rtl: false, pictureSides: false } })]))
    expect(button('Upgrade').disabled).toBe(true)
    fireEvent.click(box(/right to left/i))
    expect(button('Upgrade').disabled).toBe(false)
  })

  it('does not sign what nobody trusted has signed without being told to', async () => {
    const { run } = show(listing([ready('mine.wsnp'), ready('other.wsnp', { signer: 'unsigned' })]))
    await start()
    expect(run.mock.calls.map((c) => c[0])).toEqual(['mine.wsnp'])
    expect(row('other.wsnp').getByText(/not confirmed|Skipped/i)).toBeTruthy()
  })

  it('signs it once the user confirms', async () => {
    const { run } = show(listing([ready('other.wsnp', { signer: 'untrusted', fingerprint: 'ABAB' })]))
    expect(button('Upgrade').disabled).toBe(true)
    fireEvent.click(box(/only/i))
    await start()
    expect(run.mock.calls[0]).toEqual(['other.wsnp', { acceptUntrusted: true }])
  })

  it('cannot start without a way to keep the key, and warns when the protection is weak', () => {
    show(listing([ready('a.wsnp')], { keyProtection: 'none' }))
    expect(button('Upgrade').disabled).toBe(true)
    cleanup()
    show(listing([ready('a.wsnp')], { keyProtection: 'weak' }))
    expect(button('Upgrade').disabled).toBe(false)
    expect(screen.getByRole('dialog').textContent).toMatch(/keyring/i)
  })

  it('stops after the file in hand, and cannot be closed while one is being written', async () => {
    let finish!: (outcome: UpgradeOutcome) => void
    const { run, onClose } = show(listing([ready('a.wsnp'), ready('b.wsnp')]), () => new Promise((resolve) => (finish = resolve)))
    await start()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(button('Stop'))
    await act(async () => finish({ state: 'upgraded' }))
    expect(run).toHaveBeenCalledOnce()
    fireEvent.click(button('Close'))
    expect(onClose).toHaveBeenCalledOnce()
  })
})
