import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatEntityMarkdownLink, parseEntityUri } from '@moonweaveai/orsus-entity-ref/types'
import {
  Copy, CornerDownRight, Ellipsis, Forward, ListTodo, MessageSquareQuote, MessageSquareReply, Pencil, Pin, PinOff, SmilePlus,
  SquarePlus, SquareTerminal, ListChecks, Trash2, Undo2,
} from 'lucide-react'
import { ErrorBar,
  EntityChip, IntelligentMarkdown, MenuSurface, kit, type MarkdownLabels,
  IconChevronDownOutlineRegular, IconCloseOutlineRegular, IconPinOutlineRegular, IconTrashOutlineRegular,
  isComposingKey, toolDisplayName,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Button, IconButton } from './ui.ts'
import type { ActOutcome, MessagesT } from './types.ts'
import type { MessageEntity, PersonEntity } from './entities.ts'
import type { GroupActiveWave, GroupLiveActivity, GroupWaveStepView, MessageTraceStep } from '../kinds.ts'
import { EMOJI, dayKey, dayLabel, hhmm, reactionsOf, type Directory } from './model.ts'
import { PersonAvatar } from './Faces.tsx'
import { AttachmentCard } from './Attachments.tsx'
import css from './Messages.module.css'
import { stepSummaryText } from './notice.ts'

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Render message text with inline `@mention` chips for the people and CLI agents in `dir`: a face or the program's mark.
 * Matches longer names before shorter prefixes and enforces a trailing word-character boundary
 * so `@test role 2` matches cleanly without being split by `@test role`.
 * @param text - raw message text or single line.
 * @param dir - person directory used to resolve names and avatars.
 * @returns plain text when no mention matches, or mixed text and inline avatar chip nodes.
 */
export function renderTextWithMentions(text: string, dir: Directory): ReactNode {
  if (text === '' || !text.includes('@')) return text
  const byName = new Map<string, { readonly id: string; readonly icon: ReactNode; readonly cli?: true }>()
  for (const { id, name } of dir.all) {
    if (name.trim() !== '' && !byName.has(name)) byName.set(name, { id, icon: <PersonAvatar dir={dir} id={id} size={16} live={false} /> })
  }
  // A member keeps the name when a program is called the same.
  for (const { id, name, icon: Icon } of dir.cli) if (!byName.has(name)) byName.set(name, { id, icon: <Icon />, cli: true })
  if (byName.size === 0) return text
  const names = [...byName.keys()].toSorted((a, b) => b.length - a.length).map(escapeRegExp).join('|')
  const re = new RegExp(`@(${names})(?![A-Za-z0-9_])`, 'g')
  const nodes: ReactNode[] = []
  let lastIndex = 0
  let matched = false
  for (let match = re.exec(text); match !== null; match = re.exec(text)) {
    const start = match.index
    if (start > 0 && /[A-Za-z0-9_]/.test(text.charAt(start - 1))) continue
    const name = match[1] as string // The pattern's one group always takes part.
    const { id, icon, cli } = byName.get(name) as { readonly id: string; readonly icon: ReactNode; readonly cli?: true }
    // The Host starts no program for a path or a longer word such as `@Codex.md`, so none is drawn.
    if (cli === true && (/[@/\\.]/u.test(text.charAt(start - 1)) || /^(?:[-/\\]|\.\w)/u.test(text.slice(start + match[0].length)))) continue
    matched = true
    if (start > lastIndex) nodes.push(text.slice(lastIndex, start))
    nodes.push(
      <span key={`mention-${start}-${id}`} className={css.mentionChip}>
        {icon}
        <span>{name}</span>
      </span>,
    )
    lastIndex = start + match[0].length
  }
  if (!matched) return text
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
  return nodes
}

/**
 * Markdown labels and mention renderer shared by the views that draw message text.
 * @param t - the messages dictionary.
 * @param dir - member directory resolving mentions.
 * @returns memoized `mdLabels` and `renderMentions`.
 */
export function useMessageProse(t: MessagesT, dir: Directory) {
  const mdLabels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel: t('md.copy'), copiedLabel: t('md.copied') },
    footnotes: t('md.footnotes'),
  }), [t])
  const renderMentions = useMemo(() => (text: string) => renderTextWithMentions(text, dir), [dir])
  return { mdLabels, renderMentions }
}

/** Props of {@link Reactions}. */
export interface ReactionsProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly message: MessageEntity
  /** Replies in the message's thread. */
  readonly replies: readonly MessageEntity[]
  readonly onToggle: (emoji: string) => void
  readonly onOpenThread: () => void
  /** Why this member cannot react; the chips are then read only. */
  readonly locked?: string | undefined
}

