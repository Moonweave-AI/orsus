/**
 * `LiveViews`: tabbed live account views from `AppPresentation.views`. Reads only the visible tab with an
 * `AbortSignal`, displays last-updated time, refresh, `"Show more"`, and executes per-row `LiveView.action` flows
 * (`prepare` -> inline confirmation -> `run` with digest) with in-place progress and error reporting.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/app-views/LiveViews
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ExternalLink, RefreshCw } from 'lucide-react'
import { ErrorBar, Button, IconButton, Skeleton, Tabs, Tag, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { AppView, LiveView, ReadView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import {
  escapeBidiControls, extractObjectRows, fillActionInput, formatShortTime, readText, safeResultUrl, tintOf, type JsonObject,
} from './fields.ts'
import {
  appendMoreData, callRemote, canPage, describeFailure, isEmptyPayload, mergeRowData, nextPagedInput,
  type LiveViewsRemote, type ParsedFailure, type RemoteAnswer,
} from './live-remote.ts'
import { pickLocalText, useAppViewsLocale, type AppViewsT } from './locales.ts'
import { DEFAULT_RESULT_ROW_LIMIT, ResultBlock } from './ResultBlock.tsx'
import { SafeExternalLink, type RowActionRenderers } from './ResultParts.tsx'
import css from './app-views.module.css'

export type { LiveViewsRemote, RemoteAnswer }

/** Background silent refresh interval for live messaging views (conversations, groups, friends, recent messages). */
export const LIVE_MESSAGING_REFRESH_MS = 5_000

/** Props of {@link LiveViews}. */
export interface LiveViewsProps {
  /** App definition carrying `presentation.views` and `presentation.results`. */
  readonly app: AppView
  /** Connected account to query and mutate. */
  readonly connection: ConnectionView
  /** Integrations Remote client; when absent, an offline/unavailable state with retry is shown. */
  readonly remote?: LiveViewsRemote | undefined
  /** Optional translator override. */
  readonly t?: AppViewsT | undefined
  /** Control at the end of the tab row, such as the account choice. */
  readonly end?: ReactNode
}

