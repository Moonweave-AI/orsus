import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import type { WorkspaceId } from '@moonweaveai/orsus-workspace/types'
import { workspaceDisplayTitle } from '@moonweaveai/orsus-api-workspace-controller/default-workspace'
import type { ConversationContentProps, ConversationViewsProps, InputZone } from '../contract/slots.ts'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { HeroActions, HeroShell, TaskSuggestions, WorkspaceChip, workspaceLabel } from './EmptyHero.tsx'
import css from './ConversationRoot.module.css'

function ConversationSessionView({ renderSlot }: ConversationViewsProps) {
  return renderSlot('conversation.session', {})
}

function NoConversationWidthControls() {
  return null
}

function composerInteraction(snapshot: SessionStatusSnapshot, sessionId: SessionId | undefined) {
  if (sessionId === undefined) return undefined
  const status = snapshot.get(sessionId)
  return status?.pendingInteraction ?? status?.passiveInteraction
}

/**
 * Render the shared Conversation body and its occurrence-selected local Components.
 * @param props - Factory input, standard Session sources, and Conversation seats.
 * @returns the Conversation view, Composer, and optional width controls.
 */
export function ConversationContent(props: ConversationContentProps) {
  if (props.region === 'composer') return <EmbeddedComposer {...props} />
  if (props.region === 'transcript') return <EmbeddedTranscript {...props} />
  return <FullConversationContent {...props} />
}

function EmbeddedComposer({
  sessionId, useSession, useSessionStatus, renderSlotChain, composerFallback, allowPendingInteraction,
}: ConversationContentProps) {
  const session = useSession(snapshot => snapshot)
  const pendingInteraction = useSessionStatus(snapshot => composerInteraction(snapshot, sessionId))
  return <div data-conversation-region="composer">
    {renderSlotChain('conversation.composer', {
      sessionId, session, pendingInteraction,
      ...(allowPendingInteraction === undefined ? {} : { allowPendingInteraction }),
    }, { fallback: composerFallback, fallbackOnly: sessionId === undefined })}
  </div>
}

function EmbeddedTranscript({ sessionId, phase, chatOrigin, renderSlot }: ConversationContentProps) {
  return <div className={clsx(css.body, css.embeddedBody)} data-conversation-content=""
    data-conversation-session={sessionId} data-conversation-region="chat" data-content-phase={phase}>
    {sessionId === undefined ? null : renderSlot('conversation.session', {
      view: 'chat',
      ...(chatOrigin === undefined ? {} : { chatOrigin }),
    })}
  </div>
}

