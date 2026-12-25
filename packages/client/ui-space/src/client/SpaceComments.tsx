/** Revision-pinned discussions displayed beside the document. */
import { appLocale } from './format-locale.ts'
import { useEffect, useRef, useState } from 'react'
import {
  Button,
  Input,
  Menu,
  Tooltip,
  MarkdownText,
  MarkdownDelegateProvider,
  IconNewChatOutlineRegular,
  IconCheckOutlineRegular,
  IconEllipsisOutlineRegular,
  IconEditOutlineRegular,
  IconTrashOutlineRegular,
  IconCloseOutlineRegular,
  IconPaperclipOutlineRegular,
  IconUsersOutlineRegular,
  IconSendOutlineRegular,
  IconRefreshOutlineRegular,
  IconDownloadOutlineRegular,
  IconDeliverDocRegular,
  IconClockOutlineRegular,
  isComposingKey,
  IconButton,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { AgentRecord } from '@moonweaveai/orsus-api-space-controller/types'
import type { SpaceActions, SpaceCommentSubmission, SpaceScreen } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { SpaceIconValue, SpaceIconPicker } from './SpaceIconPicker.tsx'
import css from './SpaceComments.module.css'

type Comment = NonNullable<SpaceScreen['snapshot']>['comments'][number]
type Attachment = { pageId: string; revisionId: string; title: string; mediaType: string }
/** A visible person's presentation and durable identity for explicit mentions. */
export interface SpaceCommentAuthor {
  readonly id: string
  readonly name: string
  readonly avatar?: AgentRecord['avatar'] | undefined
  readonly src?: string | undefined
}
/** A composer keeps its original page and selected revision throughout an asynchronous submission. */
export interface SpaceCommentContext extends SpaceCommentSubmission {
  readonly anchor: string
  readonly unit: 'block' | 'char' | 'line' | 'cell' | 'rect' | 'page' | 'time' | 'none'
}

type DiscussionActions = Pick<SpaceActions, 'comment' | 'editComment' | 'resolveComment' | 'deleteComment'
  | 'uploadCommentAttachment' | 'readCommentAttachment'>

/**
 * Render selectable discussion threads and a compact composer without obscuring the document.
 * @param props - authorized messages, immutable composer context, authors, and mutation actions.
 * @returns the contextual discussion region, retained while closed so unsent text survives dismissal.
 */
export function SpaceComments({ open, context, comments, authors, agentAuthors = [], actorId, canModerate, activeId, actions, canComment,
  pages, t, onSelect, onClose, onNew, onOpenPage, embedded = false, focusComposerOnOpen = true }: {
  readonly open: boolean
  readonly embedded?: boolean
  /** Move focus to the root composer when the discussion opens. Explicit replies and new comments always focus. */
  readonly focusComposerOnOpen?: boolean
  readonly context: SpaceCommentContext
  readonly comments: readonly Comment[]
  readonly authors: readonly SpaceCommentAuthor[]
  /** Agents that label their own messages and are not offered as mentions. */
  readonly agentAuthors?: readonly SpaceCommentAuthor[]
  readonly actorId: string
  readonly canModerate: boolean
  readonly canComment: boolean
  readonly activeId: string | null
  readonly actions: DiscussionActions
  readonly pages: readonly { id: string; title: string }[]
  readonly t: SpaceTranslate
  readonly onSelect: (id: string) => void
  readonly onClose: () => void
  readonly onNew: () => void
  readonly onOpenPage: (pageId: string) => void
}) {
  const [resolved, setResolved] = useState(false)
  const [newCommentRequest, setNewCommentRequest] = useState(0)
  const roots = comments.filter(comment => comment.parentId === null)
  const belongsTo = (comment: Comment, rootId: string): boolean => {
    let parentId = comment.parentId
    const visited = new Set<string>()
    while (parentId !== null && !visited.has(parentId)) {
      if (parentId === rootId) return true
      visited.add(parentId)
      parentId = comments.find(item => item.id === parentId)?.parentId ?? null
    }
    return false
  }
  const visible = (comment: Comment): boolean => (resolved ? comment.resolvedAt !== null : comment.resolvedAt === null)
    && (comment.deletedAt === null || comments.some(reply => belongsTo(reply, comment.id) && reply.deletedAt === null))
  const contextKey = (value: SpaceCommentContext): string => `${value.revisionId}:${value.anchor}:${JSON.stringify(value.selection)}`
  const rootComposerKey = contextKey(context)
  const [draftContexts, setDraftContexts] = useState<SpaceCommentContext[]>([context])
  useEffect(() => {
    if (activeId === null) setDraftContexts(current => current.some(item => contextKey(item) === rootComposerKey)
      ? current : [...current, context])
  }, [activeId, context, rootComposerKey])
  return <MarkdownDelegateProvider openFile={(path) => {
    const page = pages.find(item => path === `space-page/${item.id}`)
    if (page !== undefined) onOpenPage(page.id)
  }}><aside className={css.discussions} data-embedded={embedded || undefined} hidden={!open} aria-label={t('comment.action')}
      onKeyDown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented && !isComposingKey(event)) { event.stopPropagation(); onClose() } }}>
      {embedded ? null : <header className={css.heading}>
        <span><IconNewChatOutlineRegular size={16} />{t('comment.action')}</span>
        <Tooltip label={t('comment.close')}><Button size="sm" variant="ghost" aria-label={t('comment.close')} onClick={onClose}>
          <IconCloseOutlineRegular size={16} />
        </Button></Tooltip>
      </header>}
      <div className={css.filters}>
        <Button size="sm" variant="ghost" aria-pressed={!resolved} onClick={() => { setResolved(false) }}>{t('comment.open')}</Button>
        <Button size="sm" variant="ghost" aria-pressed={resolved} onClick={() => { setResolved(true) }}>{t('comment.resolved')}</Button>
        <Button size="sm" variant="ghost" onClick={() => {
          setResolved(false)
          setNewCommentRequest(request => request + 1)
          onNew()
        }} aria-label={t('comment.new')}>
          <IconNewChatOutlineRegular size={16} />
        </Button>
      </div>
      {draftContexts.map(draft => <div key={contextKey(draft)} className={css.card}
        hidden={activeId !== null || contextKey(draft) !== rootComposerKey}>
        {draft.selection?.quote ? <blockquote>{draft.selection.quote}</blockquote>
          : draft.unit !== 'page' && draft.unit !== 'block' ? <blockquote>{draft.anchor}</blockquote> : null}
        <CommentComposer context={draft} authors={authors} pages={pages} actions={actions} t={t} canComment={canComment}
          active={open && activeId === null && contextKey(draft) === rootComposerKey}
          focusOnOpen={focusComposerOnOpen} focusRequest={newCommentRequest} />
      </div>)}
      {!roots.some(visible) && activeId !== null ? <p className={css.empty}>{t('comment.empty')}</p> : null}
      {roots.map(root => <Discussion key={root.id} root={root}
        replies={comments.filter(comment => belongsTo(comment, root.id))} authors={authors} agentAuthors={agentAuthors}
        actorId={actorId} canModerate={canModerate} canComment={canComment} active={activeId === root.id}
        visible={visible(root)} paneOpen={open} actions={actions}
        pages={pages} t={t} onSelect={() => { onSelect(root.id) }} />)}
    </aside></MarkdownDelegateProvider>
}