/**
 * Reaction chips and the thread summary under a message. The tooltip of a chip lists who reacted.
 * @param props - message, thread replies and callbacks.
 * @returns the chip row, or null when there is nothing to show.
 */
export function Reactions({ t, dir, self, message, replies, onToggle, onOpenThread, locked }: ReactionsProps) {
  const chips = reactionsOf(message)
  if (chips.length === 0 && replies.length === 0) return null
  const last = replies[replies.length - 1]
  return (
    <div className={css.rx}>
      {chips.map(([emoji, ids]) => {
        const names = ids.map(id => dir.name(id)).join(t('copy'))
        return (
          <button key={emoji} type="button" className={css.rxc} aria-pressed={ids.includes(self)}
            title={locked ?? names} disabled={locked !== undefined}
            aria-label={t('copy2', { emoji, length: ids.length, names })} onClick={() => { onToggle(emoji) }}>
            <span>{emoji}</span><span>{ids.length}</span>
          </button>
        )
      })}
      {last !== undefined && (
        <button type="button" className={css.replyPill} onClick={onOpenThread}>
          <CornerDownRight size={12} />
          <span>{t(replies.length === 1 ? 'oneReply' : 'replies', { length: replies.length })}</span>
          <span className={css.c3}>{hhmm(last.at)}</span>
        </button>
      )}
    </div>
  )
}

/** Props of {@link ReactPicker}. */
export interface ReactPickerProps {
  readonly t: MessagesT
  readonly onPick: (emoji: string) => void
  readonly onClose: () => void
}

/**
 * Emoji picker opened from a message toolbar.
 * @param props - picked and close callbacks.
 * @returns the picker.
 */
export function ReactPicker({ t, onPick, onClose }: ReactPickerProps) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.querySelector('button')?.focus() }, [])
  return (
    <div ref={ref} className={`${css.pop} ${css.rpick}`} role="dialog" aria-label={t('addReaction')}
      onKeyDown={(event) => { if (event.key === 'Escape' && !isComposingKey(event)) onClose() }}>
      {EMOJI.map(emoji => (
        <button key={emoji} type="button" aria-label={emoji} onClick={() => { onPick(emoji); onClose() }}>{emoji}</button>
      ))}
    </div>
  )
}

/** Props of {@link MsgActions}. */
export interface MsgActionsProps {
  readonly t: MessagesT
  readonly message: MessageEntity
  /** The viewer wrote the message, so edit is offered. */
  readonly mine: boolean
  /** Display name of the author, shown beside the toolbar of another member's message. */
  readonly author?: string
  readonly onReact: (emoji: string) => void
  readonly onThread: () => void
  readonly onPin: () => void
  readonly onEdit: () => void
  readonly onDelete?: (() => void) | undefined
  /** Deleting removes it for everybody, not only from the reader's view. */
  readonly forAll?: boolean | undefined
  /** Start selecting several messages with this one. */
  readonly onSelectMessage?: (() => void) | undefined
  /** Opens the forward dialog; the item is absent without it. */
  readonly onForward?: (() => void) | undefined
  /** The member is a viewer of the Space: the toolbar only names the author. */
  readonly readOnly?: boolean | undefined
}

/** Props of {@link messageMenu}. */
export interface MessageMenuProps {
  /** Delete the message. */
  readonly onDelete?: (() => void) | undefined
  /** Deleting removes it for everybody, not only from the reader's view. */
  readonly forAll?: boolean | undefined
  /** Start selecting several messages with this one. */
  readonly onSelectMessage?: (() => void) | undefined
  readonly t: MessagesT
  readonly text: string
  /** Puts the message into the composer as a quotation; absent for a viewer of the Space, who may only copy. */
  readonly onQuote?: (() => void) | undefined
  /** Opens the conversation's work session; the item is absent without it. */
  readonly onSession?: (() => void) | undefined
  /** Starts another work session although one may exist; the item is absent without it. */
  readonly onNewSession?: (() => void) | undefined
  /** Opens the task dialog; the item is absent without it. */
  readonly onTask?: (() => void) | undefined
}

/**
 * Rows of a message's right-click menu: quote, copy, task and work session.
 * @param props - message text and callbacks.
 * @returns the menu rows.
 */
