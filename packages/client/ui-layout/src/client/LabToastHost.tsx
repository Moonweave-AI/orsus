/** Application toast host: provides {@link kit.LabToastContext} and renders the notice stack. */
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { kit, NoticeCard } from '@moonweaveai/orsus-client-ui-primitives'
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

/**
 * Provide the toast push handler and render the notices, newest last, with at most three on screen.
 * @param props.children - frame subtree consuming {@link kit.useLabToast}.
 * @returns the provider and toast stack.
 */
export function LabToastHost({ children }: { readonly children: ReactNode }) {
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
            <NoticeCard
              variant={toast.v} role={toast.v === 'error' ? 'alert' : 'status'} title={toast.title} desc={toast.desc}
              actions={toast.action === undefined ? undefined
                : [{ label: toast.action, onClick: () => { dismiss(id); toast.onAction?.() } }]}
              onClose={() => { dismiss(id) }}
            />
          </kit.SwipeToast>
        ))}
      </div>
    </kit.LabToastContext.Provider>
  )
}
