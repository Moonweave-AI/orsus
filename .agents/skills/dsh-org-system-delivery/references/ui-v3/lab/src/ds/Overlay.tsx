/** Dialog (wraps the real Modal), Sheet (right drawer / bottom sheet), toast() and confirm() with their hosts. */
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Modal } from '@prim/Modal.tsx'
import { useModalLayer } from '@prim/useModalLayer.ts'
import { cx } from './cx.ts'
import { sidePanelCoordinator, useSidePeekEnv } from '../app/sidePanelCoordinator.ts'
import { Button } from './Button.tsx'
import { IconAlert, IconCheckCircle, IconChevronLeft, IconClose, IconAlertCircle, IconInfo } from './icons.tsx'
import { useDsLabels } from './labels.tsx'
import css from './Overlay.module.css'

/**
 * Centered dialog (480px; `size` sm 400 / lg 640). Focus is trapped, Escape closes, focus returns to the opener.
 * @param props.closeLabel - accessible close label; defaults to shared copy.
 * @param props.footer - action row (right aligned).
 */
export function Dialog({ open, onClose, title, description, children, footer, size = 'md', closeLabel, shortcutModal }: {
  open: boolean
  onClose: () => void
  title: string
  description?: string | undefined
  children?: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg'
  closeLabel?: string
  shortcutModal?: string
}) {
  const labels = useDsLabels()
  useReturnFocus(open)
  return (
    <Modal open={open} onClose={onClose} title={title} closeLabel={closeLabel ?? labels.close} {...(description !== undefined && { description })}
      footer={footer} className={cx(css.dialog, css[size])} {...(shortcutModal !== undefined && { shortcutModal })}>
      {children}
    </Modal>
  )
}

/** Keep content mounted for `exitMs` after `open` turns false so an exit transition can play. */
export function usePresence(open: boolean, exitMs: number): { mounted: boolean; shown: boolean } {
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (open) {
      setMounted(true)
      const frame = requestAnimationFrame(() => { requestAnimationFrame(() => { setShown(true) }) })
      return () => { cancelAnimationFrame(frame) }
    }
    setShown(false)
    const timer = setTimeout(() => { setMounted(false) }, exitMs)
    return () => { clearTimeout(timer) }
  }, [open, exitMs])
  return { mounted, shown }
}

/** Most recent control pressed or focused outside a dialog; route-driven sheets mount after the trigger has already been replaced. */
let lastTrigger: HTMLElement | null = null
if (typeof document !== 'undefined') {
  const note = (e: Event): void => {
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>('button, a[href], [role="button"], [role="tab"], [tabindex]') : null
    if (el !== null && !el.closest('[role="dialog"]')) lastTrigger = el
  }
  document.addEventListener('pointerdown', note, true)
  document.addEventListener('focusin', note, true)
}

/**
 * Remember the trigger while `open` is true and refocus it after close or unmount. When the trigger was replaced
 * by a re-render (route-driven sheets remount their list), it is found again by its `data-return-focus` value, id, aria-label or, last, tag and text.
 */
function useReturnFocus(open: boolean): void {
  useLayoutEffect(() => {
    if (!open) return
    const active = document.activeElement
    const trigger = active instanceof HTMLElement && active !== document.body && !active.closest('[role="dialog"]') ? active : lastTrigger
    if (trigger === null) return
    const key = trigger.getAttribute('data-return-focus') ?? (trigger.id !== '' ? trigger.id : null)
    const label = trigger.getAttribute('aria-label')
    const text = (trigger.innerText ?? '').trim()
    const byText = (): HTMLElement | null => text === '' ? null
      : [...document.querySelectorAll<HTMLElement>(trigger.tagName)].find(el => !el.closest('[role="dialog"]') && (el.innerText ?? '').trim() === text) ?? null
    return () => {
      const startedAt = Date.now()
      const attempt = (): void => {
        const active = document.activeElement
        if (active !== null && active !== document.body && !active.closest('[role="dialog"][aria-modal="true"]')) return
        const modalOpen = document.querySelector('[role="dialog"][aria-modal="true"]') !== null
        const found = trigger.isConnected ? trigger
          : key !== null ? document.querySelector<HTMLElement>(`[data-return-focus="${CSS.escape(key)}"], #${CSS.escape(key)}`)
            : label !== null ? document.querySelector<HTMLElement>(`[aria-label="${CSS.escape(label)}"]`) : byText()
        if (!modalOpen && found !== null) { found.focus({ preventScroll: true }); return }
        if (!modalOpen && Date.now() - startedAt > 2000) return
        if (modalOpen && Date.now() - startedAt > 400) return
        setTimeout(attempt, 80)
      }
      setTimeout(attempt, 240)
    }
  }, [open])
}

