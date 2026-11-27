/** Reset one protected page when its verified member or permissions change. */
import type { Context } from '@moonweaveai/cordis'
import { useCallback, createElement, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'

interface MemberScopedPage {
  readonly accessSignal?: AbortSignal
}

/**
 * Bind a browser panel to the shared Space member access generation.
 * @param access - verified member state.
 * @param Page - protected panel.
 * @param signIn - locale-bound sign-in notice.
 * @returns a component that mounts each member's panel in a separate React instance.
 */
export function memberPage<Props extends MemberScopedPage>(
  access: Context['uiSpaceMemberAccess'], Page: ComponentType<Props>, signIn: () => string,
): (props: Props) => ReactNode {
  return function MemberPage(props: Props): ReactNode {
    const subscribe = useCallback((listener: () => void) => access.subscribe(listener), [access])
    const { revision, signal } = useSyncExternalStore(subscribe, () => access.getSnapshot())
    if (signal === undefined || signal.aborted) return createElement('p', { role: 'status' }, signIn())
    return createElement(Page, { ...props, accessSignal: signal, key: revision })
  }
}
