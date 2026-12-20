import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  EntityChip, EntityEmbedCard,
  IconCloseOutlineRegular, IconPanelLeftOutlineRegular, IconPaperclipOutlineRegular,
  IconPinOutlineRegular, IconSearchOutlineRegular, IconSlidersTwoOutlineRegular, IconStopFillRegular,
  IconWarningTriangleOutlineRegular, IconRefreshOutlineRegular, IntelligentMarkdown, MarkdownDelegateProvider,
  fileSizeText, kit, type MarkdownLabels,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Badge, Button, IconButton } from './ui.ts'
import type { ActOutcome, MessagesT } from './types.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from './entities.ts'
import type { GroupWaveStepView } from '../kinds.ts'
import { dmPeer, hhmm, leadOf, repliesOf, type Directory } from './model.ts'
import { ConvFace, PersonAvatar } from './Faces.tsx'
import {
  EditBox, ElicitationGateCard, ExecutionTraceBar, LiveStreamBubble, MsgActions, MsgMarks, Reactions, renderTextWithMentions, Tomb,
  WaveActivityCapsule, isWaveActive, type CollabStepResponseInput,
} from './Msgx.tsx'
import css from './Messages.module.css'

export { renderTextWithMentions }

function PanelRightIcon({ size = 16 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
    </svg>
  )
}

function SquareTerminalIcon({ size = 16 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m7 11 2-2-2-2" />
      <path d="M11 13h4" />
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
    </svg>
  )
}

function AtSignIcon({ size = 16 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
    </svg>
  )
}

function ArrowUpIcon({ size = 16 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 12 7-7 7 7" />
      <path d="M12 19V5" />
    </svg>
  )
}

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
  readonly onSearch: () => void
  /** True while the docked conversation search bar is open. */
  readonly searchOpen?: boolean | undefined
  readonly onSettings: () => void
  readonly onEscalate?: () => void
  /** Opens the slide-over conversation rail on narrow viewports. */
  readonly onOpenRail?: () => void
  /** Optional unified permission control rendered in the thread header. */
  readonly permissionControl?: ReactNode | undefined
}

/**
 * Thread header: face, name, subtitle, pinned count, escalate, settings and details toggle.
 * @param props - conversation, viewer and callbacks.
 * @returns the header.
 */
export function ThreadHeader({
  t, dir, self, group, detailsOpen, onDetails, pinned, onPins, onSearch, searchOpen, onSettings, onEscalate, onOpenRail, permissionControl,
}: ThreadHeaderProps) {
  const peer = dmPeer(group, self)
  const name = peer !== undefined ? dir.name(peer) : group.name
  const peerKind = peer === undefined ? undefined : dir.person(peer)?.kind
  return (
    <header className={css.th}>
      <div className={css.thLead}>
        {onOpenRail !== undefined && (
          <span className={css.railToggle}>
            <IconButton icon={IconPanelLeftOutlineRegular} label={t('openConversations')} onClick={onOpenRail} />
          </span>
        )}
        <span className={css.thFace}><ConvFace group={group} dir={dir} self={self} large /></span>
        <div className={`${css.grow} ${css.col}`} style={{ gap: 1 }}>
          <div className={css.ttl}>
            <span className={css.trunc}>{name}</span>{peerKind === 'agent' && <Badge v="outline">{t('agent')}</Badge>}
          </div>
          <div className={`${css.sub} ${css.trunc}`}>
            {group.kind === 'group'
              ? t('membersLeads', { length: group.members.length, p2: dir.name(leadOf(group)) })
              : peerKind === 'human' ? t('member') : t('direct')}
          </div>
        </div>
      </div>
      <div className={css.thActions}>
        {permissionControl}
        {pinned > 0 && (
          <button type="button" className={css.pinsBtn} onClick={onPins} aria-label={t('pinned2', { pinned })}>
            <IconPinOutlineRegular size={12} />{t('pinned2', { pinned })}
          </button>
        )}
        <span data-comms-search-trigger="">
          <IconButton icon={IconSearchOutlineRegular} label={t('searchThisConversation')} pressed={searchOpen} onClick={onSearch} />
        </span>
        {onEscalate !== undefined && <IconButton icon={SquareTerminalIcon} label={t('openAsWorkSession')} onClick={onEscalate} />}
        <IconButton icon={IconSlidersTwoOutlineRegular} label={t('settings')} onClick={onSettings} />
        <IconButton icon={PanelRightIcon} label={t('details')} pressed={detailsOpen} onClick={onDetails} />
      </div>
    </header>
  )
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
  /** Id of the message being edited. */
  readonly editing: string | undefined
  /** Id of a message momentarily highlighted after a deep-link jump. */
  readonly highlightedMessageId?: string | undefined
  /** Conversation of the agent that needs the viewer, opened from the strip. */
  readonly needsDm: string | undefined
  readonly onOpenConv: (id: string) => void
  readonly onReact: (id: string, emoji: string) => void
  readonly onPin: (message: MessageEntity) => void
  readonly onEdit: (id: string) => void
  readonly onSaveEdit: (id: string, text: string) => void
  readonly onCancelEdit: () => void
  readonly onDelete: (id: string) => void
  readonly onRestore: (id: string) => void
  readonly onThread: (id: string) => void
  readonly onStopHandoff?: (threadId: string) => void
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
}