export function messageMenu({
  t, text, onQuote, onSession, onNewSession, onTask, onDelete, forAll, onSelectMessage }: MessageMenuProps): kit.MenuEntry[] {
  return [
    ...(onQuote === undefined ? [] : [{ id: 'quote', label: t('quoteInComposer'), icon: MessageSquareQuote, onSelect: onQuote }]),
    // A refused clipboard write leaves the message on screen for manual selection.
    { id: 'copy', label: t('copyMessage'), icon: Copy, onSelect: () => { void navigator.clipboard.writeText(text) } },
    ...(onTask === undefined && onSession === undefined ? [] : [{ type: 'sep' as const }]),
    ...(onTask === undefined ? [] : [{ id: 'task', label: t('makeThisATask'), icon: ListTodo, onSelect: onTask }]),
    ...(onSession === undefined ? [] : [{ id: 'session', label: t('startSessionFromHere'), icon: SquareTerminal, onSelect: onSession }]),
    ...(onNewSession === undefined ? [] : [{ id: 'session-new', label: t('startNewSessionFromHere'), icon: SquarePlus, onSelect: onNewSession }]),
    ...(onSelectMessage === undefined ? [] : [{ id: 'select', label: t('selectMessages'), icon: ListChecks, onSelect: onSelectMessage }]),
    ...(onDelete === undefined ? []
      : [{ id: 'delete', label: t(forAll === true ? 'delete' : 'deleteForMe'), icon: Trash2, danger: true, onSelect: onDelete }]),
  ]
}

/**
 * Toolbar of one message: react, reply in thread, pin, and an overflow menu (thread, pin, forward, edit, delete).
 * A card projected from the agent bus cannot be edited or deleted.
 * @param props - message, ownership and callbacks.
 * @returns the toolbar.
 */
export function MsgActions({
  t, message, mine, author, onReact, onThread, onPin, onEdit, onDelete, forAll, onSelectMessage, onForward, readOnly,
}: MsgActionsProps) {
  const [picking, setPicking] = useState(false)
  const by = author !== undefined && <span className={`${css.caption} ${css.c4} ${css.actor}`}>{t('by', { author })}</span>
  if (readOnly === true) return <div className={css.acts}>{by}</div>
  const pinned = message.pinnedBy !== undefined
  const items: kit.MenuEntry[] = [
    { id: 'thread', label: t('replyInThread'), icon: MessageSquareReply, onSelect: onThread },
    { id: 'pin', label: pinned ? t('unpin') : t('pinMessage'), icon: pinned ? PinOff : Pin, onSelect: onPin },
    ...(onForward === undefined ? [] : [{ id: 'forward', label: t('forwardTo2'), icon: Forward, onSelect: onForward }]),
    ...(onSelectMessage === undefined ? [] : [{ id: 'select', label: t('selectMessages'), icon: ListChecks, onSelect: onSelectMessage }]),
    ...(message.card || onDelete === undefined ? [] : [
      { type: 'sep' as const },
      ...(mine && message.forwardedFrom === undefined ? [{ id: 'edit', label: t('edit'), icon: Pencil, onSelect: onEdit }] : []),
      { id: 'delete', label: t(forAll === true ? 'delete' : 'deleteForMe'), icon: Trash2, danger: true, onSelect: onDelete },
    ]),
  ]
  return (
    <div className={css.acts} data-show={picking || undefined}>
      <IconButton icon={SmilePlus} label={t('addReaction')} size="xs" onClick={() => { setPicking(!picking) }} />
      {picking && <ReactPicker t={t} onPick={onReact} onClose={() => { setPicking(false) }} />}
      <IconButton icon={MessageSquareReply} label={t('replyInThread')} size="xs" onClick={onThread} />
      <IconButton icon={pinned ? PinOff : Pin} label={pinned ? t('unpin') : t('pin')} size="xs" pressed={pinned}
        onClick={onPin} />
      <kit.Menu align="end" label={t('more')} items={items} trigger={props => (
        <IconButton icon={Ellipsis} label={t('more')} size="xs" ref={props.ref} onClick={props.onClick} aria-expanded={props['aria-expanded']} />
      )} />
      {by}
    </div>
  )
}

/** Props of {@link MsgMarks}. */
export interface MsgMarksProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly message: MessageEntity
}

/**
 * Pin and edit markers of a message.
 * @param props - message and directory.
 * @returns the marker row, or null when the message is neither pinned nor edited.
 */
export function MsgMarks({ t, dir, message }: MsgMarksProps) {
  if (message.pinnedBy === undefined && !message.edited) return null
  return (
    <div className={css.marks}>
      {message.pinnedBy !== undefined && (
        <span className={css.pinmark}><IconPinOutlineRegular size={12} />{t('pinnedBy', { p1: dir.name(message.pinnedBy) })}</span>
      )}
      {message.edited && <span className={`${css.caption} ${css.c4}`}>{t('edited')}</span>}
    </div>
  )
}

