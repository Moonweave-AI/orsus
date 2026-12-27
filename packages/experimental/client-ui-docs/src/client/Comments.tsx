/**
 * Comments column of the open doc: Open/Resolved tabs, threads with anchors, replies, inline edit,
 * canonical PersonAvatar, `orsus://` EntityRichText rendering, and `@` mention autocomplete.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Ellipsis } from 'lucide-react'
import {
  EntityRichText, IconCloseOutlineRegular, QuietField, kit, EmptyState, isComposingKey, useUnmountSave,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsController, Outcome } from './controller.ts'
import type { DocsT } from './locales.ts'
import { personOf } from './people.ts'
import type { CommentAnchor, CommentEntity, Person } from './types.ts'
import css from './Docs.module.css'

const { Badge, IconButton, Menu, PeekFrame, PersonAvatar, Segmented } = kit

/** Props of {@link CommentsPanel} and {@link CommentThreads}. */
export interface CommentsPanelProps {
  readonly t: DocsT
  readonly now: number
  readonly commands: DocsController
  readonly docId: string
  readonly comments: readonly CommentEntity[]
  readonly people: readonly Person[]
  readonly anchor: CommentAnchor | null
  readonly report: (outcome: Outcome, done?: string) => void
}

const PERSON_LINK = /\[([^\]]*)\]\((orsus:\/\/(?:person|agent)\/[^)\s]+)\)/g

/** A comment as its author types it: names in place of links, with the link each name stands for. */
function toDraft(text: string): { readonly draft: string; readonly links: ReadonlyMap<string, string> } {
  const links = new Map<string, string>()
  const draft = text.replace(PERSON_LINK, (_all, name: string, uri: string) => {
    links.set(name, uri)
    return `@${name}`
  })
  return { draft, links }
}

/** Put the links back for every picked name still in the text; the longest name goes first. */
function toStored(draft: string, links: ReadonlyMap<string, string>): string {
  if (links.size === 0) return draft
  const names = [...links.keys()].sort((a, b) => b.length - a.length).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return draft.replace(new RegExp(`@(${names.join('|')})`, 'g'), (_all, name: string) => `[${name}](${links.get(name)})`)
}

/**
 * One input row: text field, optional `@` mention autocomplete inserting canonical `orsus://` links, and send on Enter.
 * @param props - copy, the people to mention, the writing member and their avatar size, and the send command, which
 * answers whether the text was stored.
 * @returns the row.
 */
export function CommentComposer({
  t,
  label,
  placeholder,
  people,
  onSend,
  self,
  avatarSize = 22,
  autoFocus,
}: {
  readonly t: DocsT
  readonly label: string
  readonly placeholder: string
  readonly people: readonly Person[]
  readonly onSend: (text: string) => Promise<boolean>
  /** The member writing, shown beside the field. */
  readonly self?: Person | undefined
  readonly avatarSize?: number | undefined
  readonly autoFocus?: boolean | undefined
}): ReactNode {
  const [text, setText] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const [dismissedAt, setDismissedAt] = useState<string | null>(null)
  const links = useRef(new Map<string, string>())
  const send = async (): Promise<void> => {
    const value = toStored(text.trim(), links.current)
    if (value === '') return
    if (await onSend(value)) {
      links.current.clear()
      setText('')
      setDismissedAt(null)
    }
  }
  const mentionMatch = /@([^\s@]*)$/.exec(text)
  const mentionToken = mentionMatch?.[0] ?? null
  const mentionCandidates = mentionMatch === null || dismissedAt === mentionToken
    ? []
    : people.filter(p => p.name.toLowerCase().includes((mentionMatch[1] ?? '').toLowerCase())).slice(0, 6)

  useEffect(() => {
    setActiveIdx(0)
    if (mentionToken !== dismissedAt) setDismissedAt(null)
  }, [mentionToken])

  const clampedIdx = mentionCandidates.length === 0 ? 0 : Math.min(activeIdx, mentionCandidates.length - 1)

  const pickMention = (person: Person): void => {
    const uriKind = person.kind === 'agent' ? 'agent' : 'person'
    links.current.set(person.name, `orsus://${uriKind}/${encodeURIComponent(person.id)}`)
    setText(prev => prev.replace(/@[^\s@]*$/, () => `@${person.name} `))
    setActiveIdx(0)
    setDismissedAt(null)
  }

  return (
    <div>
      {mentionCandidates.length > 0 && (
        <div className={css.mentionPop} role="listbox" aria-label={t('share.add')}>
          {mentionCandidates.map((person, idx) => (
            <button
              key={person.id}
              type="button"
              role="option"
              aria-selected={idx === clampedIdx}
              data-active={idx === clampedIdx || undefined}
              className={css.mentionItem}
              onMouseEnter={() => { setActiveIdx(idx) }}
              onMouseDown={(event) => { event.preventDefault(); pickMention(person) }}
              onClick={() => { pickMention(person) }}
            >
              <PersonAvatar id={person.id} name={person.name} kind={person.kind} avatar={person.avatar}
                online={person.kind === 'agent' && person.online} size={18} presence />
              <span className={css.grow}>{person.name}</span>
              {person.kind === 'agent' ? <Badge>{t('person.agent')}</Badge> : null}
            </button>
          ))}
        </div>
      )}
      <div className={css.composer}>
        {self === undefined ? null : <PersonAvatar id={self.id} name={self.name} kind={self.kind} avatar={self.avatar}
          size={avatarSize} presence />}
        <input
          autoFocus={autoFocus}
          value={text}
          aria-label={label}
          placeholder={placeholder}
          aria-expanded={mentionCandidates.length > 0}
          onChange={(event) => { setText(event.target.value) }}
          onKeyDown={(event) => {
            if (isComposingKey(event)) return
            if (mentionCandidates.length > 0) {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setActiveIdx(prev => (prev + 1) % mentionCandidates.length)
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setActiveIdx(prev => (prev - 1 + mentionCandidates.length) % mentionCandidates.length)
                return
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault()
                const chosen = mentionCandidates[clampedIdx]
                if (chosen !== undefined) pickMention(chosen)
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                setDismissedAt(mentionToken)
                return
              }
            }
            if (event.key === 'Enter') { event.preventDefault(); void send() }
          }}
        />
      </div>
    </div>
  )
}