/**
 * Right drawer (bottom sheet under 640px). Focus trap, Escape, scrim click and focus return come from the
 * shared modal layer; enter 320ms, exit 210ms.
 * @param props.width - drawer width in px (default 440).
 */
export function Sheet({ open, onClose, title, width = 440, children, footer, closeLabel, subtitle }: {
  open: boolean
  onClose: () => void
  title: string
  subtitle?: string | undefined
  width?: number
  children?: ReactNode
  footer?: ReactNode
  closeLabel?: string
}) {
  const labels = useDsLabels()
  const peekEnv = useSidePeekEnv()
  const inPeek = peekEnv.inPeek && peekEnv.bodyRef.current !== null
  const ref = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open || inPeek) return
    sidePanelCoordinator.onSheetOpening()
    return sidePanelCoordinator.registerSheetCloser(() => { onCloseRef.current() })
  }, [open, inPeek])

  const { mounted, shown } = usePresence(open, inPeek ? 0 : 210)
  useReturnFocus(open && !inPeek)
  useModalLayer(ref, open && mounted && !inPeek, onClose)
  const titleId = useId()
  if (!mounted) return null

  if (inPeek && peekEnv.bodyRef.current) {
    return createPortal(
      <div ref={ref} tabIndex={-1} role="region" aria-labelledby={titleId} className={css.inPeekSheet}>
        <header className={css.sheetHeader}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Button variant="ghost" size="sm" icon={<IconChevronLeft size={15} />} onClick={onClose}>
              {closeLabel ?? labels.close}
            </Button>
            <div className={css.sheetTitles}>
              <h2 className={css.sheetTitle} id={titleId}>{title}</h2>
              {subtitle !== undefined && <p className={css.sheetSub}>{subtitle}</p>}
            </div>
          </div>
          <Button variant="ghost" iconOnly icon={<IconClose size={16} />} aria-label={closeLabel ?? labels.close} onClick={onClose} />
        </header>
        <div className={css.sheetBody}>{children}</div>
        {footer !== undefined && <footer className={css.sheetFooter}>{footer}</footer>}
      </div>,
      peekEnv.bodyRef.current,
    )
  }

  return createPortal(
    <div className={css.sheetRoot} data-shown={shown || undefined} role="presentation">
      <div className={css.scrim} aria-hidden="true" onClick={onClose} />
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} className={css.sheet} style={{ '--ds-sheet-w': `${width}px` } as React.CSSProperties}>
        <header className={css.sheetHeader}>
          <div className={css.sheetTitles}>
            <h2 className={css.sheetTitle} id={titleId}>{title}</h2>
            {subtitle !== undefined && <p className={css.sheetSub}>{subtitle}</p>}
          </div>
          <Button variant="ghost" iconOnly icon={<IconClose size={16} />} aria-label={closeLabel ?? labels.close} onClick={onClose} />
        </header>
        <div className={css.sheetBody}>{children}</div>
        {footer !== undefined && <footer className={css.sheetFooter}>{footer}</footer>}
      </div>
    </div>,
    document.body,
  )
}

/* ------------------------------------------------------------------ toast() */

/** Toast request. */
export interface ToastOptions {
  title: string
  body?: string
  tone?: 'info' | 'success' | 'warn' | 'danger'
  action?: { label: string; onClick: () => void }
  /** ms before auto-dismiss; errors default to persistent (0). */
  durationMs?: number
}

interface ToastItem extends ToastOptions { id: number; leaving?: boolean }

let toastSeq = 0
let toasts: readonly ToastItem[] = []
const toastListeners = new Set<() => void>()
const emitToasts = () => { toastListeners.forEach(l => { l() }) }

/**
 * Show a toast (bottom-right stack, at most three visible). Mount <DsHost /> once.
 * @returns a function that dismisses this toast.
 */
export function toast(options: ToastOptions): () => void {
  const id = ++toastSeq
  toasts = [...toasts, { ...options, id }].slice(-3)
  emitToasts()
  return () => { dismissToast(id) }
}

function dismissToast(id: number): void {
  if (!toasts.some(t => t.id === id)) return
  toasts = toasts.map(t => t.id === id ? { ...t, leaving: true } : t)
  emitToasts()
  setTimeout(() => { toasts = toasts.filter(t => t.id !== id); emitToasts() }, 200)
}

const toastIcons = { info: IconInfo, success: IconCheckCircle, warn: IconAlert, danger: IconAlertCircle } as const

