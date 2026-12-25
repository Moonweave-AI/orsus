/**
 * The review tab: one turn's changed files behind a file selector, with the
 * selected file's turn-start and turn-end comparison drawn unified or side by
 * side, wrapped or scrolling, and controls to open the file itself.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  EmptyState, Button, FileTypeIcon, IconChevronDownOutlineRegular, IconCompareSplitOutlineRegular,
  IconInspectOutlineRegular, IconNowrapFillRegular, IconWrapFillRegular, Menu, PathLabel, SkeletonRows, Tooltip, ProgressTrack,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore } from '@moonweaveai/orsus-client-ui-slots'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { fileAddressFor } from '@moonweaveai/orsus-util-workspace-path'
import type { WorkspaceChangedFile } from '@moonweaveai/orsus-workspace-changes/types'
import { changedFileUrl, changesDiffUrl, changesReviewUrl, changesSummaryUrl, parseChangesReviewAddress, type ChangeReviewMutation } from '../changes.ts'
import type { ChangesDiffStore } from './changes-diff.ts'
import type { ChangesSummaryStore } from './changes-summary.ts'
import type { PresentedOpenController } from './present-open.ts'
import type { ChangesReviewParams } from './review-definition.ts'
import type { createReviewStore } from './review-store.ts'
import type { NS } from './locales.ts'
import { FileDiff } from './FileDiff.tsx'
import diffCss from './FileDiff.module.css'
import css from './ReviewTab.module.css'

const GROUPED = new Intl.NumberFormat('en-US')

/** Summary and comparison reads, desktop metadata, and the native open supplied by the plugin. */
export interface ReviewInjected {
  hooks: {
    changesSummary: ObservableSnapshot<ReturnType<ChangesSummaryStore['state']['getSnapshot']>>
    changesDiff: ObservableSnapshot<ReturnType<ChangesDiffStore['state']['getSnapshot']>>
    presentedOpen: ObservableSnapshot<ReturnType<PresentedOpenController['state']['getSnapshot']>>
    presentedHost: ObservableSnapshot<ReturnType<PresentedOpenController['host']['getSnapshot']>>
  }
  loadChangesSummary: ChangesSummaryStore['load']
  loadChangesDiff: ChangesDiffStore['load']
  reloadPresentedHost: PresentedOpenController['loadHost']
  openChanged: PresentedOpenController['openChanged']
}

/** The body's composed props: the tab it draws, its store, its injected face, and its copy. */
export type ReviewTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsStore<ReturnType<typeof createReviewStore>>
  & InjectFace<ReviewInjected> & PropsLocale<typeof NS> & PropsRenderSlots<'deliverables.review.file.actions'>

/** The file index a navigation names, when it names one. */
function navigatedIndex(params: unknown): number | undefined {
  const index = (params as ChangesReviewParams | undefined)?.index
  return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? index : undefined
}

/** Added and deleted line counts in the card's colors. */
function Counts({ file, t }: { file: WorkspaceChangedFile } & PropsLocale<typeof NS>): ReactNode {
  if (file.binary === true) return <span className={css.label}>{t('changes.binary')}</span>
  if (file.oversized === true) return <span className={css.label}>{t('changes.oversized')}</span>
  return <>
    <span>{t('changes.added', { count: GROUPED.format(file.added) })}</span>
    <span>{t('changes.deleted', { count: GROUPED.format(file.deleted) })}</span>
  </>
}

async function readMarks(url: string, signal: AbortSignal, change?: ChangeReviewMutation): Promise<Set<number>> {
  const response = await fetch(url, change === undefined ? { signal } : {
    signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
  })
  if (!response.ok) throw new Error(`Change review returned ${response.status}`)
  const value: unknown = await response.json()
  if (typeof value !== 'object' || value === null || !('reviewed' in value) || !Array.isArray(value.reviewed)
    || !value.reviewed.every((item: unknown): item is number => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0)) {
    throw new Error('Invalid change review response')
  }
  return new Set(value.reviewed)
}

