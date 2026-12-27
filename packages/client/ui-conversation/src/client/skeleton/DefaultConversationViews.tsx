import { useEffect, useLayoutEffect, useRef } from 'react'
import { watchContent } from '@moonweaveai/orsus-client-ui-primitives'
import type { ConversationSessionSlotProps } from '../contract/slots.ts'
import { conversationPhase } from '../contract/snapshot.ts'
import { resolveActiveView } from '../view-selection.ts'
import css from './ConversationRoot.module.css'

/**
 * Renders the active Session view inside the resident scrollport and keeps
 * the input draft persisted while blank Hero chrome is visible.
 * @param props - Strict Session input/store, view ledger, and render shares.
 * @returns the active view area, or null while the Session remains blank.
 */
export function DefaultConversationViews({
  view, chatOrigin, useSession, useConversation, useConversationViews, inputActions, useStore, actions,
  renderSlot, bindDraftPersistence, activateEmbeddedView, openView, useInspectCall, useExternalViewRequest, acknowledgeExternalViewRequest,
}: ConversationSessionSlotProps) {
  const tabs = useConversationViews(value => value)
  useEffect(() => {
    if (view !== undefined && tabs.some(tab => tab.id === view)) activateEmbeddedView?.(view)
  }, [activateEmbeddedView, tabs, view])
  const externalViewRequest = useExternalViewRequest(value => value)
  useEffect(() => {
    if (chatOrigin !== undefined || externalViewRequest === null || !tabs.some(tab => tab.id === externalViewRequest.view)) return
    openView(externalViewRequest.view, externalViewRequest.focus)
    acknowledgeExternalViewRequest(externalViewRequest)
  }, [chatOrigin, externalViewRequest, tabs, openView, acknowledgeExternalViewRequest])
  const inspectCall = useInspectCall(value => value)
  const selectedId = useStore(s => s.view)
  const active = resolveActiveView(tabs, selectedId)
  const session = useSession(s => s)
  const hidden = useConversation(conversation => session.blank && conversationPhase(session, conversation) === 'blank')
  const viewRequest = useStore(s => s.viewRequest ?? null)

  useEffect(() => {
    if (chatOrigin !== undefined) return
    const unbindDraftPersistence = bindDraftPersistence(actions.setDraft)
    inputActions.persistDraft()
    return () => { unbindDraftPersistence() }
    // The Session input owns content before this persistence writer is attached.
  }, [inputActions, chatOrigin])

  // The scrollport lays itself out differently around a view that owns the full height.
  const area = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = area.current
    const scrollport = element?.closest('[data-conversation-scroll]')
    if (element === null || scrollport === null || scrollport === undefined) return
    const stop = watchContent(element, () => {
      scrollport.toggleAttribute('data-full-height-view',
        element.querySelector(':scope > [data-slot] > [data-conversation-full-height-view]') !== null)
    })
    return () => {
      stop()
      scrollport.removeAttribute('data-full-height-view')
    }
  }, [hidden])

  if (hidden) return null
  const viewId = view ?? active?.id
  return (
    <div ref={area} className={css.viewArea}>
      {viewId !== undefined && renderSlot('conversation.view', {
        inspectCall: chatOrigin === undefined ? inspectCall : undefined,
        viewRequest: chatOrigin === undefined ? viewRequest : null,
        ...(chatOrigin === undefined ? {} : { chatOrigin }),
        openView,
        completeViewRequest: actions.completeViewRequest,
      }, { only: viewId })}
    </div>
  )
}