const commentsOf = (comments: readonly CommentEntity[], docId: string): readonly CommentEntity[] =>
  comments.filter(comment => comment.on.kind === 'doc' && comment.on.id === docId)

const countOf = (mine: readonly CommentEntity[], threads: readonly CommentEntity[]): number =>
  threads.length + mine.filter(reply => threads.some(item => item.id === reply.parent)).length

/**
 * Render the comments of one doc in the page's side panel.
 * @param props - the doc's comments, the selection to anchor to, and the commands.
 * @returns the panel.
 */
export function CommentsPanel(props: CommentsPanelProps): ReactNode {
  const { t, commands, docId, comments } = props
  const mine = commentsOf(comments, docId)
  const open = mine.filter(comment => comment.parent === undefined && comment.resolved !== true)
  return (
    <aside className={css.commentsPanel} aria-label={t('comments.title')}>
      <PeekFrame variant="panel" title={`${t('comments.title')} ${countOf(mine, open)}`} onClose={() => { commands.toggleComments() }}>
        <CommentThreads {...props} />
      </PeekFrame>
    </aside>
  )
}

/**
 * Render comment threads and the field that adds one. Inside a page (`inline`) an empty list draws nothing, and the
 * open and resolved tabs appear once a thread is resolved.
 * @param props - the doc's comments, the selection to anchor to, the commands, and the placement.
 * @returns the threads.
 */
