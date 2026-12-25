/** The changes view: the file list, the differences with line threads, viewed marks, and keyboard movement. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { ChevronDown, ChevronRight, FileCode, Plus } from 'lucide-react'
import {
  Button, Checkbox, DiffSplitLine, DiffUnifiedLine, EmptyState, MAX_RENDERED_LINES, SegmentedControl, SkeletonRows,
  useDiffHighlights, type DiffHunkHighlights,
} from '@moonweaveai/orsus-client-ui-primitives'
import type {
  CommentRequest, ReviewDetail, ReviewFile, ReviewFiles, ReviewThread,
} from '@moonweaveai/orsus-experimental-code-review/types'
import type { CodeReviewModel } from './controller.ts'
import {
  anchorOf, changeStarts, diffSignature, estimateHeight, FILE_GAP, fileRows, HEADER_HEIGHT, hunkLineCount,
  LARGE_FILE_LINES, offsetsOf, OVERSCAN, preparedHunks, rowAnchors, windowOfRows, type CommentTarget, type FileRow,
} from './diff-layout.ts'
import type { ReplyDraft, ReviewDrafts, UpdateDrafts } from './drafts.ts'
import { keyId } from './route.ts'
import { ago, coerceText, FailureNote, FailureState, hostText, OutsideMarkdown, type Translate } from './shared.tsx'
import css from './CodeReview.module.css'

/** Callbacks of the changes view. */
export interface ChangesActions {
  readonly comment: (request: Omit<CommentRequest, 'key'>) => Promise<boolean>
  readonly reply: (thread: string, body: string) => Promise<boolean>
  readonly resolve: (thread: string, resolved: boolean) => void
  readonly fix: (note: string) => void
  readonly setViewed: (path: string, signature: string | undefined) => void
  readonly retry: () => void
}

const NARROW = '(max-width: 1023.98px)'

function matches(query: string): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(query).matches
}

interface Viewport {
  readonly top: number
  readonly height: number
}

/** Follow the scroll position and size of the changes pane. */
function useViewport(ref: RefObject<HTMLDivElement>): [Viewport, () => void] {
  const [viewport, setViewport] = useState<Viewport>({ top: 0, height: 0 })
  const read = (): void => {
    const element = ref.current
    if (element === null) return
    // A pane that has not been laid out yet draws one window's worth.
    const height = element.clientHeight || window.innerHeight
    setViewport(previous => previous.top === element.scrollTop && previous.height === height
      ? previous
      : { top: element.scrollTop, height })
  }
  useLayoutEffect(read)
  useEffect(() => {
    window.addEventListener('resize', read)
    return () => { window.removeEventListener('resize', read) }
  })
  return [viewport, read]
}

interface Entry {
  readonly file: ReviewFile
  readonly lineCount: number
  readonly folded: boolean
  /** Why a file starts folded, when it does. */
  readonly reason: 'generated' | 'large' | 'viewed' | undefined
  readonly viewed: boolean
  readonly signature: string
  readonly rows: readonly FileRow[]
  readonly offsets: readonly number[]
  readonly top: number
  readonly height: number
}

const NO_REPLY: ReplyDraft = { open: false, body: '' }

