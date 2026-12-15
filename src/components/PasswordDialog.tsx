import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Icon } from '@/components/Icon.tsx'
import { useI18n } from '@/i18n/context.tsx'

/**
 * Asks for the password of a protected file (FORMAT.md section 9). Until it is given, all the viewer says about the file is that it is protected,
 * and its file name: the page's title, address and preview are not readable. Enter opens, Escape cancels; while the key is being derived (a
 * moment of work in the main process, not here) the dialog says so and cannot be submitted twice. The password lives in this input only: it is
 * handed to the main process once per try and forgotten when the dialog goes.
 */
export function PasswordDialog({ name, busy, error, onSubmit, onCancel }: { name: string; busy: boolean; error: string | null; onSubmit: (password: string) => void; onCancel: () => void }) {
  const { t } = useI18n()
  const [password, setPassword] = useState('')
  const [shown, setShown] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    input.current?.focus()
  }, [])
  // After a wrong password, the field is ready for the next try.
  useEffect(() => {
    if (error) {
      input.current?.focus()
      input.current?.select()
    }
  }, [error])

  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (busy || !password) return
    onSubmit(password)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    } else if (event.key === 'Tab') {
      // The dialog is modal: Tab goes round its own controls.
      const items = [...(box.current?.querySelectorAll<HTMLElement>('input, button:not(:disabled)') ?? [])]
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[14vh]" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="password-title" aria-describedby="password-hint" onKeyDown={onKeyDown} className="flex w-[min(440px,calc(100vw-32px))] flex-col gap-3 rounded-xl border border-widget-border bg-widget p-4 text-[14px] text-fg shadow-[0_8px_32px_var(--vscode-widget-shadow)]">
        <form onSubmit={submit} className="flex flex-col gap-3">
          <h2 id="password-title" className="m-0 flex items-center gap-2 text-[15px] font-bold">
            <Icon name="lock" className="text-fg-muted" />
            {t('password.title')}
          </h2>
          <p className="m-0">
            {t('password.heading', { name: '\u0000' }).split('\u0000').flatMap((part, i) => (i === 0 ? [part] : [<b key="name" className="break-all">{name}</b>, part]))}
          </p>
          <p id="password-hint" className="m-0 text-fg-muted">
            {t('password.hint')}
          </p>
          <div className="flex flex-col gap-1">
            <label htmlFor="password-input">{t('password.label')}</label>
            <span className="flex h-[34px] items-center gap-1 rounded-lg border border-group-border bg-editor px-2 focus-within:border-focus">
              <input
                id="password-input"
                ref={input}
                type={shown ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'password-error' : undefined}
                className="min-w-0 flex-1 bg-transparent text-fg outline-none"
              />
              <button type="button" onClick={() => setShown((v) => !v)} aria-label={shown ? t('password.hide') : t('password.show')} aria-pressed={shown} className="rounded p-1 text-fg-muted hover:bg-toolbar-hover">
                <Icon name={shown ? 'eye-closed' : 'eye'} />
              </button>
            </span>
          </div>
          {error ? (
            <p id="password-error" role="alert" className="m-0 text-error">
              {error}
            </p>
          ) : null}
          {busy ? (
            <p role="status" className="m-0 text-fg-muted">
              {t('password.busy')}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onCancel} className="h-[32px] rounded-lg bg-toolbar-hover px-4 hover:opacity-80">
              {t('password.cancel')}
            </button>
            <button type="submit" disabled={busy || !password} className="h-[32px] rounded-lg bg-button px-4 font-bold text-button-fg hover:bg-button-hover disabled:opacity-50">
              {t('password.open')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
