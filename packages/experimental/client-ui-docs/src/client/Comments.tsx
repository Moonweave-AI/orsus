/**
 * Comments column of the open doc: Open/Resolved tabs, threads with anchors, replies, inline edit,
 * canonical PersonAvatar, `orsus://` EntityRichText rendering, and `@` mention autocomplete.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Pencil } from 'lucide-react'
import {
  EntityRichText, IconCheckOutlineRegular, IconCloseOutlineRegular, IconMessagesOutlineRegular, IconTrashOutlineRegular,
  QuietField, kit, Button, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsController, Outcome } from './controller.ts'
import type { DocsT } from './locales.ts'
import { ago, personOf } from './people.ts'
import type { CommentAnchor, CommentEntity, Person } from './types.ts'
import css from './Docs.module.css'

const { Badge, IconButton, PersonAvatar, Segmented } = kit

/** Props of {@link CommentsPanel}. */
export interface CommentsPanelProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly commands: DocsController
  readonly docId: string
  readonly comments: readonly CommentEntity[]
  readonly people: readonly Person[]
  readonly anchor: CommentAnchor | null
  readonly report: (outcome: Outcome, done?: string) => void
}

/** One input row: text field, optional `@` mention autocomplete inserting canonical `orsus://` links, and send on Enter. */
function Composer({
  t,
  label,
  placeholder,
  people,
  onSend,
}: {
  readonly t: DocsT
  readonly label: string
  readonly placeholder: string
  readonly people: readonly Person[]
  readonly onSend: (text: string) => Promise<boolean>
}): ReactNode {
  const [text, setText] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const [dismissedAt, setDismissedAt] = useState<string | null>(null)
  const send = async (): Promise<void> => {
    const value = text.trim()
    if (value === '') return
    if (await onSend(value)) {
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
    setText(prev => prev.replace(/@[^\s@]*$/, `[${person.name}](orsus://${uriKind}/${encodeURIComponent(person.id)}) `))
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
              <PersonAvatar id={person.id} name={person.name} kind={person.kind} avatar={person.avatar} online={person.online} size={18} />
              <span className={css.grow}>{person.name}</span>
              {person.kind === 'agent' ? <Badge>{t('person.agent')}</Badge> : null}
            </button>
          ))}
        </div>
      )}
      <div className={css.composer}>
        <input
          value={text}
          aria-label={label}
          placeholder={placeholder}
          aria-expanded={mentionCandidates.length > 0}
          onChange={(event) => { setText(event.target.value) }}
          onKeyDown={(event) => {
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
        <Button size="sm" variant="ghost" disabled={text.trim() === ''} onClick={() => { void send() }}>{t('comments.send')}</Button>
      </div>
    </div>
  )
}

/**
 * Render the comments of one doc.
 * @param props - the doc's comments, the selection to anchor to, and the commands.
 * @returns the column.
 */
