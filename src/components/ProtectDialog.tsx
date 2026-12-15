import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import type { RewriteMode } from '@core/api.ts'
import { Icon } from '@/components/Icon.tsx'
import { useI18n } from '@/i18n/context.tsx'
import type { MessageKey } from '@/i18n/index.ts'

/** The shortest new password the viewer writes with (the format asks writers for a long one; docs/VIEWER-GUIDELINES.md). */
export const MIN_NEW_PASSWORD = 8

export interface ProtectChoice {
  password: string
  newPassword: string
  replace: boolean
}

/**
 * Adds, removes or changes the password of a file. Adding and changing ask for the new password twice and say, before anything is written, that a
 * forgotten password cannot be recovered and that the viewer keeps none; removing says that the copy will be written without protection, and its
 * button says so. Enter submits, Escape cancels; while the new file is written and checked (work of the main process, not of this window) the
 * dialog says so and cannot be submitted again or cancelled. The passwords live in these inputs only and go to the main process once per try.
 */
export function ProtectDialog({ mode, name, busy, error, onSubmit, onCancel }: { mode: RewriteMode; name: string; busy: boolean; error: string | null; onSubmit: (choice: ProtectChoice) => void; onCancel: () => void }) {
  const { t } = useI18n()
  const needsCurrent = mode !== 'protect'
  const needsNew = mode !== 'remove'
  const [current, setCurrent] = useState('')
  const [fresh, setFresh] = useState('')
  const [again, setAgain] = useState('')
  const [replace, setReplace] = useState(false)
  const [shown, setShown] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const first = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    first.current?.focus()
  }, [])
  // After a wrong password, the field of the current one is ready for the next try.
  useEffect(() => {
    if (error && needsCurrent) {
      first.current?.focus()
      first.current?.select()
    }
  }, [error, needsCurrent])

  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (busy) return
    if (needsCurrent && !current) return
    if (needsNew) {
      if ([...fresh.normalize('NFC')].length < MIN_NEW_PASSWORD) return setProblem(t('protect.tooShort'))
      if (fresh !== again) return setProblem(t('protect.mismatch'))
    }
    setProblem(null)
    onSubmit({ password: current, newPassword: fresh, replace })
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (!busy) onCancel()
    } else if (event.key === 'Tab') {
      const items = [...(box.current?.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? [])]
      if (!items.length) return
      const head = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && document.activeElement === head) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        head.focus()
      }
    }
  }

  const type = shown ? 'text' : 'password'
  const field = (id: string, label: string, value: string, set: (v: string) => void, ref?: React.Ref<HTMLInputElement>) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={id}>{label}</label>
      <input id={id} ref={ref} type={type} value={value} onChange={(e) => set(e.target.value)} disabled={busy} autoComplete="off" autoCapitalize="off" spellCheck={false} className="h-[34px] rounded-lg border border-group-border bg-editor px-2 text-fg outline-none focus:border-focus" />
    </div>
  )
  const shownError = error ?? problem
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[10vh]" onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="protect-title" aria-describedby="protect-intro" onKeyDown={onKeyDown} className="flex w-[min(480px,calc(100vw-32px))] flex-col gap-3 rounded-xl border border-widget-border bg-widget p-4 text-[14px] text-fg shadow-[0_8px_32px_var(--vscode-widget-shadow)]">
        <form onSubmit={submit} className="flex flex-col gap-3">
          <h2 id="protect-title" className="m-0 flex items-center gap-2 text-[15px] font-bold">
            <Icon name="lock" className="text-fg-muted" />
            {t(`protect.title.${mode}` as MessageKey)}
          </h2>
          <p id="protect-intro" className="m-0">
            {t(`protect.intro.${mode}` as MessageKey, { name })}
          </p>
          {needsNew ? (
            <p className="m-0 rounded-lg border border-group-border p-2 text-fg-muted">
              {t('protect.warning')}
            </p>
          ) : null}
          {needsCurrent ? field('protect-current', t('protect.current'), current, setCurrent, first) : null}
          {needsNew ? field('protect-new', t('protect.new'), fresh, setFresh, needsCurrent ? undefined : first) : null}
          {needsNew ? field('protect-again', t('protect.repeat'), again, setAgain) : null}
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} disabled={busy} className="mt-1" />
            <span>{t(`protect.replace.${mode}` as MessageKey)}</span>
          </label>
          <label className="flex items-center gap-2 text-fg-muted">
            <input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} />
            <span>{t('password.show')}</span>
          </label>
          {shownError ? (
            <p role="alert" className="m-0 text-error">
              {shownError}
            </p>
          ) : null}
          {busy ? (
            <p role="status" className="m-0 text-fg-muted">
              {t('protect.busy')}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onCancel} disabled={busy} className="h-[32px] rounded-lg bg-toolbar-hover px-4 hover:opacity-80 disabled:opacity-50">
              {t('protect.cancel')}
            </button>
            <button type="submit" disabled={busy} className="h-[32px] rounded-lg bg-button px-4 font-bold text-button-fg hover:bg-button-hover disabled:opacity-50">
              {t(`protect.submit.${mode}` as MessageKey)}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