/**
 * Scrollable message list of one conversation.
 * @param props - messages, edit state and per-message callbacks.
 * @returns the strip and the message list.
 */
export function ThreadBody(props: ThreadBodyProps) {
  const {
    t, dir, self, group, messages, all, needsDm, onOpenConv, onStopHandoff, onRespondCollabStep,
    onOpenWorkSession, onActionPrompt, onOpenExternalUrl, onOpenLocalFile,
  } = props
  const handleExternalLink = useCallback((url: string): void => {
    if (onOpenExternalUrl !== undefined) onOpenExternalUrl(url)
    else window.open(url, '_blank', 'noopener,noreferrer')
  }, [onOpenExternalUrl])
  const handleOpenFile = useCallback((path: string): void => {
    onOpenLocalFile?.(path)
  }, [onOpenLocalFile])
  const mdLabels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel: t('md.copy'), copiedLabel: t('md.copied') },
    footnotes: t('md.footnotes'),
  }), [t])
  const renderMentions = useMemo(() => (text: string) => renderTextWithMentions(text, dir), [dir])
  const attn = group.needs ? group.attn : undefined
  const activeHandoffs = (group.handoffs ?? []).filter(h => h.state === 'open' || h.state === 'working')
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
      {(attn !== undefined || activeHandoffs.length > 0) && (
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
          {attn !== undefined && (
            <button type="button" className={css.quiet} onClick={() => { if (needsDm !== undefined) onOpenConv(needsDm) }}
              aria-label={t('needsYouOpenDm', { p1: dir.name(attn) })}>
              <span className={css.dot} data-v="warning" />{t('needsYou2', { p1: dir.name(attn) })}
              <span className={css.c3}> · {t('openDm')}</span>
            </button>
          )}
        </div>
      )}
      <div className={css.scroll} data-thread-scroll>
        <div className={css.chat}>
          {group.readOnly && <div className={css.tomb}>{t('readOnlyHistoryAMember')}</div>}
          {(group.sessionLinks ?? []).filter(link => isUserWorkSessionId(link.sessionId)).map(link => (
            <div key={link.sessionId} className={css.handoffRow}>
              <span className={css.c3}>{t('linkedSession')}</span>
              <EntityChip kind="session" id={link.sessionId} size="sm" label={t('entity.sessionFallback')} />
            </div>
          ))}
          <div className={css.day}>{t('today')}</div>
          <MarkdownDelegateProvider
            openExternalLink={handleExternalLink}
            openFile={handleOpenFile}
            {...(onActionPrompt === undefined ? {} : { onActionPrompt })}
          >
            {messages.map((message) => {
              const attachedSteps = elicitationByMessage.get(message.id)
              return (
                <Fragment key={message.id}>
                  <Bubble
                    {...props}
                    message={message}
                    replies={repliesOf(all, message.id)}
                    mine={message.from === self}
                    highlighted={props.highlightedMessageId === message.id}
                  />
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
                </Fragment>
              )
            })}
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
          {remainingTyping.length > 0 && (
            <div className={css.runRow} role="status" aria-live="polite" data-testid="typing-indicator">
              {remainingTyping.slice(0, 2).map(id => (
                <PersonAvatar key={id} dir={dir} id={id} size={22} state="thinking" live />
              ))}
              <span className={css.dot} data-v="info" />
              <span>{t('agentsThinking', { names: remainingTyping.map(id => dir.name(id)).join(t('copy')) })}</span>
            </div>
          )}
          {messages.length === 0 && remainingTyping.length === 0 && visibleActivities.length === 0 && openElicitationSteps.length === 0 && (
            <p className={`${css.uiReg} ${css.c3}`} style={{ textAlign: 'center' }}>{t('noMessagesYetSendThe')}</p>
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

function renderMessageContent(
  t: MessagesT,
  dir: Directory,
  message: MessageEntity,
  mdLabels: MarkdownLabels,
  renderMentions: (text: string) => ReactNode,
  onOpenWorkSession?: ((sessionId: string, options?: { readonly turnSeq?: number }) => void)  ,
): ReactNode {
  const attachments = (message.attachments as MessageEntity['attachments'] | undefined) ?? []
  const files = attachments.length > 0
    ? attachments
    : ((message.files as MessageEntity['files'] | undefined) ?? []).map(f => ({ id: f.name, name: f.name, mediaType: f.mediaType, size: 0 }))
  const entityRefs = ((message.refs as MessageEntity['refs'] | undefined) ?? []).filter(
    ref => ref.id.trim() !== '' && !ref.id.startsWith('elicitation:'),
  )
  const docRefs = entityRefs.filter(ref => ref.kind === 'page' || ref.kind === 'doc')
  const inlineRefs = entityRefs.filter(ref => ref.kind !== 'page' && ref.kind !== 'doc')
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
          {message.handoff.act !== undefined && <Badge v="outline">{message.handoff.act}</Badge>}
        </div>
      )}
      {traceSteps.length > 0 && (
        <ExecutionTraceBar t={t} dir={dir} steps={traceSteps} onOpenWorkSession={onOpenWorkSession} />
      )}
      <div className={css.prose}>
        <IntelligentMarkdown text={message.text} labels={mdLabels} renderInlineText={renderMentions} />
      </div>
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
        <div className={css.fileRow}>
          {files.map(file => (
            <kit.Chip key={file.id}>
              {file.name}{file.size > 0 ? ` · ${fileSizeText(file.size)}` : ''}
            </kit.Chip>
          ))}
        </div>
      )}
    </>
  )
}

