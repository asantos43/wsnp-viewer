import type { ReaderOptions, UpgradeChoice, UpgradeItem, UpgradeListing, UpgradeOutcome } from '@core/upgrade/types.ts'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Icon } from '@/components/Icon.tsx'
import { useI18n } from '@/i18n/context.tsx'
import { choiceFor, hasWork, needsConsent, outcomeText, presetOptions, refusalText } from './upgrade.ts'

const primary = 'h-[28px] rounded-sm bg-button px-4 text-button-fg hover:bg-button-hover disabled:opacity-50'
const secondary = 'h-[28px] rounded-sm px-4 hover:bg-toolbar-hover'

/**
 * The upgrade of one or several files: what each one is, the image reader's options, the confirmation the specification
 * asks for, and how each one ended. `listing` is null while the files are being looked at.
 */
export function UpgradeDialog({ listing, onRun, onClose }: { listing: UpgradeListing | null; onRun: (token: string, choice: UpgradeChoice) => Promise<UpgradeOutcome>; onClose: () => void }) {
  const { t } = useI18n()
  const [ticked, setTicked] = useState<Record<string, ReaderOptions>>({})
  const [consent, setConsent] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [outcomes, setOutcomes] = useState<Record<string, UpgradeOutcome> | null>(null)
  const stop = useRef(false)
  const dialog = useRef<HTMLDivElement>(null)
  useEffect(() => {
    dialog.current?.focus()
  }, [])

  const items = listing?.items ?? []
  const chosen = (item: UpgradeItem) => ticked[item.token] ?? presetOptions(item)
  const working = listing ? items.filter((item) => hasWork(item, chosen(item), listing.supports)) : []
  const canStart = listing !== null && listing.keyProtection !== 'none' && working.some((item) => consent || !needsConsent(item))
  const running = progress !== null && outcomes !== null && progress.done < progress.total
  const finished = progress !== null && !running

  const start = async () => {
    const queue = working
    const results: Record<string, UpgradeOutcome> = {}
    stop.current = false
    setOutcomes({})
    setProgress({ done: 0, total: queue.length })
    for (const [i, item] of queue.entries()) {
      if (stop.current) break
      results[item.token] =
        needsConsent(item) && !consent
          ? { state: 'failed', step: 'consent' }
          : await onRun(item.token, choiceFor(item, chosen(item), consent)).catch((err: Error): UpgradeOutcome => ({ state: 'failed', step: 'write', detail: err.message }))
      setOutcomes({ ...results })
      setProgress({ done: i + 1, total: queue.length })
    }
    // Stopped: what was left is not waited for.
    setProgress((p) => p && { done: p.total, total: p.total })
  }

  const close = () => {
    if (!running) onClose()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close()
  }

  const line = (icon: string, text: string, tone = 'text-fg-muted') => (
    <div className={`flex items-start gap-1.5 ${tone}`}>
      <Icon name={icon} className="mt-px shrink-0 text-[14px]" />
      <span className="min-w-0 break-words">{text}</span>
    </div>
  )

  const option = (item: UpgradeItem, key: keyof ReaderOptions, label: string) => (
    <label className="flex items-center gap-2">
      <input type="checkbox" disabled={progress !== null} checked={chosen(item)![key]} onChange={(e) => setTicked((all) => ({ ...all, [item.token]: { ...chosen(item)!, [key]: e.target.checked } }))} />
      {label}
    </label>
  )

  const status = (item: UpgradeItem) => {
    const outcome = outcomes?.[item.token]
    if (outcome) {
      const good = outcome.state === 'upgraded' || outcome.state === 'current'
      return line(good ? 'pass' : 'error', outcomeText(t, outcome), good ? 'text-fg' : 'text-error')
    }
    if (item.status === 'refused') return line('circle-slash', refusalText(t, item))
    return (
      <>
        {line(item.status === 'ready' ? 'arrow-circle-up' : 'pass', t(item.status === 'ready' ? 'upgrade.ready' : 'upgrade.upToDate'), 'text-fg')}
        {line(needsConsent(item) ? 'shield' : 'verified', t(`upgrade.signer.${item.signer}`, { fingerprint: item.fingerprint ?? '' }))}
        {item.reader && listing && (listing.supports.rtl || listing.supports.pictureSides) ? (
          <div className="mt-1 flex flex-col gap-1 pl-[20px]">
            {listing.supports.rtl ? option(item, 'rtl', t('upgrade.rtl')) : null}
            {listing.supports.pictureSides ? option(item, 'pictureSides', t(chosen(item)!.rtl ? 'upgrade.sidesRtl' : 'upgrade.sides')) : null}
          </div>
        ) : null}
      </>
    )
  }

  const upgraded = Object.values(outcomes ?? {}).filter((o) => o.state === 'upgraded').length

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[8vh]" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t('upgrade.title')}
        onKeyDown={onKeyDown}
        className="flex max-h-[84vh] w-[min(560px,calc(100vw-32px))] flex-col gap-3 rounded-xl border border-widget-border bg-widget p-4 text-[13px] text-fg shadow-[0_8px_32px_var(--vscode-widget-shadow)] outline-none"
      >
        <h2 className="m-0 text-[14px] font-bold">{t('upgrade.title')}</h2>
        <p className="m-0 text-fg-muted">{t('upgrade.explain')}</p>
        {listing && listing.keyProtection !== 'os' ? line('warning', t(listing.keyProtection === 'weak' ? 'upgrade.keyWeak' : 'upgrade.keyNone'), 'text-fg') : null}
        {listing?.truncated ? line('info', t('upgrade.truncated', { count: items.length })) : null}
        {!listing ? <p className="m-0">{t('upgrade.loading')}</p> : null}
        {listing && !items.length ? <p className="m-0">{t('upgrade.empty')}</p> : null}
        {items.length ? (
          <ul className="m-0 min-h-[80px] flex-1 list-none overflow-auto rounded-lg border border-group-border p-0 select-text">
            {items.map((item) => (
              <li key={item.token} aria-label={item.name} className="border-b border-group-border px-3 py-2 last:border-b-0">
                <div className="font-bold break-all">{item.name}</div>
                {item.status !== 'refused' && item.title ? <div className="mb-1 break-words text-fg-muted">{item.title}</div> : null}
                {status(item)}
              </li>
            ))}
          </ul>
        ) : null}
        {!progress && working.some(needsConsent) ? (
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>{t('upgrade.consent')}</span>
          </label>
        ) : null}
        <div className="flex items-center justify-between gap-3">
          <div role="status" className="min-w-0 text-fg-muted">
            {running ? t('upgrade.progress', { done: progress.done + 1, total: progress.total }) : finished ? t('upgrade.summary', { done: upgraded, total: progress.total }) : null}
          </div>
          <div className="flex gap-2">
            {running ? (
              <button type="button" onClick={() => (stop.current = true)} className={secondary}>
                {t('upgrade.stop')}
              </button>
            ) : finished ? (
              <button type="button" onClick={onClose} className={primary}>
                {t('upgrade.close')}
              </button>
            ) : (
              <>
                <button type="button" onClick={onClose} className={secondary}>
                  {t('upgrade.cancel')}
                </button>
                <button type="button" onClick={() => void start()} disabled={!canStart} className={primary}>
                  {t('upgrade.start')}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