/** Props of {@link Tomb}. */
export interface TombProps {
  readonly t: MessagesT
  /** Absent for a member who cannot restore the message. */
  readonly onRestore?: (() => void) | undefined
}

/**
 * Placeholder of a deleted message with its undo.
 * @param props - restore callback.
 * @returns the tombstone row.
 */
export function Tomb({ t, onRestore }: TombProps) {
  return (
    <div className={css.tomb}>
      <IconTrashOutlineRegular size={14} />
      {t('messageDeletedAgentsThatAlready')}
      <span className={css.grow} />
      {onRestore !== undefined && (
        <Button size="xs" variant="ghost" icon={<Undo2 size={14} />} onClick={onRestore}>{t('undo')}</Button>
      )}
    </div>
  )
}

/** Props of {@link EditBox}. */
export interface EditBoxProps {
  readonly t: MessagesT
  readonly initial: string
  /** Optional person directory enabling `@` mention completion inserting canonical `orsus://` links. */
  readonly dir?: Directory | undefined
  readonly onSave: (text: string) => void
  readonly onCancel: () => void
}

const EDIT_MENTION_RE = /(?:^|[\s(（【「『,，.。!！?？:：;；])@([^@\s]*)$/u

/**
 * Inline editor of the viewer's own message with `@` mention completion inserting canonical `orsus://` links.
 * @param props - starting text, optional person directory, and callbacks.
 * @returns the editor.
 */
export function EditBox({ t, initial, dir, onSave, onCancel }: EditBoxProps) {
  const [value, setValue] = useState(initial)
  const [caret, setCaret] = useState(initial.length)
  const [mentionIdx, setMentionIdx] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const empty = value.trim() === ''
  const save = (): void => { if (!empty) onSave(value.trim()) }

  const mentionMatch = useMemo(() => {
    if (dir === undefined || mentionDismissed) return null
    const before = value.slice(0, caret)
    const match = EDIT_MENTION_RE.exec(before)
    if (match === null) return null
    const atIndex = match.index + match[0].lastIndexOf('@')
    return { atIndex, endIndex: caret, query: (match[1] ?? '').toLowerCase() }
  }, [dir, mentionDismissed, value, caret])

  const mentionCandidates = useMemo(() => {
    if (dir === undefined || mentionMatch === null) return []
    type CliRow = Directory['cli'][number]
    type Candidate =
      | { readonly kind: 'person'; readonly id: string; readonly name: string; readonly person: PersonEntity }
      | { readonly kind: 'cli'; readonly id: string; readonly name: string; readonly cli: CliRow }
    const peopleRows: Candidate[] = dir.all
      .filter(person =>
        person.status === 'active'
        && (mentionMatch.query === '' || person.name.toLowerCase().includes(mentionMatch.query)))
      .map(person => ({ kind: 'person', id: person.id, name: person.name, person }))
    const takenNames = new Set(dir.all.map(person => person.name))
    const cliRows: Candidate[] = dir.cli
      .filter(cli =>
        !takenNames.has(cli.name)
        && (mentionMatch.query === '' || cli.name.toLowerCase().includes(mentionMatch.query) || cli.id.toLowerCase().includes(mentionMatch.query)))
      .map(cli => ({ kind: 'cli', id: `cli:${cli.id}`, name: cli.name, cli }))
    return [...peopleRows, ...cliRows]
  }, [dir, mentionMatch])

  const mentionOpen = mentionMatch !== null && mentionCandidates.length > 0
  const clampedIdx = mentionCandidates.length === 0 ? 0 : Math.min(mentionIdx, mentionCandidates.length - 1)

  const insertMention = (candidate: (typeof mentionCandidates)[number]): void => {
    if (mentionMatch === null) return
    const replacement = candidate.kind === 'person'
      ? formatEntityMarkdownLink({
        kind: candidate.person.kind === 'agent' ? 'agent' : 'person',
        id: candidate.person.id,
        label: candidate.person.name,
      })
      : `@${candidate.cli.name}`
    const before = value.slice(0, mentionMatch.atIndex)
    const after = value.slice(mentionMatch.endIndex)
    const spacer = after.startsWith(' ') ? '' : ' '
    const nextValue = `${before}${replacement}${spacer}${after}`
    const nextCaret = before.length + replacement.length + spacer.length
    setValue(nextValue)
    setCaret(nextCaret)
    setMentionDismissed(false)
    setMentionIdx(0)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el !== null) {
        el.focus()
        el.setSelectionRange(nextCaret, nextCaret)
      }
    })
  }

  return (
    <div className={`${css.edit} ${css.editWrap}`}>
      {mentionOpen && dir !== undefined && (
        <MenuSurface className={css.editMentionPop} role="listbox" aria-label={t('mention')}>
          {mentionCandidates.map((candidate, index) => (
            <button
              key={candidate.id}
              type="button"
              className={css.popItem}
              role="option"
              aria-selected={index === clampedIdx}
              data-active={index === clampedIdx || undefined}
              onMouseEnter={() => { setMentionIdx(index) }}
              onMouseDown={(event) => { event.preventDefault() }}
              onClick={() => { insertMention(candidate) }}
            >
              {candidate.kind === 'person'
                ? <PersonAvatar dir={dir} id={candidate.person.id} size={20} live={false} />
                : <candidate.cli.icon />}
              <span className={css.grow}>{candidate.name}</span>
              {candidate.kind === 'cli' && candidate.cli.detail !== '' && (
                <span className={`${css.caption} ${css.c3}`}>{candidate.cli.detail}</span>
              )}
            </button>
          ))}
        </MenuSurface>
      )}
      <textarea
        ref={textareaRef}
        autoFocus
        rows={2}
        value={value}
        aria-label={t('editMessage')}
        onChange={(event) => {
          setValue(event.target.value)
          setCaret(event.target.selectionStart)
          setMentionDismissed(false)
          setMentionIdx(0)
        }}
        onSelect={(event) => {
          setCaret(event.currentTarget.selectionStart)
        }}
        onKeyDown={(event) => {
          if (isComposingKey(event)) return
          if (mentionOpen) {
            if (event.key === 'ArrowDown') { event.preventDefault(); setMentionIdx(i => (i + 1) % mentionCandidates.length); return }
            if (event.key === 'ArrowUp') { event.preventDefault(); setMentionIdx(i => (i - 1 + mentionCandidates.length) % mentionCandidates.length); return }
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault()
              const picked = mentionCandidates[clampedIdx]
              if (picked !== undefined) insertMention(picked)
              return
            }
            if (event.key === 'Escape') { event.preventDefault(); setMentionDismissed(true); return }
          }
          if (event.key === 'Escape') onCancel()
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) save()
        }}
      />
      <div className={css.row} style={{ gap: 'var(--dsw-space-2)' }}>
        <span className={`${css.caption} ${css.c3} ${css.grow}`} role={empty ? 'alert' : undefined}>
          {empty
            ? t('aMessageCannotBeEmpty')
            : t('agentsThatAlreadyRepliedAre')}
        </span>
        <Button size="xs" variant="ghost" onClick={onCancel} kbd="Esc">{t('cancel')}</Button>
        <Button size="xs" variant="primary" disabled={empty} onClick={save} kbd="⌘↵">{t('save')}</Button>
      </div>
    </div>
  )
}

