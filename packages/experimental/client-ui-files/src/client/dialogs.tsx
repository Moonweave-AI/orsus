/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion, typescript/no-confusing-void-expression -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls; each assertion follows a lookup in the same expression. */
/** The lab's modal dialog and confirmation dialog, rendered with the page's CSS module. */

import { createPortal } from 'react-dom'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { k } from './cx.ts'
import { Button, IconButton } from './kit.ts'
import { useT } from './runtime.tsx'

/** `sm` 440 (confirm), `md` 560 (form), `lg` 680 (create and settings). */
export type DialogSize = 'sm' | 'md' | 'lg'
const WIDTH: Record<DialogSize, number> = { sm: 440, md: 560, lg: 680 }

/** Props of {@link Dialog}. */
export interface DialogProps {
  title: string
  /** One muted line under the title. */
  description?: string
  children: ReactNode
  /** Footer content (buttons); omit for dialogs that save in place. */
  footer?: ReactNode
  onClose?: () => void
  size?: DialogSize
  /** Unsaved edits: Esc, the scrim and the close button ask to discard instead of closing. */
  dirty?: boolean
  /** Called on Cmd/Ctrl+Enter. */
  onSubmit?: () => void
  /** Dropped files anywhere on the dialog; shows a drop hint while dragging. */
  onFiles?: (files: File[]) => void
  className?: string
}

/**
 * The one modal dialog: Esc closes (or asks to discard when `dirty`), Cmd/Ctrl+Enter calls `onSubmit`, Tab is trapped, and focus returns on close.
 * @param props - dialog content and handlers.
 * @returns the dialog in a portal with its scrim.
 */
export function Dialog({ title, description, children, footer, onClose, size = 'sm', dirty, onSubmit, onFiles, className }: DialogProps) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [edge, setEdge] = useState({ top: false, bottom: false })
  const [ask, setAsk] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [drag, setDrag] = useState(false)
  const finish = useCallback(() => {
    if (!onClose) return
    setLeaving(true)
    window.setTimeout(onClose, 90)
  }, [onClose])
  const request = useCallback(() => { if (dirty) setAsk(true); else finish() }, [dirty, finish])
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    const target = ref.current?.querySelector<HTMLElement>('[data-autofocus]')
      ?? ref.current?.querySelector<HTMLElement>('input,textarea,select')
      ?? ref.current?.querySelector<HTMLElement>('button')
    target?.focus()
    return () => prev?.focus()
  }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (ask) return
      if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); request(); return }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && onSubmit) { e.preventDefault(); onSubmit(); return }
      if (e.key !== 'Tab' || !ref.current) return
      const els = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled),input,textarea,select,[tabindex="0"]')]
      if (!els.length) return
      const i = els.indexOf(document.activeElement as HTMLElement)
      if (e.shiftKey && i <= 0) { e.preventDefault(); els[els.length - 1]!.focus() } else if (!e.shiftKey && i === els.length - 1) { e.preventDefault(); els[0]!.focus() }
    }
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('keydown', key) }
  }, [ask, request, onSubmit])
  useLayoutEffect(() => {
    const b = bodyRef.current
    if (!b) return undefined
    const measure = (): void => setEdge((p) => { const n = { top: b.scrollTop > 0, bottom: b.scrollTop + b.clientHeight < b.scrollHeight - 1 }; return p.top === n.top && p.bottom === n.bottom ? p : n })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(b)
    if (b.firstElementChild) ro.observe(b.firstElementChild)
    b.addEventListener('scroll', measure, { passive: true })
    return () => { ro.disconnect(); b.removeEventListener('scroll', measure) }
  }, [])
  const files = onFiles ? {
    onDragOver: (e: DragEvent) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true) } },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false) },
    onDrop: (e: DragEvent) => { e.preventDefault(); setDrag(false); onFiles([...e.dataTransfer.files]) },
  } : {}
  return createPortal(
    <div className={k('scrim')} data-leaving={leaving || undefined} onMouseDown={(e) => { if (e.target === e.currentTarget) request() }}>
      <div ref={ref} className={k(`dlg${className ? ` ${className}` : ''}`)} data-leaving={leaving || undefined} role="dialog" aria-modal aria-label={title}
        style={{ width: `min(${WIDTH[size]}px, calc(100vw - 32px))` }} onClick={(e) => { e.stopPropagation() }} {...files}>
        <header className={k('dlg-h')} data-edge={edge.top || undefined}>
          <div className={k('dlg-ht')}><h2 className={k('dlg-title')}>{title}</h2>{description && <p className={k('dlg-desc')}>{description}</p>}</div>
          {onClose && <IconButton icon={X} label={t('close')} size="xs" onClick={request} />}
        </header>
        <div ref={bodyRef} className={k('dlg-b')}>{children}</div>
        {footer != null && <footer className={k('dlg-f')} data-edge={edge.bottom || undefined}>{footer}</footer>}
        {drag && <div className={k('dlg-drop')} aria-hidden>{t('dropToAttach')}</div>}
        {ask && <ConfirmDialog title={t('discardUnsavedChanges')} confirmLabel={t('discard')} cancelLabel={t('keepEditing')} onClose={() => { setAsk(false) }} onConfirm={() => { setAsk(false); finish() }}>{t('closingNowDropsWhatYou')}</ConfirmDialog>}
      </div>
    </div>, document.body)
}

/**
 * Confirmation dialog: a question as the title and the consequences as children. Focus starts on Cancel.
 * @param props - texts and handlers; `danger` makes the confirm button solid danger (default).
 * @returns the dialog.
 */
export function ConfirmDialog({ title, children, confirmLabel, cancelLabel, danger = true, onConfirm, onClose }: { title: string; children?: ReactNode; confirmLabel: string; cancelLabel?: string; danger?: boolean; onConfirm: () => void; onClose: () => void }) {
  const t = useT()
  return (
    <Dialog title={title} size="sm" onClose={onClose} onSubmit={onConfirm} className="dlg-confirm"
      footer={<><Button v="ghost" onClick={onClose} data-autofocus>{cancelLabel ?? t('cancel')}</Button><Button v={danger ? 'danger-solid' : 'primary'} onClick={onConfirm}>{confirmLabel}</Button></>}>
      {children != null && <div className={k('dlg-consequence')}>{children}</div>}
    </Dialog>
  )
}
