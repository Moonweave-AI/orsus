/** Shared Lab toast host providing {@link lab.LabToastContext} and the bottom-right toast stack. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  IconCheckCircleOutlineRegular,
  IconCloseOutlineRegular,
  IconInfoOutlineRegular,
  IconWarningOutlineRegular,
  IconWarningTriangleOutlineRegular,
  lab,
} from '@moonweaveai/cantilune-client-ui-primitives'
import css from './AppFrame.module.css'

/** Auto-dismiss hold duration matching Lab's 4s toast timeout. */
const AUTO_DISMISS_MS = 4000

interface QueuedToast {
  readonly id: number
  readonly toast: lab.LabToast
}

function ToastIcon({ variant }: { readonly variant: lab.LabToast['v'] }) {
  switch (variant) {
    case 'loading': return <lab.Spin />
    case 'success': return <IconCheckCircleOutlineRegular size={16} />
    case 'error': return <IconWarningOutlineRegular size={16} />
    case 'warning': return <IconWarningTriangleOutlineRegular size={16} />
    case 'info': return <IconInfoOutlineRegular size={16} />
  }
}

/**
 * Provide Lab's toast push handler and render the bottom-right swipeable toast stack.
 * @param props.children - frame subtree consuming {@link lab.useLabToast}.
 * @returns the provider and toast stack.
 */
export function LabToastHost({ children }: { readonly children: ReactNode }) {
  const copy = lab.useLabCopy()
  const [items, setItems] = useState<readonly QueuedToast[]>([])
  const nextId = useRef(0)
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      timers.current.delete(id)
    }
    setItems(prev => prev.filter(entry => entry.id !== id))
  }, [])

  const push = useCallback<lab.LabToastPush>((toast) => {
    const id = ++nextId.current
    setItems(prev => [...prev.slice(-2), { id, toast }])
    if (!toast.sticky && toast.v !== 'error' && toast.v !== 'loading') {
      timers.current.set(id, setTimeout(() => { dismiss(id) }, AUTO_DISMISS_MS))
    }
  }, [dismiss])

  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer)
    timers.current.clear()
  }, [])

  return (
    <lab.LabToastContext.Provider value={push}>
      {children}
      <div className={css.toastStack} aria-live="polite">
        {items.map((entry, index) => (
          <lab.SwipeToast
            key={entry.id}
            front={index === items.length - 1}
            depth={items.length - 1 - index}
            onDismiss={() => { dismiss(entry.id) }}
          >
            <div
              className={css.toastCard}
              data-variant={entry.toast.v}
              role={entry.toast.v === 'error' ? 'alert' : 'status'}
            >
              <span className={css.toastIcon} aria-hidden="true">
                <ToastIcon variant={entry.toast.v} />
              </span>
              <div className={css.toastBody}>
                <div className={css.toastTitle}>{entry.toast.title}</div>
                {entry.toast.desc !== undefined && <div className={css.toastDesc}>{entry.toast.desc}</div>}
                {entry.toast.action !== undefined && (
                  <div className={css.toastAction}>
                    <lab.Button
                      size="xs"
                      v="secondary"
                      onClick={() => {
                        entry.toast.onAction?.()
                        dismiss(entry.id)
                      }}
                    >
                      {entry.toast.action}
                    </lab.Button>
                  </div>
                )}
              </div>
              <lab.IconButton
                icon={IconCloseOutlineRegular}
                label={copy.close}
                size="xs"
                onClick={() => { dismiss(entry.id) }}
              />
            </div>
          </lab.SwipeToast>
        ))}
      </div>
    </lab.LabToastContext.Provider>
  )
}