function ViewSkeleton({ kind, label }: { readonly kind: ResultView['kind'] | undefined; readonly label: string }): ReactNode {
  if (kind === 'figures') {
    return (
      <div className={css.figuresGrid} role="status" aria-busy="true" aria-label={label}>
        {[0, 1, 2].map(idx => (
          <div key={idx} className={css.figureCard}>
            <Skeleton width="55%" height={13} delayMs={0} />
            <Skeleton width="42%" height={24} delayMs={0} />
            <Skeleton width="100%" height={40} radius={6} delayMs={0} />
          </div>
        ))}
      </div>
    )
  }
  if (kind === 'files') {
    return (
      <div className={css.filesGrid} role="status" aria-busy="true" aria-label={label}>
        {[0, 1, 2, 3].map(idx => (
          <div key={idx} className={css.fileCard}>
            <Skeleton width="100%" height={96} radius={12} delayMs={0} />
            <Skeleton width="72%" height={13} delayMs={0} />
            <Skeleton width="50%" height={12} delayMs={0} />
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className={css.skeletonGrid} role="status" aria-busy="true" aria-label={label}>
      {[0, 1, 2].map(idx => (
        <div key={idx} className={css.skeletonRow}>
          <Skeleton width={20} height={20} circle delayMs={0} />
          <div className={css.skeletonLines}>
            <Skeleton width={`${64 - idx * 10}%`} height={13} delayMs={0} />
            <Skeleton width={`${40 + idx * 8}%`} height={12} delayMs={0} />
          </div>
        </div>
      ))}
    </div>
  )
}

/** Count the rows a payload holds. */
function rowCount(data: JsonValue, rowsField: string | undefined): number {
  const extracted = extractObjectRows(data, rowsField)
  return extracted.status === 'ok' ? extracted.rows.length : 0
}

type RowActionState =
  | { readonly phase: 'preparing' }
  | { readonly phase: 'confirm'; readonly input: JsonValue; readonly preview: string; readonly digest: string }
  | { readonly phase: 'running'; readonly input: JsonValue; readonly preview: string; readonly digest: string }
  | { readonly phase: 'done' }
  | { readonly phase: 'error'; readonly message: string; readonly uncertain: boolean }

/**
 * Render the tabbed live views of a connected account.
 * @param props - app definition, active connection, and `integrations` Remote interface.
 * @returns tab bar, live content block, pagination, and in-place row action confirmations.
 */
export function LiveViews(props: LiveViewsProps): ReactNode {
  const { app, connection, remote } = props
  const { t, zh } = useAppViewsLocale(props.t)
  const views = app.presentation?.views ?? []
  const [selectedId, setSelectedId] = useState<string>(() => views[0]?.id ?? '')
  const [drillChat, setDrillChat] = useState<{ readonly id: string; readonly name: string } | null>(null)
  const activeView: LiveView | undefined = views.find(item => item.id === selectedId) ?? views[0]
  const canOpenMessages = app.family === 'messages' && app.operations.some(op => op.id === 'messages.list')
  const isDrillableList = canOpenMessages
    && activeView !== undefined
    && (activeView.operation === 'chats.list' || activeView.operation === 'groups.list' || activeView.operation === 'contacts.list')
  const effectiveOperation = drillChat !== null ? 'messages.list' : activeView?.operation
  const effectiveInput: JsonValue = useMemo(
    () => (drillChat !== null ? { chat: drillChat.id } : (activeView?.input ?? {})),
    [activeView?.input, drillChat],
  )
  const resultView: ResultView | undefined = effectiveOperation === undefined
    ? undefined
    : app.presentation?.results[effectiveOperation]
  const rowsField = resultView !== undefined && resultView.kind !== 'document' && resultView.kind !== 'image'
    ? resultView.rows
    : undefined
  const style = useMemo(() => tintOf(app.presentation?.accent), [app.presentation?.accent])

  useEffect(() => {
    setDrillChat(null)
  }, [connection.id])

  const [docVisible, setDocVisible] = useState<boolean>(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  )
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onVis = (): void => { setDocVisible(document.visibilityState !== 'hidden') }
    document.addEventListener('visibilitychange', onVis)
    return () => { document.removeEventListener('visibilitychange', onVis) }
  }, [])

  const [turn, setTurn] = useState(0)
  const [silentTurn, setSilentTurn] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [answer, setAnswer] = useState<ReadView | null>(null)
  const [failure, setFailure] = useState<ParsedFailure | null>(null)
  const [moreStep, setMoreStep] = useState(0)
  const [visibleRows, setVisibleRows] = useState(DEFAULT_RESULT_ROW_LIMIT)
  const [rowStates, setRowStates] = useState<ReadonlyMap<number, RowActionState>>(() => new Map())
  const actionAborts = useRef<Map<number, AbortController>>(new Map())
  const moreAbort = useRef<AbortController | null>(null)
  const running = useRef<Set<AbortController>>(new Set())
  const runsStarted = useRef(0)
  const lastManualTurn = useRef(0)
  const lastViewKey = useRef('')

  const setRowState = useCallback((index: number, next: RowActionState | undefined): void => {
    setRowStates((prev) => {
      const copy = new Map(prev)
      if (next === undefined) copy.delete(index)
      else copy.set(index, next)
      return copy
    })
  }, [])

  const clearActions = useCallback((): void => {
    for (const ctrl of actionAborts.current.values()) ctrl.abort()
    actionAborts.current.clear()
    running.current.clear()
    moreAbort.current?.abort()
    moreAbort.current = null
    setLoadingMore(false)
    setRowStates(new Map())
  }, [])

  useEffect(() => () => { clearActions() }, [clearActions])

  const selectTab = (nextId: string): void => {
    if (nextId === activeView?.id && drillChat === null) return
    clearActions()
    setDrillChat(null)
    setAnswer(null)
    setFailure(null)
    setMoreStep(0)
    setVisibleRows(DEFAULT_RESULT_ROW_LIMIT)
    setLoading(true)
    setSelectedId(nextId)
  }

  const openChatMessages = (row: JsonObject): void => {
    const chatId = readText(row, 'id')
    if (chatId === undefined || chatId === '') return
    const chatName = readText(row, 'name') ?? chatId
    clearActions()
    setAnswer(null)
    setFailure(null)
    setMoreStep(0)
    setVisibleRows(DEFAULT_RESULT_ROW_LIMIT)
    setLoading(true)
    setDrillChat({ id: chatId, name: chatName })
  }

  const closeChatMessages = (): void => {
    clearActions()
    setAnswer(null)
    setFailure(null)
    setMoreStep(0)
    setVisibleRows(DEFAULT_RESULT_ROW_LIMIT)
    setLoading(true)
    setDrillChat(null)
  }

  useEffect(() => {
    // A change in progress keeps the rows it belongs to, so its result can be shown on them.
    if (activeView === undefined || effectiveOperation === undefined || !docVisible || running.current.size > 0) return
    if (connection.status === 'signed-out' && turn === 0) {
      setLoading(false)
      setFailure({ reason: 'signed-out', message: '', uncertain: false })
      return
    }
    if (remote === undefined) {
      setLoading(false)
      setFailure({ reason: 'transport', message: '', uncertain: false })
      return
    }
    const viewKey = drillChat !== null
      ? `${connection.id}:messages:${drillChat.id}`
      : `${connection.id}:${activeView.id}`
    const isSilent = silentTurn > 0 && lastViewKey.current === viewKey && lastManualTurn.current === turn
    lastViewKey.current = viewKey
    lastManualTurn.current = turn

    const controller = new AbortController()
    const runsBefore = runsStarted.current
    if (!isSilent) {
      setLoading(true)
      setFailure(null)
    }
    void callRemote(() => remote.read({
      id: connection.id,
      operation: effectiveOperation,
      input: effectiveInput,
    }, controller.signal)).then((outcome) => {
      if (controller.signal.aborted) return
      if (!isSilent) setLoading(false)
      if (runsStarted.current !== runsBefore) return
      if (outcome.ok) {
        if (!isSilent) {
          // Row states and paging belong to the rows being replaced.
          clearActions()
          setMoreStep(0)
          setVisibleRows(DEFAULT_RESULT_ROW_LIMIT)
        }
        setAnswer(outcome.value)
        setFailure(null)
      } else if (!isSilent) {
        setFailure(outcome)
      }
    })
    return () => { controller.abort() }
  }, [
    activeView, clearActions, connection.id, connection.status, docVisible,
    drillChat, effectiveInput, effectiveOperation, remote, silentTurn, turn,
  ])

  // Silently keep live messaging views (conversations, groups, friends) fresh while visible and idle on page 1.
  useEffect(() => {
    if (
      app.family !== 'messages'
      || activeView === undefined
      || !docVisible
      || connection.status !== 'ready'
      || remote === undefined
      || moreStep > 0
      || loadingMore
      || rowStates.size > 0
    ) {
      return
    }
    const timer = setInterval(() => {
      if (running.current.size === 0) setSilentTurn(value => value + 1)
    }, LIVE_MESSAGING_REFRESH_MS)
    return () => { clearInterval(timer) }
  }, [activeView, app.family, connection.status, docVisible, loadingMore, moreStep, remote, rowStates.size])

  const refresh = (): void => {
    clearActions()
    setMoreStep(0)
    setVisibleRows(DEFAULT_RESULT_ROW_LIMIT)
    setTurn(value => value + 1)
  }

  const handleShowMore = (): void => {
    if (activeView === undefined || remote === undefined || answer === null || loadingMore) return
    moreAbort.current?.abort()
    const controller = new AbortController()
    moreAbort.current = controller
    const nextStep = moreStep + 1
    setLoadingMore(true)
    void callRemote(() => remote.read({
      id: connection.id,
      operation: activeView.operation,
      input: nextPagedInput(activeView.input, nextStep),
    }, controller.signal)).then((outcome) => {
      if (controller.signal.aborted) return
      setLoadingMore(false)
      if (outcome.ok) {
        setMoreStep(nextStep)
        setVisibleRows(prev => prev + DEFAULT_RESULT_ROW_LIMIT)
        setAnswer((prev) => {
          if (prev === null) return outcome.value
          const data = appendMoreData(prev.data, outcome.value.data, activeView.input, rowsField)
          // An answer without further rows has reached the largest size the Host reads.
          return { ...outcome.value, data, more: outcome.value.more && rowCount(data, rowsField) > rowCount(prev.data, rowsField) }
        })
      } else {
        setFailure(outcome)
      }
    })
  }

  const beginAction = (row: JsonObject, index: number): void => {
    const spec = activeView?.action
    if (spec === undefined) return
    const prepareFn = remote?.prepare
    if (prepareFn === undefined) {
      setRowState(index, { phase: 'error', message: t('live.unreachable'), uncertain: false })
      return
    }
    actionAborts.current.get(index)?.abort()
    const controller = new AbortController()
    actionAborts.current.set(index, controller)
    const filled = fillActionInput(spec.input, row)
    setRowState(index, { phase: 'preparing' })
    void callRemote(() => prepareFn({
      id: connection.id,
      operation: spec.operation,
      input: filled,
    }, controller.signal)).then((outcome) => {
      if (controller.signal.aborted) return
      actionAborts.current.delete(index)
      if (outcome.ok) {
        setRowState(index, { phase: 'confirm', input: filled, preview: outcome.value.preview, digest: outcome.value.digest })
      } else {
        setRowState(index, { phase: 'error', message: describeFailure(outcome, app.name, true, t), uncertain: outcome.uncertain })
      }
    })
  }

  const confirmAction = (index: number, state: Extract<RowActionState, { readonly phase: 'confirm' }>): void => {
    const spec = activeView?.action
    if (spec === undefined) return
    const runFn = remote?.run
    if (runFn === undefined) {
      setRowState(index, { phase: 'error', message: t('live.unreachable'), uncertain: false })
      return
    }
    actionAborts.current.get(index)?.abort()
    const controller = new AbortController()
    actionAborts.current.set(index, controller)
    running.current.add(controller)
    runsStarted.current += 1
    setRowState(index, { ...state, phase: 'running' })
    void callRemote(() => runFn({
      id: connection.id,
      operation: spec.operation,
      input: state.input,
      digest: state.digest,
    }, controller.signal)).then((outcome) => {
      running.current.delete(controller)
      if (controller.signal.aborted) return
      actionAborts.current.delete(index)
      if (outcome.ok) {
        setAnswer(prev => prev === null ? outcome.value : {
          ...prev,
          at: outcome.value.at,
          data: mergeRowData(prev.data, index, outcome.value.data, resultView),
        })
        setRowState(index, { phase: 'done' })
      } else {
        setRowState(index, { phase: 'error', message: describeFailure(outcome, app.name, true, t), uncertain: outcome.uncertain })
      }
    })
  }

  const cancelAction = (index: number): void => {
    actionAborts.current.get(index)?.abort()
    actionAborts.current.delete(index)
    setRowState(index, undefined)
  }

  if (views.length === 0 || activeView === undefined) return null

  const applying = [...rowStates.values()].some(state => state.phase === 'running')
  const actionSpec = activeView.action
  const actionLabel = actionSpec === undefined ? '' : pickLocalText(actionSpec.label, zh)
  const rowActions: RowActionRenderers | undefined = actionSpec === undefined ? undefined : {
    renderEnd: (row, index) => {
      const st = rowStates.get(index)
      if (st?.phase === 'done') return <Tag tone="success">{t('live.applied')}</Tag>
      const busy = st?.phase === 'preparing' || st?.phase === 'running'
      return (
        <Button size="xs" variant="secondary" loading={st?.phase === 'preparing'} disabled={busy} onClick={() => { beginAction(row, index) }}>
          {actionLabel}
        </Button>
      )
    },
    renderBelow: (_row, index) => {
      const st = rowStates.get(index)
      if (st === undefined || st.phase === 'preparing' || st.phase === 'done') return null
      if (st.phase === 'error') {
        return (
          <div className={css.inlineNotice} data-tone={st.uncertain ? undefined : 'danger'} role="alert">
            <span>{st.message}</span>
          </div>
        )
      }
      const running = st.phase === 'running'
      return (
        <div className={css.confirmBox} role="region" aria-label={actionLabel}>
          <pre className={css.exactPre}>{escapeBidiControls(st.preview)}</pre>
          <div className={css.confirmActions}>
            <Button size="xs" variant="primary" loading={running} disabled={running} onClick={() => { confirmAction(index, { ...st, phase: 'confirm' }) }}>
              {running ? t('live.applying') : actionLabel}
            </Button>
            <Button size="xs" variant="ghost" disabled={running} onClick={() => { cancelAction(index) }}>
              {t('live.cancel')}
            </Button>
          </div>
        </div>
      )
    },
  }

  const updatedWhen = answer === null ? undefined : formatShortTime(answer.at, t)
  const pageUrl = answer?.url === undefined ? undefined : safeResultUrl(answer.url, connection.baseUrl)
  const hasHiddenLocal = answer !== null && rowCount(answer.data, rowsField) > visibleRows
  const moreRemote = drillChat === null && answer?.more === true && canPage(activeView.input)

  return (
    <div className={css.root} style={style}>
      <div className={css.liveHeader}>
        {drillChat !== null ? (
          <div className={css.drillHead}>
            <Button size="xs" variant="secondary" onClick={closeChatMessages}>
              <ArrowLeft size={12} aria-hidden="true" />
              <span>{t('live.back')}</span>
            </Button>
            <span className={css.drillTitle}>{drillChat.name}</span>
            <Tag tone="neutral">{drillChat.id}</Tag>
          </div>
        ) : (
          <Tabs
            tabs={views.map(v => ({ id: v.id, label: pickLocalText(v.title, zh) }))}
            value={activeView.id}
            onChange={selectTab}
            ariaLabel={t('live.tabs')}
          />
        )}
        <div className={css.liveHeaderTrail}>
          {updatedWhen !== undefined && <span className={css.itemTime}>{t('live.updated', { when: updatedWhen })}</span>}
          <Tooltip label={t('live.refresh')}>
            <IconButton icon={RefreshCw} label={t('live.refresh')} disabled={applying} onClick={refresh} />
          </Tooltip>
          {props.end}
        </div>
      </div>

      {failure !== null && (
        <ErrorBar tone={failure.uncertain ? 'warning' : 'danger'}>
          <span>{describeFailure(failure, app.name, false, t)}</span>
          {!failure.uncertain && <Button size="xs" variant="secondary" disabled={applying} onClick={refresh}>{t('live.retry')}</Button>}
        </ErrorBar>
      )}

      {loading && answer === null && failure === null && <ViewSkeleton kind={resultView?.kind} label={t('view.loading')} />}

      {answer !== null && (
        isEmptyPayload(answer.data, resultView) ? (
          <p className={css.emptyLine}>{drillChat !== null ? t('live.emptyMessages') : pickLocalText(activeView.empty, zh)}</p>
        ) : (
          <>
            <ResultBlock
              view={resultView}
              data={answer.data}
              accent={app.presentation?.accent}
              limit={visibleRows}
              showMoreButton={false}
              baseUrl={connection.baseUrl}
              t={t}
              rowActions={drillChat !== null ? undefined : rowActions}
              onSelectRow={drillChat === null && isDrillableList ? openChatMessages : undefined}
            />
            {(hasHiddenLocal || moreRemote || pageUrl !== undefined) && (
              <div className={css.liveFooter}>
                {(hasHiddenLocal || moreRemote) && (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={loadingMore}
                    disabled={loadingMore}
                    onClick={hasHiddenLocal ? () => { setVisibleRows(prev => prev + DEFAULT_RESULT_ROW_LIMIT) } : handleShowMore}
                  >
                    {t('live.showMore')}
                  </Button>
                )}
                {pageUrl !== undefined && (
                  <SafeExternalLink href={pageUrl} className={css.safeLinkAccent}>
                    <ExternalLink size={12} aria-hidden="true" />
                    <span>{t('live.openInApp', { app: app.name })}</span>
                  </SafeExternalLink>
                )}
              </div>
            )}
          </>
        )
      )}
    </div>
  )
}