function ReviewChecklist({ url, files, index, select, t }: {
  url: string
  files: readonly WorkspaceChangedFile[]
  index: number
  select: (index: number) => void
} & PropsLocale<typeof NS>): ReactNode {
  const [marks, setMarks] = useState<Set<number>>()
  const [pending, setPending] = useState(true)
  const [failed, setFailed] = useState(false)
  const controller = useRef<AbortController>()
  const request = useCallback((signal: AbortSignal, change?: ChangeReviewMutation): void => {
    setPending(true)
    setFailed(false)
    void readMarks(url, signal, change).then((next) => {
      if (!signal.aborted) setMarks(next)
    }, (_error: unknown) => {
      if (!signal.aborted) { setMarks(undefined); setFailed(true) }
    }).finally(() => {
      if (!signal.aborted) setPending(false)
    })
  }, [url])
  useEffect(() => {
    const lifetime = new AbortController()
    controller.current = lifetime
    request(lifetime.signal)
    return () => { lifetime.abort() }
  }, [request])
  function update(change?: ChangeReviewMutation): void {
    if (!pending && controller.current !== undefined) request(controller.current.signal, change)
  }
  return <div className={css.checklist} aria-label={t('review.checklist')}>
    <div className={css.checklistHeader}>
      {marks !== undefined && <>
        <span role="status">{t('review.progress', { reviewed: String(marks.size), total: String(files.length) })}</span>
        <ProgressTrack className={css.progress} value={files.length === 0 ? 0 : marks.size / files.length} label={t('review.checklist')}
          valueText={t('review.progress', { reviewed: String(marks.size), total: String(files.length) })} />
      </>}
      {marks === undefined && !failed && <SkeletonRows rows={1} label={t('review.loading')} />}
      {failed && <>
        <span role="alert">{t('review.saveError')}</span>
        <Button variant="secondary" size="xs" onClick={() => { update() }}>{t('presented.retry')}</Button>
      </>}
      {marks !== undefined && <div className={css.reviewActions}>
        {marks.size > 0 && <Button size="xs" disabled={pending}
          onClick={() => { update({ action: 'clear' }) }}>{t('review.clear')}</Button>}
        <Button size="sm" variant="primary" disabled={pending || marks.size === files.length}
          title={t('review.acceptHelp')} onClick={() => { update({ action: 'all' }) }}>{t('review.acceptAll')}</Button>
      </div>}
    </div>
    <ul className={css.checklistFiles}>
      {files.map((entry, at) => <li key={entry.path} className={css.checklistFile} data-selected={at === index || undefined}>
        <button type="button" className={css.chooseFile} title={entry.display} aria-current={at === index ? 'true' : undefined}
          onClick={() => { select(at) }}>
          <span className={css.checklistPath}>
            <FileTypeIcon path={entry.path} size={14} />
            <PathLabel path={entry.display} />
          </span>
          <span className={css.itemCounts}><Counts file={entry} t={t} /></span>
        </button>
        <input className={css.mark} type="checkbox" disabled={pending || marks === undefined} checked={marks?.has(at) === true}
          aria-label={t('review.mark', { name: entry.display })}
          onChange={(event) => { update({ action: 'mark', index: at, reviewed: event.currentTarget.checked }) }} />
      </li>)}
    </ul>
  </div>
}

/**
 * The review type's body, registered under `sidebar.right.pane.tab` as `changes-review`.
 * @param props - composed slot props.
 * @returns the selected file's comparison behind the file selector, or the state that stands in for it.
 */