function Thread({ thread, now, reply, onReply, actions, canReply, canResolve, canFix, t }: {
  thread: ReviewThread
  now: number
  reply: ReplyDraft
  onReply: (patch: Partial<ReplyDraft>) => void
  actions: ChangesActions
  canReply: boolean
  canResolve: boolean
  canFix: boolean
  t: Translate
}): ReactNode {
  const [shown, setShown] = useState(!thread.resolved || reply.open)
  // Only a field the member has just opened takes focus; one drawn again by scrolling must not move the page.
  const [focus, setFocus] = useState(false)
  const { body } = reply
  const close = (): void => { onReply({ open: false }) }
  const line = String(thread.line)
  if (thread.resolved && !shown) {
    return (
      <div className={css.thread}>
        <span className={css.muted}>{t('thread.resolved', { line })}</span>
        <Button size="xs" onClick={() => { setShown(true) }}>{t('thread.show')}</Button>
      </div>
    )
  }
  return (
    <div className={css.thread} data-outdated={thread.outdated || undefined}>
      {thread.outdated && <p className={css.muted}>{t('thread.outdated', { line })}</p>}
      {thread.comments.map(comment => (
        <div key={comment.id} className={css.entryBody}>
          <div className={css.entryHead}><strong>{comment.author}</strong><span className={css.muted}>{ago(comment.at, now, t)}</span></div>
          <OutsideMarkdown text={coerceText(comment.body)} t={t} />
        </div>
      ))}
      {reply.open
        ? (
          <div className={css.composerBody}>
            <textarea className={css.textarea} autoFocus={focus} rows={2} aria-label={t('thread.replyPlaceholder')}
              placeholder={t('thread.replyPlaceholder')} value={body} onChange={(event) => { onReply({ body: event.target.value }) }}
              onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }} />
            <div className={css.threadActions}>
              <Button size="sm" variant="secondary" disabled={body.trim() === ''}
                onClick={() => {
                  void actions.reply(thread.id, body.trim()).then((stored) => {
                    if (stored) onReply({ open: false, body: '' })
                  })
                }}>{t('thread.send')}</Button>
              <Button size="sm" onClick={close}>{t('cancel')}</Button>
            </div>
          </div>
        )
        : (
          <div className={css.threadActions}>
            {canFix && !thread.resolved && (
              <Button size="sm" variant="secondary"
                onClick={() => {
                  // The agent reads the comments through `review_read`, which labels them as outside content.
                  actions.fix(`Only the review thread ${thread.id} at line ${line} of ${JSON.stringify(thread.path)}.`)
                }}>{t('ask.fix')}</Button>
            )}
            {canReply && <Button size="sm" onClick={() => { setFocus(true); onReply({ open: true }) }}>{t('thread.reply')}</Button>}
            {canResolve && (
              <Button size="sm" onClick={() => { actions.resolve(thread.id, !thread.resolved) }}>
                {t(thread.resolved ? 'thread.reopen' : 'thread.resolve')}
              </Button>
            )}
            {thread.resolved && <Button size="sm" onClick={() => { setShown(false) }}>{t('thread.hide')}</Button>}
          </div>
        )}
    </div>
  )
}

function Composer({ target, draft, onDraft, onStart, onCancel, onSend, ranges, busy, t }: {
  target: CommentTarget
  draft: string
  onDraft: (value: string) => void
  onStart: (start: number | undefined) => void
  onCancel: () => void
  onSend: () => void
  ranges: boolean
  busy: boolean
  t: Translate
}): ReactNode {
  const values = { path: target.path, line: String(target.line), start: String(target.startLine) }
  const title = target.startLine === undefined ? t('composer.title', values) : t('composer.range', values)
  return (
    <div className={css.thread} role="group" aria-label={title}>
      <div className={css.entryHead}>
        <span className={css.muted}>{title}</span>
        {ranges && (
          <label className={css.startLine}>
            {t('composer.start')}
            <input type="number" min={1} max={target.line} value={target.startLine ?? target.line}
              onChange={(event) => {
                const start = Number(event.target.value)
                onStart(Number.isInteger(start) && start >= 1 && start < target.line ? start : undefined)
              }} />
          </label>
        )}
      </div>
      <textarea className={css.textarea} autoFocus rows={3} aria-label={t('composer.placeholder')}
        placeholder={t('composer.placeholder')} value={draft} onChange={(event) => { onDraft(event.target.value) }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.stopPropagation(); onCancel() }
          else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) onSend()
        }} />
      <div className={css.threadActions}>
        <Button size="sm" variant="secondary" disabled={draft.trim() === ''} loading={busy} onClick={onSend}>{t('composer.send')}</Button>
        <Button size="sm" onClick={onCancel}>{t('cancel')}</Button>
      </div>
    </div>
  )
}

