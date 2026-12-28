import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type ClipboardEvent, type KeyboardEvent, type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, AtSign, SquareTerminal, UserPlus } from 'lucide-react'
import { ErrorBar,
  Dialog, EntityChip, EntityEmbedCard, FileTypeIcon, IconChevronDownOutlineMedium, IconChevronDownOutlineRegular, IconCloseOutlineMedium,
  IconMessagesOutlineRegular, IconPanelRightOutlineRegular, IconPaperclipOutlineRegular, IconPinOutlineRegular,
  IconPersonalizationOutlineRegular, IconStopFillRegular, IconWarningTriangleOutlineRegular,
  IntelligentMarkdown, MarkdownDelegateProvider, Menu, kit,
  type MarkdownLabels, isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Badge, Button, EmptyState, IconButton, Skeleton } from './ui.ts'
import type { ShownMessage } from './notice.ts'
import type { ActOutcome, MessagesT } from './types.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from './entities.ts'
import type { CliMentionRow } from '@moonweaveai/orsus-client-ui-conversation/client'
import type { GroupWaveStepView } from '../kinds.ts'
import { dayKey, dayLabel, dmPeer, draftRecipients, hhmm, leadOf, personText, repliesOf, type Directory, isOpenHandoff } from './model.ts'
import { ConvFace, PersonAvatar } from './Faces.tsx'
import {
  EditBox, ElicitationGateCard, ExecutionTraceBar, LiveStreamBubble, messageMenu, MsgActions, MsgMarks, Reactions,
  renderTextWithMentions, Tomb, useMessageProse,
  isWaveActive, type CollabStepResponseInput,
} from './Msgx.tsx'
import { AttachPicker, MAX_ATTACHMENT_BYTES, SessionKindIcon, type DraftReference, type ReferenceSession } from './AttachPicker.tsx'
import type { CommsMessagesKey } from './locales.ts'
import { AttachmentCard, formatBytesSpaced, type AttachmentItem } from './Attachments.tsx'
import { failureText } from './failure.ts'
import { OutboxList, type Outbox, type SendFailure } from './outbox.tsx'
import { ThreadRows } from './ThreadRows.tsx'
import css from './Messages.module.css'

export { failureText, renderTextWithMentions }

/** Props of {@link ThreadHeader}. */
export interface ThreadHeaderProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  readonly detailsOpen: boolean
  readonly onDetails: () => void
  /** Number of pinned messages. */
  readonly pinned: number
  readonly onPins: () => void
  /** Opens group settings; a direct message has none. */
  readonly onSettings?: (() => void) | undefined
  readonly onEscalate?: (() => void) | undefined
  /** Opens the conversation list in the global sidebar. */
  readonly onOpenConversations?: (() => void) | undefined
}

/**
 * Opens the global list from an empty or active thread.
 * @param props - Localized label and shell navigation callback.
 * @returns The list button when navigation is available.
 */
export function ConversationsButton({ t, onOpenConversations }: Pick<ThreadHeaderProps, 't' | 'onOpenConversations'>) {
  return onOpenConversations === undefined
    ? null
    : <IconButton icon={IconMessagesOutlineRegular} label={t('openConversations')} onClick={onOpenConversations} />
}

/**
 * Thread header: face, name, subtitle, pinned count, escalate, group settings and details toggle.
 * @param props - conversation, viewer and callbacks.
 * @returns the header.
 */
export function ThreadHeader({
  t, dir, self, group, detailsOpen, onDetails, pinned, onPins, onSettings, onEscalate, onOpenConversations,
}: ThreadHeaderProps) {
  const peer = dmPeer(group, self)
  const name = peer !== undefined ? dir.name(peer) : group.name
  const person = peer === undefined ? undefined : dir.person(peer)
  const subtitle = group.kind === 'group'
    ? t('membersLeads', { length: group.members.filter(id => id !== self).length, p2: dir.name(leadOf(group)) })
    : [personText(person, 'title'), peerAvailability(t, dir, group, peer)].filter(Boolean).join(' · ')
  return (
    <header className={css.th} data-window-drag>
      <div className={css.thLead}>
        <ConversationsButton t={t} onOpenConversations={onOpenConversations} />
        <span className={css.thFace}><ConvFace group={group} dir={dir} self={self} large /></span>
        <div className={`${css.grow} ${css.col}`} style={{ gap: 1 }}>
          <div className={css.ttl}>
            <span className={css.trunc}>{name}</span>
          </div>
          {subtitle !== '' && <div className={`${css.sub} ${css.trunc}`}>{subtitle}</div>}
        </div>
      </div>
      <div className={css.thActions}>
        {pinned > 0 && (
          <Button size="xs" variant="ghost" onClick={onPins} aria-label={t('pinned2', { pinned })}>
            <IconPinOutlineRegular size={12} />{t('pinned2', { pinned })}
          </Button>
        )}
        {onEscalate !== undefined && <IconButton icon={SquareTerminal} label={t('openAsWorkSession')} onClick={onEscalate} />}
        {onSettings !== undefined && <IconButton icon={IconPersonalizationOutlineRegular} label={t('settings')} onClick={onSettings} />}
      </div>
      <span data-page-panel-toggle="">
        <IconButton icon={IconPanelRightOutlineRegular} label={t('details')} pressed={detailsOpen} onClick={onDetails} />
      </span>
    </header>
  )
}

const BUS_ACT_KEYS: Readonly<Record<string, CommsMessagesKey>> = {
  inform: 'busAct.inform', request: 'busAct.request', accept: 'busAct.accept', reject: 'busAct.reject', handoff: 'busAct.handoff',
  cfp: 'busAct.cfp', bid: 'busAct.bid', award: 'busAct.award', escalate: 'busAct.escalate', meeting: 'busAct.meeting',
}

/** Name of a bus act in the reader's language; an act this client does not know keeps its own name. */
function actLabel(t: MessagesT, act: string): string {
  const key = BUS_ACT_KEYS[act]
  return key === undefined ? act : t(key)
}

function peerAvailability(t: MessagesT, dir: Directory, group: GroupEntity, peer: string | undefined): string {
  if (peer === undefined || dir.human(peer)) return ''
  const person = dir.person(peer)
  if (person?.status === 'retired' || group.readOnly) return t('retired')
  if (person?.paused === true) return t('paused')
  return ''
}

/** Props of {@link ThreadBody}. */
export interface ThreadBodyProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  /** Top-level messages, oldest first. */
  readonly messages: readonly MessageEntity[]
  /** Every cached message, for thread replies. */
  readonly all: readonly MessageEntity[]
  /** Set while the messages have not arrived, so the thread is not read as empty. */
  readonly pending?: 'loading' | 'failed' | undefined
  /** Id of the message being edited. */
  readonly editing: string | undefined
  /** Id of a message momentarily highlighted after a deep-link jump. */
  readonly highlightedMessageId?: string | undefined
  /** Group agents waiting on the viewer; the strip names the first and counts the rest. */
  readonly needing: readonly string[]
  /** Open the direct message of one waiting agent. */
  readonly onOpenNeed: (agent: string) => void
  /** The agent of this direct message and what it waits for, when it waits for the viewer. */
  readonly directNeed?: { readonly agent: string; readonly title: string | undefined } | undefined
  /** The member is a viewer of the Space: messages read, with no way to change them. */
  readonly viewer?: boolean | undefined
  readonly onReact: (id: string, emoji: string) => void
  readonly onPin: (message: MessageEntity) => void
  readonly onEdit: (id: string) => void
  readonly onQuote: (text: string) => void
  /** Opens the forward dialog for a message. */
  readonly onForward?: ((message: MessageEntity) => void) | undefined
  /** Opens the task dialog for a message. */
  readonly onTask?: ((message: MessageEntity) => void) | undefined
  /**
   * Opens the conversation's work session from one message, or a new one when `fresh`; absent when work sessions
   * cannot be opened.
   */
  readonly onStartSession?: ((message: MessageEntity, fresh?: boolean) => void) | undefined
  readonly onSaveEdit: (id: string, text: string) => void
  readonly onCancelEdit: () => void
  /** Delete one message: for everybody when the reader may, otherwise from their own view. */
  readonly onDelete: (id: string) => void
  /** Messages picked while the reader selects several; absent outside selection. */
  readonly selection?: ReadonlySet<string> | undefined
  /** Start selecting with one message, or pick and unpick it while selecting. */
  readonly onSelectMessage?: ((id: string) => void) | undefined
  readonly onRestore: (id: string) => void
  readonly onThread: (id: string) => void
  readonly onStopHandoff?: (threadId: string) => void
  /** Let one capped thread continue; offered only while the handoff says a grant still fits. */
  readonly onAllowHandoffs?: (threadId: string) => void
  /** Submit a human response to an open `input-required` collaboration wave step. */
  readonly onRespondCollabStep?: ((input: CollabStepResponseInput) => Promise<ActOutcome> | void) | undefined
  /** Jump to a linked user-visible Work Session from an Agent execution trace bar. */
  readonly onOpenWorkSession?: ((sessionId: string, options?: { readonly turnSeq?: number }) => void) | undefined
  /** Populate or submit a follow-up prompt triggered by an interactive Markdown action widget. */
  readonly onActionPrompt?: ((prompt: string) => void) | undefined
  /** Open an external HTTP(S) URL clicked inside a Comms Markdown message. */
  readonly onOpenExternalUrl?: ((url: string) => void) | undefined
  /** Open a local file path clicked inside a Comms Markdown message. */
  readonly onOpenLocalFile?: ((path: string) => void) | undefined
  /** Open the session behind a session reference. */
  readonly onOpenReference?: ((id: string) => void) | undefined
  /** Own messages the Host has not answered for, drawn after the stored ones. */
  readonly outbox?: Outbox | undefined
}

