/** Withdraw a panel's protected state when the shared Space access revision changes. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import { useCallback, createElement, useSyncExternalStore, type ReactElement, type ComponentType } from 'react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'

interface MemberPanelAccess {
  readonly memberAccess: Context['uiSpaceMemberAccess']
  readonly signInMessage: string
  /** Ways out of the notice: another try, or the first Space. */
  readonly help?: kit.MemberPageHelp | undefined
}

interface MemberScopedPanel {
  readonly accessSignal?: AbortSignal
}

const WITHDRAWN_ACCESS = AbortSignal.abort()

/**
 * Keep a panel's request lifetime and state inside the current Space lease revision.
 * The place stays empty until the Host has said who this window acts as.
 * @param Panel - browser panel with effects owned by its React mount.
 * @param retainLocalOwnerView - retain the last render with withdrawn RPC access during transport loss.
 * @returns a stable slot component accepting the panel props and member access.
 */
export function memberPanel<Props extends MemberScopedPanel>(
  Panel: ComponentType<Props>,
  retainLocalOwnerView = false,
): (props: Props & MemberPanelAccess) => ReactElement {
  return function MemberPanel(props): ReactElement {
    const { memberAccess, signInMessage, help } = props
    const subscribe = useCallback((listener: () => void) => memberAccess.subscribe(listener), [memberAccess])
    const access = useSyncExternalStore(subscribe, () => memberAccess.getSnapshot())
    const presentation = retainLocalOwnerView ? access.presentationRevision : undefined
    const active = access.signal !== undefined && !access.signal.aborted
    if (!active && presentation === undefined) {
      if (access.pending === true) return createElement(kit.MemberPageWait) as ReactElement
      return createElement(kit.MemberPageNotice, { message: signInMessage, ...help }) as ReactElement
    }
    return createElement(Panel, { ...props, accessSignal: active ? access.signal : WITHDRAWN_ACCESS,
      key: presentation === undefined ? access.revision : `local-owner:${presentation}` })
  }
}
