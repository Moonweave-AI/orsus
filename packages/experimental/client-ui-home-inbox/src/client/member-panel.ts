/** Withdraw a panel's protected state when the shared Space access revision changes. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { createElement, useSyncExternalStore, type ReactElement, type ComponentType } from 'react'

interface MemberPanelAccess {
  readonly memberAccess: Context['uiSpaceMemberAccess']
  readonly signInMessage: string
}

interface MemberScopedPanel {
  readonly accessSignal?: AbortSignal
}

/**
 * Keep a panel's request lifetime and state inside the current Space lease revision.
 * @param Panel - browser panel with effects owned by its React mount.
 * @returns a stable slot component accepting the panel props and member access.
 */
export function memberPanel<Props extends MemberScopedPanel>(
  Panel: ComponentType<Props>,
): (props: Props & MemberPanelAccess) => ReactElement {
  return function MemberPanel(props): ReactElement {
    const { memberAccess, signInMessage } = props
    const access = useSyncExternalStore(memberAccess.subscribe, memberAccess.getSnapshot)
    if (access.signal === undefined || access.signal.aborted) {
      return createElement('p', { role: 'status' }, signInMessage)
    }
    return createElement(Panel, { ...props, accessSignal: access.signal, key: access.revision })
  }
}
