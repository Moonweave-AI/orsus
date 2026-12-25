/** Replace a work page with a stated reason when the Host binds no member to this window. */
import { createElement, useCallback, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import { Button, EmptyState } from '@moonweaveai/orsus-client-ui-primitives'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import { LockKeyhole } from 'lucide-react'

/** Copy and sign-in action of the notice. */
export interface NoAccessCopy {
  readonly title: () => string
  readonly body: () => string
  readonly signIn: () => string
  readonly onSignIn: () => void
}

/**
 * Wrap a page so that a window without a bound member states that it has no access. Such a window never receives the
 * page's data, which would otherwise read as loading forever. A lost connection keeps the page: it is not `unbound`.
 * @param access - resolves the member access service; absent in a composition without Space membership.
 * @param Page - the page to guard.
 * @param copy - locale-bound notice text and sign-in action.
 * @returns the guarded page component.
 */
export function memberGate<Props extends object>(
  access: () => Context['uiSpaceMemberAccess'] | undefined, Page: ComponentType<Props>, copy: NoAccessCopy,
): (props: Props) => ReactNode {
  return function GuardedPage(props: Props): ReactNode {
    const subscribe = useCallback((listener: () => void) => access()?.subscribe(listener) ?? (() => {}), [])
    const unbound = useSyncExternalStore(subscribe, () => {
      const state = access()?.getSnapshot()
      return state?.unbound === true && state.signal === undefined
    })
    if (!unbound) return createElement(Page, props)
    return createElement(EmptyState, {
      icon: createElement(LockKeyhole, { size: 20 }),
      title: copy.title(),
      body: copy.body(),
      action: createElement(Button, { variant: 'secondary', onClick: copy.onSignIn }, copy.signIn()),
    })
  }
}
