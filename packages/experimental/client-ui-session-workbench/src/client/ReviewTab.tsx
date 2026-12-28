/**
 * Git Review tab (`kind: 'review'`) for the Session right-sidebar workbench.
 * Displays branch and sync badges, staged/unstaged/untracked file groups, unified/split diffs,
 * stage/unstage/discard actions, and inline Comment-to-Chat.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/ReviewTab
 */

import { useCallback, useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import {
  GitBranch,
  GitCompareArrows,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
} from 'lucide-react'
import { ErrorBar,
  Button, ConfirmDialog, EmptyState, ErrorState, IconButton, Input, SegmentedControl, SkeletonRows,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  WorkbenchDiffHunk,
  WorkbenchDiffLine,
  WorkbenchGitAction,
  WorkbenchGitDiffResponse,
  WorkbenchGitFileEntry,
  WorkbenchGitStatusResponse,
} from '../types.ts'
import { fetchGitDiff, fetchGitStatus, postGitAction, type WorkbenchFetch } from './api.ts'
import { Cause, causeText } from './error-cause.tsx'
import type { NS } from './locales.ts'
import css from './Workbench.module.css'

type FileGroup = 'staged' | 'unstaged' | 'untracked'
type DiffMode = 'unified' | 'split'

interface SelectedFile {
  readonly path: string
  readonly group: FileGroup
}

interface SplitRow {
  readonly left?: WorkbenchDiffLine
  readonly right?: WorkbenchDiffLine
}

/** Services injected into {@link ReviewTab}. */
export interface ReviewTabInjected {
  /** Send a formatted diff review comment directly into the Session conversation. */
  readonly sendToChat: (sessionId: SessionId, text: string) => Promise<void>
  /** Insert a formatted diff review comment into the Session composer draft. */
  readonly insertIntoDraft: (sessionId: SessionId, text: string) => void
  /** Optional HTTP carrier override for unit tests. */
  readonly fetcher?: WorkbenchFetch
}

/** Full props received by {@link ReviewTab}. */
export type ReviewTabProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<typeof NS>
  & InjectFace<ReviewTabInjected>

/**
 * Pair hunk lines into side-by-side rows for Split diff mode.
 * @param lines - ordered lines from one unified diff hunk.
 * @returns aligned left/right rows.
 */
export function buildSplitRows(lines: readonly WorkbenchDiffLine[]): readonly SplitRow[] {
  const rows: SplitRow[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line === undefined) break
    if (line.type === 'ctx') {
      rows.push({ left: line, right: line })
      i += 1
      continue
    }
    const dels: WorkbenchDiffLine[] = []
    const adds: WorkbenchDiffLine[] = []
    while (i < lines.length && lines[i]?.type === 'del') {
      const del = lines[i]
      if (del !== undefined) dels.push(del)
      i += 1
    }
    while (i < lines.length && lines[i]?.type === 'add') {
      const add = lines[i]
      if (add !== undefined) adds.push(add)
      i += 1
    }
    const count = Math.max(dels.length, adds.length)
    for (let j = 0; j < count; j += 1) {
      const left = dels[j]
      const right = adds[j]
      rows.push({
        ...(left === undefined ? {} : { left }),
        ...(right === undefined ? {} : { right }),
      })
    }
  }
  return rows
}

function splitPathParts(filePath: string): { readonly name: string; readonly dir: string } {
  const slash = filePath.lastIndexOf('/')
  if (slash === -1) return { name: filePath, dir: '' }
  return { name: filePath.slice(slash + 1), dir: filePath.slice(0, slash) }
}

/**
 * Render the Git Review tab body.
 * @param props - Session scope, tab metadata, localized copy, and chat comment actions.
 * @returns Git status sidebar, diff viewer, and Comment-to-Chat composer.
 */
