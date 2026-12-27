import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { useContentMark } from '@moonweaveai/orsus-client-ui-primitives'
import type { WorkspaceId } from '@moonweaveai/orsus-workspace/types'
import { workspaceDisplayTitle } from '@moonweaveai/orsus-api-workspace-controller/default-workspace'
import type { ConversationContentProps, ConversationViewsProps, InputZone } from '../contract/slots.ts'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { HeroActions, HeroShell, TaskSuggestions, WorkspaceChip, workspaceLabel } from './EmptyHero.tsx'
import { ReadOnlyBanner } from './ReadOnlyBanner.tsx'
import css from './ConversationRoot.module.css'

/** The composer seat is small, so its whole subtree is followed. */
const SEAT_CONTENT = { subtree: true } as const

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
    useWorkspaces, useComposerBlock, useSessionUnavailable,
    renderSlot, renderSlotChain, useAccess, restoreSession,
    selectWorkspace, selectNoWorkspace, useUnfiledSession, openWorkspace, openRecent, inputActions, t, useFactorySlot,
  } = props
  const unfiledSessionId = useUnfiledSession(value => value.sessionId)
  const session = useSession(snapshot => snapshot)
  const unavailable = useSessionUnavailable(value => value) && sessionId === undefined
  const Views = useFactorySlot('views', ConversationSessionView)
  const WidthControls = useFactorySlot('widthControls', NoConversationWidthControls)
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  const pendingInteraction = useSessionStatus(snapshot => composerInteraction(snapshot, sessionId))
  const cwd = useSessions(s => sessionId === undefined ? undefined : s.byId[sessionId]?.cwd)
  const workspaces = useWorkspaces(s => s)
  const archived = sessionId !== undefined && workspaces.archivedSessionIds.includes(sessionId)
  const promptAllowed = useAccess('session/prompt')
  const readOnly = promptAllowed === false ? 'viewer' as const : archived ? 'archived' as const : undefined
  // A plugin this package cannot import (ui-model-selection) says this session cannot
  // send; its reason is already localized by whoever raised it.
  const composerBlock = useComposerBlock(block => block)
  const heroLanguage = props.useHeroLocale(locale => locale.active === 'zh' ? 'zh' : 'en')
  const task = props.emptyHero?.[heroLanguage]

  const [pickerOpen, setPickerOpen] = useState(false)
  const [pendingWorkspaceId, setPendingWorkspaceId] = useState<WorkspaceId | undefined>()
  const pickerAnchor = useRef<HTMLButtonElement | null>(null)

  // Publishes the two live measurements floating View chrome reads off the
  // scroll body: the seat's height as --dsw-composer-height, so controls clear
  // the composer as it grows, and the scrollport's own height as
  // --dsw-conversation-viewport-height, so a control can sit in the band the
  // seat leaves visible. Callback ref, not an effect; stable identity prevents
  // observer churn while the first blank session fills the resident body
  // outlet.
  const seatElement = useRef<HTMLDivElement | null>(null)
  const seatObserver = useRef<ResizeObserver | null>(null)
  const publishSeatMetrics = useCallback((seat: HTMLDivElement): void => {
    const scroller = seat.parentElement
    if (scroller === null) return
    const height = Math.max(seat.offsetHeight, Math.ceil(seat.getBoundingClientRect().height))
    if (height > 0) scroller.style.setProperty('--dsw-composer-height', `${height}px`)
    scroller.style.setProperty(
      '--dsw-conversation-viewport-height',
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

  // An approval card or an open trigger menu inside the seat changes how the seat lays out and stacks.
  useContentMark(seatElement, 'data-approval-open', '[data-approval-key]', SEAT_CONTENT)
  useContentMark(seatElement, 'data-trigger-open', '[data-trigger-menu]', SEAT_CONTENT)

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

  // Dock entries read the draft through their own `useInput`, so typing renders the input alone.
  const zone = useMemo<InputZone | undefined>(() => session === undefined ? undefined : { session }, [session])

  // The chip is a selector; label resolution walks the flow top-down:
  //   1. a just-picked workspace (pending) → its title;
  //   2. cold start, no session yet → placeholder ("Choose workspace");
  //   3. the blank session's workspace is in the list → its title;
  //   4. list still loading → cwd folder name bridges so the title does not
  //      flash on refresh (empty cwd → placeholder);
  //   5. list ready, membership of a just-created session not in it yet → the
  //      title of the listed workspace at its cwd;
  //   6. list ready but no such workspace (deleted from the sidebar) →
  //      placeholder, never the deleted folder's name via cwd.
  // A title still automatic reads in the reader's language, matching the
  // sidebar row the same Workspace has there.
  const noWorkspace = sessionId !== undefined && sessionId === unfiledSessionId
    && sessionWorkspace === undefined && pendingWorkspace === undefined
  const storedChipTitle = noWorkspace ? t('hero.noWorkspace') : pendingWorkspace?.title
    ?? (sessionId === undefined
      ? undefined
      : sessionWorkspace?.title
        ?? (cwd === undefined || cwd === ''
          ? undefined
          : workspaces.phase === 'ready'
            ? workspaces.items.find(workspace => workspace.path === cwd)?.title
            : workspaceLabel(cwd)))
  const chipTitle = storedChipTitle === undefined
    ? undefined
    : workspaceDisplayTitle(storedChipTitle, t('workspace.defaultName'))

  const showWorkspacePicker = hero && (task === undefined || chipTitle === undefined)
  const workspacePicker = showWorkspacePicker ? renderSlot('conversation.hero.workspace', {
    open: pickerOpen,
    anchorRef: pickerAnchor,
    selectedId: pendingWorkspaceId ?? sessionWorkspace?.workspaceId,
    noneSelected: noWorkspace,
    // A surface that opens Workspaces its own way has no route for a Session without one.
    onPickNone: selectNoWorkspace === undefined || openWorkspace !== undefined ? undefined : () => {
      setPickerOpen(false)
      setPendingWorkspaceId(undefined)
      // The Workspace notice reports a refused creation.
      void selectNoWorkspace().catch((reason: unknown) => { console.warn('new session failed:', reason) })
    },
    onPick: (workspaceId) => {
      setPickerOpen(false)
      setPendingWorkspaceId(workspaceId)
      void selectWorkspace(workspaceId, openWorkspace).catch(() => {
        setPendingWorkspaceId(current => current === workspaceId ? undefined : current)
      })
    },
    onClose: () => { setPickerOpen(false) },
  }) : null

  // The placeholder chip ("Choose workspace") and the Workspace-trigger input travel
  // together: no workspace picked yet (cold start, no session at all), or a
  // blank session whose workspace vanished (deleted from the sidebar). The
  // bar is ONE session-maybe slot rendered unconditionally — inert is a prop,
  // not a different tree, so the textarea DOM survives the transition.
  const inert = sessionId === undefined || (hero && chipTitle === undefined)
  // A raised block is the same inert posture with the blocker's own reason:
  // one disabled textarea, never a second tree. The no-workspace state wins
  // when both hold — picking a workspace is the earlier prerequisite.
  const block = readOnly === undefined
    ? composerBlock
    // An archived Session is read-only, so it offers no stop either.
    : { reason: t(readOnly === 'archived' ? 'placeholder.archived' : 'placeholder.viewer'), lockModel: true, lockStop: readOnly === 'archived' }
  const blocked = !inert && block !== undefined
  const inputBar = renderSlot('conversation.composer.bar', {
    variant: hero ? 'hero' : 'composer',
    workspacePickerOpen: pickerOpen,
    ...(pendingInteraction !== undefined ? { pendingApproval: true } : {}),
    ...(inert
      ? {
        disabled: true,
        placeholder: t('placeholder.workspace'),
        onRequestWorkspace: () => { setPickerOpen(true) },
      }
      : blocked
        // `blocked`, not `disabled`: the bar refuses input either way, but a
        // block keeps the model seat live because choosing a model is how the
        // user clears it.
        ? { blocked: block, placeholder: block.reason }
        : {}),
  })

  // The welcome content stands in the free space above the Composer; the Composer itself keeps the
  // place, width and controls it has during a running Session.
  const composerBar = (
    <div className={clsx(css.composerStack, hero && css.composerHero)}>
      {hero && (
        <div className={css.heroArea}>
          <div className={css.heroContent}>
            <HeroShell t={t} renderSlot={renderSlot} workspace={noWorkspace ? t('hero.currentFolder') : chipTitle} sessionId={sessionId}
              {...(task === undefined ? {} : { task })} />
            {showWorkspacePicker && (
              <div className={css.heroWorkspaceRow}>
                <WorkspaceChip buttonRef={pickerAnchor} label={chipTitle} menuOpen={pickerOpen}
                  onClick={() => { setPickerOpen(open => !open) }} t={t} />
                {workspacePicker}
                {renderSlot('conversation.hero.agentPreset', {})}
                {sessionId === undefined ? null : <div className={css.heroOptions}>{renderSlot('conversation.hero.options', {})}</div>}
              </div>
            )}
            {task === undefined
              ? <HeroActions t={t} useSessions={useSessions} useSessionStatus={useSessionStatus}
                useWorkspaces={useWorkspaces} openRecent={openRecent}
                {...(!inert && inputActions !== undefined ? { setDraft: (text: string) => { inputActions.setDraft(text) } } : {})} />
              : <TaskSuggestions task={task} t={t}
                {...(!inert && !blocked && inputActions !== undefined
                  ? { setDraft: (text: string) => { inputActions.setDraft(text) } }
                  : {})} />}
          </div>
        </div>
      )}
      {zone !== undefined && renderSlot('conversation.input.dock', zone)}
      {inputBar}
    </div>
  )

  const composer = renderSlotChain(
    'conversation.composer',
    { sessionId, session, pendingInteraction },
    {
      fallback: inert || blocked ? composerBar : props.composerFallback ?? composerBar,
      fallbackOnly: sessionId === undefined, overlay: true,
    },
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
        {sessionId !== undefined && readOnly !== undefined
          && (
            <ReadOnlyBanner
              kind={readOnly}
              restore={() => restoreSession(sessionId)}
              note={readOnly === 'archived' ? renderSlot('conversation.session.archivedNote', {}) : undefined}
              actions={readOnly === 'viewer' ? renderSlot('conversation.session.viewerActions', {}) : undefined}
              t={t}
            />
          )}
        {sessionId !== undefined && renderSlot('conversation.session.notice', {})}
        {sessionId !== undefined && <Views />}
        {unavailable ? renderSlot('conversation.unavailable', {}) : composerSeat}
      </div>
      <WidthControls container={body} phase={phase} />
    </div>
  )
}
