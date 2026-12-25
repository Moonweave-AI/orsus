/** Application toast host: provides {@link kit.LabToastContext} and renders the notice stack. */
import { useCallback, useRef, useState, type ReactNode } from 'react'
import {
  IconCheckCircleOutlineRegular,
  IconCloseOutlineRegular,
  IconInfoOutlineRegular,
  IconWarningOutlineRegular,
  IconWarningTriangleOutlineRegular,
  kit, Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import css from './AppFrame.module.css'

/** Time a plain notice stays on screen. */
const PLAIN_MS = 4000
/** Time a notice with an action, such as Undo, stays on screen. */
const ACTION_MS = 8500

/** How long a notice stays: errors, running work and sticky notices wait for the person to close them. */
function durationOf(toast: kit.LabToast): number {
  if (toast.sticky === true || toast.v === 'error' || toast.v === 'loading') return 0
  return toast.onAction === undefined ? PLAIN_MS : ACTION_MS
}

interface QueuedToast {
  readonly id: number
  readonly toast: kit.LabToast
}

function ToastIcon({ variant }: { readonly variant: kit.LabToast['v'] }) {
  switch (variant) {
    case 'loading': return <kit.Spin />
    case 'success': return <IconCheckCircleOutlineRegular size={16} />
    case 'error': return <IconWarningOutlineRegular size={16} />
    case 'warning': return <IconWarningTriangleOutlineRegular size={16} />
    case 'info': return <IconInfoOutlineRegular size={16} />
  }
}

/**
 * Provide the toast push handler and render the notices, newest last, with at most three on screen.
 * @param props.children - frame subtree consuming {@link kit.useLabToast}.
 * @returns the provider and toast stack.
 */
export function LabToastHost({ children }: { readonly children: ReactNode }) {
  const copy = kit.useLabCopy()
  const [items, setItems] = useState<readonly QueuedToast[]>([])
  const nextId = useRef(0)

  const dismiss = useCallback((id: number) => {
    setItems(prev => prev.filter(entry => entry.id !== id))
  }, [])

  const push = useCallback<kit.LabToastPush>((toast) => {
    if (toast.signal?.aborted === true) return
    const id = ++nextId.current
    setItems(prev => [...prev.slice(-2), { id, toast }])
    toast.signal?.addEventListener('abort', () => { dismiss(id) }, { once: true })
  }, [dismiss])

  return (
    <kit.LabToastContext.Provider value={push}>
      {children}
      <div className={css.toastStack} aria-live="polite">
        {items.map(({ id, toast }) => (
          <kit.SwipeToast key={id} duration={durationOf(toast)} onDismiss={() => { dismiss(id) }}>
            <div className={css.toastCard} data-variant={toast.v} role={toast.v === 'error' ? 'alert' : 'status'}>
              <span className={css.toastIcon} aria-hidden="true">
                <ToastIcon variant={toast.v} />
              </span>
              <div className={css.toastBody}>
                <div className={css.toastTitle}>{toast.title}</div>
                {toast.desc !== undefined && <div className={css.toastDesc}>{toast.desc}</div>}
              </div>
              {toast.action !== undefined && (
                <span className={css.toastAction}>
                  <Button size="xs" variant="ghost" onClick={() => { dismiss(id); toast.onAction?.() }}>
                    {toast.action}
                  </Button>
                </span>
              )}
              <kit.IconButton
                icon={IconCloseOutlineRegular}
                label={copy.dismissToast}
                size="xs"
                onClick={() => { dismiss(id) }}
              />
            </div>
          </kit.SwipeToast>
        ))}
      </div>
    </kit.LabToastContext.Provider>
  )
}