/** Props of {@link ThreadPanel}. */
export interface ThreadPanelProps {
  readonly t: MessagesT
  readonly dir: Directory
  /** The message the thread belongs to. */
  readonly parent: MessageEntity | undefined
  readonly replies: readonly MessageEntity[]
  /** Send a reply; `restore` puts its text back into the reply field. */
  readonly onReply: (text: string, restore: () => void) => void
  readonly onClose: () => void
  /** Replies of this thread still on their way. */
  readonly pending?: ReactNode
  /** Why this member cannot reply; replaces the reply field. */
  readonly locked?: string | undefined
}

/**
 * Right-hand panel with the replies to one message.
 * @param props - parent, replies and callbacks.
 * @returns the panel.
 */
export function ThreadPanel({ t, dir, parent, replies, onReply, onClose, locked, pending }: ThreadPanelProps) {
  const [value, setValue] = useState('')
  const { mdLabels, renderMentions } = useMessageProse(t, dir)
  const send = (): void => {
    const text = value.trim()
    if (text === '') return
    onReply(text, () => { setValue(draft => draft === '' ? text : `${draft} ${text}`) })
    setValue('')
  }
  return (
    <aside className={css.threadp} aria-label={t('thread')}>
      <div className={css.detHead}>
        <span className={css.grow}>{t('thread')}</span>
        <IconButton icon={IconCloseOutlineRegular} label={t('close')} onClick={onClose} />
      </div>
      <div className={css.threadpBody}>
        <div className={css.quote}>
          {parent !== undefined && !parent.deleted
            ? (
              <>
                <span className={`${css.ui} ${css.c1}`}>{dir.name(parent.from)}</span>{' '}
                <span className={`${css.caption} ${css.c3}`}>{hhmm(parent.at)}</span>
                <div className={css.threadProse}>
                  <IntelligentMarkdown text={parent.text} labels={mdLabels} variant="compact" renderInlineText={renderMentions} />
                </div>
              </>
            )
            : <span className={`${css.uiReg} ${css.c3}`}>{t('messageDeleted')}</span>}
        </div>
        <div className={`${css.caption} ${css.c3} ${css.threadpCount}`}>
          {replies.length > 0 ? t(replies.length === 1 ? 'oneReply' : 'replies', { length: replies.length }) : t('noRepliesYet')}
        </div>
        {replies.map((reply, index) => {
          const prevReply = index > 0 ? replies[index - 1] : undefined
          const showDay = index === 0
            ? parent !== undefined && dayKey(parent.at) !== dayKey(reply.at)
            : prevReply !== undefined && dayKey(prevReply.at) !== dayKey(reply.at)
          return (
            <Fragment key={reply.id}>
              {showDay && <div className={css.day}>{dayLabel(t, reply.at)}</div>}
              <div className={css.reply}>
                <PersonAvatar dir={dir} id={reply.from} size={24} />
                <span className={`${css.col} ${css.grow}`}>
                  <span className={css.replyMeta}>
                    <span className={`${css.ui} ${css.c1}`}>{dir.name(reply.from)}</span>
                    <span className={`${css.caption} ${css.c3}`}>{hhmm(reply.at)}</span>
                  </span>
                  {reply.deleted
                    ? <span className={`${css.uiReg} ${css.c1}`}>{t('messageDeleted')}</span>
                    : (
                      <div className={css.threadProse}>
                        <IntelligentMarkdown text={reply.text} labels={mdLabels} variant="compact" renderInlineText={renderMentions} />
                        {(reply.attachments as MessageEntity['attachments'] | undefined)?.map(file => (
                          <AttachmentCard key={file.id} t={t} messageId={reply.id} file={file} />
                        ))}
                      </div>
                    )}
                </span>
              </div>
            </Fragment>
          )
        })}
        {pending}
      </div>
      {locked !== undefined
        ? <div className={css.threadpFoot}><div className={`${css.caption} ${css.c3}`} role="status">{locked}</div></div>
        : (
          <div className={css.threadpFoot}>
            <div className={css.field}>
              <input value={value} placeholder={t('replyInThread2')} aria-label={t('replyInThread3')}
                onChange={(event) => { setValue(event.target.value) }}
                onKeyDown={(event) => { if (event.key === 'Enter' && !isComposingKey(event)) send() }} />
            </div>
            <div className={`${css.caption} ${css.c4} ${css.threadpNote}`}>{t('threadReplyRouting')}</div>
          </div>
        )}
    </aside>
  )
}