function Bubble(props: BubbleProps) {
  const { t, dir, self, message, replies, mine, highlighted, editing, onReact, onPin, onEdit, onSaveEdit } = props
  const { onCancelEdit, onDelete, onRestore, onThread, onOpenWorkSession } = props
  const mdLabels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel: t('md.copy'), copiedLabel: t('md.copied') },
    footnotes: t('md.footnotes'),
  }), [t])
  const renderMentions = useMemo(() => (text: string) => renderTextWithMentions(text, dir), [dir])
  if (message.deleted) return <Tomb t={t} onRestore={() => { onRestore(message.id) }} />
  const actions = (author?: string) => (
    <MsgActions t={t} message={message} mine={mine} {...(author === undefined ? {} : { author })}
      onReact={(emoji) => { onReact(message.id, emoji) }} onThread={() => { onThread(message.id) }}
      onPin={() => { onPin(message) }} onEdit={() => { onEdit(message.id) }}
      onDelete={() => { onDelete(message.id) }} />
  )
  const reactions = (
    <Reactions t={t} dir={dir} self={self} message={message} replies={replies} onToggle={(emoji) => { onReact(message.id, emoji) }}
      onOpenThread={() => { onThread(message.id) }} />
  )
  if (mine) {
    const editingThis = editing === message.id
    return (
      <div className={`${css.msg} ${css.msgUser}`} data-mid={message.id} data-highlighted={highlighted ? 'true' : undefined}>
        {editingThis
          ? <EditBox t={t} dir={dir} initial={message.text} onSave={(text) => { onSaveEdit(message.id, text) }} onCancel={onCancelEdit} />
          : (
            <div className={css.bubble}>
              <IntelligentMarkdown text={message.text} labels={mdLabels} renderInlineText={renderMentions} />
            </div>
          )}
        {!editingThis && <div className={css.uacts}><MsgMarks t={t} dir={dir} message={message} />{reactions}{actions()}</div>}
      </div>
    )
  }
  return (
    <div className={css.msg} data-mid={message.id} data-highlighted={highlighted ? 'true' : undefined}>
      <PersonAvatar dir={dir} id={message.from} size={28} live={false} />
      <div className={css.msgBody}>
        <div className={css.msgMeta}>
          <span className={`${css.ui} ${css.c1}`}>{dir.name(message.from)}</span>
          <span className={`${css.caption} ${css.c3} ${css.tnum}`}>{hhmm(message.at)}</span>
          <MsgMarks t={t} dir={dir} message={message} />
        </div>
        {renderMessageContent(t, dir, message, mdLabels, renderMentions, onOpenWorkSession)}
        {reactions}
        {actions(dir.human(message.from) ? undefined : dir.name(message.from))}
      </div>
    </div>
  )
}