function Discussion({
  root, replies, authors, agentAuthors, actorId, canModerate, canComment, active, visible, paneOpen, actions, pages, t, onSelect,
}: {
  readonly root: Comment
  readonly replies: readonly Comment[]
  readonly authors: readonly SpaceCommentAuthor[]
  readonly agentAuthors: readonly SpaceCommentAuthor[]
  readonly actorId: string
  readonly canModerate: boolean
  readonly canComment: boolean
  readonly visible: boolean
  readonly paneOpen: boolean
  readonly active: boolean
  readonly actions: DiscussionActions
  readonly pages: readonly { id: string; title: string }[]
  readonly t: SpaceTranslate
  readonly onSelect: () => void
}) {
  const [busy, setBusy] = useState(false)
  const resolve = async (): Promise<void> => {
    setBusy(true); await actions.resolveComment(root.id, root.resolvedAt === null); setBusy(false)
  }
  return <section className={css.card} hidden={!visible} data-active={active} aria-label={t('comment.thread')}>
    <div className={css.threadHeading}>
      <button type="button" className={css.quote} onClick={onSelect}>
        {root.selection?.quote || (root.anchorUnit === 'page' ? t('comment.page') : t('comment.side'))}
      </button>
      <IconButton icon={root.resolvedAt === null ? IconCheckOutlineRegular : IconRefreshOutlineRegular}
        label={t(root.resolvedAt === null ? 'comment.resolve' : 'comment.reopen')} disabled={busy || !canComment}
        onClick={() => { void resolve() }} />
    </div>
    <CommentMessage comment={root} authors={authors} agentAuthors={agentAuthors} actorId={actorId} canModerate={canModerate}
      actions={actions} pages={pages} t={t} />
    <div hidden={!active}>{replies.map(reply => <CommentMessage key={reply.id} comment={reply} authors={authors} agentAuthors={agentAuthors}
      actorId={actorId} canModerate={canModerate} actions={actions} pages={pages} t={t} />)}</div>
    {!active ? <Button size="sm" variant="ghost" onClick={onSelect}><IconNewChatOutlineRegular size={14} />
      {replies.length === 0 ? t('comment.reply') : t(replies.length === 1 ? 'comment.replies.one' : 'comment.replies', { count: replies.length })}
    </Button> : null}
    <div hidden={!active || root.resolvedAt !== null}><CommentComposer key={root.id} context={{ pageId: root.pageId,
      revisionId: root.revisionId, anchor: root.anchor, unit: root.anchorUnit, parentId: root.id, selection: root.selection }}
    authors={authors} pages={pages} actions={actions} t={t} canComment={canComment}
    active={active && visible && paneOpen && root.resolvedAt === null} /></div>
  </section>
}

