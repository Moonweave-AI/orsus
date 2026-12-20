/** Toast stack of the Files page, mounted once in the shell overlay. */

import { k } from './cx.ts'
import { Button } from './kit.ts'
import { dismissToast, useToastStack } from './runtime.tsx'

/**
 * Render the toasts the page pushed.
 * @returns the stack, or nothing while it is empty.
 */
export function FilesToasts() {
  const stack = useToastStack()
  if (stack.length === 0) return null
  return (
    <div className={k('toasts')} role="status" aria-live="polite">
      {stack.map(toast => (
        <div key={toast.id} className={k('toast')} data-v={toast.v}>
          <span className={k('toast-t')}>{toast.title}{toast.desc && <span className={k('toast-d')}>{toast.desc}</span>}</span>
          {toast.action && <Button size="xs" variant="ghost" onClick={() => { toast.onAction?.(); dismissToast(toast.id) }}>{toast.action}</Button>}
        </div>))}
    </div>
  )
}