export function ReviewTab(props: ReviewTabProps): ReactNode {
  const { sessionId, sendToChat, insertIntoDraft, fetcher, t } = props
  const [status, setStatus] = useState<Extract<WorkbenchGitStatusResponse, { readonly ok: true }> | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<{ readonly text: string; readonly cause: string } | null>(null)
  const error = failure?.text ?? null
  const setError = useCallback((text: string | null, cause?: unknown): void => {
    setFailure(text === null ? null : { text, cause: causeText(cause) })
  }, [])
  const [selected, setSelected] = useState<SelectedFile | null>(null)
  const [diffMode, setDiffMode] = useState<DiffMode>('unified')
  const [diff, setDiff] = useState<Extract<WorkbenchGitDiffResponse, { readonly ok: true }> | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [selectedLine, setSelectedLine] = useState<number | null>(null)
  const [comment, setComment] = useState('')
  const [commentNotice, setCommentNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  const modeId = useId()
  const [discarding, setDiscarding] = useState<{ readonly entry: WorkbenchGitFileEntry; readonly group: FileGroup } | null>(null)

  const refresh = useCallback(() => {
    setReloadTick(tick => tick + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void fetchGitStatus(sessionId, controller.signal, fetcher)
      .then((res) => {
        if (!res.ok) {
          setError(t('review.error.load'), res.error)
          setStatus(null)
          return
        }
        setStatus(res)
        setSelected((current) => {
          const all: SelectedFile[] = [
            ...res.unstaged.map(item => ({ path: item.path, group: 'unstaged' as const })),
            ...res.staged.map(item => ({ path: item.path, group: 'staged' as const })),
            ...res.untracked.map(item => ({ path: item.path, group: 'untracked' as const })),
          ]
          if (current !== null && all.some(entry => entry.path === current.path && entry.group === current.group)) {
            return current
          }
          return all[0] ?? null
        })
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(t('review.error.load'), cause)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => { controller.abort() }
  }, [sessionId, reloadTick, fetcher, t])

  useEffect(() => {
    if (selected === null) {
      setDiff(null)
      return
    }
    const controller = new AbortController()
    setDiffLoading(true)
    setSelectedLine(null)
    void fetchGitDiff(sessionId, selected.path, selected.group === 'staged', controller.signal, fetcher)
      .then((res) => {
        if (!res.ok) {
          setError(t('review.error.diff'), res.error)
          setDiff(null)
          return
        }
        setDiff(res)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(t('review.error.diff'), cause)
        setDiff(null)
      })
      .finally(() => {
        if (!controller.signal.aborted) setDiffLoading(false)
      })
    return () => { controller.abort() }
  }, [sessionId, selected, reloadTick, fetcher, t])

  const runAction = async (action: WorkbenchGitAction, path?: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const res = await postGitAction({
        sessionId,
        action,
        ...(path === undefined ? {} : { path }),
      }, undefined, fetcher)
      if (!res.ok) setError(t('review.error.action'), res.error)
      else refresh()
    } catch (cause: unknown) {
      setError(t('review.error.action'), cause)
    } finally {
      setBusy(false)
    }
  }

  const formatCommentText = (): string => {
    if (selected === null) return comment.trim()
    const location = selectedLine === null ? selected.path : `${selected.path}:${selectedLine}`
    return `\`${location}\`\n${comment.trim()}`
  }

  const handleSendComment = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (comment.trim().length === 0 || selected === null) return
    const text = formatCommentText()
    const written = comment
    setComment('')
    setCommentNotice(null)
    try {
      await sendToChat(sessionId, text)
      setCommentNotice(t('review.comment.sent'))
    } catch (cause: unknown) {
      setComment(current => current === '' ? written : current)
      setError(t('review.error.action'), cause)
    }
  }

  const handleInsertComment = (): void => {
    if (comment.trim().length === 0 || selected === null) return
    insertIntoDraft(sessionId, formatCommentText())
    setComment('')
    setCommentNotice(t('review.comment.sent'))
  }

  const totalCount = useMemo(() => {
    if (status === null) return 0
    return status.staged.length + status.unstaged.length + status.untracked.length
  }, [status])

  const renderFileGroup = (
    group: FileGroup,
    title: string,
    entries: readonly WorkbenchGitFileEntry[],
  ): ReactNode => {
    if (entries.length === 0) return null
    return (
      <div data-workbench-git-group={group}>
        <div className={css.groupHeader}>{title}</div>
        {entries.map((entry) => {
          const isSelected = selected?.path === entry.path && selected.group === group
          const { name, dir } = splitPathParts(entry.path)
          return (
            <div key={`${group}:${entry.path}`} className={css.fileRow} data-selected={isSelected ? 'true' : undefined}>
              <button
                type="button"
                className={css.fileSelectBtn}
                onClick={() => { setSelected({ path: entry.path, group }) }}
              >
                <span className={css.fileName}>{name}</span>
                {dir.length > 0 && <span className={css.fileDir}>{dir}</span>}
              </button>
              <span className={css.fileStats}>
                {entry.binary === true
                  ? <span>{t('review.stat.binary')}</span>
                  : (
                    <>
                      {entry.added > 0 && <span className={css.statAdd}>{t('review.stat.added', { count: entry.added })}</span>}
                      {entry.deleted > 0 && <span className={css.statDel}>{t('review.stat.deleted', { count: entry.deleted })}</span>}
                    </>
                  )}
              </span>
              <span className={css.fileActions}>
                {group === 'staged'
                  ? (
                    <IconButton
                      icon={Minus}
                      size="xs"
                      label={t('review.action.unstage')}
                      disabled={busy}
                      onClick={() => { void runAction('unstage', entry.path) }}
                    />
                  )
                  : (
                    <>
                      <IconButton
                        icon={Plus}
                        size="xs"
                        label={t('review.action.stage')}
                        disabled={busy}
                        onClick={() => { void runAction('stage', entry.path) }}
                      />
                      <IconButton
                        icon={RotateCcw}
                        size="xs"
                        label={t('review.action.discard')}
                        disabled={busy}
                        onClick={() => { setDiscarding({ entry, group }) }}
                      />
                    </>
                  )}
              </span>
            </div>
          )
        })}
      </div>
    )
  }

  const renderHunk = (hunk: WorkbenchDiffHunk, index: number): ReactNode => {
    if (diffMode === 'split') {
      const rows = buildSplitRows(hunk.lines)
      return (
        <div key={`${hunk.header}:${index}`}>
          <div className={css.hunkHeader}>{hunk.header}</div>
          <table className={css.diffTable}>
            <tbody>
              {rows.map((row, rowIndex) => {
                const leftLine = row.left
                const rightLine = row.right
                const activeLineNo = rightLine?.newNo ?? leftLine?.oldNo
                const isSelected = activeLineNo !== undefined && selectedLine === activeLineNo
                return (
                  <tr
                    key={rowIndex}
                    className={`${css.diffRow}${isSelected ? ` ${css.diffRowSelected}` : ''}`}
                    onClick={() => {
                      if (activeLineNo !== undefined) setSelectedLine(activeLineNo)
                    }}
                  >
                    <td className={`${css.lineNo}${leftLine?.type === 'del' ? ` ${css.diffRowDel}` : ''}`}>
                      {leftLine?.oldNo ?? ''}
                    </td>
                    <td className={`${css.lineCode} ${css.splitHalf}${leftLine?.type === 'del' ? ` ${css.diffRowDel}` : ''}`}>
                      {leftLine?.text ?? ''}
                    </td>
                    <td className={`${css.lineNo}${rightLine?.type === 'add' ? ` ${css.diffRowAdd}` : ''}`}>
                      {rightLine?.newNo ?? ''}
                    </td>
                    <td className={`${css.lineCode} ${css.splitHalf}${rightLine?.type === 'add' ? ` ${css.diffRowAdd}` : ''}`}>
                      {rightLine?.text ?? ''}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )
    }

    return (
      <div key={`${hunk.header}:${index}`}>
        <div className={css.hunkHeader}>{hunk.header}</div>
        <table className={css.diffTable}>
          <tbody>
            {hunk.lines.map((line, lineIndex) => {
              const targetNo = line.newNo ?? line.oldNo
              const rowClass = line.type === 'add'
                ? css.diffRowAdd
                : line.type === 'del'
                  ? css.diffRowDel
                  : ''
              const selectedClass = targetNo !== undefined && selectedLine === targetNo ? ` ${css.diffRowSelected}` : ''
              const sign = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '
              return (
                <tr
                  key={lineIndex}
                  className={`${css.diffRow} ${rowClass}${selectedClass}`}
                  onClick={() => {
                    if (targetNo !== undefined) setSelectedLine(targetNo)
                  }}
                >
                  <td className={css.lineNo}>{line.oldNo ?? ''}</td>
                  <td className={css.lineNo}>{line.newNo ?? ''}</td>
                  <td className={css.lineSign}>{sign}</td>
                  <td className={css.lineCode}>{line.text}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    )
  }

  // An untracked file is deleted; a tracked one only loses what is not staged.
  const discardConsequence = (entry: WorkbenchGitFileEntry, group: FileGroup): string => {
    if (group === 'untracked') return t('review.discard.untracked', { path: entry.path })
    return entry.binary === true
      ? t('review.discard.binary', { path: entry.path })
      : t('review.discard.tracked', { path: entry.path, added: entry.added, deleted: entry.deleted })
  }

  return (
    <div className={css.tabShell} data-workbench-review="">
      {discarding !== null && (
        <ConfirmDialog
          title={t(discarding.group === 'untracked' ? 'review.discard.deleteTitle' : 'review.discard.title')}
          confirmLabel={t(discarding.group === 'untracked' ? 'review.discard.delete' : 'review.action.discard')}
          cancelLabel={t('review.discard.cancel')}
          closeLabel={t('review.discard.cancel')}
          onClose={() => { setDiscarding(null) }}
          onConfirm={() => {
            setDiscarding(null)
            void runAction('discard', discarding.entry.path)
          }}
        >
          {discardConsequence(discarding.entry, discarding.group)}
        </ConfirmDialog>
      )}
      <div className={css.toolbar}>
        <div className={css.toolbarGroup}>
          <span className={css.branchCrumb} data-workbench-git-branch="">
            <GitBranch size={14} aria-hidden="true" />
            <span>{status?.branch ?? t('review.branchDetached')}</span>
          </span>
          {status !== null && (status.ahead > 0 || status.behind > 0) && (
            <span className={css.syncBadge}>
              {t('review.aheadBehind', { ahead: status.ahead, behind: status.behind })}
            </span>
          )}
        </div>

        <div className={css.toolbarGroup}>
          <Button
            size="sm"
            disabled={busy || status === null || (status.unstaged.length === 0 && status.untracked.length === 0)}
            onClick={() => { void runAction('stage-all') }}
          >
            {t('review.stageAll')}
          </Button>
          <Button
            size="sm"
            disabled={busy || status === null || status.staged.length === 0}
            onClick={() => { void runAction('unstage-all') }}
          >
            {t('review.unstageAll')}
          </Button>
          <SegmentedControl<DiffMode>
            id={modeId}
            label={t('review.title')}
            value={diffMode}
            onChange={setDiffMode}
            options={[
              { value: 'unified', label: t('review.mode.unified') },
              { value: 'split', label: t('review.mode.split') },
            ]}
          />
          <IconButton icon={RefreshCw} label={t('review.refresh')} disabled={loading} onClick={refresh} />
        </div>
      </div>

      {error !== null && status !== null && (
        <>
          <ErrorBar key={error} onDismiss={() => { setError(null) }}>{error}</ErrorBar>
          <Cause cause={failure?.cause ?? ''} label={t('summary.errorDetails')} />
        </>
      )}

      {loading && status === null
        ? <SkeletonRows className={css.loadingRows ?? ''} label={t('review.loading')} />
        : status === null && error !== null
          ? (
            <>
              <ErrorState compact centered title={t('review.error.title')} desc={error} retryLabel={t('review.retry')} onRetry={refresh} />
              <Cause cause={failure?.cause ?? ''} label={t('summary.errorDetails')} />
            </>
          )
          : status !== null && !status.isRepo
            ? <EmptyState compact centered illustration="code" title={t('review.notRepo')} body={t('review.notRepoBody')} />
            : status !== null && totalCount === 0
              ? <EmptyState compact centered illustration="inbox-zero" title={t('review.clean')} body={t('review.cleanBody')} />
              : (
                <div className={css.reviewBody}>
                  <div className={css.fileSidebar}>
                    {status !== null && renderFileGroup('staged', t('review.group.staged', { count: status.staged.length }), status.staged)}
                    {status !== null && renderFileGroup('unstaged', t('review.group.changes', { count: status.unstaged.length }), status.unstaged)}
                    {status !== null && renderFileGroup('untracked', t('review.group.untracked', { count: status.untracked.length }), status.untracked)}
                  </div>

                  <div className={css.diffPane}>
                    {selected === null
                      ? <EmptyState compact centered illustration="code" title={t('review.selectFile')} body={t('review.selectFileBody')} />
                      : (
                        <>
                          <div className={css.diffHeader}>
                            <span>{selected.path}</span>
                            {commentNotice !== null && <span className={css.statusText}>{commentNotice}</span>}
                          </div>

                          <div className={css.diffScroll} data-workbench-diff-view={diffMode}>
                            {diffLoading
                              ? <SkeletonRows className={css.loadingRows ?? ''} label={t('review.loadingDiff')} />
                              : diff?.binary === true
                                ? <div className={css.emptyState}>{t('review.binaryDiff')}</div>
                                : diff === null || diff.hunks.length === 0
                                  ? <div className={css.emptyState}>{t('review.emptyDiff')}</div>
                                  : diff.hunks.map((hunk, index) => renderHunk(hunk, index))}
                          </div>

                          <form className={css.commentBox} onSubmit={(event) => { void handleSendComment(event) }}>
                            <div className={css.commentHeader}>
                              <span>{t('review.comment.heading')}</span>
                              <span className={css.commentTarget}>
                                {selectedLine === null
                                  ? t('review.comment.targetFile', { path: selected.path })
                                  : t('review.comment.target', { path: selected.path, line: selectedLine })}
                              </span>
                            </div>
                            <div className={css.commentRow}>
                              <Input
                                type="text"
                                className={css.commentInput ?? ''}
                                value={comment}
                                onChange={(event) => {
                                  setComment(event.target.value)
                                  if (commentNotice !== null) setCommentNotice(null)
                                }}
                                placeholder={t('review.comment.placeholder')}
                                aria-label={t('review.comment.heading')}
                                data-workbench-comment-input=""
                              />
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={comment.trim().length === 0}
                                onClick={handleInsertComment}
                              >
                                {t('review.comment.insert')}
                              </Button>
                              <Button
                                type="submit"
                                variant="primary"
                                size="sm"
                                icon={<Send size={14} aria-hidden="true" />}
                                disabled={comment.trim().length === 0}
                                data-workbench-comment-send=""
                              >
                                {t('review.comment.send')}
                              </Button>
                            </div>
                          </form>
                        </>
                      )}
                  </div>
                </div>
              )}
    </div>
  )
}

/**
 * Tab chip title for {@link ReviewTab}.
 * @param props - sidebar tab title props.
 * @returns icon and localized Review label.
 */
export function ReviewTabTitle(props: PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<typeof NS>): ReactNode {
  const { t } = props
  return <><GitCompareArrows size={14} aria-hidden="true" /><span>{t('tab.review')}</span></>
}
