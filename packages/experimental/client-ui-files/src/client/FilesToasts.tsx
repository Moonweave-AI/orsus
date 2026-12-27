/** Toast stack of the Files page, mounted once in the shell overlay. */

import { NoticeCard } from '@moonweaveai/orsus-client-ui-primitives'
import { k } from './cx.ts'
import { dismissToast, useToastStack } from './runtime.tsx'

/**
 * Render the toasts the page pushed.
 * @returns the stack, or nothing while it is empty.
 */
export function FilesToasts() {
  const stack = useToastStack()
  if (stack.length === 0) return null
  return (
    <div className={k('toasts')} aria-live="polite">
      {stack.map(toast => (
        <NoticeCard
          key={toast.id} variant={toast.v} title={toast.title} desc={toast.desc}
          actions={toast.action === undefined ? undefined
            : [{ label: toast.action, onClick: () => { toast.onAction?.(); dismissToast(toast.id) } }]}
          onClose={() => { dismissToast(toast.id) }}
        />))}
    </div>
  )
}
