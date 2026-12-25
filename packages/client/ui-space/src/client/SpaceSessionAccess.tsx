/** The request for edit access of a Session a guest may only read: in a notice of its own, or in the Conversation's. */
import { useEffect, useState } from 'react'
import { kit, ReadOnlyNotice, ViewOnlyRequestButton, type ViewOnlyRequest } from '@moonweaveai/orsus-client-ui-primitives'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SpaceScreen } from './store.ts'

/** The Space screen and the Host calls of the notice. */
export interface SpaceSessionAccessInjected {
  readonly hooks: {
    readonly space: ObservableSnapshot<SpaceScreen>
    /** Counts filed, decided and withdrawn requests, so the notice asks again before the Space screen has reloaded. */
    readonly accessChanges: ObservableSnapshot<number>
  }
  /** Read the guest's standing on a Session; undefined when the Host does not answer. */
  readonly accessState: (request: SessionAccessQuery) => Promise<{ readonly viewOnly: boolean; readonly pending: boolean } | undefined>
  /** Ask to edit the Session; false when nothing was filed. */
  readonly requestAccess: (request: SessionAccessQuery) => Promise<boolean>
}

/** One member and one Session of a Space. */
export interface SessionAccessQuery {
  readonly spaceId: string
  readonly sessionId: string
  readonly actorId: string
}

type SharedProps = PropsLocale<'space'> & InjectFace<SpaceSessionAccessInjected>

/** The request a guest without edit access can make here; undefined for everyone else. */
function useEditRequest({ sessionId, useSpace, useAccessChanges, accessState, requestAccess, t }:
SharedProps & Pick<PropsRuntime<'conversation.session.notice'>, 'sessionId'>): { readonly key: string; readonly request: ViewOnlyRequest } | undefined {
  const screen = useSpace(value => value)
  const accessChanges = useAccessChanges(value => value)
  const { spaceId, actorId, snapshot } = screen
  const guest = snapshot?.members.some(member => member.principalId === actorId && member.role === 'guest') === true
  const [state, setState] = useState<{ readonly key: string; readonly viewOnly: boolean; readonly pending: boolean }>()
  const key = `${spaceId ?? ''}\0${actorId ?? ''}\0${sessionId}`
  useEffect(() => {
    if (!guest || spaceId === null || actorId === null) return
    let current = true
    void accessState({ spaceId, sessionId, actorId }).then((answer) => {
      if (current && answer !== undefined) setState({ key, ...answer })
    })
    return () => { current = false }
    // A new snapshot also follows every other change of the ledger, such as a Session that joined the Space.
  }, [guest, key, snapshot, accessChanges, accessState])
  if (!guest || spaceId === null || actorId === null || state?.key !== key || !state.viewOnly) return undefined
  return {
    key,
    request: {
      label: t('session.requestEdit'), pendingLabel: t('session.requested'), failedText: t('session.requestFailed'),
      pending: state.pending,
      send: () => requestAccess({ spaceId, sessionId, actorId }),
    },
  }
}

/** The button of either notice; a request that was not sent is reported in a toast. */
function RequestEditButton({ request }: { readonly request: ViewOnlyRequest }) {
  const push = kit.useLabToast()
  return <ViewOnlyRequestButton request={request} onSettled={(filed) => {
    if (!filed) push({ v: 'error', title: request.failedText })
  }} />
}

/**
 * Say above the transcript that a Session is view-only for a guest and let them ask to edit it. Everyone else sees
 * nothing, and neither does a guest whose connection may not send at all: the Conversation shows its own notice there,
 * which holds {@link SpaceSessionAccessAction}.
 * @param props - the Session, the Space screen and the Host calls.
 * @returns the notice, or nothing.
 */
export function SpaceSessionAccess(props: PropsRuntime<'conversation.session.notice'> & SharedProps) {
  const promptAllowed = props.useAccess('session/prompt')
  const edit = useEditRequest(props)
  if (edit === undefined || !promptAllowed) return null
  return <ReadOnlyNotice kind="viewer" title={props.t('session.viewerTitle')} text={props.t('session.viewerText')}
    actions={<RequestEditButton key={edit.key} request={edit.request} />} />
}

/**
 * The request for edit access inside the Conversation's own viewer notice.
 * @param props - the Session, the Space screen and the Host calls.
 * @returns the button, or nothing for everyone but a guest without edit access.
 */
export function SpaceSessionAccessAction(props: PropsRuntime<'conversation.session.viewerActions'> & SharedProps) {
  const edit = useEditRequest(props)
  return edit === undefined ? null : <RequestEditButton key={edit.key} request={edit.request} />
}
