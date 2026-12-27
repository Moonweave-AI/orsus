/** Pull request line discussions and the matching issue index in the summary view. */
import { useMemo, useState, type ReactNode } from 'react'
import { Bot, Check, ChevronDown, ChevronRight, Circle, CircleCheck, CornerDownRight, FileCode, MessageSquare } from 'lucide-react'
import { ErrorBar, Avatar, Button, DiffUnifiedLine, hunkRows, isComposingKey, useDiffHighlights, type FileDiffHunk } from '@moonweaveai/orsus-client-ui-primitives'
import type { ReviewDetail, ReviewFile, ReviewFiles, ReviewThread } from '@moonweaveai/orsus-experimental-code-review/types'
import type { SummaryActions } from './Summary.tsx'
import { ago, coerceText, type Translate } from './shared.tsx'
import { ReviewBody } from './ReviewBody.tsx'
import { MAX_DIFF_LINE_CHARS } from './diff-layout.ts'
import css from './Discussion.module.css'

interface Props {
  detail: ReviewDetail
  files?: ReviewFiles | undefined
  actions: SummaryActions
  busy?: boolean | undefined
  t: Translate
  now: number
}

/**
 * Recognize forge bot suffixes and known application accounts without matching personal display names by substring.
 * @param author - Author supplied by the review provider.
 * @returns Whether to show an automation indicator.
 */
export function isReviewBot(author: string): boolean {
  return /(?:\[bot\]|-bot|^(?:chatgpt-codex-connector|gemini-code-assist|dependabot|github-actions|renovate))$/iu.test(author.trim())
}