function deletesForAll({ group, self, viewer }: ThreadBodyProps, message: MessageEntity): boolean {
  return viewer !== true && !message.card && (message.from === self || (group.kind === 'group' && group.by === self))
}

/** One message with a checkbox beside it while several are being picked. */
function Selectable({ t, id, selection, onSelect, children }: {
  readonly t: MessagesT
  readonly id: string
  readonly selection: ReadonlySet<string> | undefined
  readonly onSelect: ((id: string) => void) | undefined
  readonly children: ReactNode
}) {
  if (selection === undefined) return children
  return (
    <label className={css.selectRow} data-selected={selection.has(id) || undefined}>
      <input type="checkbox" checked={selection.has(id)} aria-label={t('selectMessage')} onChange={() => { onSelect?.(id) }} />
      <span className={css.grow}>{children}</span>
    </label>
  )
}

/** Messages rendered before the reader asks for earlier ones. */
const EARLIER_PAGE = 200

/**
 * Scrollable message list of one conversation.
 * @param props - messages, edit state and per-message callbacks.
 * @returns the strip and the message list.
 */
export function ThreadBody(props: ThreadBodyProps) {
  const {
    t, dir, self, group, messages, all, needing, directNeed, onOpenNeed, onStopHandoff, onAllowHandoffs, onRespondCollabStep,
    onOpenWorkSession, onActionPrompt, onOpenExternalUrl, onOpenLocalFile,
  } = props
  const handleExternalLink = useCallback((url: string): void => {
    if (onOpenExternalUrl !== undefined) onOpenExternalUrl(url)
    else window.open(url, '_blank', 'noopener,noreferrer')
  }, [onOpenExternalUrl])
  const handleOpenFile = useCallback((path: string): void => {
    onOpenLocalFile?.(path)
  }, [onOpenLocalFile])
  const { mdLabels, renderMentions } = useMessageProse(t, dir)
  const [waiting] = needing
  const [limit, setLimit] = useState(EARLIER_PAGE)
  // What this viewer pressed, so the banner can confirm it once the record shows the result.
  const [pressed, setPressed] = useState<ReadonlyMap<string, 'allow' | 'take'>>(new Map())
  const press = (threadId: string, what: 'allow' | 'take') => { setPressed(held => new Map(held).set(threadId, what)) }
  const listed = group.handoffs ?? []
  const capped = listed.filter(handoff => handoff.state === 'capped').at(-1)
  const taken = capped === undefined && listed.some(handoff => pressed.get(handoff.threadId) === 'take' && handoff.state === 'stopped')
  const allowed = capped !== undefined ? undefined
    : listed.filter(handoff => handoff.granted > 0 && (isOpenHandoff(handoff) || pressed.get(handoff.threadId) === 'allow')).at(-1)
  const activeHandoffs = (group.handoffs ?? []).filter(isOpenHandoff)
  // A jump to an older message keeps it and everything after it in the thread.
  const target = props.highlightedMessageId === undefined ? -1 : messages.findIndex(row => row.id === props.highlightedMessageId)
  if (target >= 0 && messages.length - target > limit) setLimit(messages.length - target)
  const shownMessages = messages.slice(-limit)
  // What the reader just sent is shown, wherever they had scrolled to.
  const scroller = useRef<HTMLDivElement>(null)
  const sending = props.outbox?.items.filter(item => item.message.conv === group.id && item.message.replyTo === undefined).length ?? 0
  const sent = useRef({ conv: group.id, count: sending })
  useLayoutEffect(() => {
    const element = scroller.current
    if (element !== null && sent.current.conv === group.id && sending > sent.current.count) element.scrollTop = element.scrollHeight
    sent.current = { conv: group.id, count: sending }
  }, [group.id, sending])
  const menuFor = (target: HTMLElement): kit.MenuEntry[] => {
    // Inputs and shared excerpts keep the browser's copy menu.
    if (target.closest('textarea,input,[contenteditable],[data-session-excerpt]') !== null) return []
    const id = target.closest<HTMLElement>('[data-mid]')?.dataset['mid']
    const message = shownMessages.find(row => row.id === id && !row.deleted)
    if (message === undefined) return []
    const viewer = props.viewer === true
    const { onQuote, onTask, onStartSession } = props
    return messageMenu({
      t, text: message.text,
      onQuote: viewer ? undefined : () => { onQuote(message.text) },
      onDelete: viewer || message.card ? undefined : () => { props.onDelete(message.id) },
      forAll: deletesForAll(props, message),
      onSelectMessage: viewer || props.onSelectMessage === undefined ? undefined : () => { props.onSelectMessage?.(message.id) },
      onTask: viewer || onTask === undefined ? undefined : () => { onTask(message) },
      onSession: viewer || onStartSession === undefined ? undefined : () => { onStartSession(message) },
      onNewSession: viewer || onStartSession === undefined ? undefined : () => { onStartSession(message, true) },
    })
  }
  const typingAgents = (group.typingAgents ?? []).filter(id => id !== self)
  const visibleActivities = (group.liveActivities ?? []).filter(activity =>
    activity.agentId !== self
    && (
      (activity.partialText !== undefined && activity.partialText !== '')
      || activity.phase === 'streaming'
      || activity.phase === 'tool'
      || activity.phase === 'thinking'
      || activity.phase === 'planning'
    ))
  const streamedAgentIds = new Set(visibleActivities.map(activity => activity.agentId))
  const remainingTyping = typingAgents.filter(id => !streamedAgentIds.has(id))
  const activeWave = isWaveActive(group.activeWave) ? group.activeWave : undefined
  const openElicitationSteps = activeWave === undefined
    ? []
    : activeWave.steps.filter(step => step.status === 'input-required')
  const matchedStepIds = new Set<string>()
  const elicitationByMessage = new Map<string, readonly GroupWaveStepView[]>()
  if (openElicitationSteps.length > 0) {
    for (const message of messages) {
      const matched: GroupWaveStepView[] = []
      for (const ref of (message.refs as MessageEntity['refs'] | undefined) ?? []) {
        if (!ref.id.startsWith('elicitation:')) continue
        const suffix = ref.id.slice('elicitation:'.length)
        const found = openElicitationSteps.find(step =>
          !matchedStepIds.has(step.stepId)
          && (step.stepId === suffix || suffix.endsWith(`:${step.stepId}`)))
        if (found !== undefined) {
          matchedStepIds.add(found.stepId)
          matched.push(found)
        }
      }
      if (matched.length > 0) elicitationByMessage.set(message.id, matched)
    }
  }
  const trailingElicitationSteps = openElicitationSteps.filter(step => !matchedStepIds.has(step.stepId))
  return (
    <>
      {directNeed !== undefined && (
        <a className={css.needLink} href="#/inbox">
          <PersonAvatar dir={dir} id={directNeed.agent} size={16} />
          <span className={`${css.grow} ${css.trunc}`}>{directNeed.title ?? t('waitingForYou')}</span>
          <span className={`${css.caption} ${css.c3}`}>{t('decideInInbox')}</span>
        </a>
      )}
      {(waiting !== undefined || activeHandoffs.length > 0) && (
        <div className={css.strip} role="status" aria-live="polite">
          {activeHandoffs.map(handoff => (
            <span key={handoff.threadId} className={css.handoffRow}>
              <PersonAvatar dir={dir} id={handoff.from} size={18} live={false} />
              <span>→</span>
              <PersonAvatar dir={dir} id={handoff.to} size={18} state={handoff.state === 'working' ? 'working' : undefined} live={handoff.state === 'working'} />
              <span>{t('handoffHops', { n: handoff.hops })}</span>
              {onStopHandoff !== undefined && (
                <IconButton icon={IconStopFillRegular} size="xs" label={t('stopHandoff')}
                  onClick={() => { onStopHandoff(handoff.threadId) }} />
              )}
            </span>
          ))}
          {waiting !== undefined && (
            <Button size="xs" variant="ghost" onClick={() => { onOpenNeed(waiting) }}
              aria-label={t('needsYouOpenDm', { p1: dir.name(waiting) })}>
              <span className={css.dot} data-v="warning" />
              {needing.length > 1 ? t('needYouMany', { p1: dir.name(waiting), count: needing.length, others: needing.length - 1 }) : t('needsYou2', { p1: dir.name(waiting) })}
              <span className={css.c3}> · {t('openDm')}</span>
            </Button>
          )}
        </div>
      )}
      <div className={css.scroll} data-thread-scroll ref={scroller}>
        <div className={css.chat}>
          {group.readOnly && <div className={css.tomb}>{t('readOnlyHistoryAMember')}</div>}
          {(group.sessionLinks ?? []).filter(link => isUserWorkSessionId(link.sessionId)).map(link => (
            <div key={link.sessionId} className={css.handoffRow}>
              <span className={css.c3}>{t('linkedSession')}</span>
              <EntityChip kind="session" id={link.sessionId} size="sm" label={t('entity.sessionFallback')} />
            </div>
          ))}
          <MarkdownDelegateProvider
            openExternalLink={handleExternalLink}
            openFile={handleOpenFile}
            {...(onActionPrompt === undefined ? {} : { onActionPrompt })}
          >
            {messages.length > limit && (
              <div className={css.earlier} role="status">
                <span className={css.grow}>{t('earlierMessages', { count: messages.length - limit })}</span>
                <Button size="xs" onClick={() => { setLimit(limit + EARLIER_PAGE) }}>{t('loadEarlier')}</Button>
              </div>
            )}
            <kit.ContextMenu items={menuFor} width={264}>
              <ThreadRows key={group.id} messages={shownMessages} highlighted={props.highlightedMessageId} editing={props.editing}
                render={(message, index) => {
                  const attachedSteps = elicitationByMessage.get(message.id)
                  const prevMessage = index > 0 ? shownMessages[index - 1] : undefined
                  const showDay = prevMessage === undefined || dayKey(prevMessage.at) !== dayKey(message.at)
                  return (
                    <>
                      {showDay && <div className={css.day}>{dayLabel(t, message.at)}</div>}
                      <Selectable t={t} id={message.id} selection={message.deleted || message.card ? undefined : props.selection}
                        onSelect={props.onSelectMessage}>
                        <Bubble
                          {...props}
                          message={message}
                          replies={repliesOf(all, message.id)}
                          mine={message.from === self}
                          highlighted={props.highlightedMessageId === message.id}
                        />
                      </Selectable>
                      {activeWave !== undefined && attachedSteps !== undefined && attachedSteps.map(step => (
                        <ElicitationGateCard
                          key={`${activeWave.waveId}:${step.stepId}`}
                          t={t}
                          dir={dir}
                          waveId={activeWave.waveId}
                          step={step}
                          onRespond={onRespondCollabStep}
                        />
                      ))}
                    </>
                  )
                }} />
            </kit.ContextMenu>
            {activeWave !== undefined && trailingElicitationSteps.map(step => (
              <ElicitationGateCard
                key={`${activeWave.waveId}:${step.stepId}`}
                t={t}
                dir={dir}
                waveId={activeWave.waveId}
                step={step}
                onRespond={onRespondCollabStep}
              />
            ))}
            {visibleActivities.map(activity => (
              <LiveStreamBubble
                key={activity.agentId}
                t={t}
                dir={dir}
                activity={activity}
                mdLabels={mdLabels}
                renderMentions={renderMentions}
                onOpenWorkSession={onOpenWorkSession}
              />
            ))}
          </MarkdownDelegateProvider>
          {capped !== undefined && (
            <div className={css.capBanner} role="status">
              <IconWarningTriangleOutlineRegular size={16} />
              <span className={`${css.grow} ${css.col}`}>
                <span className={`${css.ui} ${css.c1}`}>{t('handoffLimitReached', { cap: capped.cap, name: dir.name(capped.from) })}</span>
                <span className={`${css.caption} ${css.c3}`}>{t('handoffChain', { chain: `${dir.name(capped.from)} → ${dir.name(capped.to)}` })}</span>
                {capped.grantable === 0 && capped.cap >= capped.ceiling && (
                  <span className={`${css.caption} ${css.c3}`}>{t('handoffAtCeiling', { cap: capped.ceiling })}</span>
                )}
              </span>
              {onAllowHandoffs !== undefined && capped.grantable > 0 && (
                <Button size="xs" variant="outline" onClick={() => { press(capped.threadId, 'allow'); onAllowHandoffs(capped.threadId) }}>{t('allowMoreHandoffs', { count: capped.grantable })}</Button>
              )}
              {onStopHandoff !== undefined && (
                <Button size="xs" variant="ghost" onClick={() => { press(capped.threadId, 'take'); onStopHandoff(capped.threadId) }}>{t('takeOver')}</Button>
              )}
            </div>
          )}
          {allowed !== undefined && (
            <div className={css.capBanner} role="status">
              <IconWarningTriangleOutlineRegular size={16} />
              <span className={`${css.grow} ${css.ui} ${css.c1}`}>{t('handoffsAllowed', { count: allowed.granted })}</span>
            </div>
          )}
          {taken && <div className={css.capBanner} role="status">{t('handoffTaken')}</div>}
          {remainingTyping.length > 0 && (
            <div className={css.runRow} role="status" aria-live="polite" data-testid="typing-indicator">
              {remainingTyping.slice(0, 2).map(id => (
                <PersonAvatar key={id} dir={dir} id={id} size={22} state="thinking" live />
              ))}
              <span className={css.dot} data-v="info" />
              <span>{t('agentsThinking', { names: remainingTyping.map(id => dir.name(id)).join(t('copy')) })}</span>
            </div>
          )}
          {props.outbox !== undefined && (
            <OutboxList t={t} outbox={props.outbox} conv={group.id} scope={conversationScope(self, group)}
              disabled={group.readOnly || props.viewer === true} />
          )}
          {props.pending === 'loading' && (
            <div className={`${css.col} ${css.gap1}`} role="status" aria-busy="true" aria-label={t('loadingMessages')}>
              <Skeleton width="72%" height={14} delayMs={0} />
              <Skeleton width="56%" height={14} delayMs={0} />
            </div>
          )}
          {props.pending === undefined && messages.length === 0
            && !(props.outbox?.items.some(item => item.message.conv === group.id && item.message.replyTo === undefined) ?? false)
            && remainingTyping.length === 0
            && visibleActivities.length === 0
            && openElicitationSteps.length === 0
            && (
              <div className={css.emptyThread} role="status">
                <EmptyState compact illustration="messages" title={t('noMessagesYet')} />
              </div>
            )}
        </div>
      </div>
    </>
  )
}

