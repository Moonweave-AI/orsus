/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Comments column of the open doc: threads with anchors, replies, resolve, delete, and a new comment. */
import { useState, type ReactNode } from 'react'
import { IconCheckOutlineRegular, IconCloseOutlineRegular, IconMessagesOutlineRegular, IconTrashOutlineRegular, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { DocsController, Outcome } from './controller.ts'
import type { DocsT } from './locales.ts'
import { ago, personOf } from './people.ts'
import type { CommentAnchor, CommentEntity, Person } from './types.ts'
import css from './Docs.module.css'

const { Avatar, Button, EmptyState, IconButton } = lab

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

/** One input row: avatar, text field, and send on Enter. */
function Composer({ t, label, placeholder, onSend }: { readonly t: DocsT; readonly label: string; readonly placeholder: string; readonly onSend: (text: string) => Promise<boolean> }): ReactNode {
  const [text, setText] = useState('')
  const send = async (): Promise<void> => {
    const value = text.trim()
    if (value === '') return
    if (await onSend(value)) setText('')
  }
  return (
    <div className={css.composer}>
      <input value={text} aria-label={label} placeholder={placeholder} onChange={(event) => { setText(event.target.value) }}
        onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void send() } }} />
      <Button size="sm" v="ghost" disabled={text.trim() === ''} onClick={() => { void send() }}>{t('comments.send')}</Button>
    </div>
  )
}

/**
 * Render the comments of one doc.
 * @param props - the doc's comments, the selection to anchor to, and the commands.
 * @returns the column.
 */
export function CommentsPanel({ t, lang, now, commands, docId, comments, people, anchor, report }: CommentsPanelProps): ReactNode {
  const mine = comments.filter(comment => comment.on.kind === 'doc' && comment.on.id === docId)
  const top = mine.filter(comment => comment.parent === undefined)
  const open = top.filter(comment => comment.resolved !== true)
  const resolved = top.filter(comment => comment.resolved === true)
  const person = (id: string): Person => personOf(people, id)
  const send = async (text: string, extra: Record<string, string | CommentAnchor>): Promise<boolean> => {
    const outcome = await commands.run('createComment', { on: { kind: 'doc', id: docId }, text, ...extra })
    report(outcome)
    return outcome.ok
  }
  const entry = (comment: CommentEntity, thread: boolean): ReactNode => {
    const who = person(comment.by)
    return (
      <div key={comment.id} className={css.comment}>
        <Avatar kind={who.kind} name={who.name} size={24} />
        <div className={css.commentBody}>
          <div className={css.commentHead}><span className={css.name}>{who.name}</span><span className={css.caption}>{ago(lang, comment.at, now)}</span><span className={css.grow} />
            <span className={css.commentActions}>
              {thread ? <IconButton icon={IconCheckOutlineRegular} size="xs" label={t(comment.resolved === true ? 'comments.reopen' : 'comments.resolve')}
                onClick={() => { void commands.run('resolveComment', { id: comment.id, resolved: comment.resolved !== true }).then(report) }} /> : null}
              <IconButton icon={IconTrashOutlineRegular} size="xs" label={t('comments.delete')} onClick={() => { void commands.run('deleteComment', { id: comment.id }).then(report) }} />
            </span></div>
          <p className={css.commentText}>{comment.text}</p>
        </div>
      </div>
    )
  }
  const thread = (comment: CommentEntity): ReactNode => (
    <div key={comment.id} className={css.thread} data-resolved={comment.resolved === true || undefined}>
      {comment.anchor === undefined ? null : <blockquote className={css.quoteRef} data-detached={comment.detached === true || undefined}>
        <span className={css.caption}>{comment.detached === true ? t('comments.detached', { quote: comment.anchor.quote }) : comment.anchor.quote}</span></blockquote>}
      {entry(comment, true)}
      {mine.filter(reply => reply.parent === comment.id).map(reply => entry(reply, false))}
      {comment.resolved === true ? null : <Composer t={t} label={t('comments.reply')} placeholder={t('comments.reply')} onSend={text => send(text, { parent: comment.id })} />}
    </div>
  )
  return (
    <aside className={css.commentsPanel} aria-label={t('comments.title')}>
      <header className={css.commentsHead}><span className={css.commentsTitle}>{t('comments.title')}</span><span className={css.caption}>{open.length}</span><span className={css.grow} />
        <IconButton icon={IconCloseOutlineRegular} size="xs" label={t('close')} onClick={() => { commands.toggleComments() }} /></header>
      <div className={css.commentsScroll}>
        {top.length === 0
          ? <EmptyState icon={IconMessagesOutlineRegular} title={t('comments.empty.title')} desc={t('comments.empty.desc')} />
          : open.map(thread)}
        {resolved.length === 0 ? null : <details className={css.resolved}><summary>{t('comments.resolved', { count: resolved.length })}</summary>{resolved.map(thread)}</details>}
      </div>
      <footer className={css.commentsFoot}>
        {anchor === null ? null : <div className={css.quoteRef}><span className={css.caption}>{anchor.quote}</span>
          <IconButton icon={IconCloseOutlineRegular} size="xs" label={t('comments.clearAnchor')} onClick={() => { commands.setAnchor(null) }} /></div>}
        <Composer t={t} label={t('comments.add')} placeholder={anchor === null ? t('comments.add') : t('comments.addAnchored')}
          onSend={async (text) => {
            const ok = await send(text, anchor === null ? {} : { anchor })
            if (ok) commands.setAnchor(null)
            return ok
          }} />
      </footer>
    </aside>
  )
}