function AuthorAvatar({ author }: { readonly author: SpaceCommentAuthor | undefined }) {
  return <span className={css.avatar} aria-hidden>
    {author?.avatar?.kind === 'emoji' ? <SpaceIconValue value={author.avatar.value} size={22} />
      : author?.src ? <img src={author.src} alt="" /> : (author?.name.slice(0, 1) ?? <IconUsersOutlineRegular size={16} />)}
  </span>
}

function CommentMessage({ comment, authors, agentAuthors, actorId, canModerate, actions, pages, t }: {
  readonly comment: Comment
  readonly authors: readonly SpaceCommentAuthor[]
  readonly agentAuthors: readonly SpaceCommentAuthor[]
  readonly actorId: string
  readonly canModerate: boolean
  readonly actions: DiscussionActions
  readonly pages: readonly { id: string; title: string }[]
  readonly t: SpaceTranslate
}) {
  const author = authors.find(person => person.id === comment.authorId)
    ?? agentAuthors.find(agent => agent.id === comment.authorId)
    ?? (comment.authorId === actorId ? { id: actorId, name: t('comment.you') } : undefined)
  const [edit, setEdit] = useState<{ body: string; base: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [menu, setMenu] = useState(false)
  const chooseAction = async (id: string): Promise<void> => {
    setMenu(false)
    if (id === 'edit') { setEdit({ body: comment.body, base: comment.body }); return }
    setBusy(true); setFailed(!await actions.deleteComment(comment.id)); setBusy(false)
  }
  const save = async (): Promise<void> => {
    if (edit === null) return
    setBusy(true)
    const saved = await actions.editComment(comment.id, edit.body, edit.base)
    setBusy(false); setFailed(!saved); if (saved) setEdit(null)
  }
  return <article className={css.message}>
    <AuthorAvatar author={author} />
    <div className={css.messageContent}>
      <header className={css.authorLine}><span>{author?.name ?? t('comment.unknownAuthor')}</span>
        <time dateTime={comment.createdAt} title={new Date(comment.createdAt).toLocaleString(appLocale())}>
          {new Intl.DateTimeFormat(appLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(comment.createdAt))}
        </time>
        {(comment.authorId === actorId || canModerate) && comment.deletedAt === null ? <span className={css.more}><Menu compact dense portal
          listClassName={css.menu} open={menu} onClose={() => { setMenu(false) }}
          anchor={<Button size="sm" variant="ghost" aria-label={t('comment.more')} onClick={() => { setMenu(value => !value) }}>
            <IconEllipsisOutlineRegular size={16} />
          </Button>}
          items={[{ id: 'edit', label: t('comment.edit'), icon: <IconEditOutlineRegular /> },
            { id: 'delete', label: t('comment.delete'), icon: <IconTrashOutlineRegular />, danger: true }]}
          onSelect={(id) => { void chooseAction(id) }} /></span> : null}
      </header>
      {comment.deletedAt !== null ? <p className={css.muted}>{t('comment.deleted')}</p> : edit === null ? <>
        {comment.body === '' ? null : <MarkdownText text={comment.body} labels={{ code: { copyLabel: t('markdown.copy'),
          copiedLabel: t('markdown.copied') }, footnotes: t('markdown.footnotes') }} />}
        {comment.attachments.map(attachment => <CommentAttachment key={`${attachment.pageId}:${attachment.revisionId}`}
          attachment={attachment} title={pages.find(page => page.id === attachment.pageId)?.title ?? t('comment.attachment')}
          actions={actions} t={t} />)}
      </> : <form onSubmit={(event) => { event.preventDefault(); void save() }}>
        <textarea autoFocus readOnly={busy} className={css.input} aria-label={t('comment.edit')} value={edit.body}
          onChange={(event) => { setEdit({ ...edit, body: event.target.value }) }} />
        <div className={css.composerActions}><Button type="button" size="sm" variant="ghost" disabled={busy}
          onClick={() => { setEdit(null); setFailed(false) }}>{t('confirm.cancel')}</Button>
        <Button variant="secondary" size="sm" type="submit" disabled={busy || (edit.body.trim() === '' && comment.attachments.length === 0)}>
          {t('comment.save')}
        </Button></div>
      </form>}
      {comment.replyState === 'pending' ? <p className={css.muted}>{t('comment.agentPending')}</p>
        : comment.replyState === 'failed' ? <p className={css.failure}>{comment.replyError ?? t('comment.failed')}</p> : null}
      {failed ? <p role="alert" className={css.failure}>{t('comment.failed')}</p> : null}
    </div>
  </article>
}

function CommentAttachment({ attachment, title, actions, t }: {
  readonly attachment: { pageId: string; revisionId: string }
  readonly title: string
  readonly actions: DiscussionActions
  readonly t: SpaceTranslate
}) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const download = async (): Promise<void> => {
    setBusy(true)
    const body = await actions.readCommentAttachment(attachment.pageId, attachment.revisionId)
    setBusy(false); setFailed(body === null || body.kind === 'unavailable')
    if (body === null || body.kind === 'unavailable') return
    const bytes = body.kind === 'text' ? body.text : Uint8Array.from(atob(body.data), char => char.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([bytes], { type: body.mediaType }))
    const link = document.createElement('a'); link.href = url; link.download = title; link.click()
    setTimeout(() => { URL.revokeObjectURL(url) }, 0)
  }
  return <span className={css.attachment}><Button size="sm" variant="ghost" disabled={busy} onClick={() => { void download() }}>
    <IconDownloadOutlineRegular size={14} /><span>{title}</span></Button>
  {failed ? <span role="alert" className={css.failure}>{t('comment.failed')}</span> : null}
  </span>
}