interface BubbleProps extends ThreadBodyProps {
  readonly message: MessageEntity
  readonly replies: readonly MessageEntity[]
  readonly mine: boolean
  readonly highlighted?: boolean | undefined
}

function isUserWorkSessionId(sessionId: string): boolean {
  const trimmed = sessionId.trim()
  return trimmed !== '' && !trimmed.startsWith('resident-')
}

function messageAttachmentsOf(message: MessageEntity): readonly AttachmentItem[] {
  const attachments = (message.attachments as MessageEntity['attachments'] | undefined) ?? []
  if (attachments.length > 0) return attachments
  return ((message.files as MessageEntity['files'] | undefined) ?? []).map(f => ({ name: f.name, mediaType: f.mediaType, size: 0 }))
}

function plainExcerpt(excerpt: string) {
  const first = excerpt.indexOf('\n')
  if (first > 0 && excerpt[first + 1] === '\n') {
    return { title: excerpt.slice(0, first), content: excerpt.slice(first + 2) }
  }
  return { title: undefined, content: excerpt }
}

// Supplied offsets take precedence, including malformed metadata that must fall back to plain text.
function excerptPresentation(t: MessagesT, excerpt: string, offsets?: readonly number[]) {
  const first = offsets?.[0]
  if (offsets === undefined || first === undefined) return plainExcerpt(excerpt)
  const turns: ReactNode[] = []
  for (const [index, start] of offsets.entries()) {
    const next = offsets[index + 1]
    const end = next === undefined ? excerpt.length : next - 2
    if (!Number.isSafeInteger(start) || start < 0 || end <= start || end > excerpt.length
      || (start !== 0 && (start < 3 || excerpt.slice(start - 2, start) !== '\n\n'))) return plainExcerpt(excerpt)
    const role = excerpt.startsWith('user\n', start) ? 'user' : excerpt.startsWith('assistant\n', start) ? 'assistant' : undefined
    if (role === undefined || start + role.length + 1 >= end) return plainExcerpt(excerpt)
    turns.push(
      <div key={start} className={css.excerptTurn}>
        <span className={css.excerptRole}>{t(role === 'user' ? 'excerptUser' : 'excerptAssistant')}</span>
        <div>{excerpt.slice(start + role.length + 1, end)}</div>
      </div>,
    )
  }
  return { title: first === 0 ? undefined : excerpt.slice(0, first - 2), content: turns }
}

// Only historical session references with a title and one complete single-line exchange qualify.
function legacyExchange(excerpt: string): readonly number[] | undefined {
  const lines = excerpt.split('\n', 8)
  if (lines.length !== 7 || lines[1] !== '' || lines[2] !== 'user' || lines[4] !== '' || lines[5] !== 'assistant') return
  const [title, , , question, , , answer] = lines
  if (!title?.trim() || !question?.trim() || !answer?.trim()
    || title !== title.trim() || question !== question.trim() || answer !== answer.trim()) return
  return [title.length + 2, excerpt.length - answer.length - 'assistant\n'.length]
}

function LegacyExchange({ t, original, children }: { t: MessagesT; original: string; children: ReactNode }) {
  const [raw, setRaw] = useState(false)
  return (
    <>
      {raw ? <div>{original}</div> : children}
      <Button size="xs" variant="ghost" onClick={() => { setRaw(!raw) }}>
        {t(raw ? 'excerptFormatted' : 'excerptOriginal')}
      </Button>
    </>
  )
}