export function CommentsPanel({ t, lang, now, commands, docId, comments, people, anchor, report }: CommentsPanelProps): ReactNode {
  const [tab, setTab] = useState<'open' | 'resolved'>('open')
  const [editing, setEditing] = useState<{ readonly id: string; readonly value: string } | null>(null)
  const mine = comments.filter(comment => comment.on.kind === 'doc' && comment.on.id === docId)
  const top = mine.filter(comment => comment.parent === undefined)
  const open = top.filter(comment => comment.resolved !== true)
  const resolved = top.filter(comment => comment.resolved === true)
  const shown = tab === 'open' ? open : resolved
  const person = (id: string): Person => personOf(people, id)
  const send = async (text: string, extra: Record<string, string | CommentAnchor>): Promise<boolean> => {
    const outcome = await commands.run('createComment', { on: { kind: 'doc', id: docId }, text, ...extra })
    report(outcome)
    return outcome.ok
  }
  const commitEdit = async (comment: CommentEntity, next: string): Promise<void> => {
    setEditing(null)
    const trimmed = next.trim()
    if (trimmed === '' || trimmed === comment.text) return
    report(await commands.run('editComment', { id: comment.id, text: trimmed }))
  }
  const entry = (comment: CommentEntity, thread: boolean): ReactNode => {
    const who = person(comment.by)
    const isEditing = editing?.id === comment.id
    return (
      <div key={comment.id} className={css.comment}>
        <PersonAvatar id={who.id} name={who.name} kind={who.kind} avatar={who.avatar} online={who.online} size={24} />
        <div className={css.commentBody}>
          <div className={css.commentHead}>
            <span className={css.name}>{who.name}</span>
            {who.kind === 'agent' ? <Badge>{t('person.agent')}</Badge> : null}
            <span className={css.caption}>{ago(lang, comment.at, now)}{comment.edited === true ? ` · ${t('comments.edited')}` : ''}</span>
            <span className={css.grow} />
            <span className={css.commentActions}>
              {who.self && (
                <IconButton icon={Pencil} size="xs" label={t('comments.edit')} onClick={() => { setEditing({ id: comment.id, value: comment.text }) }} />
              )}
              {thread ? <IconButton icon={IconCheckOutlineRegular} size="xs" label={t(comment.resolved === true ? 'comments.reopen' : 'comments.resolve')}
                onClick={() => { void commands.run('resolveComment', { id: comment.id, resolved: comment.resolved !== true }).then(report) }} /> : null}
              <IconButton icon={IconTrashOutlineRegular} size="xs" label={t('comments.delete')} onClick={() => { void commands.run('deleteComment', { id: comment.id }).then(report) }} />
            </span>
          </div>
          {isEditing ? (
            <QuietField
              autoFocus
              value={editing.value}
              label={t('comments.edit')}
              width="100%"
              onChange={(value) => { setEditing({ id: comment.id, value }) }}
              onBlur={() => { void commitEdit(comment, editing.value) }}
            />
          ) : (
            <p className={css.commentText}><EntityRichText text={comment.text} size="sm" /></p>
          )}
        </div>
      </div>
    )
  }
  const thread = (comment: CommentEntity): ReactNode => (
    <div key={comment.id} className={css.thread} data-resolved={comment.resolved === true || undefined}>
      {comment.anchor === undefined ? null : <blockquote className={css.quoteRef} data-detached={comment.detached === true || undefined}>
        <span className={css.caption}>
          <EntityRichText text={comment.detached === true ? t('comments.detached', { quote: comment.anchor.quote }) : comment.anchor.quote} size="sm" />
        </span></blockquote>}
      {entry(comment, true)}
      {mine.filter(reply => reply.parent === comment.id).map(reply => entry(reply, false))}
      {comment.resolved === true ? null : <Composer t={t} label={t('comments.reply')} placeholder={t('comments.reply')} people={people} onSend={text => send(text, { parent: comment.id })} />}
    </div>
  )
  return (
    <aside className={css.commentsPanel} aria-label={t('comments.title')}>
      <header className={css.commentsHead}>
        <span className={css.commentsTitle}>{t('comments.title')}</span>
        <span className={css.caption}>{open.length}</span>
        <span className={css.grow} />
        <IconButton icon={IconCloseOutlineRegular} size="xs" label={t('close')} onClick={() => { commands.toggleComments() }} />
      </header>
      <div className={css.commentsScroll}>
        <Segmented
          variant="light"
          value={tab}
          onChange={setTab}
          aria-label={t('comments.title')}
          items={[
            { id: 'open', label: t('comments.openTab', { count: open.length }) },
            { id: 'resolved', label: t('comments.resolvedTab', { count: resolved.length }) },
          ]}
        />
        {shown.length === 0
          ? <EmptyState icon={<IconMessagesOutlineRegular size={20} />} title={t('comments.empty.title')} body={t('comments.empty.desc')} />
          : shown.map(thread)}
      </div>
      <footer className={css.commentsFoot}>
        {anchor === null ? null : <div className={css.quoteRef}><span className={css.caption}><EntityRichText text={anchor.quote} size="sm" /></span>
          <IconButton icon={IconCloseOutlineRegular} size="xs" label={t('comments.clearAnchor')} onClick={() => { commands.setAnchor(null) }} /></div>}
        <Composer t={t} label={t('comments.add')} placeholder={anchor === null ? t('comments.mentionPlaceholder') : t('comments.addAnchored')} people={people}
          onSend={async (text) => {
            const ok = await send(text, anchor === null ? {} : { anchor })
            if (ok) commands.setAnchor(null)
            return ok
          }} />
      </footer>
    </aside>
  )
}