function CommentComposer({ context, authors, pages, actions, t, active, canComment, focusOnOpen = true, focusRequest = 0 }: {
  readonly context: SpaceCommentContext
  readonly authors: readonly SpaceCommentAuthor[]
  readonly pages: readonly { id: string; title: string }[]
  readonly actions: DiscussionActions
  readonly t: SpaceTranslate
  readonly active: boolean
  readonly canComment: boolean
  readonly focusOnOpen?: boolean
  readonly focusRequest?: number
}) {
  const [body, setBody] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const mentioned = useRef<{ id: string; start: number; end: number }[]>([])
  const latestBody = useRef('')
  const sending = useRef(false)
  const pendingUploads = useRef(0)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [mentionOpen, setMentionOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [mentionIndex, setMentionIndex] = useState(0)
  const [dateOpen, setDateOpen] = useState(false)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const matches = (text: string): boolean => text.toLocaleLowerCase().includes(query.toLocaleLowerCase())
  const choices = [
    ...authors.filter(author => matches(author.name)).map(author => ({ id: `person:${author.id}`, label: author.name,
      icon: <AuthorAvatar author={author} /> })),
    ...pages.filter(page => matches(page.title)).map(page => ({ id: `page:${page.id}`, label: page.title,
      icon: <IconDeliverDocRegular size={16} /> })),
    { id: 'date', label: t('comment.date'), icon: <IconClockOutlineRegular size={16} /> },
  ]
  const input = useRef<HTMLTextAreaElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  useEffect(() => { if (active && canComment && (focusOnOpen || focusRequest > 0)) input.current?.focus() },
    [active, canComment, focusOnOpen, focusRequest])
  const updateText = (next: string, token?: { id: string; start: number; end: number }): void => {
    const previous = latestBody.current
    let start = 0, previousEnd = previous.length, nextEnd = next.length
    while (start < previousEnd && start < nextEnd && previous[start] === next[start]) start += 1
    while (previousEnd > start && nextEnd > start && previous[previousEnd - 1] === next[nextEnd - 1]) {
      previousEnd -= 1; nextEnd -= 1
    }
    const shift = next.length - previous.length
    mentioned.current = mentioned.current.flatMap(item => item.end <= start ? [item]
      : item.start >= previousEnd ? [{ ...item, start: item.start + shift, end: item.end + shift }] : [])
    if (token !== undefined) mentioned.current.push(token)
    latestBody.current = next
    setBody(next)
  }
  const send = async (): Promise<void> => {
    if (!canComment || sending.current || pendingUploads.current > 0 || (body.trim() === '' && attachments.length === 0)) return
    sending.current = true
    setBusy(true); setFailed(false)
    const saved = await actions.comment(body, context.anchor, context.unit, { ...context,
      attachments: attachments.map(({ pageId, revisionId }) => ({ pageId, revisionId })),
      mentionedPrincipalIds: [...new Set(mentioned.current.map(token => token.id))] })
    sending.current = false
    setBusy(false)
    if (saved) { updateText(''); setAttachments([]) } else setFailed(true)
    input.current?.focus()
  }
  const insertMention = (author: SpaceCommentAuthor): void => {
    const start = input.current?.selectionStart ?? body.length
    const end = input.current?.selectionEnd ?? start
    const prefix = body.slice(0, start)
    const at = prefix.lastIndexOf('@')
    const from = at >= 0 && !prefix.slice(at).includes(' ') ? at : start
    const text = `${body.slice(0, from)}@${author.name} ${body.slice(end)}`
    updateText(text, { id: author.id, start: from, end: from + author.name.length + 1 })
    setMentionOpen(false); setQuery('')
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(from + author.name.length + 2, from + author.name.length + 2)
    })
  }
  const insertText = (text: string, replaceMention: boolean): void => {
    const start = input.current?.selectionStart ?? body.length
    const end = input.current?.selectionEnd ?? start
    const prefix = body.slice(0, start), at = prefix.lastIndexOf('@')
    const from = replaceMention && at >= 0 && !prefix.slice(at).includes(' ') ? at : start
    updateText(`${body.slice(0, from)}${text}${body.slice(end)}`)
    setMentionOpen(false); setQuery('')
    requestAnimationFrame(() => {
      input.current?.focus(); input.current?.setSelectionRange(from + text.length, from + text.length)
    })
  }
  const chooseMention = (id: string): void => {
    if (id === 'date') { setDateOpen(true); setMentionOpen(false); return }
    const author = authors.find(person => `person:${person.id}` === id)
    if (author !== undefined) { insertMention(author); return }
    const page = pages.find(page => `page:${page.id}` === id)
    if (page !== undefined) insertText(`[${page.title.replaceAll(']', '\\]')}](space-page/${page.id}) `, true)
  }
  const attach = async (files: File[]): Promise<void> => {
    if (!canComment || sending.current || files.length === 0) return
    pendingUploads.current += 1
    setUploading(true); setFailed(false)
    for (const file of files) {
      const saved = await actions.uploadCommentAttachment(file, context.pageId)
      if (saved === null) setFailed(true)
      else setAttachments(current => [...current, saved])
    }
    pendingUploads.current -= 1
    setUploading(pendingUploads.current > 0); input.current?.focus()
  }
  return <form className={css.composer} onSubmit={(event) => { event.preventDefault(); void send() }}>
    <textarea ref={input} readOnly={busy || !canComment} className={css.input} aria-label={t('comment.placeholder')}
      placeholder={t(context.parentId ? 'comment.replyPlaceholder' : 'comment.placeholder')} value={body}
      onPaste={(event) => {
        const files = [...event.clipboardData.files]
        if (files.length > 0) { event.preventDefault(); void attach(files) }
      }}
      onChange={(event) => {
        updateText(event.target.value)
        const before = event.target.value.slice(0, event.target.selectionStart)
        const at = before.lastIndexOf('@')
        if (at >= 0 && !before.slice(at).includes(' ') && !before.slice(at).includes('\n')) {
          setQuery(before.slice(at + 1)); setMentionIndex(0); setMentionOpen(true)
        } else setMentionOpen(false)
      }}
      onKeyDown={(event) => {
        if (isComposingKey(event)) return
        if (event.key === 'Escape' && (mentionOpen || dateOpen || emojiOpen)) {
          event.preventDefault(); event.stopPropagation(); setMentionOpen(false); setDateOpen(false); setEmojiOpen(false); return
        }
        if (mentionOpen && choices.length > 0 && !event.metaKey && !event.ctrlKey) {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setMentionIndex(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length)
            return
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            const choice = choices[mentionIndex]
            if (choice !== undefined) chooseMention(choice.id)
            return
          }
        }
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault(); void send()
        }
      }} />
    {attachments.length === 0 ? null : <div className={css.attachments}>{attachments.map(file =>
      <span key={file.pageId} className={css.attachment}><IconPaperclipOutlineRegular size={14} /><span>{file.title}</span>
        <Button size="sm" variant="ghost" aria-label={t('comment.removeAttachment', { title: file.title })} disabled={busy || !canComment}
          onClick={() => { setAttachments(files => files.filter(item => item.pageId !== file.pageId)) }}>
          <IconCloseOutlineRegular size={12} /></Button>
      </span>)}</div>}
    <div className={css.composerActions}>
      <input hidden ref={upload} type="file" multiple onChange={(event) => {
        const files = [...(event.target.files ?? [])]; event.target.value = ''; void attach(files)
      }} />
      <Tooltip label={t('comment.attach')}><Button size="sm" variant="ghost" disabled={busy || uploading || !canComment}
        aria-label={t('comment.attach')} onClick={() => upload.current?.click()}><IconPaperclipOutlineRegular size={16} /></Button></Tooltip>
      <Menu portal compact dense listClassName={css.menu} open={mentionOpen && choices.length > 0} selectedId={choices[mentionIndex]?.id}
        onClose={() => { setMentionOpen(false) }}
        anchor={<Button size="sm" variant="ghost" aria-label={t('comment.mentionPicker')} disabled={busy || !canComment}
          onClick={() => { setQuery(''); setMentionOpen(value => !value) }}><IconUsersOutlineRegular size={16} /></Button>}
        items={choices} onSelect={chooseMention} />
      <Menu portal compact dense listClassName={css.emojiMenu} open={emojiOpen} onClose={() => { setEmojiOpen(false) }}
        anchor={<Button size="sm" variant="ghost" aria-label={t('comment.emoji')} disabled={busy || !canComment}
          onClick={() => { setEmojiOpen(value => !value) }}><SpaceIconValue value="🙂" size={16} /></Button>}>
        <SpaceIconPicker value={null} t={t} emojiOnly onChange={(value) => {
          if (value !== null) insertText(value, false)
          setEmojiOpen(false)
        }} />
      </Menu>
      <Button className={css.send} type="submit" size="sm" variant="ghost" aria-label={t('comment.send')}
        disabled={!canComment || busy || uploading || (body.trim() === '' && attachments.length === 0)}><IconSendOutlineRegular size={16} /></Button>
    </div>
    {dateOpen ? <Input autoFocus type="date" aria-label={t('comment.date')} onChange={(event) => {
      if (event.target.value !== '') { insertText(event.target.value, true); setDateOpen(false) }
    }} /> : null}
    {!canComment ? <p className={css.muted}>{t('comment.readOnly')}</p> : null}
    {failed ? <p role="alert" className={css.failure}>{t('comment.failed')}</p> : null}
  </form>
}