function renderMessageAttachmentsAndRefs(t: MessagesT, message: MessageEntity, onOpenReference?: (id: string) => void): {
  readonly hasExtra: boolean
  readonly hasExcerpt: boolean
  readonly node: ReactNode
} {
  const files = messageAttachmentsOf(message)
  const entityRefs = ((message.refs as MessageEntity['refs'] | undefined) ?? []).filter(
    ref => ref.id.trim() !== '' && !ref.id.startsWith('elicitation:'),
  )
  const docRefs = entityRefs.filter(ref => ref.kind === 'page' || ref.kind === 'doc')
  const sessionRefs = entityRefs.filter(ref => ref.kind === 'session')
  const inlineRefs = entityRefs.filter(ref => ref.kind !== 'page' && ref.kind !== 'doc' && ref.kind !== 'session')
  const hasExtra = sessionRefs.length > 0 || docRefs.length > 0 || inlineRefs.length > 0 || files.length > 0
  return {
    hasExtra,
    hasExcerpt: sessionRefs.some(ref => !!ref.excerpt),
    node: hasExtra
      ? (
        <>
          {docRefs.length > 0 && (
            <div className={css.spaceRefList}>
              {docRefs.map(ref => (
                <EntityEmbedCard
                  key={`${ref.kind}:${ref.id}`}
                  kind="doc"
                  id={ref.id}
                  label={t('spaceDocument')}
                />
              ))}
            </div>
          )}
          {sessionRefs.map((ref) => {
            const excerpt = ref.excerpt ?? ''
            const legacy = ref.excerptRoleOffsets === undefined ? legacyExchange(excerpt) : undefined
            const { title: heading, content } = excerptPresentation(t, excerpt, ref.excerptRoleOffsets ?? legacy)
            const title = heading || t('entity.sessionFallback')
            const label = (
              <>
                <SessionKindIcon id={ref.id} size={14} />
                {onOpenReference === undefined
                  ? <span className={css.trunc} title={title}>{title}</span>
                  : (
                    <button type="button" className={`${css.refName} ${css.trunc}`} title={t('openSession')}
                      onClick={(event) => { event.preventDefault(); onOpenReference(ref.id) }}>{title}</button>
                  )}
              </>
            )
            if (!ref.excerpt) return <span key={ref.id} className={css.sessionLabel}>{label}</span>
            return (
              <details key={ref.id} className={css.sessionDisclosure} data-session-excerpt="">
                <summary className={css.sessionLabel}>
                  {label}
                  <IconChevronDownOutlineRegular size={14} aria-hidden="true" className={css.chev} />
                </summary>
                <div className={css.sessionExcerpt}>
                  {legacy === undefined ? content : <LegacyExchange t={t} original={excerpt}>{content}</LegacyExchange>}
                </div>
              </details>
            )
          })}
          {inlineRefs.length > 0 && (
            <div className={css.fileRow}>
              {inlineRefs.map(ref => (
                <EntityChip
                  key={`${ref.kind}:${ref.id}`}
                  kind={ref.kind}
                  id={ref.id}
                  size="sm"
                />
              ))}
            </div>
          )}
          {files.length > 0 && (
            <div className={css.attachGrid}>
              {files.map(file => <AttachmentCard key={file.id ?? file.name} t={t} messageId={message.id} file={file} />)}
            </div>
          )}
        </>
      )
      : null,
  }
}

function renderMessageContent(
  t: MessagesT,
  dir: Directory,
  message: MessageEntity,
  mdLabels: MarkdownLabels,
  renderMentions: (text: string) => ReactNode,
  onOpenWorkSession?: ((sessionId: string, options?: { readonly turnSeq?: number }) => void),
  onOpenReference?: (id: string) => void,
): ReactNode {
  const { node: attachmentsNode } = renderMessageAttachmentsAndRefs(t, message, onOpenReference)
  const { cause } = message as ShownMessage
  const isAgentMessage = !dir.human(message.from)
  const explicitTraceSteps = message.traceSteps ?? []
  const legacyRunSteps = isAgentMessage && explicitTraceSteps.length === 0
    ? ((message.runs) ?? [])
      .filter(run => isUserWorkSessionId(run.sessionId))
      .map(run => ({ tool: dir.name(run.resident), workSessionId: run.sessionId }))
    : []
  const traceSteps = isAgentMessage
    ? (explicitTraceSteps.length > 0 ? explicitTraceSteps : legacyRunSteps)
    : []
  return (
    <>
      {message.handoff !== undefined && (
        <div className={css.handoffRow}>
          {message.handoff.from !== undefined && <PersonAvatar dir={dir} id={message.handoff.from} size={18} />}
          {message.handoff.from !== undefined && message.handoff.to !== undefined && <span>→</span>}
          {message.handoff.to !== undefined && <PersonAvatar dir={dir} id={message.handoff.to} size={18} />}
          {message.handoff.act !== undefined && <Badge>{actLabel(t, message.handoff.act)}</Badge>}
        </div>
      )}
      {traceSteps.length > 0 && (
        <ExecutionTraceBar t={t} dir={dir} steps={traceSteps} onOpenWorkSession={onOpenWorkSession} />
      )}
      <div className={css.prose}>
        <IntelligentMarkdown text={message.text} labels={mdLabels} renderInlineText={renderMentions} />
      </div>
      {cause !== undefined && <details className={css.cause}><summary>{t('turnNotice.cause')}</summary>{cause}</details>}
      {attachmentsNode}
    </>
  )
}

function Bubble(props: BubbleProps) {
  const {
    t, dir, self, message, replies, mine, highlighted, editing, onReact, onPin, onEdit, onSaveEdit, onForward,
  } = props
  const { onCancelEdit, onDelete, onRestore, onThread, onOpenWorkSession } = props
  const { mdLabels, renderMentions } = useMessageProse(t, dir)
  const canDelete = props.viewer !== true && !message.card
  if (message.deleted) return <Tomb t={t} onRestore={!canDelete ? undefined : () => { onRestore(message.id) }} />
  const actions = (author?: string) => (
    <MsgActions t={t} message={message} readOnly={props.viewer} mine={mine} {...(author === undefined ? {} : { author })}
      onReact={(emoji) => { onReact(message.id, emoji) }} onThread={() => { onThread(message.id) }}
      onPin={() => { onPin(message) }} onEdit={() => { onEdit(message.id) }}
      onDelete={canDelete ? () => { onDelete(message.id) } : undefined}
      forAll={deletesForAll(props, message)}
      onSelectMessage={canDelete && props.onSelectMessage !== undefined ? () => { props.onSelectMessage?.(message.id) } : undefined}
      onForward={onForward === undefined ? undefined : () => { onForward(message) }} />
  )
  const reactions = (
    <Reactions t={t} dir={dir} self={self} message={message} replies={replies}
      onToggle={(emoji) => { onReact(message.id, emoji) }}
      locked={props.viewer === true ? t('viewerCannotSend') : undefined}
      onOpenThread={() => { onThread(message.id) }} />
  )
  if (mine) {
    const editingThis = editing === message.id
    const { hasExtra, hasExcerpt, node: attachmentsNode } = renderMessageAttachmentsAndRefs(t, message, props.onOpenReference)
    // The stand-in text of a message that carries only references repeats what the references already show.
    const prefix = t('referenceLine', { name: '' })
    const standIn = (message.refs as MessageEntity['refs'] | undefined)?.length
      && message.text.split('\n').every(line => line.startsWith(prefix))
    const showBubble = !hasExtra || (message.text.trim() !== '' && !standIn)
    const bubble = showBubble && (
      <div className={css.bubble}>
        <IntelligentMarkdown text={message.text} labels={mdLabels} renderInlineText={renderMentions} />
      </div>
    )
    const actionsBesideBubble = showBubble && hasExcerpt
    return (
      <div className={`${css.msg} ${css.msgUser}`} data-mid={message.id}
        data-has-session-disclosure={!editingThis && hasExcerpt ? '' : undefined}
        data-highlighted={highlighted ? 'true' : undefined} tabIndex={0}>
        {editingThis
          ? <EditBox t={t} dir={dir} initial={message.text} onSave={(text) => { onSaveEdit(message.id, text) }} onCancel={onCancelEdit} />
          : (
            <div className={css.userCol}>
              {actionsBesideBubble ? <div className={css.excerptLead}>{bubble}{actions()}</div> : bubble}
              {attachmentsNode}
              <MsgMarks t={t} dir={dir} message={message} />
              {reactions}
            </div>
          )}
        {!editingThis && !actionsBesideBubble && actions()}
      </div>
    )
  }
  return (
    <div className={css.msg} data-mid={message.id} data-highlighted={highlighted ? 'true' : undefined} tabIndex={0}>
      <PersonAvatar dir={dir} id={message.from} size={28} live={false} />
      <div className={css.msgBody}>
        <div className={css.msgMeta}>
          <span className={`${css.ui} ${css.c1}`}>{dir.name(message.from)}</span>
          <span className={`${css.caption} ${css.c3}`}>{hhmm(message.at)}</span>
          <MsgMarks t={t} dir={dir} message={message} />
        </div>
        {renderMessageContent(t, dir, message, mdLabels, renderMentions, onOpenWorkSession, props.onOpenReference)}
        {reactions}
      </div>
      {actions(dir.human(message.from) ? undefined : dir.name(message.from))}
    </div>
  )
}