function activityPhaseShort(t: MessagesT, activity: GroupLiveActivity): string {
  switch (activity.phase) {
    case 'streaming': return t('stream.streaming')
    case 'tool': return activity.currentToolLabel !== undefined && activity.currentToolLabel !== ''
      ? t('stream.callingTool', { tool: toolDisplayName(activity.currentToolLabel) })
      : t('stream.callingToolGeneric')
    case 'planning': return t('stream.planning')
    case 'waiting-approval': return t('stream.waitingApproval')
    case 'thinking': return t('stream.thinking')
  }
}

/**
 * Determine whether a collaboration wave is currently active.
 * @param wave - optional collaboration wave projected on a conversation.
 * @returns true while the wave has not reached a terminal status.
 */
export function isWaveActive(wave: GroupActiveWave | undefined): wave is GroupActiveWave {
  return wave !== undefined && wave.status !== 'done' && wave.status !== 'stopped' && wave.status !== 'failed'
}

function isVisibleWorkSessionId(sessionId: string | undefined): sessionId is string {
  if (sessionId === undefined) return false
  const trimmed = sessionId.trim()
  return trimmed !== '' && !trimmed.startsWith('resident-')
}

function formatTraceDuration(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return undefined
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

/** Props of {@link ExecutionTraceBar}. */
export interface ExecutionTraceBarProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly steps: readonly MessageTraceStep[]
  /** True while the agent is still actively streaming this turn. */
  readonly live?: boolean | undefined
  /** Jump to a real user-visible Work Session at an optional turn sequence. */
  readonly onOpenWorkSession?: ((sessionId: string, options?: { readonly turnSeq?: number }) => void) | undefined
}

/**
 * Collapsible execution trace bar rendered on an Agent's live or persisted reply.
 * Expands inline to show exact tool steps, referenced `orsus://` entity chips, and a jump
 * button when a real user-visible Work Session exists.
 * @param props - translator, directory, trace steps, live flag, and optional work session opener.
 * @returns the collapsible trace bar, or `null` when there are no steps.
 */