/** Report a row's drawn height when it differs from the one assumed. */
function Measured({ id, height, onHeight, children }: {
  id: string
  height: number
  onHeight: (id: string, height: number) => void
  children: ReactNode
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const drawn = ref.current?.offsetHeight ?? 0
    if (drawn > 0 && Math.abs(drawn - height) > 1) onHeight(id, drawn)
  })
  return <div ref={ref}>{children}</div>
}

function FileBody({ entry, window: range, wrap, renderRow }: {
  entry: Entry
  window: { start: number; end: number; before: number; after: number }
  wrap: boolean
  renderRow: (row: FileRow, highlights: readonly DiffHunkHighlights[]) => ReactNode
}): ReactNode {
  const diff = entry.file.diff
  const hunks = useMemo(() => (diff.kind === 'text' ? preparedHunks(diff.hunks).hunks : []), [diff])
  const highlights = useDiffHighlights(entry.file.path, hunks)
  const longest = useMemo(() => wrap ? 0 : hunks.reduce(
    (max, hunk) => hunk.lines.reduce((most, line) => Math.max(most, line.length), max), 0,
  ), [hunks, wrap])
  return (
    <div className={css.fileBody} data-wrap={wrap || undefined}>
      <div className={css.fileRows} style={longest === 0 ? undefined : { minWidth: `calc(${longest}ch + 10em)` }}>
        <div style={{ height: range.before }} />
        {entry.rows.slice(range.start, range.end).map(row => renderRow(row, highlights))}
        <div style={{ height: range.after }} />
      </div>
    </div>
  )
}

/**
 * Render the differences of one review. Only the rows near the visible part are in the document.
 * @param props - files and threads, the review's abilities, page state, callbacks, and translator.
 * @returns the view.
 */
