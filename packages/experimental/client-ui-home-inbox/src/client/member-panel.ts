/** Withdraw a panel's protected state when the shared Space access revision changes. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import { useCallback, useEffect, createElement, useSyncExternalStore, type ReactElement, type ComponentType } from 'react'
import { Button, EmptyState, kit } from '@moonweaveai/orsus-client-ui-primitives'

interface MemberPanelAccess {
  readonly memberAccess: Context['uiSpaceMemberAccess']
  readonly signInMessage: string
  /** Optional sign-in opener, preferred over `missingSpace.spaces.openSignIn`. */
  readonly onSignIn?: (() => void) | undefined
  /** Replaces the sign-in message while no Space exists or is chosen. */
  readonly missingSpace?: MissingSpace | undefined
}

/** The Space directory, localized copy, and the command that opens the Space home. */
export interface MissingSpace {
  readonly spaces: Context['uiSpaceMembers']
  readonly title: string
  readonly body: string
  readonly action: string
  readonly setup: () => void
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
    const { memberAccess, signInMessage, missingSpace } = props
    const spaces = missingSpace?.spaces
    const subscribeSpaces = useCallback((listener: () => void) => spaces?.subscribe(listener) ?? (() => {}), [spaces])
    const noSpace = useSyncExternalStore(subscribeSpaces, () => {
      const directory = spaces?.getSnapshot()
      return directory !== undefined && directory.spaceId === null && directory.status !== 'loading'
    })
    const subscribe = useCallback((listener: () => void) => memberAccess.subscribe(listener), [memberAccess])
    const access = useSyncExternalStore(subscribe, () => memberAccess.getSnapshot())
    const presentation = retainLocalOwnerView ? access.presentationRevision : undefined
    const active = access.signal !== undefined && !access.signal.aborted
    // Read the Spaces once, so a Space that exists is not reported missing.
    useEffect(() => { if (!active) void spaces?.refresh() }, [active, spaces])
    if (!active && presentation === undefined) {
      if (access.pending === true) return createElement(kit.MemberPageWait) as ReactElement
      if (noSpace && missingSpace !== undefined) {
        return createElement(EmptyState, {
          title: missingSpace.title, body: missingSpace.body,
          primary: createElement(Button, { variant: 'accent', onClick: missingSpace.setup }, missingSpace.action),
        })
      }
      const signIn = props.onSignIn ?? (spaces?.openSignIn === undefined ? undefined : () => { spaces.openSignIn() })
      return createElement(kit.MemberSignInGate, {
        message: signInMessage,
        ...(signIn === undefined ? {} : { onSignIn: signIn }),
      }) as ReactElement
    }
    return createElement(Panel, { ...props, accessSignal: active ? access.signal : WITHDRAWN_ACCESS,
      key: presentation === undefined ? access.revision : `local-owner:${presentation}` })
  }
}