export function CommentThreads({
  t, now, commands, docId, comments, people, anchor, report, inline = false,
}: CommentsPanelProps & { readonly inline?: boolean }): ReactNode {
  const [tab, setTab] = useState<'open' | 'resolved'>('open')
  const [editing, setEditing] = useState<{ readonly id: string; readonly value: string } | null>(null)
  const [replyingTo, setReplyingTo] = useState<string | null>(null)
  const mine = commentsOf(comments, docId)
  const top = mine.filter(comment => comment.parent === undefined)
  const open = top.filter(comment => comment.resolved !== true)
  const resolved = top.filter(comment => comment.resolved === true)
  const shown = tab === 'open' ? open : resolved
  const avatarSize = inline ? 20 : 22
  const person = (id: string): Person => personOf(people, id)
  const send = async (text: string, extra: Record<string, string | CommentAnchor>): Promise<boolean> => {
    const outcome = await commands.run('createComment', { on: { kind: 'doc', id: docId }, text, ...extra })
    report(outcome)
    return outcome.ok
  }
  const owed = useUnmountSave()
  const commitEdit = async (comment: CommentEntity, next: string): Promise<void> => {
    owed.drop()
    setEditing(null)
    const trimmed = toStored(next.trim(), toDraft(comment.text).links)
    if (trimmed === '' || trimmed === comment.text) return
    report(await commands.run('editComment', { id: comment.id, text: trimmed }))
  }
  const entry = (comment: CommentEntity, thread: boolean): ReactNode => {
    const visitor = comment.publicVisitor === true
    const who: Person = visitor
      ? { id: comment.by, name: comment.visitorName ?? t('comments.visitor'), kind: 'human', self: false }
      : person(comment.by)
    const isEditing = editing?.id === comment.id
    return (
      <div key={comment.id} className={css.comment}>
        <PersonAvatar id={who.id} name={who.name} kind={who.kind} avatar={who.avatar}
          online={who.kind === 'agent' && who.online} size={avatarSize} presence />
        <div className={css.commentBody}>
          <div className={css.commentHead}>
            <b className={css.commentName}>{who.name}</b>
            {who.kind === 'agent' ? <> <Badge>{t('person.agent')}</Badge></> : null}
            {visitor ? <> <Badge>{t('comments.publicVisitor')}</Badge></> : null}
            <span className={css.commentWhen}> · {kit.relativeAgeText(t, comment.at, now)}{comment.edited === true ? ` · ${t('comments.edited')}` : ''}</span>
          </div>
          {isEditing ? (
            <span onKeyDown={(event) => {
              if (event.key !== 'Escape' || isComposingKey(event)) return
              event.preventDefault()
              event.stopPropagation()
              owed.drop()
              setEditing(null)
            }}
            >
              <QuietField
                autoFocus
                value={editing.value}
                label={t('comments.edit')}
                width="100%"
                onChange={(value) => { setEditing({ id: comment.id, value }); owed.hold(() => { void commitEdit(comment, value) }) }}
                onBlur={() => { void commitEdit(comment, editing.value) }}
              />
            </span>
          ) : (
            <p className={css.commentText}>{visitor ? comment.text : <EntityRichText text={comment.text} size="sm" />}</p>
          )}
          {!thread || comment.anchor === undefined ? null : (
            <span className={css.caption} data-detached={comment.detached === true || undefined}>
              <EntityRichText text={comment.detached === true ? t('comments.detached', { quote: comment.anchor.quote }) : `“${comment.anchor.quote}”`} size="sm" />
            </span>
          )}
        </div>
        <span className={css.commentActions}>
          <Menu align="end" label={t('comments.actions')}
            trigger={p => <IconButton ref={p.ref} icon={Ellipsis} size="xs" label={t('comments.actions')} aria-expanded={p.open} onClick={p.onClick} />}
            items={[
              ...(visitor ? [] : thread && comment.resolved !== true ? [{ id: 'reply', label: t('comments.reply'), onSelect: () => { setReplyingTo(comment.id) } }] : []),
              ...(thread && !visitor ? [{ id: 'resolve', label: t(comment.resolved === true ? 'comments.reopen' : 'comments.resolve'), onSelect: () => { void commands.run('resolveComment', { id: comment.id, resolved: comment.resolved !== true }).then(report) } }] : []),
              ...(who.self ? [{ id: 'edit', label: t('comments.edit'), onSelect: () => { setEditing({ id: comment.id, value: toDraft(comment.text).draft }) } }] : []),
              ...(visitor ? [] : [{ type: 'sep' as const }]),
              { id: 'delete', label: t('comments.delete'), danger: true, onSelect: () => { void commands.run('deleteComment', { id: comment.id }).then(report) } },
            ]} />
        </span>
      </div>
    )
  }
  const thread = (comment: CommentEntity): ReactNode => (
    <div key={comment.id} className={css.thread} data-resolved={comment.resolved === true || undefined}>
      {entry(comment, true)}
      {mine.filter(reply => reply.parent === comment.id).map(reply => entry(reply, false))}
      {comment.resolved === true || replyingTo !== comment.id ? null : <CommentComposer t={t} autoFocus label={t('comments.reply')} placeholder={t('comments.reply')} people={people}
        onSend={async (text) => {
          const ok = await send(text, { parent: comment.id })
          if (ok) setReplyingTo(null)
          return ok
        }} />}
    </div>
  )
  return (
    <div className={css.commentsBody} data-inline={inline || undefined}>
      {inline && resolved.length === 0 ? null : (
        <Segmented
          value={tab}
          onChange={setTab}
          aria-label={t('comments.title')}
          items={[
            { id: 'open', label: t('comments.openTab', { count: countOf(mine, open) }) },
            { id: 'resolved', label: t('comments.resolvedTab', { count: countOf(mine, resolved) }) },
          ]}
        />
      )}
      {shown.length > 0 ? shown.map(thread) : inline ? null
        : <EmptyState compact illustration="messages" title={t('comments.empty.title')} body={t('comments.empty.desc')} />}
      {anchor === null ? null : <div className={css.quoteRef}><span className={css.caption}><EntityRichText text={anchor.quote} size="sm" /></span>
        <IconButton icon={IconCloseOutlineRegular} size="xs" label={t('comments.clearAnchor')} onClick={() => { commands.setAnchor(null) }} /></div>}
      <div className={css.commentsAdd}>
        <CommentComposer t={t} self={people.find(item => item.self)} avatarSize={avatarSize} label={t('comments.add')}
          placeholder={inline ? t('db.commentPh') : anchor === null ? t('comments.mentionPlaceholder') : t('comments.addAnchored')} people={people}
          onSend={async (text) => {
            const ok = await send(text, anchor === null ? {} : { anchor })
            if (ok) commands.setAnchor(null)
            return ok
          }} />
      </div>
    </div>
  )
}