export function Changes({ files, detail, model, now, drafts, onDrafts, actions, onReason, t }: {
  files: ReviewFiles | undefined
  detail: ReviewDetail | undefined
  model: CodeReviewModel
  now: number
  drafts: ReviewDrafts
  onDrafts: UpdateDrafts
  actions: ChangesActions
  onReason: (reason: string) => void
  t: Translate
}): ReactNode {
  const scroller = useRef<HTMLDivElement>(null)
  const [viewport, readViewport] = useViewport(scroller)
  const [split, setSplit] = useState(false)
  const [wrap, setWrap] = useState(() => matches(NARROW))
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map())
  const { target, line: draft, replies } = drafts
  const setTarget = (change: (previous: CommentTarget | undefined) => CommentTarget | undefined): void => {
    onDrafts(previous => ({ ...previous, target: change(previous.target) }))
  }
  const setDraft = (line: string): void => { onDrafts(previous => ({ ...previous, line })) }
  const setReply = (thread: string) => (patch: Partial<ReplyDraft>): void => {
    onDrafts(previous => ({
      ...previous,
      replies: new Map(previous.replies).set(thread, { ...previous.replies.get(thread) ?? NO_REPLY, ...patch }),
    }))
  }
  const [listOpen, setListOpen] = useState(false)
  const current = useRef({ file: 0 })
  const review = model.selected === undefined ? '' : keyId(model.selected)
  const wrapped = wrap || split

  const setFold = (path: string, folded: boolean): void => {
    setFolds((previous) => {
      const next = new Map(previous)
      next.set(path, folded)
      return next
    })
  }

  const entries = useMemo(() => {
    let top = 0
    return (files?.files ?? []).map((file): Entry => {
      const signature = diffSignature(file)
      const viewedKey = `${review}\n${file.path}`
      const viewed = Object.hasOwn(model.viewed, viewedKey) && model.viewed[viewedKey] === signature
      const lineCount = Math.max(file.additions + file.deletions, hunkLineCount(file))
      const reason: Entry['reason'] = viewed ? 'viewed' : file.generated ? 'generated'
        : lineCount > LARGE_FILE_LINES ? 'large' : undefined
      const folded = folds.get(file.path) ?? reason !== undefined
      const threads = (files?.threads ?? []).filter(thread => thread.path === file.path)
      const rows = folded ? [] : fileRows(file, threads, split, target?.path === file.path ? target : undefined)
      const offsets = offsetsOf(rows.map(row => heights.get(`${file.path}\n${split}\n${wrapped}\n${row.id}`) ?? estimateHeight(row)))
      const height = HEADER_HEIGHT + (folded && reason !== undefined ? 40 : (offsets.at(-1) as number))
      const entry = { file, lineCount, folded, reason, viewed, signature, rows, offsets, top, height }
      top += height + FILE_GAP
      return entry
    })
  }, [files, folds, heights, model.viewed, review, split, target, wrapped])

  const canLine = detail?.abilities.lineComment
  const canRange = detail?.abilities.rangeComment.able === true

  const scrollTo = (top: number): void => {
    const element = scroller.current
    if (element === null) return
    element.scrollTop = Math.max(0, top)
    readViewport()
  }

  const startComment = (next: CommentTarget, extend: boolean): void => {
    if (canLine?.able !== true) {
      if (canLine?.reason !== undefined) onReason(hostText(canLine.reason, t))
      return
    }
    setTarget((previous) => {
      if (!extend || !canRange || previous === undefined || previous.path !== next.path || previous.side !== next.side) return next
      const first = Math.min(previous.startLine ?? previous.line, next.line)
      const last = Math.max(previous.line, next.line)
      return { ...next, line: last, ...first === last ? {} : { startLine: first } }
    })
  }

  const send = (): void => {
    if (target === undefined || draft.trim() === '' || files === undefined) return
    void actions.comment({
      body: draft.trim(), path: target.path, side: target.side, line: target.line, head: files.head,
      ...target.startLine === undefined ? {} : { startLine: target.startLine },
    }).then((stored) => {
      if (!stored) return
      setDraft('')
      setTarget(() => undefined)
    })
  }

  const changes = useMemo(() => entries.flatMap(entry => changeStarts(entry.rows).map(index => ({
    entry, index, top: entry.top + HEADER_HEIGHT + (entry.offsets[index] as number),
  }))), [entries])

  // The key handler reads the latest layout through this ref.
  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined)
  onKey.current = (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
    const from = event.target
    if (from instanceof Element && from.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]') !== null) return
    const top = scroller.current?.scrollTop ?? 0
    if (event.key === 'j' || event.key === 'k') {
      const at = event.key === 'j'
        ? entries.findIndex(entry => entry.top > top + 1)
        : entries.map(entry => entry.top < top - 1).lastIndexOf(true)
      const next = entries[at]
      if (next !== undefined) { current.current.file = at; scrollTo(next.top) }
    } else if (event.key === 'n' || event.key === 'p') {
      const margin = HEADER_HEIGHT
      const next = event.key === 'n'
        ? changes.find(change => change.top - margin > top + 1)
        : [...changes].reverse().find(change => change.top - margin < top - 1)
      if (next !== undefined) scrollTo(next.top - margin)
    } else if (event.key === 'c') {
      const change = changes.find(entry => entry.top >= top) ?? changes.at(-1)
      const row = change === undefined ? undefined : change.entry.rows[change.index]
      const anchor = row?.type === 'line' ? anchorOf(row.row) : row === undefined ? undefined : rowAnchors(row).at(-1)
      if (change !== undefined && anchor !== undefined) startComment({ path: change.entry.file.path, ...anchor }, false)
    } else return
    event.preventDefault()
  }
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => { onKey.current(event) }
    window.addEventListener('keydown', listener)
    return () => { window.removeEventListener('keydown', listener) }
  }, [])

  const setHeight = (path: string) => (id: string, height: number): void => {
    setHeights((previous) => {
      const next = new Map(previous)
      next.set(`${path}\n${split}\n${wrapped}\n${id}`, height)
      return next
    })
  }

  const lineButton = (
    path: string, anchor: { side: 'old' | 'new'; line: number }, at: string, context = false,
  ): ReactNode => (
    <button type="button" tabIndex={-1} className={css.addComment} data-at={at} aria-label={t(anchor.side === 'old' && !context ? 'line.commentOld' : 'line.comment', { line: String(anchor.line) })}
      onClick={(event) => { startComment({ path, ...anchor }, event.shiftKey) }}>
      <Plus size={12} aria-hidden="true" />
    </button>
  )

  const selected = (path: string, anchors: readonly { side: string; line: number }[]): boolean => target !== undefined
    && target.path === path && anchors.some(anchor => anchor.side === target.side
      && anchor.line <= target.line && anchor.line >= (target.startLine ?? target.line))

  const renderRow = (path: string) => (row: FileRow, highlights: readonly DiffHunkHighlights[]): ReactNode => {
    const key = `${path}:${row.id}`
    const measured = (children: ReactNode): ReactNode => (
      <Measured key={key} id={row.id} height={heights.get(`${path}\n${split}\n${wrapped}\n${row.id}`) ?? estimateHeight(row)}
        onHeight={setHeight(path)}>{children}</Measured>
    )
    switch (row.type) {
      case 'hunk': return <div key={key} className={css.hunk}>{row.text}</div>
      case 'note':
        return (
          <p key={key} className={css.fileNote}>
            {row.note === 'truncated' ? t('file.truncated', { count: String(MAX_RENDERED_LINES) }) : t(`file.${row.note}`)}
          </p>
        )
      case 'line': {
        const anchor = anchorOf(row.row)
        const line = (
          <DiffUnifiedLine key={key} row={row.row} highlights={highlights[row.hunk]} className={css.diffLine}
            data-selected={selected(path, rowAnchors(row)) || undefined}>
            {lineButton(path, anchor, 'start')}
          </DiffUnifiedLine>
        )
        return wrapped ? measured(line) : line
      }
      case 'pair': return measured(
        <DiffSplitLine row={row.row} highlights={highlights[row.hunk]} className={css.diffLine}
          data-selected={selected(path, rowAnchors(row)) || undefined}>
          {rowAnchors(row).map(anchor => (
            <span key={anchor.side}>{lineButton(path, anchor, anchor.side === 'old' ? 'start' : 'middle', row.row.left?.kind === 'context')}</span>
          ))}
        </DiffSplitLine>,
      )
      case 'thread': return measured(
        <Thread thread={row.thread} now={now} actions={actions} t={t}
          reply={replies.get(row.thread.id) ?? NO_REPLY} onReply={setReply(row.thread.id)}
          canReply={detail?.abilities.reply.able === true} canResolve={detail?.abilities.resolve.able === true}
          canFix={detail?.abilities.askAgent.able === true} />,
      )
      case 'composer': return measured(
        <Composer target={row.target} draft={draft} onDraft={setDraft} ranges={canRange} busy={model.busy} t={t}
          onStart={(startLine) => { setTarget(() => ({ ...row.target, startLine })) }}
          onCancel={() => { setTarget(() => undefined) }} onSend={send} />,
      )
    }
  }

  const failure = model.files.failure
  if (files === undefined) {
    return (
      <div className={css.changes} ref={scroller}>
        {failure === undefined
          ? <SkeletonRows className={css.detailSkeleton ?? ''} label={t('changes.loading')} />
          : <FailureState failure={failure} title={t('changes.error')} onRetry={actions.retry} t={t} />}
      </div>
    )
  }

  const open = (entry: Entry): void => {
    setListOpen(false)
    if (entry.folded) setFold(entry.file.path, false)
    scrollTo(entry.top)
  }

  return (
    <div className={css.changesLayout}>
      <div className={css.changesBar}>
        <Button size="sm" className={css.fileListToggle} aria-expanded={listOpen} onClick={() => { setListOpen(value => !value) }}>
          {t('changes.files', { count: String(files.files.length) })}
        </Button>
        <span className={css.grow} />
        <SegmentedControl id="code-review-layout" label={t('changes.view')} value={split ? 'split' : 'unified'}
          options={[{ value: 'unified', label: t('changes.unified') }, { value: 'split', label: t('changes.split') }]}
          onChange={(value) => { setSplit(value === 'split') }} />
        {!split && <Checkbox checked={wrap} onChange={setWrap} label={t('changes.wrap')} />}
      </div>
      <p className={css.srOnly}>{t('changes.keys')}</p>
      {failure !== undefined && <FailureNote failure={failure} title={t('changes.error')} onRetry={actions.retry} t={t} />}
      <div className={css.changesColumns}>
        <nav className={css.fileList} data-open={listOpen || undefined} aria-label={t('changes.fileList')}>
          {entries.map(entry => (
            <button key={entry.file.path} type="button" className={css.fileLink} data-viewed={entry.viewed || undefined}
              onClick={() => { open(entry) }} title={entry.file.path}>
              <span className={css.filePath}>{entry.file.path}</span>
              <span className={css.added}>+{entry.file.additions}</span>
              <span className={css.deleted}>−{entry.file.deletions}</span>
            </button>
          ))}
        </nav>
        <div className={css.changes} ref={scroller} onScroll={readViewport} data-review-changes={split ? 'split' : 'unified'}>
          {entries.length === 0 && <EmptyState compact illustration="code" title={t('changes.none')} body={t('changes.none.body')} />}
          {entries.map((entry) => {
            const { file } = entry
            const near = entry.top + entry.height > viewport.top - OVERSCAN && entry.top < viewport.top + viewport.height + OVERSCAN
            const bodyTop = entry.top + HEADER_HEIGHT
            return (
              <section key={file.path} className={css.file} aria-label={file.path}
                style={near ? { marginBottom: FILE_GAP } : { height: entry.height, marginBottom: FILE_GAP }}>
                <div className={css.fileHeader}>
                  <button type="button" className={css.fold} aria-expanded={!entry.folded}
                    aria-label={`${t(entry.folded ? 'file.show' : 'file.hide')}: ${file.path}`}
                    onClick={() => { setFold(file.path, !entry.folded) }}>
                    {entry.folded ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                    <FileCode size={14} aria-hidden="true" />
                    <span className={css.filePath}>{file.path}</span>
                  </button>
                  {file.previousPath !== undefined && <span className={css.muted}>{t('file.renamed', { path: file.previousPath })}</span>}
                  <span className={css.added}>+{file.additions}</span>
                  <span className={css.deleted}>−{file.deletions}</span>
                  <label className={css.viewed}>
                    <input type="checkbox" checked={entry.viewed} aria-label={t('file.viewedAria', { path: file.path })}
                      onChange={(event) => {
                        actions.setViewed(file.path, event.target.checked ? entry.signature : undefined)
                        setFold(file.path, event.target.checked)
                      }} />
                    {t('file.viewed')}
                  </label>
                </div>
                {near && entry.folded && entry.reason !== undefined && (
                  <div className={css.foldNote}>
                    <span>{entry.reason === 'generated' ? t('file.generated')
                      : entry.reason === 'large' ? t('file.large', { count: String(entry.lineCount) })
                        : t('file.viewedNote')}</span>
                    <Button size="xs" variant="secondary"
                      onClick={() => { setFold(file.path, false) }}>{t('file.show')}</Button>
                  </div>
                )}
                {near && !entry.folded && (
                  <FileBody entry={entry} wrap={wrapped} renderRow={renderRow(file.path)}
                    window={windowOfRows(entry.offsets, viewport.top - bodyTop - OVERSCAN,
                      viewport.top + viewport.height - bodyTop + OVERSCAN)} />
                )}
              </section>
            )
          })}
          {files.more && <p className={css.hint}>{t('changes.more')}</p>}
        </div>
      </div>
    </div>
  )
}