export function ExecutionTraceBar({ t, dir, steps, live, onOpenWorkSession }: ExecutionTraceBarProps) {
  const [open, setOpen] = useState(false)
  if (steps.length === 0) return null
  const lastSummary = [...steps].reverse().find(step => step.summary !== undefined && step.summary.trim() !== '')
  const lastWorded = lastSummary?.summary === undefined ? undefined : stepSummaryText(t, lastSummary.summary.trim(), lastSummary.tool)
  const headline = live === true
    ? t('trace.running', { n: steps.length })
    : lastWorded !== undefined
      ? t('trace.summary', { n: steps.length, summary: lastWorded })
      : t('trace.stepsOnly', { n: steps.length })
  const linkedWorkStep = steps.find(step => isVisibleWorkSessionId(step.workSessionId))

  return (
    <div className={css.traceBar} data-comms-trace-bar="">
      <button
        type="button"
        className={css.traceToggle}
        aria-expanded={open}
        aria-label={t('trace.toggleAria')}
        onClick={() => { setOpen(prev => !prev) }}
      >
        <IconChevronDownOutlineRegular size={12} className={css.chev} />
        <span className={`${css.grow} ${css.trunc}`}>{headline}</span>
      </button>
      {open && (
        <div className={css.traceList} data-comms-trace-steps="">
          {steps.map((step, index) => {
            const dur = formatTraceDuration(step.durationMs)
            const parsedRefs = (step.entityUris ?? [])
              .map(uri => parseEntityUri(uri))
              .filter((ref): ref is NonNullable<ReturnType<typeof parseEntityUri>> => ref !== undefined)
            const collaborators = step.collaboratingResidents ?? []
            return (
              <div key={`${step.tool}:${index}`} className={css.traceStepRow} data-trace-step={step.tool}>
                <div className={css.traceStepHead}>
                  <span className={css.traceTool}>{toolDisplayName(step.tool)}</span>
                  {dur !== undefined && <span className={css.traceDuration}>{dur}</span>}
                  {collaborators.length > 0 && (
                    <span className={`${css.caption} ${css.c3}`}>
                      {collaborators.map(id => dir.name(id)).join(t('copy'))}
                    </span>
                  )}
                </div>
                {step.summary !== undefined && step.summary.trim() !== '' && (
                  <div className={css.traceStepSummary}>{stepSummaryText(t, step.summary, step.tool)}</div>
                )}
                {parsedRefs.length > 0 && (
                  <div className={css.traceChips}>
                    {parsedRefs.map(ref => (
                      <EntityChip
                        key={`${ref.kind}:${ref.id}`}
                        kind={ref.kind}
                        id={ref.id}
                        size="sm"
                      />
                    ))}
                  </div>
                )}
              </div>
            )
          })}
          {linkedWorkStep !== undefined && isVisibleWorkSessionId(linkedWorkStep.workSessionId) && (() => {
            const workSessionId = linkedWorkStep.workSessionId
            const turnSeq = linkedWorkStep.turnSeq
            return (
              <div className={css.traceWorkSessionBtn}>
                {onOpenWorkSession !== undefined
                  ? (
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => {
                        onOpenWorkSession(
                          workSessionId,
                          turnSeq === undefined ? undefined : { turnSeq },
                        )
                      }}
                    >
                      {t('trace.openWorkSession')}
                    </Button>
                  )
                  : (
                    <EntityChip
                      kind="session"
                      id={workSessionId}
                      label={t('entity.sessionFallback')}
                      size="sm"
                    />
                  )}
              </div>
            )
          })()}
        </div>
      )}
    </div>
  )
}

/** Props of {@link LiveStreamBubble}. */
export interface LiveStreamBubbleProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly activity: GroupLiveActivity
  readonly mdLabels: MarkdownLabels
  readonly renderMentions: (text: string) => ReactNode
  readonly onOpenWorkSession?: ((sessionId: string, options?: { readonly turnSeq?: number }) => void) | undefined
}

/**
 * Real-time streaming agent message row rendered at the bottom of the thread while a Resident is active.
 * @param props - translator, directory, live activity telemetry, markdown labels, and mention renderer.
 * @returns the live streaming bubble.
 */