/** Props of {@link ThreadComposer}. */
export interface ThreadComposerProps {
  readonly t: MessagesT
  /** The connection is lost: the draft stays editable and cannot be sent. */
  readonly offline?: boolean | undefined
  /** The signed-in member may only read, so the composer takes nothing. */
  readonly viewer?: boolean | undefined
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  /** Send a message; `route` is the agent list chosen to answer, absent for automatic routing. */
  readonly onSend: (
    conv: string, text: string, route?: readonly string[], files?: readonly ComposerFile[], refs?: readonly DraftReference[],
    requestId?: string,
  ) => Promise<ActOutcome>
  /** Open the session behind a session reference. */
  readonly onOpenReference?: ((id: string) => void) | undefined
  /** Messages on their way; the thread draws them until the Host has them. */
  readonly outbox: Outbox
  /** Read the exact excerpt before allowing attachment. */
  readonly onPreviewSession?: (id: string) => Promise<ActOutcome>
  readonly loadSessions?: (() => Promise<ActOutcome>) | undefined
  /** Open work sessions the reference picker can name. */
  readonly sessions?: readonly ReferenceSession[]
  /** Workspace files offered by the reference picker. */
  readonly workspaceFiles?: readonly { readonly id: string; readonly name: string; readonly size: number }[]
  readonly onInvite?: (person: string) => Promise<ActOutcome> | void
  readonly onStopAll?: () => void
  /** Channel worker picker and pending approvals in the composer toolbar. */
  readonly workerControl?: ReactNode | undefined
  /** CLI agents the `@` list offers after the people, where an agent of the conversation can receive the words. */
  readonly cliAgents?: readonly CliMentionRow[] | undefined
  /** Optional floating approval bar rendered inside `.footIn` directly above the progress capsule and composer. */
  readonly approvalBar?: ReactNode | undefined
  /** Optional floor-queue bar rendered inside `.footIn` directly above the progress capsule and composer. */
  readonly floorBar?: ReactNode | undefined
  /** Optional centered floating control anchored directly above the footer stack (including any open approval bar). */
  readonly floatingControl?: ReactNode | undefined
  /** Optional external prompt injection (e.g. from an interactive Markdown widget button) to populate and focus the composer. */
  /** Text placed in the composer; `append` keeps what is already typed. */
  readonly draftPrompt?: { readonly text: string; readonly nonce: number; readonly append?: boolean } | null | undefined
  /** Called once `draftPrompt` is in the composer, so its owner can clear it. */
  readonly onDraftInserted?: (() => void) | undefined
}

interface MountedMentionChip {
  readonly key: string
  readonly id: string
  readonly name: string
  readonly host: HTMLSpanElement
  /** The program's mark when the chip names a CLI agent. */
  readonly icon?: CliMentionRow['icon'] | undefined
}

/** Start of a chip id that names a CLI agent instead of a member. */
const CLI_CHIP = 'cli:'

interface MentionMatch {
  readonly node: Text
  readonly atOffset: number
  readonly endOffset: number
  readonly query: string
}

interface SerializedComposer {
  readonly text: string
  readonly mentionedIds: readonly string[]
  readonly hasChips: boolean
}

/** One attached file with its bytes in base64, as `sendMessage` takes it. */
export interface ComposerFile {
  readonly name: string
  readonly mediaType: string
  readonly data: string
}

function readComposerFile(file: File): Promise<ComposerFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      // `readAsDataURL` loads a string.
      const url = reader.result as string
      resolve({ name: file.name, mediaType: file.type || 'application/octet-stream', data: url.slice(url.indexOf(',') + 1) })
    }
    reader.onerror = () => { reject(reader.error ?? new Error(file.name)) }
    reader.readAsDataURL(file)
  })
}

const COMPOSER_MENTION = /(?:^|[\s(（【「『,，.。!！?？:：;；])@([^@\n]*)$/u

function isMentionChipElement(node: Node | null): node is HTMLSpanElement {
  return node !== null && node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).dataset['mentionChip'] !== undefined
}

function cleanEmptyEditorBr(editor: HTMLElement): void {
  if (editor.querySelector('[data-mention-chip]') !== null) return
  if (editor.textContent.replace(/\u200B/g, '') !== '') return
  const children = Array.from(editor.childNodes)
  if (children.length === 1 && children[0]?.nodeName === 'BR') {
    editor.removeChild(children[0])
  }
}

function serializeEditor(root: HTMLElement): SerializedComposer {
  const parts: string[] = []
  const mentionedIds: string[] = []
  const seenIds = new Set<string>()
  let hasChips = false
  let prevWasChip = false

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = (node.textContent ?? '').replace(/\u00A0/g, ' ').replace(/\u200B/g, '')
      if (raw !== '') {
        if (prevWasChip && !/^[\s,，.。!！?？:：;；)）】」』]/u.test(raw)) parts.push(' ')
        parts.push(raw)
        prevWasChip = false
      }
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as HTMLElement
    const chipId = el.dataset['mentionChip']
    if (chipId !== undefined) {
      hasChips = true
      const chipName = el.dataset['mentionName'] ?? chipId
      const prev = parts[parts.length - 1] ?? ''
      if (prev !== '' && !/[\s(（【「『,，.。!！?？:：;；]$/u.test(prev)) parts.push(' ')
      parts.push(`@${chipName}`)
      if (!chipId.startsWith(CLI_CHIP) && !seenIds.has(chipId)) {
        seenIds.add(chipId)
        mentionedIds.push(chipId)
      }
      prevWasChip = true
      return
    }
    if (el.tagName === 'BR') {
      parts.push('\n')
      prevWasChip = false
      return
    }
    const isBlock = el.tagName === 'DIV' || el.tagName === 'P'
    const lastPart = parts[parts.length - 1]
    if (isBlock && lastPart !== undefined && !lastPart.endsWith('\n')) {
      parts.push('\n')
      prevWasChip = false
    }
    for (const child of Array.from(el.childNodes)) walk(child)
  }

  for (const child of Array.from(root.childNodes)) walk(child)
  return { text: parts.join(''), mentionedIds, hasChips }
}

function matchMentionInTextNode(node: Text, endOffset: number): MentionMatch | null {
  const prefix = node.data.slice(0, endOffset)
  const matched = COMPOSER_MENTION.exec(prefix)
  if (matched === null) return null
  const atOffset = matched.index + matched[0].lastIndexOf('@')
  return { node, atOffset, endOffset, query: matched[1] ?? '' }
}

function findMentionMatch(editor: HTMLElement): MentionMatch | null {
  const selection = window.getSelection()
  if (
    selection !== null
    && selection.rangeCount > 0
    && selection.isCollapsed
    && selection.anchorNode !== null
    && editor.contains(selection.anchorNode)
  ) {
    if (selection.anchorNode.nodeType === Node.TEXT_NODE) {
      return matchMentionInTextNode(selection.anchorNode as Text, selection.anchorOffset)
    }
    if (selection.anchorNode.nodeType === Node.ELEMENT_NODE && selection.anchorOffset > 0) {
      const prev = selection.anchorNode.childNodes[selection.anchorOffset - 1]
      if (prev !== undefined && prev.nodeType === Node.TEXT_NODE) {
        return matchMentionInTextNode(prev as Text, (prev as Text).data.length)
      }
    }
    return null
  }
  const last = editor.lastChild
  if (last !== null && last.nodeType === Node.TEXT_NODE) {
    return matchMentionInTextNode(last as Text, (last as Text).data.length)
  }
  return null
}

