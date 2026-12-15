import { useEffect, useRef, type KeyboardEvent } from 'react'
import { useI18n } from '@/i18n/context.tsx'

/** A yes or no the user has to answer: the title, the question, and two buttons. Escape says no; the safe choice (the second, "no") has the focus first. */
export function ConfirmDialog({ title, body, confirm, cancel, onConfirm, onCancel }: { title: string; body: string; confirm: string; cancel: string; onConfirm: () => void; onCancel: () => void }) {
  useI18n()
  const box = useRef<HTMLDivElement>(null)
  const no = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    no.current?.focus()
  }, [])
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    } else if (event.key === 'Tab') {
      const items = [...(box.current?.querySelectorAll<HTMLElement>('button') ?? [])]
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
      <div ref={box} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-body" onKeyDown={onKeyDown} className="flex w-[min(440px,calc(100vw-32px))] flex-col gap-3 rounded-xl border border-widget-border bg-widget p-4 text-[14px] text-fg shadow-[0_8px_32px_var(--vscode-widget-shadow)]">
        <h2 id="confirm-title" className="m-0 text-[15px] font-bold">
          {title}
        </h2>
        <p id="confirm-body" className="m-0">
          {body}
        </p>
        <div className="flex justify-end gap-2">
          <button ref={no} type="button" onClick={onCancel} className="h-[32px] rounded-lg bg-toolbar-hover px-4 hover:opacity-80">
            {cancel}
          </button>
          <button type="button" onClick={onConfirm} className="h-[32px] rounded-lg bg-button px-4 font-bold text-button-fg hover:bg-button-hover">
            {confirm}
          </button>
        </div>
      </div>
    </div>
  )
}
