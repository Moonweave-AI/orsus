/** Withdraw a panel's protected state when the shared Space access revision changes. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { useCallback, createElement, useSyncExternalStore, type ReactElement, type ComponentType } from 'react'

interface MemberPanelAccess {
  readonly memberAccess: Context['uiSpaceMemberAccess']
  readonly signInMessage: string
}

interface MemberScopedPanel {
  readonly accessSignal?: AbortSignal
}

const WITHDRAWN_ACCESS = AbortSignal.abort()

/**
 * Keep a panel's request lifetime and state inside the current Space lease revision.
 * @param Panel - browser panel with effects owned by its React mount.
 * @param retainLocalOwnerView - retain the last render with withdrawn RPC access during transport loss.
 * @returns a stable slot component accepting the panel props and member access.
 */
export function memberPanel<Props extends MemberScopedPanel>(
  Panel: ComponentType<Props>,
  retainLocalOwnerView = false,
): (props: Props & MemberPanelAccess) => ReactElement {
  return function MemberPanel(props): ReactElement {
    const { memberAccess, signInMessage } = props
    const subscribe = useCallback((listener: () => void) => memberAccess.subscribe(listener), [memberAccess])
    const access = useSyncExternalStore(subscribe, () => memberAccess.getSnapshot())
    const presentation = retainLocalOwnerView ? access.presentationRevision : undefined
    const active = access.signal !== undefined && !access.signal.aborted
    if (!active && presentation === undefined) {
      return createElement('p', { role: 'status' }, signInMessage)
    }
    return createElement(Panel, { ...props, accessSignal: active ? access.signal : WITHDRAWN_ACCESS,
      key: presentation === undefined ? access.revision : `local-owner:${presentation}` })
  }
}