export function ReviewTab({
  useTabInfo, useSessions, useStore, actions, useChangesSummary, useChangesDiff, usePresentedOpen, usePresentedHost,
  loadChangesSummary, loadChangesDiff, reloadPresentedHost, openChanged, t, renderSlot,
}: ReviewTabProps): ReactNode {
  const { tab } = useTabInfo()
  const { navigation, signal } = tab
  const coordinates = useMemo(() => parseChangesReviewAddress(tab.contentId), [tab.contentId])
  if (coordinates === undefined) throw new Error(`ui-deliverables: not a review address "${tab.contentId}"`)
  // The recorded Session: a side chat's review opens in the main Session's Sidebar.
  const { sessionId, seq } = coordinates
  const cwd = useSessions(sessions => sessions.byId[sessionId]?.cwd)
  const summary = useChangesSummary(value => value[changesSummaryUrl(sessionId, seq)])
  const state = useStore(store => store.byTab[tab.id])
  const host = usePresentedHost(value => value)
  // Every navigation to this tab applies its file index once; the first one seeds the tab's choices.
  useEffect(() => {
    if (state?.navigated === navigation.revision) return
    actions.navigated(tab.id, navigation.revision, navigatedIndex(navigation.params) ?? state?.index ?? 0)
  }, [state, navigation.revision, navigation.params, actions, tab.id])
  useEffect(() => {
    const forget = (): void => { actions.forget(tab.id) }
    signal.addEventListener('abort', forget, { once: true })
    return () => { signal.removeEventListener('abort', forget) }
  }, [signal, actions, tab.id])
  useEffect(() => {
    if (summary === undefined) void loadChangesSummary(sessionId, seq)
  }, [summary, sessionId, seq, loadChangesSummary])
  useEffect(() => {
    if (host === null) void reloadPresentedHost()
  }, [host, reloadPresentedHost])
  const files = typeof summary === 'object' ? summary.files : []
  // A navigated index the summary does not list falls back to the first file.
  const index = state !== undefined && files[state.index] !== undefined ? state.index : 0
  const file = files[index]
  const diffState = useChangesDiff(value => file === undefined ? undefined : value[changesDiffUrl(sessionId, seq, index)])
  useEffect(() => {
    if (file !== undefined && diffState === undefined) void loadChangesDiff(sessionId, seq, index)
  }, [file, diffState, sessionId, seq, index, loadChangesDiff])
  const phase = usePresentedOpen(value => file === undefined ? undefined : value[changedFileUrl(sessionId, seq, index)])
  const [menuOpen, setMenuOpen] = useState(false)
  const split = state?.split === true
  const wrap = state?.wrap === true
  const native = host !== null && host !== 'error' && host.available && phase !== 'nativeUnavailable'
  const summaryState = summary === undefined || summary === 'loading' ? 'loading' : summary === 'missing' ? 'missing' : 'ready'
  return (
    <div className={`${diffCss.root} ${css.root}`} data-changes-review data-review-state={summaryState}>
      {files.length > 0 && <ReviewChecklist key={changesReviewUrl(sessionId, seq)}
        url={changesReviewUrl(sessionId, seq)} files={files} index={index}
        select={(at) => { actions.selected(tab.id, at) }} t={t} />}
      <div className={diffCss.header}>
        {file === undefined
          ? <span className={css.selectorLabel}>{t('review.title', { turn: String(coordinates.turn) })}</span>
          : <Menu className={css.selector} open={menuOpen} autoFocus portal align="start" dense onClose={() => { setMenuOpen(false) }}
            anchor={<Button size="sm" className={css.selectorButton} aria-haspopup="menu" aria-expanded={menuOpen}
              aria-label={t('review.selectFile')} title={file.display} data-review-file={file.path}
              onClick={() => { setMenuOpen(value => !value) }}>
              <PathLabel path={file.display} />
              <IconChevronDownOutlineRegular size={12} />
            </Button>}
            items={files.map((entry, at) => ({ id: String(at), label: <span className={css.item}>
              <span className={css.itemPath}>{entry.display}</span>
              <span className={css.itemCounts}><Counts file={entry} t={t} /></span>
            </span> }))}
            selectedId={String(index)}
            onSelect={(id) => { actions.selected(tab.id, Number(id)); setMenuOpen(false) }} />}
        {file !== undefined && <span className={css.counts}><Counts file={file} t={t} /></span>}
        <span className={css.tools}>
          <Tooltip label={t(split ? 'review.unified' : 'review.split')} side="bottom" delayMs={500}>
            <Button size="sm" className={css.tool} aria-pressed={split} aria-label={t('review.splitAria')} data-review-tool="split"
              onClick={() => { actions.toggledSplit(tab.id) }} icon={<IconCompareSplitOutlineRegular className={css.compareIcon} />} />
          </Tooltip>
          <Tooltip label={t(wrap ? 'review.nowrap' : 'review.wrap')} side="bottom" delayMs={500}>
            <Button size="sm" className={css.tool} aria-pressed={wrap} aria-label={t('review.wrapAria')} data-review-tool="wrap"
              onClick={() => { actions.toggledWrap(tab.id) }} icon={wrap ? <IconNowrapFillRegular /> : <IconWrapFillRegular />} />
          </Tooltip>
          {file !== undefined && <Tooltip label={t('review.openFile')} side="bottom" delayMs={500}>
            <Button size="sm" className={css.tool} aria-label={t('review.openFileAria', { name: file.display })} data-review-tool="open-file"
              onClick={() => { tab.actions.openResource(fileAddressFor(sessionId, cwd, file.path)) }}
              icon={<IconInspectOutlineRegular />} />
          </Tooltip>}
          {file !== undefined && renderSlot('deliverables.review.file.actions', {
            actionUrl: changedFileUrl(sessionId, seq, index), available: native,
            pending: phase === 'opening' || phase === 'revealing',
            onAction: (action, application) => openChanged(sessionId, seq, index, action, application),
          })}
        </span>
      </div>
      {summaryState === 'loading' && <SkeletonRows className={diffCss.loading ?? ''} label={t('diff.loading')} />}
      {summaryState === 'missing' && <EmptyState compact illustration="missing" title={t('diff.missingTitle')} body={t('diff.missing')} />}
      {file !== undefined && <FileDiff state={diffState} split={split} wrap={wrap} t={t}
        retry={() => { void loadChangesDiff(sessionId, seq, index) }} />}
    </div>
  )
}