function placeCaret(editor: HTMLElement, node: Node, offset: number): void {
  editor.focus()
  const selection = window.getSelection()
  if (selection === null) return
  const range = document.createRange()
  range.setStart(node, offset)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

function isSingleSpaceTextNode(node: Node | null): node is Text {
  return node !== null && node.nodeType === Node.TEXT_NODE && ((node as Text).data === ' ' || (node as Text).data === '\u00A0')
}

/** What a message was written for; a change means it must be checked again before it is posted again. */
export function conversationScope(self: string, group: GroupEntity): string {
  return JSON.stringify([self, group.id, [...group.members].sort(), group.replyMode, leadOf(group)])
}

/**
 * Composer: inline-flow rich text box, mention list, attachments, reply routing of a group, and the send button.
 * @param props - conversation, viewer and send callback.
 * @returns the composer.
 */
export function ThreadComposer({
  t, dir, self, group, offline, viewer = false, sessions = [], loadSessions, workspaceFiles = [], onSend, onPreviewSession,
  onInvite, onStopAll, workerControl, approvalBar, floorBar, floatingControl,
  draftPrompt, onDraftInserted, outbox, onOpenReference, cliAgents = [],
}: ThreadComposerProps) {
  const [serialized, setSerialized] = useState<SerializedComposer>({ text: '', mentionedIds: [], hasChips: false })
  const [mountedChips, setMountedChips] = useState<readonly MountedMentionChip[]>([])
  const [mentionMatch, setMentionMatch] = useState<MentionMatch | null>(null)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [activeMentionIdx, setActiveMentionIdx] = useState(0)
  const [error, setError] = useState('')
  const scope = conversationScope(self, group)
  const liveScope = useRef(scope)
  useLayoutEffect(() => { liveScope.current = scope }, [scope])
  const [files, setFiles] = useState<readonly File[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const [references, setReferences] = useState<readonly DraftReference[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  // A session some members cannot open themselves waits for the sender to confirm.
  const [review, setReview] = useState<{ reference: DraftReference; outsiders: string[] }>()
  const addReference = (reference: DraftReference): void => {
    setReferences(current => [...current.filter(item => item.kind !== reference.kind || item.id !== reference.id), reference])
  }
  const pickReference = async (reference: DraftReference): Promise<void> => {
    setPickerOpen(false)
    if (reference.kind !== 'session') {
      addReference(reference)
      return
    }
    setError('')
    try {
      const result = await onPreviewSession?.(reference.id)
      const data = result?.ok === true ? result.value : undefined
      if (typeof data !== 'object' || data === null || !('preview' in data) || typeof data.preview !== 'string') {
        setError(t('referenceUnavailable'))
        return
      }
      const confirmed = { ...reference, preview: data.preview }
      const outsiders = 'outsiders' in data && Array.isArray(data.outsiders) ? data.outsiders.filter(id => typeof id === 'string') : []
      if (outsiders.length === 0) addReference(confirmed)
      else setReview({ reference: confirmed, outsiders })
    } catch (error) {
      void error // A failed preview never attaches anything.
      setError(t('cannotReachTheWorkspaceTry'))
    }
  }
  const editorRef = useRef<HTMLDivElement>(null)
  const chipSeqRef = useRef(0)
  const composingRef = useRef(false)
  const isGroup = group.kind === 'group'
  const peer = dmPeer(group, self)
  const activeAgentMembers = group.members.filter(id => !dir.human(id) && (dir.person(id)?.status ?? 'active') === 'active')
  // `auto` leaves the choice to the group's reply rule; an agent id routes the next messages to that agent.
  const [route, setRoute] = useState('auto')
  const [routeOpen, setRouteOpen] = useState(false)
  const chosen = activeAgentMembers.includes(route) ? route : 'auto'
  const mentionQuery = mentionMatch === null ? '' : mentionMatch.query.toLowerCase()
  const mentionable = useMemo(() => {
    if (mentionMatch === null) return []
    const memberSet = new Set(group.members)
    const candidates = dir.all.filter(person =>
      person.status === 'active'
      && person.id !== self
      && (mentionQuery === '' || person.name.toLowerCase().startsWith(mentionQuery)))
    return [...candidates].sort((left, right) => {
      const leftInGroup = isGroup && memberSet.has(left.id) ? 0 : 1
      const rightInGroup = isGroup && memberSet.has(right.id) ? 0 : 1
      return leftInGroup - rightInGroup
    })
  }, [dir.all, group.members, isGroup, mentionMatch, mentionQuery, self])
  // A CLI starts from a message an agent receives, so a conversation without one does not offer them.
  const cliChoices = mentionMatch === null || activeAgentMembers.length === 0 ? [] : cliAgents.filter(agent =>
    agent.name.toLowerCase().startsWith(mentionQuery) || agent.id.startsWith(mentionQuery))
  const choices = mentionable.length + cliChoices.length
  const mentionOpen = mentionMatch !== null && !mentionDismissed && choices > 0
  const clampedMentionIdx = choices === 0 ? 0 : Math.min(activeMentionIdx, choices - 1)
  const composedText = serialized.text
  const hasText = composedText.trim() !== ''
  const isEmpty = !serialized.hasChips && serialized.text === ''
  // A picked program is no member, even when a member's name is the start of its name.
  const addressedText = mountedChips.filter(chip => chip.id.startsWith(CLI_CHIP))
    .reduce((text, chip) => text.replaceAll(`@${chip.name}`, ''), composedText)
  const outsider = isGroup
    ? dir.all.find(person => person.status === 'active' && !group.members.includes(person.id)
      && (serialized.mentionedIds.includes(person.id) || addressedText.includes(`@${person.name}`)))
    : undefined
  const addressable = (ids: readonly string[]) => ids.filter(id => id !== self).map(id => ({ id, name: dir.name(id) }))
  const recipients = draftRecipients({
    text: addressedText,
    picked: serialized.mentionedIds,
    chosen: chosen === 'auto' ? undefined : chosen,
    agents: addressable(activeAgentMembers),
    humans: addressable(group.members.filter(id => dir.human(id))),
    next: group.nextRecipients ?? activeAgentMembers.filter(id => id === leadOf(group)),
  })
  const repliers = recipients.kind === 'agents' ? recipients.ids : activeAgentMembers
  const replierNames = recipients.kind === 'all' ? t('routeAll')
    : recipients.ids.length === 0 ? t('routeNone') : recipients.ids.map(id => dir.name(id)).join(', ')
  const routeLabel = recipients.kind === 'agents' && recipients.ids.length === 1 && repliers[0] === leadOf(group) && chosen === 'auto'
    ? t('routeLead', { p1: replierNames }) : replierNames
  const activeHandoffs = (group.handoffs ?? []).filter(isOpenHandoff)
  const locked = group.readOnly || viewer
  const held = locked
  const recipient = isGroup ? group.name : dir.name(peer ?? self)
  const placeholder = viewer ? t('viewerCannotSend') : locked
    ? t('readOnlyHistoryNoNew')
    : offline ? t('offlineDraftSaved', { name: recipient }) : isGroup ? t('describeTheNextStepOr') : t('message2', { p1: dir.name(peer ?? self) })

  const syncFromDom = useCallback((options?: { readonly resetDismiss?: boolean }): void => {
    const editor = editorRef.current
    if (editor === null) return
    cleanEmptyEditorBr(editor)
    setMountedChips((current) => {
      const next = current.filter(chip => chip.host.isConnected && editor.contains(chip.host))
      return next.length === current.length ? current : next
    })
    setSerialized(serializeEditor(editor))
    setMentionMatch(findMentionMatch(editor))
    if (options?.resetDismiss === true) {
      setMentionDismissed(false)
      setActiveMentionIdx(0)
    }
  }, [])

  const removeChipElement = useCallback((chipEl: HTMLSpanElement, trimTrailingSpace = true): void => {
    const editor = editorRef.current
    if (editor === null || !chipEl.isConnected) return
    const parent = chipEl.parentNode
    if (parent === null) return
    const prev = chipEl.previousSibling
    const next = chipEl.nextSibling
    parent.removeChild(chipEl)
    if (trimTrailingSpace && next !== null && next.nodeType === Node.TEXT_NODE) {
      const nextText = next as Text
      if (nextText.data.startsWith(' ') || nextText.data.startsWith('\u00A0')) {
        const prevEndsSpace = prev === null || (prev.nodeType === Node.TEXT_NODE && /\s$/u.test((prev as Text).data))
        if (prevEndsSpace) {
          nextText.data = nextText.data.slice(1)
          if (nextText.data === '') parent.removeChild(nextText)
        }
      }
    }
    const chipKey = chipEl.dataset['mentionKey']
    setMountedChips(current => current.filter(chip => chip.host !== chipEl && chip.key !== chipKey && chip.host.isConnected))
    if (prev !== null && prev.nodeType === Node.TEXT_NODE && prev.isConnected) {
      placeCaret(editor, prev, (prev as Text).data.length)
    } else if (next !== null && next.nodeType === Node.TEXT_NODE && next.isConnected) {
      placeCaret(editor, next, 0)
    } else {
      const index = prev !== null && prev.isConnected ? Array.prototype.indexOf.call(parent.childNodes, prev) + 1 : 0
      placeCaret(editor, parent, index)
    }
    syncFromDom({ resetDismiss: true })
  }, [syncFromDom])

  const removeChipByKey = useCallback((key: string): void => {
    const chip = mountedChips.find(item => item.key === key)
    if (chip !== undefined) removeChipElement(chip.host, true)
  }, [mountedChips, removeChipElement])

  const insertChip = (named: Pick<MountedMentionChip, 'id' | 'name' | 'icon'>): void => {
    const editor = editorRef.current
    if (editor === null || locked) return
    const activeMatch = findMentionMatch(editor) ?? mentionMatch
    // A member is addressed once; a sentence may name a program again.
    const alreadyPresent = !named.id.startsWith(CLI_CHIP)
      && mountedChips.some(chip => chip.id === named.id && chip.host.isConnected && editor.contains(chip.host))
    if (alreadyPresent) {
      if (activeMatch !== null && activeMatch.node.isConnected) {
        const before = activeMatch.node.data.slice(0, activeMatch.atOffset)
        let after = activeMatch.node.data.slice(activeMatch.endOffset)
        if (before.endsWith(' ') && after.startsWith(' ')) after = after.slice(1)
        activeMatch.node.data = `${before}${after}`
        placeCaret(editor, activeMatch.node, before.length)
      } else {
        editor.focus()
      }
      syncFromDom()
      setMentionMatch(null)
      setActiveMentionIdx(0)
      setMentionDismissed(false)
      return
    }

    chipSeqRef.current += 1
    const key = `${named.id}-${chipSeqRef.current}`
    const host = document.createElement('span')
    host.contentEditable = 'false'
    host.className = css.composerMentionChip ?? ''
    host.dataset['mentionChip'] = named.id
    host.dataset['mentionName'] = named.name
    host.dataset['mentionKey'] = key

    if (activeMatch !== null && activeMatch.node.isConnected) {
      const parent = activeMatch.node.parentNode ?? editor
      const before = activeMatch.node.data.slice(0, activeMatch.atOffset)
      const after = activeMatch.node.data.slice(activeMatch.endOffset)
      const trailing = after.startsWith(' ') ? after : ` ${after}`
      const afterNode = document.createTextNode(trailing)
      if (before !== '') {
        activeMatch.node.data = before
        parent.insertBefore(host, activeMatch.node.nextSibling)
        parent.insertBefore(afterNode, host.nextSibling)
      } else {
        parent.insertBefore(host, activeMatch.node)
        parent.insertBefore(afterNode, activeMatch.node)
        parent.removeChild(activeMatch.node)
      }
      placeCaret(editor, afterNode, 1)
    } else {
      editor.appendChild(host)
      const afterNode = document.createTextNode(' ')
      editor.appendChild(afterNode)
      placeCaret(editor, afterNode, 1)
    }

    setMountedChips(current => [
      ...current.filter(chip => chip.host.isConnected && editor.contains(chip.host)),
      { ...named, key, host },
    ])
    syncFromDom()
    setMentionMatch(null)
    setActiveMentionIdx(0)
    setMentionDismissed(false)
  }

  const pickMention = (person: PersonEntity): void => { insertChip({ id: person.id, name: person.name }) }

  // The Host reads a CLI agent's name from the message text; the chip only shows it, so it adds no mentioned member.
  const pickCliAgent = (agent: CliMentionRow): void => {
    insertChip({ id: `${CLI_CHIP}${agent.id}`, name: agent.name, icon: agent.icon })
  }

  const pickAt = (index: number): void => {
    const person = mentionable[index]
    if (person !== undefined) pickMention(person)
    // An open list has a row at every index below its length.
    else pickCliAgent(cliChoices[index - mentionable.length] as CliMentionRow)
  }

  const clearEditor = (): void => {
    const editor = editorRef.current
    if (editor !== null) editor.innerHTML = ''
    setMountedChips([])
    setSerialized({ text: '', mentionedIds: [], hasChips: false })
    setMentionMatch(null)
    setFiles([])
    setReferences([])
    setMentionDismissed(false)
    setActiveMentionIdx(0)
  }

  useEffect(() => {
    if (draftPrompt === null || draftPrompt === undefined || locked) return
    const editor = editorRef.current
    if (editor === null) return
    const trimmed = draftPrompt.text.trim()
    if (trimmed === '') return
    // syncFromDom below drops the chips that this removes; an appended text keeps the others.
    if (draftPrompt.append !== true) editor.innerHTML = ''
    else if (editor.textContent !== '') editor.appendChild(document.createTextNode('\n'))
    const textNode = document.createTextNode(trimmed)
    editor.appendChild(textNode)
    placeCaret(editor, textNode, textNode.data.length)
    syncFromDom({ resetDismiss: true })
    onDraftInserted?.()
  }, [draftPrompt, locked, syncFromDom])

  const skipMention = (person: { readonly id: string; readonly name: string }): void => {
    // The button that calls this is rendered beside the editor.
    const editor = editorRef.current as HTMLDivElement
    for (const chip of editor.querySelectorAll<HTMLElement>('[data-mention-chip]')) {
      if (chip.dataset['mentionChip'] === person.id) chip.remove()
    }
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node as Text
      text.data = text.data.replaceAll(`@${person.name}`, '')
    }
    syncFromDom()
  }

  const send = (): void => {
    const editor = editorRef.current
    const current = editor === null ? serialized : serializeEditor(editor)
    const text = current.text.trim()
    if ((text === '' && references.length === 0) || locked || offline) return
    if (files.some(file => file.size > MAX_ATTACHMENT_BYTES)) {
      setError(t('attachmentTooLarge'))
      return
    }
    let sendRoute: readonly string[] | undefined
    if (isGroup) {
      const chipTargets = current.mentionedIds.filter(id => activeAgentMembers.includes(id))
      if (chipTargets.length > 0) sendRoute = chipTargets
      else if (chosen !== 'auto') sendRoute = [chosen]
    }
    const nodes = Array.from(editor?.childNodes ?? [])
    const selected = files
    const linked = references
    const chips = mountedChips
    const body = text || linked.map(({ name }) => t('referenceLine', { name })).join('\n')
    const post = async (requestId: string): Promise<SendFailure | undefined> => {
      let attached: readonly ComposerFile[] | undefined
      try {
        if (selected.length > 0) attached = await Promise.all(selected.map(readComposerFile))
      } catch (failure) {
        void failure // The browser could not read a selected file.
        return { reason: t('attachmentUnreadable') }
      }
      if (liveScope.current !== scope) return { reason: t('retryChanged') }
      try {
        const outcome = await onSend(group.id, body, sendRoute, attached, linked.length > 0 ? linked : undefined, requestId)
        if (outcome.ok) return undefined
        const lost = outcome.status === 'unavailable' && outcome.reason.params?.['hostError'] === undefined
        return { reason: lost ? t('cannotReach', { name: recipient }) : failureText(t, outcome), lost }
      } catch (failure) {
        void failure // A lost connection rejects the call.
        return { reason: t('cannotReach', { name: recipient }), lost: true }
      }
    }
    const restore = (): void => {
      const target = editorRef.current
      if (target === null) return
      if (target.hasChildNodes()) target.append(document.createTextNode('\n'))
      target.append(...nodes)
      setMountedChips(present => [...present, ...chips])
      setFiles(present => [...present, ...selected])
      setReferences(present => [...present,
        ...linked.filter(item => !present.some(other => other.kind === item.kind && other.id === item.id))])
      syncFromDom()
      target.focus()
    }
    clearEditor()
    setError('')
    outbox.add({
      conv: group.id, scope, body,
      attached: [...selected.map(file => file.name), ...linked.map(item => item.name)],
    }, post, restore)
  }

  const insertAtTrigger = (): void => {
    const editor = editorRef.current
    if (editor === null || locked) return
    editor.focus()
    const currentText = serializeEditor(editor).text
    const token = currentText === '' || /\s$/u.test(currentText) ? '@' : ' @'
    const last = editor.lastChild
    if (last !== null && last.nodeType === Node.TEXT_NODE) {
      const textNode = last as Text
      textNode.data = `${textNode.data}${token}`
      placeCaret(editor, textNode, textNode.data.length)
    } else {
      const textNode = document.createTextNode(token)
      editor.appendChild(textNode)
      placeCaret(editor, textNode, textNode.data.length)
    }
    syncFromDom({ resetDismiss: true })
  }

  const handleBackspace = (event: KeyboardEvent<HTMLDivElement>): boolean => {
    const editor = editorRef.current
    if (editor === null) return false
    const selection = window.getSelection()
    if (
      selection !== null
      && selection.rangeCount > 0
      && selection.isCollapsed
      && selection.anchorNode !== null
      && editor.contains(selection.anchorNode)
    ) {
      if (selection.anchorNode.nodeType === Node.TEXT_NODE) {
        const textNode = selection.anchorNode as Text
        if (selection.anchorOffset === 0 && isMentionChipElement(textNode.previousSibling)) {
          event.preventDefault()
          removeChipElement(textNode.previousSibling, false)
          return true
        }
        if (selection.anchorOffset === 1 && isSingleSpaceTextNode(textNode) && isMentionChipElement(textNode.previousSibling)) {
          event.preventDefault()
          const chipEl = textNode.previousSibling
          textNode.parentNode?.removeChild(textNode)
          removeChipElement(chipEl, false)
          return true
        }
        return false
      }
      if (selection.anchorNode.nodeType === Node.ELEMENT_NODE && selection.anchorOffset > 0) {
        const prev = selection.anchorNode.childNodes[selection.anchorOffset - 1] ?? null
        if (isMentionChipElement(prev)) {
          event.preventDefault()
          removeChipElement(prev, false)
          return true
        }
        if (isSingleSpaceTextNode(prev) && isMentionChipElement(prev.previousSibling)) {
          event.preventDefault()
          const chipEl = prev.previousSibling
          prev.parentNode?.removeChild(prev)
          removeChipElement(chipEl, false)
          return true
        }
      }
      return false
    }
    const last = editor.lastChild
    if (isMentionChipElement(last)) {
      event.preventDefault()
      removeChipElement(last, false)
      return true
    }
    if (isSingleSpaceTextNode(last) && isMentionChipElement(last.previousSibling)) {
      event.preventDefault()
      const chipEl = last.previousSibling
      last.parentNode?.removeChild(last)
      removeChipElement(chipEl, false)
      return true
    }
    return false
  }

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>): void => {
    if (locked) return
    event.preventDefault()
    const plain = event.clipboardData.getData('text/plain')
    if (plain === '') return
    const editor = editorRef.current
    if (editor === null) return
    const selection = window.getSelection()
    if (selection !== null && selection.rangeCount > 0 && selection.anchorNode !== null && editor.contains(selection.anchorNode)) {
      const range = selection.getRangeAt(0)
      range.deleteContents()
      const textNode = document.createTextNode(plain)
      range.insertNode(textNode)
      placeCaret(editor, textNode, textNode.data.length)
    } else {
      const textNode = document.createTextNode(plain)
      editor.appendChild(textNode)
      placeCaret(editor, textNode, textNode.data.length)
    }
    syncFromDom({ resetDismiss: true })
  }

  return (
    <>
      {review !== undefined && (
        <Dialog title={t('shareOutsideTitle')} size="sm" closeLabel={t('close')} onClose={() => { setReview(undefined) }}
          footer={(
            <>
              <Button variant="ghost" onClick={() => { setReview(undefined) }}>{t('cancel')}</Button>
              <Button variant="primary" onClick={() => { addReference(review.reference); setReview(undefined) }}>
                {t('shareOutsideConfirm')}
              </Button>
            </>
          )}>
          <p>{t('shareOutside', { names: review.outsiders.map(dir.name).join(t('copy')), name: review.reference.name })}</p>
        </Dialog>
      )}
      {/* Placed beside the footer so the picker is positioned against the conversation column. */}
      {pickerOpen && !locked && (
        <AttachPicker t={t} dir={dir} self={self} sessions={sessions} loadSessions={loadSessions} workspaceFiles={workspaceFiles}
          onPickFile={() => { setPickerOpen(false); fileInput.current?.click() }}
          onPick={(reference) => { void pickReference(reference) }}
          onClose={() => { setPickerOpen(false) }} />
      )}
      <div className={css.foot}>
        {floatingControl}
        <div className={css.footIn}>
          {approvalBar}
          {floorBar}
          <div className={css.composer} data-s={locked ? 'disabled' : undefined}>
            {outsider !== undefined && onInvite !== undefined && (
              <div className={css.outsiderBar} role="status">
                <span className={`${css.grow} ${css.col}`}>
                  <span className={css.outsiderTitle}>{t('outsiderTitle', { name: outsider.name })}</span>
                  <span className={`${css.caption} ${css.c3}`}>{t('outsiderDesc')}</span>
                </span>
                <Button size="xs" variant="secondary" icon={<UserPlus size={14} />} onClick={() => {
                  void Promise.resolve(onInvite(outsider.id)).then((outcome) => {
                    if (outcome !== undefined && !outcome.ok) setError(failureText(t, outcome))
                  })
                }}>{t('inviteAndMention')}</Button>
                <Button size="xs" variant="ghost" onClick={() => { skipMention(outsider) }}>{t('skipMention')}</Button>
              </div>
            )}
            {(files.length > 0 || references.length > 0) && (
              <div className={css.attachRow}>
                {references.map(({ kind, id, name }) => (
                  <span key={kind + id} className={css.attCard}>
                    {kind === 'person' ? <PersonAvatar dir={dir} id={id} size={18} presence={false} />
                      : kind === 'session' ? <SessionKindIcon id={id} size={16} /> : <FileTypeIcon path={name} size={16} />}
                    {kind === 'session' && onOpenReference !== undefined
                      ? <button type="button" className={`${css.refName} ${css.trunc}`} onClick={() => { onOpenReference(id) }}>{name}</button>
                      : <span className={css.trunc}>{name}</span>}
                    <IconButton size="xs" icon={IconCloseOutlineMedium} label={t('remove2', { p1: name })}
                      onClick={() => {
                        setReferences(current => current.filter(other => other.kind !== kind || other.id !== id))
                      }} />
                  </span>
                ))}
                {files.map((file, index) => {
                  const tooLarge = file.size > MAX_ATTACHMENT_BYTES
                  return (
                    <span key={`${file.name}:${index}`} className={css.attCard} data-err={tooLarge || undefined}>
                      {tooLarge
                        ? <IconWarningTriangleOutlineRegular size={16} />
                        : <FileTypeIcon path={file.name} size={16} />}
                      <span className={css.trunc}>{file.name}</span>
                      <span className={css.c3}>{tooLarge ? t('over25Mb') : formatBytesSpaced(file.size)}</span>
                      <IconButton size="xs" icon={IconCloseOutlineMedium} label={t('remove2', { p1: file.name })}
                        onClick={() => { setFiles(current => current.filter((_, i) => i !== index)) }} />
                    </span>
                  )
                })}
              </div>
            )}
            {mentionOpen && (
              <div className={`${css.pop} ${css.mentionList}`} role="listbox" aria-label={t('mention')}>
                {mentionable.map((person, index) => (
                  <button key={person.id} type="button" className={css.popItem} role="option"
                    aria-selected={index === clampedMentionIdx}
                    data-active={index === clampedMentionIdx || undefined}
                    onMouseEnter={() => { setActiveMentionIdx(index) }}
                    onMouseDown={(event) => { event.preventDefault() }}
                    onClick={() => { pickMention(person) }}>
                    <PersonAvatar dir={dir} id={person.id} size={24} presence={false} />
                    <span className={`${css.grow} ${css.col}`}>
                      <span className={`${css.ui} ${css.c1}`}>{person.name}</span>
                      {personText(person, person.kind === 'human' ? 'title' : 'model') !== '' && (
                        <span className={`${css.caption} ${css.c3}`}>{personText(person, person.kind === 'human' ? 'title' : 'model')}</span>
                      )}
                    </span>
                    {isGroup && !group.members.includes(person.id) && <Badge v="warning">{t('notInGroup')}</Badge>}
                  </button>
                ))}
                {cliChoices.length > 0 && <div className={css.popLabel} role="presentation">{cliChoices[0]?.group}</div>}
                {cliChoices.map((agent, index) => (
                  <button key={agent.id} type="button" className={css.popItem} role="option"
                    aria-selected={mentionable.length + index === clampedMentionIdx}
                    data-active={mentionable.length + index === clampedMentionIdx || undefined}
                    onMouseEnter={() => { setActiveMentionIdx(mentionable.length + index) }}
                    onMouseDown={(event) => { event.preventDefault() }}
                    onClick={() => { pickCliAgent(agent) }}>
                    <agent.icon />
                    <span className={`${css.grow} ${css.col}`}>
                      <span className={`${css.ui} ${css.c1}`}>{agent.name}</span>
                      <span className={`${css.caption} ${css.c3}`}>{agent.detail}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
            <div
              ref={editorRef}
              className={css.composerEditor}
              role="textbox"
              aria-multiline="true"
              aria-label={t('message')}
              aria-disabled={held || undefined}
              contentEditable={!held}
              suppressContentEditableWarning
              data-placeholder={placeholder}
              data-empty={isEmpty ? 'true' : undefined}
              tabIndex={locked ? -1 : 0}
              onInput={() => { syncFromDom({ resetDismiss: true }) }}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false; syncFromDom({ resetDismiss: true }) }}
              onPaste={handlePaste}
              onKeyDown={(event) => {
                const isComposing = composingRef.current || isComposingKey(event)
                if (mentionOpen) {
                  if (event.key === 'ArrowDown') { event.preventDefault(); setActiveMentionIdx(i => (i + 1) % choices); return }
                  if (event.key === 'ArrowUp') { event.preventDefault(); setActiveMentionIdx(i => (i - 1 + choices) % choices); return }
                  if ((event.key === 'Enter' && !event.shiftKey && !isComposing) || event.key === 'Tab') {
                    event.preventDefault()
                    pickAt(clampedMentionIdx)
                    return
                  }
                  if (event.key === 'Escape' && !isComposing) { event.preventDefault(); setMentionDismissed(true); return }
                }
                if (event.key === 'Backspace' && !isComposing && handleBackspace(event)) {
                  return
                }
                if (event.key === 'Enter' && !event.shiftKey && !isComposing) {
                  event.preventDefault()
                  send()
                }
              }}
            />
            {mountedChips.map(chip => createPortal(
              <>
                {chip.icon === undefined ? <PersonAvatar dir={dir} id={chip.id} size={16} live={false} /> : <chip.icon />}
                <span>{chip.name}</span>
                <button
                  type="button"
                  className={css.composerMentionRemove}
                  aria-label={t('remove2', { p1: chip.name })}
                  disabled={locked}
                  onMouseDown={(event) => { event.preventDefault() }}
                  onClick={(event) => { event.stopPropagation(); removeChipByKey(chip.key) }}
                >
                  <IconCloseOutlineMedium size={12} />
                </button>
              </>,
              chip.host,
              chip.key,
            ))}
            {error !== '' && (
              <ErrorBar onDismiss={() => { setError('') }}>{error}</ErrorBar>
            )}
            <div className={`${css.row} ${css.gap1} ${css.composerTools}`}>
              <input ref={fileInput} type="file" multiple hidden
                onChange={(event) => {
                  const picked = event.target.files === null ? [] : Array.from(event.target.files)
                  event.target.value = ''
                  if (picked.length > 0) { setFiles(current => [...current, ...picked]) }
                }} />
              <IconButton icon={IconPaperclipOutlineRegular} label={t('attach')} disabled={locked} aria-expanded={pickerOpen}
                onClick={() => { setPickerOpen(!pickerOpen) }} />
              <IconButton icon={AtSign} label={t('mention')} disabled={locked}
                onClick={insertAtTrigger} />
              {isGroup && !locked && activeAgentMembers.length > 0 && (
                <Menu open={routeOpen} onClose={() => { setRouteOpen(false) }} align="start" side="top"
                  selectedId={chosen}
                  items={[
                    { type: 'label', id: 'who', text: t('whoReplies') },
                    { id: 'auto', label: t(group.replyMode === 'mention' ? 'routeAutoMentioned' : group.replyMode === 'all' ? 'routeAutoAll' : 'routeAuto') },
                    ...activeAgentMembers.map(id => ({ id, label: dir.name(id) })),
                  ]}
                  onSelect={(id) => { setRouteOpen(false); setRoute(id) }}
                  anchor={(
                    <Button size="sm" variant="ghost" className={css.rchip} aria-haspopup="menu" aria-expanded={routeOpen}
                      aria-label={t('replyWho', { p1: replierNames })} onClick={() => { setRouteOpen(!routeOpen) }}>
                      {repliers.slice(0, 3).map(id => <PersonAvatar key={id} dir={dir} id={id} size={18} />)}
                      <span className={css.rchipPrefix}>{t('reply')}</span>
                      <span className={css.trunc}>{routeLabel}</span>
                      <IconChevronDownOutlineMedium size={12} />
                    </Button>
                  )} />
              )}
              {workerControl}
              <span className={css.grow} />
              {activeHandoffs.length > 0 && !hasText && onStopAll !== undefined
                ? (
                  <Button size="sm" variant="secondary" className={css.send} onClick={onStopAll} aria-label={t('stopAll')} icon={<IconStopFillRegular size={12} />} />
                )
                : (
                  <Button size="sm" variant="primary" className={css.send}
                    disabled={(!hasText && references.length === 0) || locked || offline === true}
                    onClick={send} aria-label={t('send')} icon={<ArrowUp size={16} />} />
                )}
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

/** Props of {@link UnreachableBar}. */
export interface UnreachableBarProps {
  /** Display name of the open conversation. */
  readonly name: string
  readonly t: MessagesT
  readonly onRetry: () => void
}

/**
 * Inline notice that a reload failed while earlier data stays on screen.
 * @param props - retry callback.
 * @returns the notice.
 */
export function UnreachableBar({ t, name, onRetry }: UnreachableBarProps) {
  return (
    <ErrorBar action={{ label: t('retry'), onClick: onRetry }}>
      <strong>{t('cannotReach', { name })}</strong> · {t('runtimeDidNotRespond')}
    </ErrorBar>
  )
}