function FullConversationContent(props: ConversationContentProps) {
  const {
    sessionId, phase, hero, useSession, useSessions, useSessionStatus,
    useWorkspaces, useInput, useComposerBlock, renderSlot, renderSlotChain,
    selectWorkspace, openWorkspace, openRecent, inputActions, t, useFactorySlot,
  } = props
  const session = useSession(snapshot => snapshot)
  const Views = useFactorySlot('views', ConversationSessionView)
  const WidthControls = useFactorySlot('widthControls', NoConversationWidthControls)
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  const pendingInteraction = useSessionStatus(snapshot => composerInteraction(snapshot, sessionId))
  const inputState = useInput(s => s)
  const cwd = useSessions(s => sessionId === undefined ? undefined : s.byId[sessionId]?.cwd)
  const workspaces = useWorkspaces(s => s)
  // A plugin this package cannot import (ui-model-selection) says this session cannot
  // send; its reason is already localized by whoever raised it.
  const composerBlock = useComposerBlock(block => block)
  const heroLanguage = props.useHeroLocale(locale => locale.active === 'zh' ? 'zh' : 'en')
  const task = props.emptyHero?.[heroLanguage]

  const [pickerOpen, setPickerOpen] = useState(false)
  const [pendingWorkspaceId, setPendingWorkspaceId] = useState<WorkspaceId | undefined>()
  const pickerAnchor = useRef<HTMLButtonElement>(null)

  // Publishes the two live measurements floating View chrome reads off the
  // scroll body: the seat's height as --dsh-composer-height, so controls clear
  // the composer as it grows, and the scrollport's own height as
  // --dsh-conversation-viewport-height, so a control can sit in the band the
  // seat leaves visible. Callback ref, not an effect; stable identity prevents
  // observer churn while the first blank session fills the resident body
  // outlet.
  const seatElement = useRef<HTMLDivElement | null>(null)
  const seatObserver = useRef<ResizeObserver | null>(null)
  const publishSeatMetrics = useCallback((seat: HTMLDivElement): void => {
    const scroller = seat.parentElement
    if (scroller === null) return
    const height = Math.max(seat.offsetHeight, Math.ceil(seat.getBoundingClientRect().height))
    if (height > 0) scroller.style.setProperty('--dsh-composer-height', `${height}px`)
    scroller.style.setProperty(
      '--dsh-conversation-viewport-height',
      `${scroller.clientHeight}px`,
    )
  }, [])
  const seatResizeRef = useCallback((seat: HTMLDivElement | null): void => {
    seatObserver.current?.disconnect()
    seatObserver.current = null
    seatElement.current = seat
    if (seat !== null) publishSeatMetrics(seat)
  }, [publishSeatMetrics])

  useLayoutEffect(() => {
    const seat = seatElement.current
    const scroller = seat?.parentElement ?? null
    if (seat === null || scroller === null) return
    publishSeatMetrics(seat)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      publishSeatMetrics(seat)
    })
    seatObserver.current?.disconnect()
    seatObserver.current = observer
    observer.observe(seat)
    observer.observe(scroller)
    return () => {
      observer.disconnect()
      if (seatObserver.current === observer) seatObserver.current = null
    }
  }, [sessionId, hero, pendingInteraction, phase, publishSeatMetrics])

  const sessionWorkspace = sessionId === undefined
    ? undefined
    : workspaces.items.find(workspace => workspace.sessionIds.includes(sessionId))
  const pendingWorkspace = workspaces.items.find(
    workspace => workspace.workspaceId === pendingWorkspaceId,
  )

  // Clear the pending pick once the session lands in it, or when the picked
  // workspace disappears from a ready list (deleted from the sidebar).
  useEffect(() => {
    if (pendingWorkspaceId === undefined) return
    if (sessionWorkspace?.workspaceId === pendingWorkspaceId
      || (workspaces.phase === 'ready' && pendingWorkspace === undefined)) {
      setPendingWorkspaceId(undefined)
    }
  }, [pendingWorkspaceId, sessionWorkspace?.workspaceId, workspaces.phase, pendingWorkspace])

  const zone: InputZone | undefined =
    session === undefined || inputState === undefined ? undefined : { session, input: inputState }

  // The chip is a selector; label resolution walks the flow top-down:
  //   1. a just-picked workspace (pending) → its title;
  //   2. cold start, no session yet → placeholder ("Choose workspace");
  //   3. the blank session's workspace is in the list → its title;
  //   4. list still loading → cwd folder name bridges so the title does not
  //      flash on refresh (empty cwd → placeholder);
  //   5. list ready but no owning workspace (deleted from the sidebar) →
  //      placeholder, never the deleted folder's name via cwd.
  // A title still automatic reads in the reader's language, matching the
  // sidebar row the same Workspace has there.
  const storedChipTitle = pendingWorkspace?.title
    ?? (sessionId === undefined
      ? undefined
      : sessionWorkspace?.title
        ?? (workspaces.phase === 'ready' || cwd === undefined || cwd === ''
          ? undefined
          : workspaceLabel(cwd)))
  const chipTitle = storedChipTitle === undefined
    ? undefined
    : workspaceDisplayTitle(storedChipTitle, t('workspace.defaultName'))

  const heroWorkspaceRow = (
    <div className={css.heroWorkspaceRow}>
      <WorkspaceChip
        buttonRef={pickerAnchor}
        label={chipTitle}
        menuOpen={pickerOpen}
        onClick={() => { setPickerOpen(open => !open) }}
        t={t}
      />
      {renderSlot('conversation.hero.workspace', {
        open: pickerOpen,
        anchorRef: pickerAnchor,
        selectedId: pendingWorkspaceId ?? sessionWorkspace?.workspaceId,
        onPick: (workspaceId) => {
          setPickerOpen(false)
          setPendingWorkspaceId(workspaceId)
          void selectWorkspace(workspaceId, openWorkspace).catch(() => {
            setPendingWorkspaceId(current => current === workspaceId ? undefined : current)
          })
        },
        onClose: () => { setPickerOpen(false) },
      })}
      {renderSlot('conversation.hero.agentPreset', {})}
      {sessionId === undefined ? null : <div className={css.heroOptions}>{renderSlot('conversation.hero.options', {})}</div>}
    </div>
  )

  // The placeholder chip ("Choose workspace") and the Workspace-trigger input travel
  // together: no workspace picked yet (cold start, no session at all), or a
  // blank session whose workspace vanished (deleted from the sidebar). The
  // bar is ONE session-maybe slot rendered unconditionally — inert is a prop,
  // not a different tree, so the textarea DOM survives the transition.
  const inert = sessionId === undefined || (hero && chipTitle === undefined)
  // A raised block is the same inert posture with the blocker's own reason:
  // one disabled textarea, never a second tree. The no-workspace state wins
  // when both hold — picking a workspace is the earlier prerequisite.
  const blocked = !inert && composerBlock !== undefined
  const inputBar = renderSlot('conversation.composer.bar', {
    variant: hero ? 'hero' : 'composer',
    ...(pendingInteraction !== undefined ? { pendingApproval: true } : {}),
    ...(inert
      ? {
        disabled: true,
        placeholder: t('placeholder.workspace'),
        workspacePickerOpen: pickerOpen,
        onRequestWorkspace: () => { setPickerOpen(true) },
      }
      : blocked
        // `blocked`, not `disabled`: the bar refuses input either way, but a
        // block keeps the model seat live because choosing a model is how the
        // user clears it.
        ? { blocked: composerBlock, placeholder: composerBlock.reason }
        : {}),
  })

  const composerBar = (
    <div className={clsx(css.composerStack, hero && css.composerHero)}>
      {hero && (
        <HeroShell t={t} renderSlot={renderSlot} workspace={chipTitle} sessionId={sessionId}
          {...(task === undefined ? {} : { task })} />
      )}
      {hero && (task === undefined || chipTitle === undefined) && heroWorkspaceRow}
      {zone !== undefined && renderSlot('conversation.input.dock', zone)}
      {inputBar}
      {hero && (task === undefined
        ? <HeroActions t={t} useSessions={useSessions} useSessionStatus={useSessionStatus}
          useWorkspaces={useWorkspaces} openRecent={openRecent}
          {...(!inert && inputActions !== undefined ? { setDraft: (text: string) => { inputActions.setDraft(text) } } : {})} />
        : <TaskSuggestions task={task} t={t}
          {...(!inert && !blocked && inputActions !== undefined
            ? { setDraft: (text: string) => { inputActions.setDraft(text) } }
            : {})} />)}
    </div>
  )

  const composer = renderSlotChain(
    'conversation.composer',
    { sessionId, session, pendingInteraction },
    { fallback: composerBar, fallbackOnly: sessionId === undefined, overlay: true },
  )

  // Sticky wraps the whole chain output (fallback + elected overlay), not
  // only `.composerStack`: overlay:true renders those as siblings, and sticky
  // on the fallback alone would leave a business-owned takeover at the content
  // end off-screen when the user is not pinned to the floor.
  const composerSeat = (
    <div ref={seatResizeRef} className={css.composerSeat} data-composer-seat="" data-conversation-region="composer">
      {composer}
    </div>
  )

  return (
    <div
      ref={setBody}
      className={clsx(css.body, props.variant === 'embedded' && css.embeddedBody)}
      data-conversation-content=""
      data-conversation-session={sessionId}
      data-conversation-region="chat"
      data-content-phase={phase}
    >
      <div className={css.scrollBody} data-conversation-scroll="">
        {sessionId === undefined ? null : <Views />}
        {composerSeat}
      </div>
      <WidthControls container={body} phase={phase} />
    </div>
  )
}