/** Props of {@link ThreadComposer}. */
export interface ThreadComposerProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  /** Send a message; `route` is the agent list chosen to answer, absent for automatic routing. */
  readonly onSend: (conv: string, text: string, route?: readonly string[]) => Promise<ActOutcome>
  readonly onInvite?: (person: string) => Promise<ActOutcome> | void
  readonly onStopAll?: () => void
  /** Optional floating approval bar rendered inside `.footIn` directly above the progress capsule and composer. */
  readonly approvalBar?: ReactNode | undefined
  /** Optional floor-queue bar rendered inside `.footIn` directly above the progress capsule and composer. */
  readonly floorBar?: ReactNode | undefined
  /** Optional centered floating control anchored directly above the footer stack (including any open approval bar). */
  readonly floatingControl?: ReactNode | undefined
  /** Optional external prompt injection (e.g. from an interactive Markdown widget button) to populate and focus the composer. */
  readonly draftPrompt?: { readonly text: string; readonly nonce: number } | null | undefined
}

interface MountedMentionChip {
  readonly key: string
  readonly id: string
  readonly name: string
  readonly host: HTMLSpanElement
}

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
      if (!seenIds.has(chipId)) {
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

/**
 * Composer: inline-flow rich text box, mention list, attachments, reply routing of a group, and the send button.
 * @param props - conversation, viewer and send callback.
 * @returns the composer.
 */
export function ThreadComposer({
  t, dir, self, group, onSend, onInvite, onStopAll, approvalBar, floorBar, floatingControl, draftPrompt,
}: ThreadComposerProps) {
  const [serialized, setSerialized] = useState<SerializedComposer>({ text: '', mentionedIds: [], hasChips: false })
  const [mountedChips, setMountedChips] = useState<readonly MountedMentionChip[]>([])
  const [mentionMatch, setMentionMatch] = useState<MentionMatch | null>(null)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [activeMentionIdx, setActiveMentionIdx] = useState(0)
  const [error, setError] = useState('')
  const [files, setFiles] = useState<readonly File[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const editorRef = useRef<HTMLDivElement>(null)
  const chipSeqRef = useRef(0)
  const composingRef = useRef(false)
  const isGroup = group.kind === 'group'
  const peer = dmPeer(group, self)
  const activeAgentMembers = group.members.filter(id => !dir.human(id) && (dir.person(id)?.status ?? 'active') === 'active')
  const quickMentionMembers = useMemo(
    () => group.members
      .filter(id => id !== self && (dir.person(id)?.status ?? 'active') === 'active')
      .map(id => dir.person(id))
      .filter((person): person is PersonEntity => person !== undefined),
    [dir, group.members, self],
  )
  const mentionQuery = mentionMatch === null ? '' : mentionMatch.query.toLowerCase()
  const mentionable = useMemo(() => {
    if (mentionMatch === null) return []
    const memberSet = new Set(group.members)
    const candidates = dir.all.filter(person =>
      person.status === 'active'
      && person.id !== self
      && (mentionQuery === '' || person.name.toLowerCase().includes(mentionQuery)))
    return [...candidates].sort((left, right) => {
      const leftInGroup = isGroup && memberSet.has(left.id) ? 0 : 1
      const rightInGroup = isGroup && memberSet.has(right.id) ? 0 : 1
      if (leftInGroup !== rightInGroup) return leftInGroup - rightInGroup
      const leftPrefix = left.name.toLowerCase().startsWith(mentionQuery) ? 0 : 1
      const rightPrefix = right.name.toLowerCase().startsWith(mentionQuery) ? 0 : 1
      return leftPrefix - rightPrefix
    })
  }, [dir.all, group.members, isGroup, mentionMatch, mentionQuery, self])
  const mentionOpen = mentionMatch !== null && !mentionDismissed && mentionable.length > 0
  const clampedMentionIdx = mentionable.length === 0 ? 0 : Math.min(activeMentionIdx, mentionable.length - 1)
  const composedText = serialized.text
  const hasText = composedText.trim() !== ''
  const isEmpty = !serialized.hasChips && serialized.text === ''
  const outsider = isGroup
    ? dir.all.find(person => person.status === 'active' && !group.members.includes(person.id)
      && (serialized.mentionedIds.includes(person.id) || composedText.includes(`@${person.name}`)))
    : undefined
  const activeHandoffs = (group.handoffs ?? []).filter(h => h.state === 'open' || h.state === 'working')
  const locked = group.readOnly
  const placeholder = locked
    ? t('readOnlyHistoryNoNew')
    : isGroup ? t('describeTheNextStepOr') : t('message2', { p1: dir.name(peer ?? self) })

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

  const pickMention = (person: PersonEntity): void => {
    const editor = editorRef.current
    if (editor === null || locked) return
    const activeMatch = findMentionMatch(editor) ?? mentionMatch
    const alreadyPresent = mountedChips.some(chip => chip.id === person.id && chip.host.isConnected && editor.contains(chip.host))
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
    const key = `${person.id}-${chipSeqRef.current}`
    const host = document.createElement('span')
    host.contentEditable = 'false'
    host.className = css.composerMentionChip ?? ''
    host.dataset['mentionChip'] = person.id
    host.dataset['mentionName'] = person.name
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
      { key, id: person.id, name: person.name, host },
    ])
    syncFromDom()
    setMentionMatch(null)
    setActiveMentionIdx(0)
    setMentionDismissed(false)
  }

  const clearEditor = (): void => {
    const editor = editorRef.current
    if (editor !== null) editor.innerHTML = ''
    setMountedChips([])
    setSerialized({ text: '', mentionedIds: [], hasChips: false })
    setMentionMatch(null)
    setFiles([])
    setMentionDismissed(false)
    setActiveMentionIdx(0)
  }

  useEffect(() => {
    if (draftPrompt === null || draftPrompt === undefined || locked) return
    const editor = editorRef.current
    if (editor === null) return
    const trimmed = draftPrompt.text.trim()
    if (trimmed === '') return
    editor.innerHTML = ''
    const textNode = document.createTextNode(trimmed)
    editor.appendChild(textNode)
    placeCaret(editor, textNode, textNode.data.length)
    setMountedChips([])
    syncFromDom({ resetDismiss: true })
  }, [draftPrompt, locked, syncFromDom])

  const send = (): void => {
    const editor = editorRef.current
    const current = editor === null ? serialized : serializeEditor(editor)
    const text = current.text.trim()
    if (text === '' || locked) return
    let sendRoute: readonly string[] | undefined
    if (isGroup) {
      const chipTargets = current.mentionedIds.filter(id => activeAgentMembers.includes(id))
      if (chipTargets.length > 0) sendRoute = chipTargets
    }
    void onSend(group.id, text, sendRoute).then((outcome) => {
      if (outcome.ok) {
        setError('')
        clearEditor()
      } else setError(failureText(t, outcome))
    })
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
    <div className={css.foot}>
      {floatingControl}
      <div className={css.footIn}>
        {approvalBar}
        {floorBar}
        {activeHandoffs.length > 0 && (
          <div className={css.runRow}>
            <span className={css.dot} data-v="info" />
            <span className={css.grow}>{t('workingSummary', { n: activeHandoffs.length })}</span>
            {onStopAll !== undefined && <Button size="xs" variant="ghost" onClick={onStopAll}>{t('stopAll')}</Button>}
          </div>
        )}
        <WaveActivityCapsule
          t={t}
          dir={dir}
          groupId={group.id}
          activeWave={group.activeWave}
          liveActivities={group.liveActivities}
        />
        {outsider !== undefined && onInvite !== undefined && (
          <div className={css.outsiderBar}>
            <span className={css.grow}>{t('outsiderNotice', { name: outsider.name })}</span>
            <Button size="xs" variant="primary" onClick={() => {
              void Promise.resolve(onInvite(outsider.id)).then((outcome) => {
                if (outcome === undefined || outcome.ok) send()
                else setError(failureText(t, outcome))
              })
            }}>{t('inviteAndSend')}</Button>
          </div>
        )}
        <div className={css.composer} data-s={locked ? 'disabled' : undefined}>
          {files.length > 0 && (
            <div className={css.attachRow}>
              {files.map((file, index) => (
                <kit.Chip key={`${file.name}:${index}`} onX onRemove={() => { setFiles(current => current.filter((_, i) => i !== index)) }}>
                  {file.name}
                </kit.Chip>
              ))}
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
                  <PersonAvatar dir={dir} id={person.id} size={24} />
                  <span className={css.grow}>{person.name}</span>
                  <Badge v="outline">{person.kind === 'human' ? t('member') : t('agent')}</Badge>
                  {isGroup && !group.members.includes(person.id) && <Badge v="warning">{t('notInGroup')}</Badge>}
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
            aria-disabled={locked || undefined}
            contentEditable={!locked}
            suppressContentEditableWarning
            data-placeholder={placeholder}
            data-empty={isEmpty ? 'true' : undefined}
            tabIndex={locked ? -1 : 0}
            onInput={() => { syncFromDom({ resetDismiss: true }) }}
            onCompositionStart={() => { composingRef.current = true }}
            onCompositionEnd={() => { composingRef.current = false; syncFromDom({ resetDismiss: true }) }}
            onPaste={handlePaste}
            onKeyDown={(event) => {
              // oxlint-disable-next-line typescript/no-deprecated -- keyCode 229 is the IME keydown signal after compositionend
              const isComposing = event.nativeEvent.isComposing || composingRef.current || event.keyCode === 229
              if (mentionOpen) {
                if (event.key === 'ArrowDown') { event.preventDefault(); setActiveMentionIdx(i => (i + 1) % mentionable.length); return }
                if (event.key === 'ArrowUp') { event.preventDefault(); setActiveMentionIdx(i => (i - 1 + mentionable.length) % mentionable.length); return }
                if ((event.key === 'Enter' && !event.shiftKey && !isComposing) || event.key === 'Tab') {
                  event.preventDefault()
                  const picked = mentionable[clampedMentionIdx]
                  if (picked !== undefined) pickMention(picked)
                  return
                }
                if (event.key === 'Escape') { event.preventDefault(); setMentionDismissed(true); return }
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
              <PersonAvatar dir={dir} id={chip.id} size={16} live={false} />
              <span>{chip.name}</span>
              <button
                type="button"
                className={css.composerMentionRemove}
                aria-label={t('remove2', { p1: chip.name })}
                disabled={locked}
                onMouseDown={(event) => { event.preventDefault() }}
                onClick={(event) => { event.stopPropagation(); removeChipByKey(chip.key) }}
              >
                <IconCloseOutlineRegular size={10} />
              </button>
            </>,
            chip.host,
            chip.key,
          ))}
          {error !== '' && <div className={`${css.caption}`} style={{ color: 'var(--dsw-danger-fg)' }} role="alert">{error}</div>}
          <div className={`${css.row} ${css.gap1}`}>
            <input ref={fileInput} type="file" multiple hidden
              onChange={(event) => {
                const picked = event.target.files === null ? [] : Array.from(event.target.files)
                event.target.value = ''
                if (picked.length > 0) setFiles(current => [...current, ...picked])
              }} />
            <IconButton icon={IconPaperclipOutlineRegular} label={t('attach')} disabled={locked}
              onClick={() => { fileInput.current?.click() }} />
            <IconButton icon={AtSignIcon} label={t('mention')} disabled={locked}
              onClick={insertAtTrigger} />
            {isGroup && (
              <div className={css.quickBar} role="group" aria-label={t('quickMentionBarAria')}>
                {quickMentionMembers.length > 0 && (
                  <div className={css.quickPills}>
                    {quickMentionMembers.slice(0, 5).map(member => (
                      <button
                        key={member.id}
                        type="button"
                        className={css.quickPill}
                        disabled={locked}
                        data-quick-mention={member.id}
                        aria-label={t('quickMentionMember', { name: member.name })}
                        onMouseDown={(event) => { event.preventDefault() }}
                        onClick={() => { pickMention(member) }}
                      >
                        <PersonAvatar dir={dir} id={member.id} size={16} live={false} />
                        <span>{member.name}</span>
                      </button>
                    ))}
                  </div>
                )}
                <span className={css.autoHint}>{t('autoCoordinateHint')}</span>
              </div>
            )}
            {!isGroup && peer !== undefined && !dir.human(peer) && (
              <span className={css.rchip}>
                <PersonAvatar dir={dir} id={peer} size={18} />
                <span>{dir.name(peer)}</span>
              </span>
            )}
            {!isGroup && <span className={css.grow} />}
            {activeHandoffs.length > 0 && !hasText && onStopAll !== undefined
              ? (
                <button type="button" className={css.send} onClick={onStopAll} aria-label={t('stopAll')}>
                  <IconStopFillRegular size={12} />
                </button>
              )
              : (
                <button type="button" className={css.send} disabled={!hasText || locked} onClick={send} aria-label={t('send')}>
                  <ArrowUpIcon size={16} />
                </button>
              )}
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * Localized text of a failed action.
 * @param t - page translate.
 * @param outcome - the failed outcome.
 * @returns the message to show.
 */
export function failureText(t: MessagesT, outcome: Extract<ActOutcome, { ok: false }>): string {
  const reason = outcome.reason
  const detail = typeof reason.params?.['detail'] === 'string' && reason.params['detail'].trim() !== ''
    ? reason.params['detail'].trim()
    : typeof reason.params?.['message'] === 'string' && reason.params['message'].trim() !== ''
      ? reason.params['message'].trim()
      : undefined
  switch (reason.key) {
    case 'group.dm-self': return t('err.dmSelf')
    case 'group.not-a-group': return t('err.notAGroup')
    case 'group.inactive-person': return t('err.inactivePerson')
    case 'group.already-member': return t('err.alreadyMember')
    case 'chat.members-invalid': return detail ?? t('err.membersInvalid')
    case 'chat.delivery-failed': return detail === undefined ? t('err.deliveryFailed') : t('err.deliveryFailedDetail', { detail })
    case 'act.invalid-input': return detail === undefined ? t('theInputIsNotValid') : t('err.invalidInputDetail', { detail })
    default:
      if (detail !== undefined) return detail
  }
  switch (outcome.status) {
    case 'pending': return t('sentToTheInboxFor')
    case 'in-use': return t('itIsStillInUse')
    case 'refused': return t('thisActionWasRefused')
    case 'invalid': return t('theInputIsNotValid')
    case 'forbidden': return t('youDoNotHavePermission')
    case 'unavailable': return t('cannotReachTheWorkspaceTry')
  }
}

/** Props of {@link ErrorBar}. */
export interface ErrorBarProps {
  readonly t: MessagesT
  readonly onRetry: () => void
}

/**
 * Inline notice that a reload failed while earlier data stays on screen.
 * @param props - retry callback.
 * @returns the notice.
 */
export function ErrorBar({ t, onRetry }: ErrorBarProps) {
  return (
    <div className={`${css.notice} ${css.bar}`} data-v="danger" role="alert">
      <IconWarningTriangleOutlineRegular size={16} />
      <span className={css.grow}>{t('couldNotRefreshShowingWhat')}</span>
      <Button variant="secondary" size="xs" icon={<IconRefreshOutlineRegular size={14} />} onClick={onRetry}>{t('retry')}</Button>
    </div>
  )
}