function ToastCard({ item }: { item: ToastItem }) {
  const labels = useDsLabels()
  const tone = item.tone ?? 'info'
  const Icon = toastIcons[tone]
  const duration = item.durationMs ?? (tone === 'danger' ? 0 : 5000)
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (duration === 0 || paused) return
    const timer = setTimeout(() => { dismissToast(item.id) }, duration)
    return () => { clearTimeout(timer) }
  }, [duration, paused, item.id])
  return (
    <div className={css.toast} data-tone={tone} data-leaving={item.leaving || undefined} role={tone === 'danger' ? 'alert' : 'status'}
      onMouseEnter={() => { setPaused(true) }} onMouseLeave={() => { setPaused(false) }} onFocus={() => { setPaused(true) }} onBlur={() => { setPaused(false) }}>
      <span className={css.toastIcon}><Icon size={16} /></span>
      <div className={css.toastText}>
        <div className={css.toastTitle}>{item.title}</div>
        {item.body !== undefined && <div className={css.toastBody}>{item.body}</div>}
      </div>
      {item.action !== undefined && <button type="button" className={css.toastAction} onClick={() => { item.action?.onClick(); dismissToast(item.id) }}>{item.action.label}</button>}
      <button type="button" className={css.toastClose} aria-label={labels.dismiss} onClick={() => { dismissToast(item.id) }}><IconClose size={14} /></button>
      {duration > 0 && !paused && <span className={css.toastTimer} style={{ animationDuration: `${duration}ms` }} aria-hidden="true" />}
    </div>
  )
}

/* ------------------------------------------------------------------ confirm() */

/** Confirm request. Resolves true on confirm, false on cancel/Escape. */
export interface ConfirmOptions {
  title: string
  body?: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'default' | 'danger'
  /** Require press-and-hold on the confirm button (destructive actions). */
  holdToConfirm?: boolean
  closeLabel?: string
}

interface ConfirmItem extends ConfirmOptions { resolve: (value: boolean) => void }
let confirmState: ConfirmItem | null = null
const confirmListeners = new Set<() => void>()

/**
 * Ask for confirmation in a dialog. Mount <DsHost /> once.
 * @returns a promise for the user's decision.
 */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    confirmState?.resolve(false)
    confirmState = { ...options, resolve }
    confirmListeners.forEach(l => { l() })
  })
}

function subscribe(set: Set<() => void>) {
  return (listener: () => void) => { set.add(listener); return () => { set.delete(listener) } }
}
const subscribeToasts = subscribe(toastListeners)
const subscribeConfirm = subscribe(confirmListeners)

function ConfirmDialog() {
  const labels = useDsLabels()
  const item = useSyncExternalStore(subscribeConfirm, () => confirmState)
  const settle = useCallback((value: boolean) => {
    const current = confirmState
    confirmState = null
    confirmListeners.forEach(l => { l() })
    current?.resolve(value)
  }, [])
  const last = useRef<ConfirmItem | null>(null)
  if (item !== null) last.current = item
  const shown = item ?? last.current
  if (shown === null) return null
  return (
    <Dialog open={item !== null} onClose={() => { settle(false) }} title={shown.title} size="sm" {...(shown.closeLabel !== undefined && { closeLabel: shown.closeLabel })}
      footer={<>
        <Button variant="secondary" onClick={() => { settle(false) }}>{shown.cancelLabel ?? labels.cancel}</Button>
        <Button variant={shown.tone === 'danger' ? 'danger' : 'primary'} holdToConfirm={shown.holdToConfirm ?? false}
          {...(shown.holdToConfirm === true ? { onConfirm: () => { settle(true) } } : { onClick: () => { settle(true) } })} data-modal-autofocus={shown.holdToConfirm === true ? undefined : ''}>
          {shown.confirmLabel ?? labels.confirm}
        </Button>
      </>}>
      {shown.body !== undefined && <p className={css.confirmBody}>{shown.body}</p>}
      {shown.holdToConfirm === true && <p className={css.holdHint}>{labels.holdHint}</p>}
    </Dialog>
  )
}

const HostContext = createContext(false)

/** Mount once near the app root: renders the toast stack and the confirm dialog. */
export function DsHost() {
  const nested = useContext(HostContext)
  const items = useSyncExternalStore(subscribeToasts, () => toasts)
  const labels = useDsLabels()
  if (nested) return null
  return (
    <HostContext.Provider value>
      <ConfirmDialog />
      {createPortal(<div className={css.toastStack} aria-label={labels.notifications}>{items.map(t => <ToastCard key={t.id} item={t} />)}</div>, document.body)}
    </HostContext.Provider>
  )
}
