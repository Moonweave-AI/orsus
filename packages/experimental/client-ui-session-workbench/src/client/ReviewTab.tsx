/**
 * Git Review tab (`kind: 'review'`) for the Session right-sidebar workbench.
 * Displays branch and sync badges, staged/unstaged/untracked file groups, unified/split diffs,
 * stage/unstage/discard actions, and inline Comment-to-Chat.
 * @module @moonweaveai/cantilune-experimental-client-ui-session-workbench/client/ReviewTab
 */

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import {
  GitBranch,
  GitCompareArrows,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
} from 'lucide-react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type {
  WorkbenchDiffHunk,
  WorkbenchDiffLine,
  WorkbenchGitAction,
  WorkbenchGitDiffResponse,
  WorkbenchGitFileEntry,
  WorkbenchGitStatusResponse,
} from '../types.ts'
import { fetchGitDiff, fetchGitStatus, postGitAction, type WorkbenchFetch } from './api.ts'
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
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<SelectedFile | null>(null)
  const [diffMode, setDiffMode] = useState<DiffMode>('unified')
  const [diff, setDiff] = useState<Extract<WorkbenchGitDiffResponse, { readonly ok: true }> | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [selectedLine, setSelectedLine] = useState<number | null>(null)
  const [comment, setComment] = useState('')
  const [commentNotice, setCommentNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)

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
          setError(res.error || t('review.error.load'))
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
        setError(cause instanceof Error ? cause.message : t('review.error.load'))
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
          setError(res.error || t('review.error.diff'))
          setDiff(null)
          return
        }
        setDiff(res)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : t('review.error.diff'))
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
      if (!res.ok) setError(res.error || t('review.error.action'))
      else refresh()
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : t('review.error.action'))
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
    setComment('')
    setCommentNotice(null)
    try {
      await sendToChat(sessionId, text)
      setCommentNotice(t('review.comment.sent'))
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : t('review.error.action'))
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
                    <button
                      type="button"
                      className={css.iconBtn}
                      disabled={busy}
                      title={t('review.action.unstage')}
                      aria-label={t('review.action.unstage')}
                      onClick={() => { void runAction('unstage', entry.path) }}
                    >
                      <Minus size={13} />
                    </button>
                  )
                  : (
                    <>
                      <button
                        type="button"
                        className={css.iconBtn}
                        disabled={busy}
                        title={t('review.action.stage')}
                        aria-label={t('review.action.stage')}
                        onClick={() => { void runAction('stage', entry.path) }}
                      >
                        <Plus size={13} />
                      </button>
                      <button
                        type="button"
                        className={css.iconBtn}
                        disabled={busy}
                        title={t('review.action.discard')}
                        aria-label={t('review.action.discard')}
                        onClick={() => { void runAction('discard', entry.path) }}
                      >
                        <RotateCcw size={13} />
                      </button>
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

  return (
    <div className={css.tabShell} data-workbench-review="">
      <div className={css.toolbar}>
        <div className={css.toolbarGroup}>
          <span className={css.branchPill} data-workbench-git-branch="">
            <GitBranch size={13} aria-hidden="true" />
            <span>{status?.branch ?? t('review.branchDetached')}</span>
          </span>
          {status !== null && (status.ahead > 0 || status.behind > 0) && (
            <span className={css.syncBadge}>
              {t('review.aheadBehind', { ahead: status.ahead, behind: status.behind })}
            </span>
          )}
        </div>

        <div className={css.toolbarGroup}>
          <button
            type="button"
            className={css.toolbarBtn}
            disabled={busy || status === null || (status.unstaged.length === 0 && status.untracked.length === 0)}
            onClick={() => { void runAction('stage-all') }}
          >
            {t('review.stageAll')}
          </button>
          <button
            type="button"
            className={css.toolbarBtn}
            disabled={busy || status === null || status.staged.length === 0}
            onClick={() => { void runAction('unstage-all') }}
          >
            {t('review.unstageAll')}
          </button>
          <div className={css.segmented} role="group">
            <button
              type="button"
              className={css.segmentedBtn}
              data-active={diffMode === 'unified' ? 'true' : undefined}
              onClick={() => { setDiffMode('unified') }}
            >
              {t('review.mode.unified')}
            </button>
            <button
              type="button"
              className={css.segmentedBtn}
              data-active={diffMode === 'split' ? 'true' : undefined}
              onClick={() => { setDiffMode('split') }}
            >
              {t('review.mode.split')}
            </button>
          </div>
          <button
            type="button"
            className={css.iconBtn}
            disabled={loading}
            title={t('review.refresh')}
            aria-label={t('review.refresh')}
            onClick={refresh}
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {error !== null && <div className={css.errorBanner} role="alert">{error}</div>}

      {loading && status === null
        ? <div className={css.emptyState}>{t('review.loading')}</div>
        : status !== null && !status.isRepo
          ? <div className={css.emptyState}>{t('review.notRepo')}</div>
          : status !== null && totalCount === 0
            ? <div className={css.emptyState}>{t('review.clean')}</div>
            : (
              <div className={css.reviewBody}>
                <div className={css.fileSidebar}>
                  {status !== null && renderFileGroup('staged', t('review.group.staged', { count: status.staged.length }), status.staged)}
                  {status !== null && renderFileGroup('unstaged', t('review.group.changes', { count: status.unstaged.length }), status.unstaged)}
                  {status !== null && renderFileGroup('untracked', t('review.group.untracked', { count: status.untracked.length }), status.untracked)}
                </div>

                <div className={css.diffPane}>
                  {selected === null
                    ? <div className={css.emptyState}>{t('review.selectFile')}</div>
                    : (
                      <>
                        <div className={css.diffHeader}>
                          <span>{selected.path}</span>
                          {commentNotice !== null && <span className={css.statusText}>{commentNotice}</span>}
                        </div>

                        <div className={css.diffScroll} data-workbench-diff-view={diffMode}>
                          {diffLoading
                            ? <div className={css.emptyState}>{t('review.loadingDiff')}</div>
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
                            <input
                              type="text"
                              className={css.commentInput}
                              value={comment}
                              onChange={(event) => {
                                setComment(event.target.value)
                                if (commentNotice !== null) setCommentNotice(null)
                              }}
                              placeholder={t('review.comment.placeholder')}
                              aria-label={t('review.comment.heading')}
                              data-workbench-comment-input=""
                            />
                            <button
                              type="button"
                              className={css.toolbarBtn}
                              disabled={comment.trim().length === 0}
                              onClick={handleInsertComment}
                            >
                              {t('review.comment.insert')}
                            </button>
                            <button
                              type="submit"
                              className={css.toolbarBtn}
                              disabled={comment.trim().length === 0}
                              data-workbench-comment-send=""
                            >
                              <Send size={12} aria-hidden="true" />
                              <span>{t('review.comment.send')}</span>
                            </button>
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