export function LiveStreamBubble({ t, dir, activity, mdLabels, renderMentions, onOpenWorkSession }: LiveStreamBubbleProps) {
  const displayName = activity.agentName ?? dir.name(activity.agentId)
  const avatarState = activity.phase === 'tool'
    ? 'working'
    : activity.phase === 'waiting-approval'
      ? 'waiting'
      : 'thinking'
  const dotTone = activity.phase === 'waiting-approval' ? 'warning' : 'info'
  const liveSteps = activity.traceSteps ?? []
  return (
    <div
      className={`${css.msg} ${css.streamMsg}`}
      role="status"
      aria-live="polite"
      data-stream-agent={activity.agentId}
      data-testid="live-stream-bubble"
    >
      <PersonAvatar dir={dir} id={activity.agentId} size={28} state={avatarState} live />
      <div className={css.msgBody}>
        <div className={css.msgMeta}>
          <span className={`${css.ui} ${css.c1}`}>{displayName}</span>
          <span className={css.streamStatusPill}>
            <span className={css.dot} data-v={dotTone} />
            <span>{activityPhaseShort(t, activity)}</span>
          </span>
        </div>
        {liveSteps.length > 0 && (
          <ExecutionTraceBar t={t} dir={dir} steps={liveSteps} live onOpenWorkSession={onOpenWorkSession} />
        )}
        {activity.partialText !== undefined && activity.partialText !== '' && (
          <div className={css.prose}>
            <IntelligentMarkdown text={activity.partialText} streaming labels={mdLabels} renderInlineText={renderMentions} />
          </div>
        )}
      </div>
    </div>
  )
}

/** Payload sent when a human responds to an inline elicitation step. */
export interface CollabStepResponseInput {
  readonly waveId: string
  readonly stepId: string
  readonly verdict: 'confirm' | 'revise' | 'abort'
  readonly note?: string
}

/** Props of {@link ElicitationGateCard}. */
export interface ElicitationGateCardProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly waveId: string
  readonly step: GroupWaveStepView
  readonly onRespond?: ((input: CollabStepResponseInput) => Promise<ActOutcome> | void) | undefined
}

/**
 * High-clarity interactive confirmation card rendered inline in a thread when a collaboration wave step
 * requires human input or approval.
 * @param props - translator, directory, wave id, step view, and response handler.
 * @returns the elicitation gate card.
 */
export function ElicitationGateCard({ t, dir, waveId, step, onRespond }: ElicitationGateCardProps) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const humanName = step.assigneeName ?? dir.name(step.assigneeId)
  const promptBody = step.humanPrompt !== undefined && step.humanPrompt.trim() !== ''
    ? step.humanPrompt
    : step.objective

  const submit = async (verdict: 'confirm' | 'revise' | 'abort'): Promise<void> => {
    if (busy || onRespond === undefined) return
    setBusy(true)
    setFailed(false)
    try {
      const trimmed = note.trim()
      const outcome = await onRespond({
        waveId,
        stepId: step.stepId,
        verdict,
        ...(trimmed === '' ? {} : { note: trimmed }),
      })
      if (outcome !== undefined && !outcome.ok) setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      className={css.elicitCard}
      role="region"
      aria-label={t('elicitation.cardAria', { title: step.title })}
      data-elicitation-step={step.stepId}
      data-wave-id={waveId}
    >
      <div className={css.elicitHead}>
        <PersonAvatar dir={dir} id={step.assigneeId} size={22} state="waiting" live={false} />
        <span className={`${css.ui} ${css.c1} ${css.grow} ${css.trunc}`}>
          {t('elicitation.targetHuman', { name: humanName })}
        </span>
        <span className={css.waveBadge} data-status="input-required">{t('wave.status.inputRequired')}</span>
      </div>
      <div className={css.elicitTitle}>{step.title}</div>
      {promptBody.trim() !== '' && <p className={css.elicitPrompt}>{promptBody}</p>}
      <input
        type="text"
        className={css.elicitInput}
        value={note}
        disabled={busy}
        aria-label={t('elicitation.noteLabel')}
        placeholder={t('elicitation.notePlaceholder')}
        onChange={(event) => { setNote(event.target.value) }}
      />
      <div className={css.elicitActions}>
        <Button size="xs" variant="primary" disabled={busy || onRespond === undefined} onClick={() => { void submit('confirm') }}>
          {t('elicitation.confirm')}
        </Button>
        <Button size="xs" variant="secondary" disabled={busy || onRespond === undefined} onClick={() => { void submit('revise') }}>
          {t('elicitation.revise')}
        </Button>
        <Button size="xs" variant="ghost" disabled={busy || onRespond === undefined} onClick={() => { void submit('abort') }}>
          {t('elicitation.abort')}
        </Button>
      </div>
      {failed && <ErrorBar onDismiss={() => { setFailed(false) }}>{t('elicitation.failed')}</ErrorBar>}
    </section>
  )
}