function finding(raw: string) {
  const text = coerceText(raw).trim()
  const badge = text.match(
    /^(#{1,6} +|\*\*|__)?(?:<(?:sub|kbd)>)*!\[([^\]\n]*)\]\((https?\\?:\/\/img\.shields\.io\/[^)\n]+)\)(?:<\/(?:sub|kbd)>)*\s*/iu,
  )
  const level = badge === null ? undefined
    : /\bP[0-3]\b/iu.exec(badge[2] ?? '')?.[0] ?? /(?:badge[/-]|-)(P[0-3])(?:[-?./]|$)/iu.exec(badge[3] ?? '')?.[1]
  const prefix = /^(#{1,6} +|\*\*|__)?(?:\[(P[0-3])\]|(P[0-3])(?=\s|[:：–-]))[ \t:：–-]*/iu.exec(text)
  const marker = level !== undefined ? badge : prefix
  const priority = (level ?? prefix?.[2] ?? prefix?.[3])?.toUpperCase()
  const body = marker === null ? text : (marker[1] ?? '') + text.slice(marker[0].length)
  const title = body.split('\n', 1)[0]?.replace(/^#+\s*/u, '').replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1')
    .replace(/\*\*|__|`/gu, '').trim()
  return { priority, title, body }
}

function Priority({ level }: { level: string | undefined }): ReactNode {
  return level === undefined ? null : <span className={css.priority} data-level={level}>{level}</span>
}

function current({ files, detail }: Props): boolean {
  return !detail.item.head || detail.item.head === files?.head
}

function jump(button: HTMLElement, id: string): void {
  const root = button.closest('[data-discussion-root]')
  const thread = Array.from(root?.querySelectorAll<HTMLDetailsElement>('details[data-discussion-thread]') ?? [])
    .find(node => node.dataset.discussionThread === id)
  if (thread === undefined) return
  const group = thread.parentElement?.closest('details')
  if (group) group.open = true
  thread.open = true
  thread.querySelector('summary')?.focus({ preventScroll: true })
  thread.scrollIntoView({ block: 'start', inline: 'nearest' })
}

/**
 * Render links to the review's open and resolved conversations.
 * @param props - Current revision, viewer permissions and summary actions.
 * @returns The issue index, omitted when the provider supplied no comments.
 */
export function DiscussionIndex(props: Props): ReactNode {
  const { detail, actions, t, files, busy } = props
  const [more, setMore] = useState(false)
  const [done, setDone] = useState(false)
  if (!files?.threads.length) return null
  const active = files.threads.filter(thread => !thread.resolved)
  const resolved = files.threads.filter(thread => thread.resolved)
  const row = (thread: ReviewThread): ReactNode => {
    const first = thread.comments[0]
    const { priority, title } = finding(first?.body ?? '')
    return (
      <button type="button" key={thread.id} className={css.link} onClick={(event) => { jump(event.currentTarget, thread.id) }}
        title={`${thread.path}:${thread.line} · ${title ?? ''}`}>
        {thread.resolved ? <CircleCheck size={13} aria-hidden /> : <Circle size={13} aria-hidden />}
        {first && <Avatar size={16} name={first.author} />}
        <Priority level={priority} />
        <span className={css.label}>{title || `${thread.path}:${thread.line}`}</span>
        {thread.outdated && <span className={css.hint}>{t('discussion.earlier')}</span>}
      </button>
    )
  }
  return (
    <section className={css.index} aria-label={t('discussion.title')}>
      <div className={css.indexHead}>
        <h3>{t('discussion.title')}</h3>
        {current(props) && detail.abilities.askAgent.able && actions.fix && active.some(thread => !thread.outdated) && (
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => { actions.fix?.(t('discussion.fixPrompt')) }}>
            {t('discussion.fixAll')}<ChevronRight size={13} aria-hidden />
          </Button>
        )}
      </div>
      {(more ? active : active.slice(0, 5)).map(row)}
      {active.length > 5 && (
        <button type="button" className={css.toggle} aria-expanded={more} onClick={() => { setMore(!more) }}>
          {t(more ? 'discussion.less' : 'discussion.more')}
        </button>
      )}
      {resolved.length > 0 && (
        <button type="button" className={css.toggle} aria-expanded={done} onClick={() => { setDone(!done) }}>
          {done ? t('discussion.hideResolved') : t('discussion.resolvedCount', { n: String(resolved.length) })}
        </button>
      )}
      {done && resolved.map(row)}
    </section>
  )
}

/** Limit syntax highlighting to the actual neighborhood of the referenced line, even in large generated patches. */
function excerpt(thread: ReviewThread, file?: ReviewFile): FileDiffHunk[] {
  if (file?.diff.kind !== 'text') return []
  const old = thread.side === 'old'
  const hunk = file.diff.hunks.find((part) => {
    const start = old ? part.oldStart : part.newStart
    return start <= thread.line && thread.line < start + (old ? part.oldLines : part.newLines)
  })
  if (!hunk) return []
  let oldStart = hunk.oldStart
  let newStart = hunk.newStart
  let index = 0
  const first = Math.max(thread.line - 4, Math.min(thread.startLine ?? thread.line, thread.line - 2))
  while (index < hunk.lines.length && (old ? oldStart : newStart) < first) {
    const line = hunk.lines[index++]
    if (line?.[0] !== '+') oldStart++
    if (line?.[0] !== '-') newStart++
  }
  let cursor = old ? oldStart : newStart
  let end = index
  while (end < hunk.lines.length && cursor <= thread.line) {
    const line = hunk.lines[end++]
    if (line?.[0] !== (old ? '+' : '-')) cursor++
  }
  if (cursor <= thread.line) return []
  while (index < end - 5) {
    const line = hunk.lines[index++]
    if (line?.[0] !== '+') oldStart++
    if (line?.[0] !== '-') newStart++
  }
  const lines = hunk.lines.slice(index, Math.max(end, index + 5)).map(line =>
    line.length > MAX_DIFF_LINE_CHARS ? line.slice(0, MAX_DIFF_LINE_CHARS) + '…' : line)
  return [{ oldStart, newStart, oldLines: lines.filter(line => line[0] !== '+').length,
    newLines: lines.filter(line => line[0] !== '-').length, lines }]
}

function ContextLines({ thread, file, t }: { thread: ReviewThread; file: ReviewFile | undefined; t: Translate }): ReactNode {
  const hunks = useMemo(() => excerpt(thread, file), [thread, file])
  const highlights = useDiffHighlights(thread.path, hunks)
  if (!hunks[0]) return <p className={css.note}>{t('discussion.noContext')}</p>
  return (
    <div className={css.code} tabIndex={0}>
      {hunkRows(hunks[0]).map(row => (
        <DiffUnifiedLine key={`${row.old}-${row.new}`} row={row} highlights={highlights[0]} className={css.line}
          data-anchor={row[thread.side] === thread.line || undefined} />
      ))}
    </div>
  )
}

function Controls({ thread, detail, t, actions, busy }: Props & { thread: ReviewThread }): ReactNode {
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState(false)
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const { abilities } = detail
  const reply = abilities.reply.able ? actions.reply : undefined
  const resolve = abilities.resolve.able ? actions.resolve : undefined
  const fix = abilities.askAgent.able && !thread.resolved && !thread.outdated ? actions.fix : undefined
  if (!reply && !resolve && !fix && !actions.showChanges) return null

  const send = async (): Promise<void> => {
    if (!reply || busy || sending || !draft.trim()) return
    setSending(true)
    setFailed(false)
    try {
      if (await reply(thread.id, draft.trim())) {
        setDraft('')
        setEditing(false)
      } else {
        setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      setSending(false)
    }
  }
  if (editing && reply) {
    return (
      <div className={css.editor}>
        <textarea autoFocus value={draft} disabled={sending} placeholder={t('thread.replyPlaceholder')}
          aria-label={t('thread.replyPlaceholder')} rows={3} onChange={(event) => { setDraft(event.target.value) }}
          onKeyDown={(event) => {
            if (isComposingKey(event)) return
            if (event.key === 'Escape') { event.stopPropagation(); setEditing(false) }
            if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === 'Enter') {
              event.preventDefault()
              void send()
            }
          }} />
        {failed && <ErrorBar onDismiss={() => { setFailed(false) }}>{t('discussion.failed')}</ErrorBar>}
        <div className={css.actions}>
          <Button variant="secondary" size="sm" loading={sending} disabled={busy || !draft.trim()} onClick={() => { void send() }}>
            {t('thread.send')}
          </Button>
          <Button size="sm" disabled={sending} onClick={() => { setEditing(false) }}>{t('cancel')}</Button>
        </div>
      </div>
    )
  }
  return (
    <div className={css.actions}>
      {reply && (
        <Button variant="ghost" size="xs" disabled={busy} onClick={() => { setEditing(true) }}>
          <CornerDownRight size={14} aria-hidden />{t('thread.reply')}
        </Button>
      )}
      {resolve && (
        <Button variant="ghost" size="xs" disabled={busy} onClick={() => { resolve(thread.id, !thread.resolved) }}>
          <Check size={14} aria-hidden />{t(thread.resolved ? 'thread.reopen' : 'thread.resolve')}
        </Button>
      )}
      {fix && (
        <Button variant="ghost" size="xs" disabled={busy} onClick={() => {
          fix(t('discussion.threadPrompt', { id: JSON.stringify(thread.id), path: JSON.stringify(thread.path), line: String(thread.line) }))
        }}>
          <MessageSquare size={14} aria-hidden />{t('discussion.fix')}
        </Button>
      )}
      {actions.showChanges && <Button size="xs" variant="ghost" onClick={actions.showChanges}>{t('tab.changes')}</Button>}
    </div>
  )
}

function Conversation(props: Props & { thread: ReviewThread; file: ReviewFile | undefined }): ReactNode {
  const { thread, file, now, t } = props
  const line = thread.startLine === undefined ? String(thread.line) : `${thread.startLine}–${thread.line}`
  const filename = thread.path.split(/[/\\]/u).at(-1)
  const extension = filename?.match(/\.([a-z0-9]{1,4})$/iu)?.[1]?.toUpperCase()
  return (
    <details className={css.card} open={!thread.resolved} data-discussion-thread={thread.id}>
      <summary className={css.file} title={thread.path}>
        {extension ? <span className={css.ext}>{extension}</span> : <FileCode size={15} aria-hidden />}
        <strong className={css.label}>{filename}</strong>
        <span className={css.hint}>{t(thread.side === 'old' ? 'discussion.old' : 'discussion.new')} · {line}</span>
        {thread.resolved && <span className={css.hint}>{t('discussion.resolved')}</span>}
        <ChevronDown size={14} aria-hidden />
      </summary>
      {thread.outdated
        ? <p className={css.note}>{t('thread.outdated', { line })}</p>
        : current(props) && <ContextLines thread={thread} file={file} t={t} />}
      {thread.comments.map((comment) => {
        const { body, priority } = finding(comment.body)
        return (
          <div className={css.comment} key={comment.id}>
            <Avatar size={19} name={comment.author} />
            <div className={css.content}>
              <div className={css.author}>
                <strong>{comment.author}</strong>
                <span className={css.hint}>{ago(comment.at, now, t)}</span>
              </div>
              <div className={css.body}>
                <Priority level={priority} />
                <ReviewBody text={body} t={t} />
              </div>
            </div>
          </div>
        )
      })}
      {current(props) && <Controls {...props} />}
    </details>
  )
}

/**
 * Render the original review threads and clipped, side-aware context for the current revision.
 * @param props - Current revision, viewer permissions and summary actions.
 * @returns Thread groups ordered by first comment time.
 */
export function DiscussionTimeline(props: Props): ReactNode {
  const { files, t, now } = props
  const byPath = useMemo(() => {
    const paths = new Map<string, ReviewFile>()
    for (const file of files?.files ?? []) {
      if (file.previousPath) paths.set(file.previousPath, file)
    }
    for (const file of files?.files ?? []) paths.set(file.path, file)
    return paths
  }, [files])
  if (!files?.threads.length) return null
  const groups = new Map<string, ReviewThread[]>()
  const ordered = [...files.threads].sort((a, b) => (a.comments[0]?.at ?? 0) - (b.comments[0]?.at ?? 0))
  for (const thread of ordered) {
    const author = thread.comments[0]?.author ?? ''
    const group = groups.get(author)
    if (group) group.push(thread)
    else groups.set(author, [thread])
  }
  return (
    <div className={css.timeline}>
      {!current(props) && <p role="status" className={css.note}>{t('discussion.stale')}</p>}
      {[...groups].map(([author, threads]) => {
        const at = threads.at(-1)?.comments[0]?.at
        const bot = isReviewBot(author)
        const Icon = bot ? Bot : MessageSquare
        const key = bot
          ? threads.length === 1 ? 'discussion.botOne' : 'discussion.botMany'
          : threads.length === 1 ? 'discussion.one' : 'discussion.many'
        return (
          <details key={author} open className={css.group}>
            <summary className={css.groupHeader}>
              <Icon size={16} aria-hidden />
              {author
                ? <span><strong>{author}</strong> {t(key, { n: String(threads.length) })}</span>
                : <span>{t('discussion.title')}</span>}
              {at !== undefined && <span className={css.hint}>· {ago(at, now, t)}</span>}
              <ChevronDown aria-hidden size={13} />
            </summary>
            {threads.map(thread => (
              <Conversation key={thread.id} {...props} thread={thread} file={byPath.get(thread.path)} />
            ))}
          </details>
        )
      })}
    </div>
  )
}
