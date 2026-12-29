/** Memory Studio reads the authorized Explorer and opens details in the current Space. */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { ErrorBar, EmptyState, Button, Dialog, Toast, isComposingKey, ErrorState, SkeletonRows, IconButton } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerBatchAction,
  MemoryExplorerCreateRequest,
  MemoryExplorerDeletionReceipt,
  MemoryExplorerEngineStatus,
  MemoryExplorerFact,
  MemoryExplorerFactHistoryResult,
  MemoryExplorerLayer,
  MemoryExplorerListRequest,
  MemoryExplorerMentalModel,
  MemoryExplorerProcedureReviewDecision,
  MemoryExplorerSnapshot,
  MemoryExplorerTraceResult,
  MemoryExplorerResolveGovernanceRequest,
} from '../types.ts'
import { failureKey } from './failure.ts'
import type { KnowledgeKey } from './locales.ts'
import type { MemoryPageKeep } from './memory/state/page-keep.ts'
import type { KnowledgePort } from './port.ts'
import type { KnowledgeTranslate } from './QuestionMode.tsx'
import { MemoryIcon } from './memory/design/icons.tsx'
import {
  deriveWorkspaceView,
  hasActiveWorkspaceFilters,
  normalizeEntityKey,
  projectMemoryModel,
  type MemoryNavSection,
  type MemorySelection,
  type MemoryWorkspaceFilters,
} from './memory/state/model.ts'
import { pendingClaimIds, versionChains } from './memory/page/data.ts'
import { formatDateTime } from './memory/state/local-time.ts'
import type { MemoryRailHost } from './MemoryRail.tsx'
import { MemorySidebar } from './memory/components/MemorySidebar.tsx'
import { MemoryToolbar } from './memory/components/MemoryToolbar.tsx'
import { MemoryList } from './memory/components/MemoryList.tsx'
import { MemoryMentalModelsView } from './memory/components/MemoryMentalModelsView.tsx'
import { MemoryInspector } from './memory/components/MemoryInspector.tsx'
import { MemoryCommandPalette } from './memory/components/MemoryCommandPalette.tsx'
import { MemoryCreateDialog } from './memory/components/MemoryCreateDialog.tsx'
import { MemorySettingsDialog } from './memory/components/MemorySettingsDialog.tsx'
import { downloadMemoryExport, useMemoryEngineSettings } from './memory/state/engine-settings.ts'
import { useClosedNotice } from './memory/page/closed-notice.ts'
import { LabIcons } from './memory/page/glyph.tsx'
import { OrganisingBacklog } from './memory/page/OrganisingBacklog.tsx'
import css from './memory/components/MemoryWorkspace.module.css'
import pageCss from './memory/page/MemoryPage.module.css'
import { HistoryView } from './memory/page/HistoryTab.tsx'
import { MemoryHeader } from './memory/page/MemoryHeader.tsx'
import { SummaryTab } from './memory/page/SummaryTab.tsx'
import summaryCss from './memory/page/Summary.module.css'
import type { MemoryRoute, UnifiedMemoryTab } from './memory/page/data.ts'
import { buildMapGraph } from './memory/map/graph.ts'
import { MapLoading } from './memory/map/MapLoading.tsx'
import { MemoryMap } from './memory/map/MemoryMap.tsx'

/** What the open question about forgetting names. */
type Forgetting =
  | { readonly kind: 'fact'; readonly id: string }
  | { readonly kind: 'facts'; readonly ids: readonly string[] }
  | { readonly kind: 'source'; readonly id: string }
  | { readonly kind: 'procedure'; readonly id: string }

const FORGET_TITLE = {
  fact: 'memory.forget.one', source: 'memory.forget.source', procedure: 'memory.forget.procedure',
} as const

/** Primary workspace view mode exported for callers. */

/** Legacy scope alias retained for public type stability. */
export type MemoryScopeFilter = 'all' | 'personal' | 'workspace' | 'agent'

/** Browser CustomEvent name dispatched by chat memory chips to focus a fact inside Memory Explorer. */
export const MEMORY_FOCUS_EVENT = 'orsus:memory-focus' as const

/** Alternate CustomEvent alias accepted for chat-to-Memory deep-link focus. */
export const MEMORY_FOCUS_FACT_EVENT = 'memory:focus-fact' as const

/** Deep-link focus payload carrying a target fact id and optional recalled fact ids to highlight. */
export interface MemoryFocusPayload {
  readonly factId?: string | undefined
  readonly recalledFactIds?: readonly string[] | undefined
}

/**
 * Parse a deep-link focus payload from browser search/hash parameters (`factId`, `recalledFactIds`).
 * @param locationLike - browser location search and hash strings.
 * @returns parsed focus payload, or `null` when no memory focus parameter is present.
 */
export function parseMemoryFocusFromLocation(
  locationLike: { readonly search: string; readonly hash: string },
): MemoryFocusPayload | null {
  const candidates: URLSearchParams[] = []
  if (locationLike.search.length > 1) {
    candidates.push(new URLSearchParams(locationLike.search))
  }
  const hashQ = locationLike.hash.indexOf('?')
  if (hashQ >= 0) {
    candidates.push(new URLSearchParams(locationLike.hash.slice(hashQ + 1)))
  }
  let factId: string | undefined
  let recalled: string[] | undefined
  for (const params of candidates) {
    const rawFact = params.get('factId')?.trim()
    if (rawFact !== undefined && rawFact.length > 0 && factId === undefined) {
      factId = rawFact
    }
    const rawRecalled = params.get('recalledFactIds')?.trim()
    if (rawRecalled !== undefined && rawRecalled.length > 0 && recalled === undefined) {
      recalled = rawRecalled.split(',').map(item => item.trim()).filter(item => item.length > 0)
    }
  }
  if (factId === undefined && (recalled === undefined || recalled.length === 0)) return null
  return {
    ...(factId === undefined ? {} : { factId }),
    ...(recalled === undefined || recalled.length === 0 ? {} : { recalledFactIds: recalled }),
  }
}

function parseFocusEventDetail(detail: unknown): MemoryFocusPayload | null {
  if (typeof detail !== 'object' || detail === null) return null
  const rawFact = 'factId' in detail && typeof detail.factId === 'string' && detail.factId.trim().length > 0
    ? detail.factId.trim()
    : undefined
  const rawRecalled = 'recalledFactIds' in detail && Array.isArray(detail.recalledFactIds)
    ? detail.recalledFactIds
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map(item => item.trim())
    : undefined
  if (rawFact === undefined && (rawRecalled === undefined || rawRecalled.length === 0)) return null
  return {
    ...(rawFact === undefined ? {} : { factId: rawFact }),
    ...(rawRecalled === undefined || rawRecalled.length === 0 ? {} : { recalledFactIds: rawRecalled }),
  }
}

/** Props for {@link MemoryExplorer}. */
const noSubscribe = (): (() => void) => () => {}
const noRail = (): null => null

/** Props of the Memory page. */
export interface MemoryExplorerProps {
  /** Authenticated Remote port to `knowledgePage`. */
  readonly port: KnowledgePort
  /** Active member access lease; aborts in-flight calls when revoked. */
  readonly lease: AbortSignal
  /** Namespace-bound translator for the knowledge locale dictionary. */
  readonly t: KnowledgeTranslate
  /** Optional initial search string (for example from the command palette input). */
  readonly initialSearch?: string | undefined
  /** Optional deep-link fact id to open directly in the Inspector. */
  readonly focusFactId?: string | undefined
  /** Optional recalled fact ids to highlight in the list (e.g. from chat memory chips). */
  readonly recalledFactIds?: readonly string[] | undefined
  /** Optional handler to jump from a session source card into its source session. */
  readonly onOpenSession?: ((sessionId: string, seq: number, signal: AbortSignal) => Promise<void>) | undefined
  /** Optional handler opening the Remembered, Needs review, and History page. */
  readonly route?: MemoryRoute | null | undefined
  /** The app sidebar's Memory level; without it the list stands beside the page. */
  readonly rail?: MemoryRailHost | undefined
  /** Pages kept between openings; without it every opening starts empty. */
  readonly kept?: MemoryPageKeep | undefined
  /** Tab shown without an address; the workspace list when absent. */
  readonly initialTab?: UnifiedMemoryTab | undefined
  /** Optional handler navigating directly to Orsus's global Settings -> Models section. */
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
  /** Optional callback invoked after navigating away from an embedded palette view. */
  readonly onClose?: (() => void) | undefined
}

const LAYER_TITLE_KEYS: Readonly<Record<MemoryExplorerLayer, KnowledgeKey>> = {
  global: 'memory.layer.global',
  space: 'memory.layer.space',
  project: 'memory.layer.project',
  agent: 'memory.layer.agent',
  session: 'memory.layer.session',
}

/** Number of memories one list request returns. */
const LIST_PAGE_SIZE = 150

/** How often an open list checks for memories that conversations added or changed. */
const LIST_CHECK_MS = 20_000

/** How long the first read may stay unanswered before the page says so and offers a new try. */
const SLOW_READ_MS = 8_000

/** The filters of the sidebar counts: everything remembered. */
const UNFILTERED: MemoryWorkspaceFilters = {
  section: 'all', search: '', kinds: [], layers: [], trust: 'all', status: 'all', includeArchived: false, sortBy: 'updated', groupBy: 'date',
}

/** Identify the listed memory versions, so that an unchanged list is not drawn again. */
const HEALTH_DISMISSED_KEY = 'orsus.memory.healthDismissed'

/** What the health line reports, without times or counts that change on every check; `null` while memory is ready. */
function healthState(doctor: MemoryExplorerEngineStatus['doctor'] | undefined): string | null | undefined {
  if (doctor === undefined) return undefined
  if (doctor.status === 'ready') return null
  const parts = [doctor.database, doctor.models, doctor.indexes, doctor.retainFlush]
  return JSON.stringify([doctor.status, ...parts.map(part => [part?.ready, part?.degraded === true])])
}

function listedVersions(facts: readonly MemoryExplorerFact[]): string {
  return facts.map(fact => `${fact.id}:${String(fact.revision)}:${String(fact.epistemicStatus)}:${String(fact.validTo)}`).join('\n')
}

interface ToastNotice {
  readonly seq: number
  readonly text: string
  readonly tone?: 'success' | undefined
}

/**
 * Render the Memory page: Summary, All with review queue, names and sources, the Map, details of a selection,
 * questions to memory, and settings.
 * @param props - Remote port, member lease, translator, and optional session navigation hooks.
 * @returns memory workspace region element.
 */
export function MemoryExplorer({
  port,
  lease,
  t,
  initialSearch,
  focusFactId,
  recalledFactIds,
  onOpenSession,
  onOpenOrsusModelSettings,
  route,
  rail,
  initialTab,
  kept,
  onClose,
}: MemoryExplorerProps): ReactElement {
  // Server data & pagination state
  const [seed] = useState(() => (initialSearch === undefined || initialSearch === '' ? kept?.get(port, lease) : undefined))
  const [snapshot, setSnapshot] = useState<MemoryExplorerSnapshot | null>(seed?.details ?? seed?.snapshot ?? null)
  const [searchSelection, setSearchSelection] = useState<{ readonly port: KnowledgePort; readonly fact: MemoryExplorerFact } | null>(null)
  const [loading, setLoading] = useState(seed === undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)

  // Instance-scoped UI state (zero module-level singletons)
  const routeTab = route === undefined ? undefined : route === null ? 'summary' : route.unifiedTab
  const [page, setPage] = useState<UnifiedMemoryTab>(focusFactId === undefined ? routeTab ?? initialTab ?? 'all' : 'all')
  const [historyOpen, setHistoryOpen] = useState(route?.tab === 'history')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 1080px)').matches,
  )
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [inspectorWidth, setInspectorWidth] = useState(320)
  const [selection, setSelection] = useState<MemorySelection>({ kind: 'none' })
  const [editingFactId, setEditingFactId] = useState<string | null>(null)
  const [filters, setFilters] = useState<MemoryWorkspaceFilters>({
    section: 'all',
    search: initialSearch ?? '',
    kinds: [],
    layers: [],
    trust: 'all',
    status: 'all',
    includeArchived: false,
    sortBy: 'updated',
    groupBy: 'date',
  })

  const [mapAnswer, setMapAnswer] = useState<ReadonlySet<string>>()
  const [mapTarget, setMapTarget] = useState<{ readonly id: string; readonly seq: number }>()

  // Dialogs, Ask Memory, Engine Status & Fact History
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [paletteInitialTab, setPaletteInitialTab] = useState<'jump' | 'ask'>('jump')
  const [createOpen, setCreateOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [mentalModels, setMentalModels] = useState<readonly MemoryExplorerMentalModel[]>(seed?.models ?? [])
  const [refreshingModels, setRefreshingModels] = useState(false)
  const [reflectError, setReflectError] = useState<string | null>(null)
  const [flushingSession, setFlushingSession] = useState(false)
  const [lastDeletionReceipt, setLastDeletionReceipt] = useState<MemoryExplorerDeletionReceipt | null>(null)
  const [highlightedRecalledIds, setHighlightedRecalledIds] = useState<ReadonlySet<string>>(
    () => new Set(recalledFactIds ?? []),
  )
  const [pendingFocusFactId, setPendingFocusFactId] = useState<string | null>(focusFactId ?? null)
  const [inspectAsOf, setInspectAsOf] = useState<string | undefined>(undefined)
  const [askResult, setAskResult] = useState<MemoryExplorerTraceResult | null>(null)
  const [asking, setAsking] = useState(false)
  const [factHistory, setFactHistory] = useState<MemoryExplorerFactHistoryResult | null>(null)
  const [factHistoryLoading, setFactHistoryLoading] = useState(false)
  const [notice, setNotice] = useState<ToastNotice | null>(null)

  const requestSeqRef = useRef(0)
  const toastSeqRef = useRef(0)
  const loadMoreAbortRef = useRef<AbortController | null>(null)
  const fetchAbortRef = useRef<AbortController | null>(null)
  const [expandedFor, setExpandedFor] = useState<MemoryExplorerListRequest | null>(null)
  const [modelsRevision, setModelsRevision] = useState(0)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [readingModels, setReadingModels] = useState(false)
  const [modelsSettled, setModelsSettled] = useState(false)
  const [historyRevision, setHistoryRevision] = useState(0)
  const loadedQuery = useRef<MemoryExplorerListRequest | null>(null)
  const seeded = useRef(seed !== undefined)
  const forcedModels = useRef(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const loadedOnce = useRef(seed !== undefined)
  const overview = useRef<{ readonly snapshot: MemoryExplorerSnapshot; readonly details: MemoryExplorerSnapshot | null } | undefined>(
    seed === undefined ? undefined : { snapshot: seed.snapshot, details: seed.details })
  const [slow, setSlow] = useState(false)
  const adoptModels = useCallback((read: MemoryExplorerSnapshot): void => {
    if (read.mentalModels === undefined) return
    setMentalModels(read.mentalModels)
    setModelsError(null)
  }, [])
  const askController = useRef<AbortController | null>(null)

  const showToast = useCallback((text: string, tone?: 'success'): void => {
    toastSeqRef.current += 1
    setNotice({ seq: toastSeqRef.current, text, ...(tone === undefined ? {} : { tone }) })
  }, [])

  // Auto-collapse sidebar on narrow screens (< 1080px)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(max-width: 1080px)')
    const sync = (): void => {
      if (mq.matches) setSidebarCollapsed(true)
    }
    sync()
    mq.addEventListener('change', sync)
    return () => { mq.removeEventListener('change', sync) }
  }, [])

  // Workspace keyboard shortcuts: ⌘K (Palette), ] (Inspector)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (isComposingKey(e)) return
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.getModifierState('AltGraph') && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        e.stopPropagation()
        setPaletteInitialTab('jump')
        setPaletteOpen(open => !open)
        return
      }
      if (document.activeElement?.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])') === true) return
      // Cmd/Ctrl with a bracket is the browser's; some layouts type "]" with Alt or AltGr.
      if (e.key === ']' && !e.metaKey && (!e.ctrlKey || e.altKey)) {
        e.preventDefault()
        setInspectorOpen(open => !open)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [])

  const sectionLayer = useMemo((): MemoryExplorerLayer | undefined => {
    switch (filters.section) {
      case 'layer:session': return 'session'
      case 'layer:agent': return 'agent'
      case 'layer:project': return 'project'
      case 'layer:space': return 'space'
      case 'layer:global': return 'global'
      default: return undefined
    }
  }, [filters.section])

  const pinnedOnly = filters.section === 'pinned'
  const serverQuery = useMemo((): MemoryExplorerListRequest & { readonly layer: 'all' | MemoryExplorerLayer } => ({
    layer: sectionLayer ?? (filters.layers.length === 1 ? filters.layers[0] ?? 'all' : 'all'),
    ...(sectionLayer === undefined && filters.layers.length > 1 ? { layers: filters.layers } : {}),
    ...(filters.kinds.length > 0 ? { kinds: filters.kinds } : {}),
    ...(filters.trust === 'all' ? {} : { trust: filters.trust }),
    ...(pinnedOnly ? { pinnedOnly: true } : {}),
    ...(filters.status === 'paused' ? { pausedOnly: true } : {}),
    ...(filters.status === 'active' ? { includePaused: false } : {}),
    ...(filters.search.trim().length > 0 ? { search: filters.search.trim() } : {}),
    ...(filters.asOf !== undefined && filters.asOf.length > 0 ? { asOf: filters.asOf, recordedBy: filters.asOf } : {}),
    includeArchived: filters.status === 'active' ? false : filters.includeArchived,
    limit: LIST_PAGE_SIZE,
  }), [
    pinnedOnly, sectionLayer, filters.layers, filters.kinds, filters.trust,
    filters.status, filters.search, filters.asOf, filters.includeArchived,
  ])

  const searchMemories = useCallback((query: string, signal: AbortSignal) => port.listMemories({
    search: query, layer: 'all', includeArchived: filters.includeArchived, limit: 8, lite: true,
  }, AbortSignal.any([lease, signal])), [port, lease, filters.includeArchived])

  const needsDetails = page === 'map' || settingsOpen || filters.section === 'review'
    || filters.section === 'procedures' || filters.section === 'entities' || filters.section === 'sources'
    || filters.section.startsWith('comm:') || inspectorOpen
  const lite = !needsDetails && expandedFor !== serverQuery
  const [detailRequest, setDetailRequest] = useState<{ readonly query: MemoryExplorerListRequest }>()
  const fetchSnapshot = useCallback(async (opts?: { readonly silent?: boolean }): Promise<void> => {
    setDetailRequest(undefined)
    fetchAbortRef.current?.abort()
    loadMoreAbortRef.current?.abort()
    const controller = new AbortController()
    fetchAbortRef.current = controller
    const seq = ++requestSeqRef.current
    if (opts?.silent !== true) setLoading(true)
    if (opts?.silent !== true) setLoadError(null)
    // A background read keeps what is shown; its failure is reported beside it.
    const report = (message: string): void => {
      if (opts?.silent === true && loadedOnce.current) setRefreshError(message)
      else setLoadError(message)
    }
    setLoadMoreError(null)
    setLoadingMore(false)
    if (opts?.silent !== true && loadedQuery.current !== serverQuery) setDetails(null)
    if (opts?.silent !== true) {
      setDetailsFailed(false)
      setDetailsError(null)
    }
    const signal = AbortSignal.any([lease, controller.signal])
    try {
      const result = await port.listMemories({ ...serverQuery, lite }, signal)
      if (seq !== requestSeqRef.current || signal.aborted) return
      if (!result.ok) {
        report(t(result.error.code === 'knowledge/unavailable' ? 'memory.loadError' : failureKey(result.error)))
        return
      }
      setLoadError(null)
      setRefreshError(null)
      adoptModels(result.value)
      const expanding = !lite && loadedQuery.current === serverQuery && !opts?.silent
      loadedQuery.current = serverQuery
      if (!lite) setExpandedFor(serverQuery)
      else setDetailRequest({ query: serverQuery })
      setSnapshot((previous) => {
        if (!expanding || previous === null || previous.facts.length <= result.value.facts.length
          || !result.value.facts.every((fact, index) => fact.id === previous.facts[index]?.id)) return result.value
        return { ...result.value, next: previous.next, facts: previous.facts }
      })
    } catch (_err: unknown) {
      if (seq !== requestSeqRef.current || signal.aborted) return
      report(t('memory.loadError'))
    } finally {
      if (seq === requestSeqRef.current) setLoading(false)
    }
  }, [port, lease, serverQuery, lite, t, adoptModels])

  const refreshCurrent = useRef(fetchSnapshot)
  useEffect(() => {
    refreshCurrent.current = fetchSnapshot
    void fetchSnapshot(seeded.current ? { silent: true } : undefined)
    seeded.current = false
    return () => {
      fetchAbortRef.current?.abort()
      loadMoreAbortRef.current?.abort()
    }
  }, [fetchSnapshot])

  const handleLoadMore = useCallback(async (): Promise<void> => {
    const cursor = snapshot?.next
    if (cursor === undefined || loading || loadingMore || loadedQuery.current !== serverQuery) return
    loadMoreAbortRef.current?.abort()
    const controller = new AbortController()
    loadMoreAbortRef.current = controller
    const seq = requestSeqRef.current
    setLoadingMore(true)
    setLoadMoreError(null)
    const signal = AbortSignal.any([lease, controller.signal])
    try {
      const result = await port.listMemories({ ...serverQuery, after: cursor, lite: true }, signal)
      if (seq !== requestSeqRef.current || signal.aborted) return
      if (!result.ok) {
        setLoadMoreError(t('memory.list.loadMoreFailed'))
        return
      }
      setSnapshot((prev) => {
        if (prev === null) return result.value
        const seen = new Set(prev.facts.map(f => f.id))
        const appended = result.value.facts.filter(f => !seen.has(f.id))
        return {
          ...prev,
          next: result.value.next,
          facts: [...prev.facts, ...appended],
        }
      })
    } catch (_err: unknown) {
      if (seq !== requestSeqRef.current || signal.aborted) return
      setLoadMoreError(t('memory.list.loadMoreFailed'))
    } finally {
      if (seq === requestSeqRef.current) setLoadingMore(false)
    }
  }, [snapshot?.next, loading, loadingMore, lease, port, serverQuery, t])

  // Fetch exact bi-temporal history whenever a fact is inspected or its As-Of cutoff changes
  const inspectedFactId = inspectorOpen && selection.kind === 'fact' ? selection.id : null
  useEffect(() => {
    setInspectAsOf(undefined)
  }, [inspectedFactId])

  useEffect(() => {
    if (inspectedFactId === null) {
      setFactHistory(null)
      setFactHistoryLoading(false)
      return
    }
    const controller = new AbortController()
    const signal = AbortSignal.any([lease, controller.signal])
    setFactHistory(null)
    setFactHistoryLoading(true)
    const historyReq = inspectAsOf === undefined
      ? { factId: inspectedFactId }
      : { factId: inspectedFactId, validAt: inspectAsOf, recordedAt: inspectAsOf }
    void port.getFactHistory(historyReq, signal).then((res) => {
      if (signal.aborted) return
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return
      }
      setFactHistory(res.value)
    }).catch(() => {
      if (!signal.aborted) showToast(t('memory.loadError'))
    }).finally(() => {
      if (!signal.aborted) setFactHistoryLoading(false)
    })
    return () => { controller.abort() }
  }, [inspectedFactId, inspectAsOf, port, lease, historyRevision, t, showToast])

  // Apply deep-link focus payloads from props, URL query/hash, and chat memory chip CustomEvents
  const applyFocusPayload = useCallback((payload: MemoryFocusPayload): void => {
    if (payload.recalledFactIds !== undefined && payload.recalledFactIds.length > 0) {
      setHighlightedRecalledIds(new Set(payload.recalledFactIds))
    }
    if (payload.factId !== undefined && payload.factId.length > 0) {
      setPendingFocusFactId(payload.factId)
    }
  }, [])

  useEffect(() => {
    if (focusFactId !== undefined && focusFactId.length > 0) {
      setPendingFocusFactId(focusFactId)
    }
  }, [focusFactId])

  useEffect(() => {
    if (recalledFactIds !== undefined) {
      setHighlightedRecalledIds(new Set(recalledFactIds))
    }
  }, [recalledFactIds])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const syncFromLocation = (): void => {
      const fromLoc = parseMemoryFocusFromLocation(window.location)
      if (fromLoc !== null) applyFocusPayload(fromLoc)
    }
    syncFromLocation()
    const onFocusEvent = (event: Event): void => {
      if (!(event instanceof CustomEvent)) return
      const payload = parseFocusEventDetail(event.detail)
      if (payload !== null) applyFocusPayload(payload)
    }
    window.addEventListener(MEMORY_FOCUS_EVENT, onFocusEvent)
    window.addEventListener(MEMORY_FOCUS_FACT_EVENT, onFocusEvent)
    window.addEventListener('hashchange', syncFromLocation)
    return () => {
      window.removeEventListener(MEMORY_FOCUS_EVENT, onFocusEvent)
      window.removeEventListener(MEMORY_FOCUS_FACT_EVENT, onFocusEvent)
      window.removeEventListener('hashchange', syncFromLocation)
    }
  }, [applyFocusPayload])

  useEffect(() => {
    if (pendingFocusFactId === null) return
    const targetId = pendingFocusFactId
    setFilters(prev => (prev.section === 'all' ? prev : { ...prev, section: 'all' }))
    setSelection({ kind: 'fact', id: targetId })
    setInspectorOpen(true)
    setPendingFocusFactId(null)
  }, [pendingFocusFactId])

  // The engine status is read after the first list answer, so that it never delays the memories.
  const [listed, setListed] = useState(seed !== undefined)
  useEffect(() => { if (!loading) setListed(true) }, [loading])
  const engine = useMemoryEngineSettings({
    port, lease, t, showToast,
    active: listed || settingsOpen,
    onStorageChanged: () => {
      loadedQuery.current = null
      setSnapshot(null)
      setExpandedFor(null)
      setSelection({ kind: 'none' })
      setSearchSelection(null)
      setInspectorOpen(false)
      setMentalModels([])
      setModelsSettled(false)
      setModelsRevision(n => n + 1)
      kept?.delete(lease)
      overview.current = undefined
      loadedOnce.current = false
      askController.current?.abort()
      setAsking(false)
      setAskResult(null)
      setLastDeletionReceipt(null)
      setHighlightedRecalledIds(new Set())
      void refreshCurrent.current()
    },
  })
  const { status: engineStatus, refresh: fetchEngineStatus } = engine

  // The list answer carries the summaries; they are read on their own only after a refresh, or from a host that omits them.
  const listRead = snapshot !== null
  const carried = snapshot?.mentalModels !== undefined
  useEffect(() => {
    if (filters.section !== 'models' && page !== 'summary') return
    if (!listRead || (carried && !forcedModels.current)) return
    const controller = new AbortController()
    const signal = AbortSignal.any([lease, controller.signal])
    setReadingModels(true)
    setModelsError(null)
    const late = setTimeout(() => {
      setModelsError(t('memory.slow.title'))
      setReadingModels(false)
      setModelsSettled(true)
    }, SLOW_READ_MS)
    void port.listMentalModels({}, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) {
        setMentalModels(result.value.models)
        setModelsError(null)
      } else setModelsError(t(failureKey(result.error)))
    }).catch(() => {
      if (!signal.aborted) setModelsError(t('memory.loadError'))
    }).finally(() => {
      if (signal.aborted) return
      clearTimeout(late)
      setReadingModels(false)
      setModelsSettled(true)
    })
    return () => {
      clearTimeout(late)
      controller.abort()
      setReadingModels(false)
    }
  }, [filters.section, page, port, lease, modelsRevision, listRead, carried, t])

  const handleTriggerReflect = useCallback(async (): Promise<void> => {
    const signal = lease
    if (signal.aborted || refreshingModels) return
    setRefreshingModels(true)
    setReflectError(null)
    try {
      const res = await port.triggerReflect({ force: true }, signal)
      if (!res.ok) {
        const msg = t(failureKey(res.error))
        setReflectError(msg)
        showToast(msg)
        return
      }
      if (res.value.unusableAnswer === true) {
        const msg = t('memory.models.unusableAnswer')
        setReflectError(msg)
        showToast(msg)
        return
      }
      if (res.value.failure !== undefined) {
        const reason = t(`memory.models.failure.${res.value.failure}`)
        setReflectError(reason)
        showToast(t('memory.models.refreshError', { detail: reason }))
        fetchEngineStatus()
        return
      }
      if (res.value.llmNotConfigured === true) {
        showToast(t('memory.models.llmRequiredNotice'))
        fetchEngineStatus()
        return
      }
      forcedModels.current = true
      setModelsRevision(n => n + 1)
      if (res.value.updatedModels.length > 0) {
        showToast(t('memory.models.refreshedToast', { count: res.value.updatedModels.length }), 'success')
      } else {
        showToast(t('memory.models.skippedToast'))
      }
    } catch (_reflectErr: unknown) {
      const msg = t('error.generic')
      setReflectError(msg)
      showToast(msg)
    } finally {
      setRefreshingModels(false)
    }
  }, [lease, refreshingModels, port, showToast, t, fetchEngineStatus])

  // Project live model & derived filtered views
  // A list loads without its details; the sidebar counts and pending claims come from one later read.
  const [details, setDetails] = useState<MemoryExplorerSnapshot | null>(seed?.details ?? null)
  const [detailsFailed, setDetailsFailed] = useState(false)
  const [detailsError, setDetailsError] = useState<string | null>(null)
  const [detailsRetrySeq, setDetailsRetrySeq] = useState(0)
  const retryDetails = useCallback((): void => {
    setDetailsFailed(false)
    setDetailsError(null)
    setDetailsRetrySeq(n => n + 1)
  }, [])
  useEffect(() => {
    if (!lite || detailRequest?.query !== serverQuery) return
    setDetailsFailed(false)
    setDetailsError(null)
    const controller = new AbortController()
    const signal = AbortSignal.any([lease, controller.signal])
    void port.listMemories({ ...serverQuery, lite: false }, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) {
        setDetails(result.value)
        setDetailsFailed(false)
        setDetailsError(null)
      } else {
        setDetailsFailed(true)
        setDetailsError(t(result.error.code === 'knowledge/unavailable' ? 'memory.loadError' : failureKey(result.error)))
      }
    }, (_readError: unknown) => {
      if (!signal.aborted) {
        setDetailsFailed(true)
        setDetailsError(t('memory.loadError'))
      }
    })
    return () => { controller.abort() }
  }, [detailRequest, lite, port, lease, serverQuery, detailsRetrySeq, t])
  // Conversations change memories while the list is open. A list with further pages keeps the reader's place instead.
  const editing = inspectorOpen && selection.kind === 'fact' && selection.id === editingFactId
  const listIdle = !editing && !loading && !loadingMore && loadError === null
  const watchedFacts = listIdle ? snapshot?.facts : undefined
  useEffect(() => {
    if (watchedFacts === undefined || watchedFacts.length > LIST_PAGE_SIZE) return
    const controller = new AbortController()
    const signal = AbortSignal.any([lease, controller.signal])
    const shown = listedVersions(watchedFacts)
    const check = async (): Promise<void> => {
      if (document.visibilityState !== 'visible') return
      const quick = await port.listMemories({ ...serverQuery, lite: true }, signal)
      if (signal.aborted || !quick.ok || listedVersions(quick.value.facts) === shown) return
      // The full read carries the review queue, which decides whether a disputed fact belongs in the list.
      const full = await port.listMemories({ ...serverQuery, lite: false }, signal)
      signal.throwIfAborted()
      if (!full.ok) return
      setDetailRequest(undefined)
      setDetails(full.value)
      setDetailsFailed(false)
      setDetailsError(null)
      setSnapshot(full.value)
      adoptModels(full.value)
      setHistoryRevision(n => n + 1)
    }
    const timer = setInterval(() => {
      void check().catch((_readError: unknown) => {
        // The page closed, or the list stays as last read and the next check asks again.
      })
    }, LIST_CHECK_MS)
    return () => {
      clearInterval(timer)
      controller.abort()
    }
  }, [watchedFacts, lease, port, serverQuery, adoptModels])
  // Outside a lite view the list is still the quick read until the full one for this query has answered.
  const fullList = !lite && expandedFor === serverQuery
  const detailed = fullList ? (loadError === null ? snapshot : null) : details
  const selectedSearchFact = (factHistory?.factId === inspectedFactId
    ? factHistory.versions.find(fact => fact.id === inspectedFactId)
    : undefined) ?? (searchSelection?.port === port && inspectedFactId === searchSelection.fact.id ? searchSelection.fact : undefined)
  const model = useMemo(
    () => {
      // An unaccepted claim is listed in review, not among the memories. The quick first read carries no review
      // queue, so a disputed fact waits for the detailed read before it can be listed as remembered.
      const claims = pendingClaimIds(detailed?.governanceQueue)
      const remembered = snapshot === null
        ? snapshot
        : { ...snapshot, facts: snapshot.facts.filter(fact => !(fact.epistemicStatus === 'disputed' && (detailed === null || claims.has(fact.id)))) }
      const selectedSnapshot = remembered !== null && selectedSearchFact !== undefined
        && !remembered.facts.some(item => item.id === selectedSearchFact.id)
        ? { ...remembered, facts: [...remembered.facts, selectedSearchFact] }
        : remembered
      return projectMemoryModel(selectedSnapshot, null, false)
    },
    [snapshot, detailed, selectedSearchFact],
  )
  const counted = useMemo(
    () => detailed === null ? null : detailed === snapshot ? model : projectMemoryModel(detailed, null, false),
    [detailed, snapshot, model],
  )

  const unfiltered = serverQuery.layer === 'all' && Object.keys(serverQuery).length === 3 && !serverQuery.includeArchived
  // The sidebar counts everything remembered, whatever the list is filtered to.
  if (unfiltered && snapshot !== null && loadedQuery.current === serverQuery) {
    overview.current = { snapshot, details: detailed ?? overview.current?.details ?? null }
  }
  const whole = overview.current
  const sidebar = useMemo(() => {
    if (whole === undefined) return undefined
    const claims = pendingClaimIds(whole.details?.governanceQueue)
    const facts = whole.snapshot.facts.filter(fact => !(fact.epistemicStatus === 'disputed' && (whole.details === null || claims.has(fact.id))))
    const all = projectMemoryModel({ ...whole.details ?? whole.snapshot, facts }, null, false)
    return {
      counted: whole.details === null ? null : all,
      view: deriveWorkspaceView(all, UNFILTERED),
      more: whole.snapshot.next !== undefined,
    }
  }, [whole?.snapshot, whole?.details])
  useEffect(() => {
    if (unfiltered && snapshot !== null && loadedQuery.current === serverQuery) {
      kept?.set(port, lease, { snapshot, details: detailed, models: mentalModels })
    }
  }, [kept, port, lease, serverQuery, unfiltered, snapshot, detailed, mentalModels])
  if (snapshot !== null) loadedOnce.current = true

  const waiting = loading && snapshot === null
  const derived = useMemo(
    () => deriveWorkspaceView(
      model,
      filters,
    ),
    [model, filters],
  )

  // Mutation helpers
  const runMutation = useCallback(async <T,>(
    work: () => Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly code: string } }>,
    onSuccess: (value: T) => void,
    refreshAfter = true,
    report?: (message: string) => boolean,
  ): Promise<boolean> => {
    const fail = (message: string): void => { if (report?.(message) !== true) showToast(message) }
    try {
      const res = await work()
      if (lease.aborted) return false
      if (!res.ok) {
        fail(t(failureKey(res.error)))
        return false
      }
      onSuccess(res.value)
      if (refreshAfter) {
        setSearchSelection(null)
        setAskResult(null)
        askController.current?.abort()
        setAsking(false)
        setHistoryRevision(n => n + 1)
        setModelsRevision(n => n + 1)
        forcedModels.current = false
        kept?.delete(lease)
        await refreshCurrent.current({ silent: true })
      }
      return true
    } catch (_err: unknown) {
      fail(t('error.generic'))
      return false
    }
  }, [kept, lease, showToast, t])

  const handleCreate = useCallback((req: MemoryExplorerCreateRequest): Promise<boolean> =>
    runMutation(
      () => port.createMemory(req, lease),
      () => { showToast(t('memory.create.created'), 'success') },
    ), [port, lease, runMutation, showToast, t])

  const handleTellCreate = useCallback(async (request: MemoryExplorerCreateRequest, pause: boolean): Promise<boolean> => {
    let created: string | undefined
    const stored = await runMutation(
      async () => {
        const result = await port.createMemory(request, lease)
        if (result.ok) created = result.value.factId
        return result
      },
      () => { showToast(t('memory.create.created'), 'success') },
    )
    if (stored && pause && created !== undefined) {
      const factId = created
      await runMutation(() => port.pauseMemory({ factId, paused: true }, lease), () => {
        showToast(t('memory.fact.pausedSuccess'), 'success')
      })
    }
    return stored
  }, [port, lease, runMutation, showToast, t])

  const handleUpdateFact = useCallback((factId: string, statement: string, tags: readonly string[]): Promise<boolean> => {
    return runMutation(
      () => port.updateMemory({ factId, statement, tags }, lease),
      (val) => {
        const nextId = val.factId
        if (nextId !== undefined) setSelection(prev => prev.kind === 'fact' && prev.id === factId ? { kind: 'fact', id: nextId } : prev)
        showToast(t('memory.toast.saved'), 'success')
      },
    )
  }, [port, lease, runMutation, showToast, t])

  const handlePinFact = useCallback((factId: string, pinned: boolean): void => {
    void runMutation(
      () => port.pinMemory({ factId, pinned }, lease),
      () => { showToast(pinned ? t('memory.toast.pinned') : t('memory.toast.unpinned'), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  const handlePauseFact = useCallback((factId: string, paused: boolean): void => {
    void runMutation(
      () => port.pauseMemory({ factId, paused }, lease),
      () => { showToast(paused ? t('memory.fact.pausedSuccess') : t('memory.fact.resumedSuccess'), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleVerifyFact = useCallback((factId: string): void => {
    void runMutation(
      () => port.verifyMemory({ factId }, lease),
      (val) => {
        if (val.factId !== undefined && selection.kind === 'fact' && selection.id === factId) {
          setSelection({ kind: 'fact', id: val.factId })
        }
        showToast(t('memory.toast.verified'), 'success')
      },
    )
  }, [port, lease, runMutation, selection, showToast, t])

  const reportDeletion = useCallback((
    receipt: MemoryExplorerDeletionReceipt | undefined, withoutReceipt: KnowledgeKey,
  ): void => {
    if (receipt === undefined) {
      showToast(t(withoutReceipt), 'success')
      return
    }
    setLastDeletionReceipt(receipt)
    showToast(t('memory.toast.deletedClosure', {
      facts: receipt.purgedFactsCount,
      edges: receipt.purgedEdgesCount,
      chunks: receipt.purgedChunksCount,
      revalidated: receipt.revalidatedSurvivorsCount,
    }), 'success')
  }, [showToast, t])

  const handleForgetFact = useCallback((factId: string): void => {
    void runMutation(
      () => port.forgetMemory({ factId }, lease),
      (val) => {
        if (selection.kind === 'fact' && selection.id === factId) setSelection({ kind: 'none' })
        reportDeletion(val.deletionReceipt, 'memory.toast.archived')
      },
    )
  }, [port, lease, runMutation, selection, reportDeletion])

  const handleForgetSource = useCallback((episodeId: string): void => {
    void runMutation(
      () => port.forgetSource({ episodeId }, lease),
      (val) => {
        reportDeletion(val.deletionReceipt, 'memory.toast.archived')
      },
    )
  }, [port, lease, runMutation, reportDeletion])

  const handleRestoreFact = useCallback((factId: string): void => {
    void runMutation(
      () => port.restoreMemory({ factId }, lease),
      (val) => {
        if (val.factId !== undefined) setSelection({ kind: 'fact', id: val.factId })
        showToast(t('memory.toast.restored'), 'success')
      },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleBatchAction = useCallback((factIds: readonly string[], action: MemoryExplorerBatchAction): void => {
    if (factIds.length === 0) return
    void runMutation(
      () => port.batchMutateMemories({ factIds, action }, lease),
      (res) => {
        if (res.failed.length > 0) {
          setSelection({ kind: 'multi-facts', ids: res.failed.map(item => item.factId) })
          showToast(t('memory.toast.batchFailed', { done: res.succeeded.length, failed: res.failed.length }))
          return
        }
        setSelection({ kind: 'none' })
        showToast(t('memory.toast.batchDone', { count: res.succeeded.length }), 'success')
      },
    )
  }, [port, lease, runMutation, showToast, t])

  const sendProcedureReview = useCallback((
    procedureId: string, decision: MemoryExplorerProcedureReviewDecision, replacementSteps?: readonly string[],
  ): Promise<boolean> => runMutation(
    () => port.reviewProcedure({ procedureId, decision, replacementSteps }, lease),
    (val) => { reportDeletion(val.deletionReceipt, 'memory.toast.procedureUpdated') },
  ), [port, lease, runMutation, reportDeletion])

  // Forgetting deletes for good, so every place that offers it opens the same question first; the map asks on its own card.
  const [forgetting, setForgetting] = useState<Forgetting | null>(null)
  const askForgetFact = useCallback((id: string): void => { setForgetting({ kind: 'fact', id }) }, [])
  const askForgetSource = useCallback((id: string): void => { setForgetting({ kind: 'source', id }) }, [])
  const askBatchAction = useCallback((ids: readonly string[], action: MemoryExplorerBatchAction): void => {
    if (action === 'forget' && ids.length > 0) setForgetting({ kind: 'facts', ids })
    else handleBatchAction(ids, action)
  }, [handleBatchAction])
  const forget = (asked: Forgetting): void => {
    setForgetting(null)
    if (asked.kind === 'fact') handleForgetFact(asked.id)
    else if (asked.kind === 'source') handleForgetSource(asked.id)
    else if (asked.kind === 'procedure') void sendProcedureReview(asked.id, 'delete')
    else handleBatchAction(asked.ids, 'forget')
  }

  const handleResolveGovernance = useCallback((
    itemId: string, action: MemoryExplorerResolveGovernanceRequest['action'], statement?: string,
    report?: (message: string) => boolean,
  ): Promise<boolean> => {
    return runMutation(
      () => port.resolveGovernance({ itemId, action, ...(statement === undefined ? {} : { statement }) }, lease),
      () => { showToast(t('memory.toast.resolved'), 'success') },
      true,
      report,
    )
  }, [port, lease, runMutation, showToast, t])

  const handleReviewProcedure = useCallback((
    procedureId: string, decision: MemoryExplorerProcedureReviewDecision, replacementSteps?: readonly string[],
  ): Promise<boolean> => {
    if (decision !== 'delete') return sendProcedureReview(procedureId, decision, replacementSteps)
    setForgetting({ kind: 'procedure', id: procedureId })
    return Promise.resolve(false)
  }, [sendProcedureReview])

  const handleFlushSession = useCallback((): void => {
    if (flushingSession) return
    setFlushingSession(true)
    void port.flushSession({}, lease).then(async (res) => {
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return
      }
      if (res.value.projectionStatus === 'degraded') {
        showToast(t('memory.toast.sessionFlushDegraded', { detail: res.value.derivationFailure ?? t('error.generic') }))
      } else if (res.value.projectionStatus === 'pending' || !res.value.ok) {
        showToast(t('memory.toast.sessionFlushPending'))
      } else if (res.value.flushedSessions === 0) {
        showToast(t('memory.toast.sessionFlushEmpty'), 'success')
        return
      } else {
        showToast(t('memory.toast.sessionFlushed', {
          sessions: res.value.flushedSessions,
          memcells: res.value.memcellsWritten,
          facts: res.value.factsExtracted,
        }), 'success')
      }
      await refreshCurrent.current({ silent: true })
      setModelsRevision(n => n + 1)
    }).catch(() => {
      showToast(t('error.generic'))
    }).finally(() => {
      setFlushingSession(false)
    })
  }, [flushingSession, port, lease, showToast, t])

  const handleUpdateEntityProfile = useCallback((entityName: string, summary: string, entityType: string): Promise<boolean> => {
    return runMutation(
      () => port.updateEntityProfile({ entityName, summary, entityType }, lease),
      () => { showToast(t('memory.toast.entityUpdated'), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleMergeEntities = useCallback((canonicalName: string, aliasName: string): Promise<boolean> => {
    return runMutation(
      () => port.mergeEntities({ canonicalName, aliasNames: [aliasName] }, lease),
      (res) => { showToast(t('memory.toast.entityMerged', { count: res.updatedReferences }), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleCreateEdge = useCallback((sourceEntity: string, relation: string, targetEntity: string): Promise<boolean> => {
    return runMutation(
      () => port.createEdge({ sourceEntity, relation, targetEntity, layer: 'space' }, lease),
      () => { showToast(t('memory.toast.edgeCreated'), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleInvalidateEdge = useCallback((edgeId: string): void => {
    void runMutation(
      () => port.invalidateEdge({ edgeId }, lease),
      () => {
        if (selection.kind === 'edge' && selection.id === edgeId) setSelection({ kind: 'none' })
        showToast(t('memory.toast.edgeInvalidated'), 'success')
      },
    )
  }, [port, lease, runMutation, selection, showToast, t])

  const handleSyncWorkspace = useCallback((force = false): void => {
    void runMutation(
      () => port.triggerBackfill({ force }, lease),
      (res) => {
        showToast(res.ingestedSources === undefined
          ? t('memory.toast.synced', { facts: res.ingestedFacts, edges: res.ingestedEdges })
          : t('memory.toast.sourcesSynced', {
            added: res.ingestedSources, unchanged: res.skippedWatermarks, skipped: res.skippedSources ?? 0,
          }), 'success')
      },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleConsolidate = useCallback((): void => {
    void runMutation(
      () => port.consolidateMemories({}, lease),
      (res) => { showToast(t('memory.toast.consolidated', { summary: res.summary }), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleExport = useCallback((format: 'json' | 'markdown'): void => {
    void runMutation(
      () => port.exportMemories({ format, includeArchived: filters.includeArchived }, lease),
      (res) => {
        downloadMemoryExport(res)
        showToast(t('memory.toast.exported', { count: res.factCount }), 'success')
      },
      false,
    )
  }, [port, lease, filters.includeArchived, runMutation, showToast, t])

  const handleSetClientAcl = useCallback((clientId: string, patch: { paused?: boolean; canRead?: boolean; canWrite?: boolean }): void => {
    void runMutation(
      () => port.setClientAcl({ clientId, ...patch }, lease),
      () => { showToast(t('memory.toast.aclUpdated'), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  useEffect(() => {
    setAskResult(null)
    setAsking(false)
    return () => { askController.current?.abort() }
  }, [port, lease, serverQuery])

  const handleAskMemory = useCallback(async (query: string): Promise<void> => {
    askController.current?.abort()
    const controller = new AbortController()
    askController.current = controller
    const signal = AbortSignal.any([lease, controller.signal])
    setAskResult(null)
    setAsking(true)
    try {
      const res = await port.traceRecall({ query, layer: serverQuery.layer, limit: 20 }, signal)
      if (signal.aborted) return
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return
      }
      setAskResult(res.value)
    } catch (_err: unknown) {
      if (!signal.aborted) showToast(t('error.generic'))
    } finally {
      if (!signal.aborted) setAsking(false)
    }
  }, [port, lease, serverQuery.layer, showToast, t])

  const handleOpenSession = useCallback((sessionId: string, seq: number): void => {
    if (onOpenSession === undefined) return
    void onOpenSession(sessionId, seq, lease).then(() => {
      onClose?.()
    }).catch(() => {
      showToast(t('error.open'))
    })
  }, [onOpenSession, lease, onClose, showToast, t])

  // Selection & Graph navigation handlers
  const handleSelectFact = useCallback((factId: string, multiToggle: boolean): void => {
    setEditingFactId(null)
    if (multiToggle) {
      setSelection((prev) => {
        const cur = prev.kind === 'multi-facts'
          ? [...prev.ids]
          : prev.kind === 'fact'
            ? [prev.id]
            : []
        const next = cur.includes(factId) ? cur.filter(id => id !== factId) : [...cur, factId]
        if (next.length === 0) return { kind: 'none' }
        if (next.length === 1 && next[0] !== undefined) return { kind: 'fact', id: next[0] }
        return { kind: 'multi-facts', ids: next }
      })
    } else {
      setSelection({ kind: 'fact', id: factId })
    }
    setInspectorOpen(true)
  }, [])

  const handleSelectNode = useCallback((nodeId: string, multiToggle = false): void => {
    if (multiToggle) {
      setSelection((prev) => {
        const cur = prev.kind === 'multi-nodes'
          ? [...prev.ids]
          : prev.kind === 'node'
            ? [prev.id]
            : []
        const next = cur.includes(nodeId) ? cur.filter(id => id !== nodeId) : [...cur, nodeId]
        if (next.length === 0) return { kind: 'none' }
        if (next.length === 1 && next[0] !== undefined) return { kind: 'node', id: next[0] }
        return { kind: 'multi-nodes', ids: next }
      })
    } else {
      setSelection({ kind: 'node', id: nodeId })
    }
    setInspectorOpen(true)
  }, [])

  const handleEditFact = useCallback((id: string): void => {
    setSelection({ kind: 'fact', id })
    setEditingFactId(id)
    setInspectorOpen(true)
  }, [])

  const handleSelectSingleNode = useCallback((id: string): void => {
    handleSelectNode(id, false)
  }, [handleSelectNode])

  const handleClearSelection = useCallback((): void => {
    setSelection({ kind: 'none' })
  }, [])

  const handleTriggerLoadMore = useCallback((): void => {
    void handleLoadMore()
  }, [handleLoadMore])

  const handleOpenCreate = useCallback((): void => {
    setCreateOpen(true)
  }, [])

  const openMap = (nodeId?: string): void => {
    setPage('map')
    setHistoryOpen(false)
    resetFilters()
    setInspectorOpen(false)
    setSelection({ kind: 'none' })
    setMapAnswer(undefined)
    setMapTarget(current => nodeId === undefined ? undefined : { id: nodeId, seq: (current?.seq ?? 0) + 1 })
    if (route !== undefined) window.history.replaceState(null, '', '#/memory/map')
  }
  const openNameOnMap = (name: string): void => {
    const id = model.nodeById.has(name) ? name : `ent:${normalizeEntityKey(name)}`
    if (model.nodeById.has(id)) openMap(id)
  }

  // Sidebar & Toolbar derived metadata
  const pendingReviewCount = useMemo(
    () => counted?.governanceQueue.filter(item => item.status === 'pending').length,
    [counted],
  )
  const overallCounted = sidebar?.counted ?? counted
  const overall = sidebar?.view ?? derived

  const doctorStatus = engineStatus?.doctor.status
  const degraded = doctorStatus !== undefined && doctorStatus !== 'ready'
  const healthNotice = useClosedNotice(HEALTH_DISMISSED_KEY, healthState(engineStatus?.doctor))
  // Memoized so the memory list does not re-render for an unchanged line.
  const healthLine = useMemo((): ReactElement | undefined => doctorStatus === undefined || healthNotice.closed ? undefined : (
    <div
      className={pageCss.health}
      data-state={doctorStatus === 'ready' ? 'ready' : 'degraded'}
      role={doctorStatus === 'ready' ? undefined : 'status'}
      data-memory-health-line=""
      data-health-status={doctorStatus}
    >
      <span className={pageCss.dot} data-tone={doctorStatus === 'ready' ? 'success' : 'warning'} />
      <span className={pageCss.caption}>{t(doctorStatus === 'ready' ? 'memory.page.ready' : 'memory.page.degradedTitle')}</span>
      <span className={pageCss.spacer} />
      <Button size="xs" variant="ghost" onClick={() => { setSettingsOpen(true) }}>{t('memory.page.healthDetails')}</Button>
      {degraded && <IconButton size="xs" icon={LabIcons.close} label={t('memory.page.closeNotice')} onClick={healthNotice.close} />}
    </div>
  ), [degraded, doctorStatus, healthNotice.closed, healthNotice.close, t])
  const listEnd = degraded ? undefined : healthLine
  const backlog = (
    <OrganisingBacklog
      t={t}
      doctor={engineStatus?.doctor}
      retrying={engine.pending === 'repair'}
      error={engine.actionError?.action === 'repair' ? engine.actionError.message : undefined}
      onRetry={() => { void engine.onRepairEngine('retry_rejected_pieces').then(() => { void fetchSnapshot() }) }}
      onChangeLimit={() => { setSettingsOpen(true) }}
    />
  )

  const toolbarTitle = useMemo((): string => {
    const sec = filters.section
    if (sec === 'all') return t('memory.nav.all')
    if (sec === 'models') return t('memory.nav.models')
    if (sec === 'recent') return t('memory.nav.recent')
    if (sec === 'pinned') return t('memory.nav.pinned')
    if (sec === 'review') return t('memory.nav.review')
    if (sec === 'procedures') return t('memory.nav.procedures')
    if (sec === 'entities') return t('memory.nav.entities')
    if (sec === 'sources') return t('memory.nav.sources')
    if (sectionLayer !== undefined) {
      return t(LAYER_TITLE_KEYS[sectionLayer])
    }
    if (sec.startsWith('comm:')) {
      return model.communityById.get(sec.slice(5))?.label ?? t('memory.nav.clusters')
    }
    return t('memory.nav.all')
  }, [filters.section, sectionLayer, model.communityById, t])

  const toolbarCount: number | undefined = loadError !== null || counted === null
    ? undefined
    : filters.section === 'models'
      ? mentalModels.length
      : filters.section === 'review'
        ? pendingReviewCount
        : filters.section === 'procedures'
          ? counted.proceduralSkills.length
          : filters.section === 'sources'
            ? counted.episodes.length
            : filters.section === 'entities'
              ? derived.nodes.length
              : derived.listFacts.length

  const resetFilters = useCallback((): void => {
    setFilters(prev => ({
      ...prev,
      search: '',
      kinds: [],
      layers: [],
      trust: 'all',
      status: 'all',
      includeArchived: false,
      asOf: undefined,
    }))
  }, [])

  // An address names the tab; a fact in it opens in the list with its details.
  useEffect(() => {
    if (route === undefined) return
    setPage(route === null ? 'summary' : route.unifiedTab)
    setHistoryOpen(route?.tab === 'history')
    if (route?.health === true) setSettingsOpen(true)
    if (route?.factId !== undefined && route.tab === 'remembered') {
      setPage('all')
      setPendingFocusFactId(route.factId)
    }
  }, [route?.unifiedTab, route?.tab, route?.factId, route?.health, route === null])
  // The Map shows everything remembered, so it reads the remaining pages.
  const more = snapshot?.next !== undefined
  useEffect(() => {
    if (page === 'map' && more && !loading && !loadingMore && loadMoreError === null) void handleLoadMore()
  }, [page, more, loading, loadingMore, loadMoreError, handleLoadMore])

  const selectPage = (next: UnifiedMemoryTab): void => {
    setPage(next)
    setHistoryOpen(false)
    if (next !== 'all') {
      resetFilters()
      setFilters(prev => ({ ...prev, section: 'all' }))
      setInspectorOpen(false)
      setSelection({ kind: 'none' })
    }
    if (route !== undefined) window.history.replaceState(null, '', `#/memory/${next}`)
  }
  const openInList = (factId: string): void => {
    setHistoryOpen(false)
    setPage('all')
    handleSelectFact(factId, false)
  }
  const openNameInList = (nodeId: string): void => {
    setHistoryOpen(false)
    setPage('all')
    handleSelectNode(nodeId, false)
  }
  const openSectionFromSummary = (nextSection: MemoryNavSection): void => {
    setHistoryOpen(false)
    setPage('all')
    setFilters(prev => ({ ...prev, section: nextSection }))
    setInspectorOpen(false)
    setSelection({ kind: 'none' })
  }
  const openHistory = (): void => {
    setPage('all')
    setHistoryOpen(true)
  }
  const openSource = onOpenSession === undefined ? undefined : handleOpenSession
  const current = useMemo(
    () => model.facts.filter(fact => fact.invalidAt === undefined && fact.archivedAt === undefined),
    [model.facts],
  )
  // The stored summaries the search and filters leave: those made from a listed memory, or saying the words.
  const searched = filters.search.trim().toLowerCase()
  const shownModels = !hasActiveWorkspaceFilters(filters) ? mentalModels : mentalModels.filter(summary =>
    (summary.sourceFactIds ?? []).some(id => current.some(fact => fact.id === id))
    || (searched !== '' && `${summary.title}\n${summary.content}`.toLowerCase().includes(searched)))
  const everything = fullList ? snapshot : details ?? snapshot
  // The first answer holds the memories only; without their names and relations the map would say that there are none.
  const mapWaits = !fullList && details === null && !detailsFailed
  const unanswered = waiting || (page === 'map' && snapshot !== null && loadError === null && mapWaits)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    setSlow(false)
    if (!unanswered) return
    const timer = setTimeout(() => { setSlow(true) }, SLOW_READ_MS)
    return () => { clearTimeout(timer) }
  }, [unanswered, serverQuery, attempt])
  const mapGraph = useMemo(() => {
    if (page !== 'map' || everything === null || mapWaits) return undefined
    const kept = model.facts.filter(fact => fact.invalidAt === undefined && fact.archivedAt === undefined)
    return buildMapGraph(projectMemoryModel({ ...everything, facts: model.facts }, null, true), kept)
  }, [page, everything, model.facts, mapWaits])
  const replacedBy = useMemo(() => {
    const chainOf = versionChains([...model.facts, ...model.archivedHistory])
    return (fact: MemoryExplorerFact): string | undefined => {
      const chain = chainOf(fact)
      const earlier = chain[chain.findIndex(entry => entry.id === fact.id) + 1]
      return earlier === undefined || earlier.statement === fact.statement ? undefined : earlier.statement
    }
  }, [model])

  const receiptBanner = lastDeletionReceipt === null ? null : (

    <div className={css.receiptBanner} role="status" data-deletion-receipt="">
      <div className={css.receiptBannerHead}>
        <div className={css.receiptBannerMeta}>
          <span className={css.inspSectionTitle}>{t('memory.receipt.heading')}</span>
        </div>
        <Button size="xs" variant="ghost"
          onClick={() => { setLastDeletionReceipt(null) }}
        >
          {t('memory.receipt.dismiss')}
        </Button>
      </div>
      <span className={css.inspSub}>
        {t('memory.receipt.counts', {
          facts: lastDeletionReceipt.purgedFactsCount,
          edges: lastDeletionReceipt.purgedEdgesCount,
          chunks: lastDeletionReceipt.purgedChunksCount,
          episodes: lastDeletionReceipt.purgedEpisodesCount,
          observations: lastDeletionReceipt.purgedObservationsCount,
          revalidated: lastDeletionReceipt.revalidatedSurvivorsCount,
        })}
      </span>
      {lastDeletionReceipt.deletionReceiptId !== undefined && (
        <span className={css.inspSub}>{t('memory.receipt.id', { id: lastDeletionReceipt.deletionReceiptId })}</span>
      )}
      {lastDeletionReceipt.backupRetentionNotice !== undefined && (
        <span className={css.inspSub}>{lastDeletionReceipt.backupRetentionNotice}</span>
      )}
    </div>
  )

  const refreshErrorBanner = refreshError === null || loadError !== null ? null : (
    <ErrorBar
      data-refresh-error=""
      onDismiss={() => { setRefreshError(null) }}
      action={{ label: t('retry'), onClick: () => { void fetchSnapshot({ silent: true }) } }}
    >
      {refreshError}
    </ErrorBar>
  )
  const reading = slow ? (
    <div className={css.emptyCenter} data-memory-slow="">
      <EmptyState
        illustration="memory"
        title={t('memory.slow.title')}
        body={t('memory.slow.body')}
        action={<Button size="md" variant="secondary" onClick={() => { setAttempt(n => n + 1); void fetchSnapshot() }}>{t('retry')}</Button>}
      />
    </div>
  ) : (
    <div className={css.loadingRows}><SkeletonRows rows={6} label={t('memory.loading')} /></div>
  )

  const detailsErrorBanner = lite && detailsFailed ? (
    <ErrorBar
      data-details-error=""
      onDismiss={() => { setDetailsFailed(false); setDetailsError(null) }}
      action={{ label: t('retry'), onClick: retryDetails }}
    >
      {detailsError ?? t('memory.loadError')}
    </ErrorBar>
  ) : null

  const railElement = useSyncExternalStore(rail?.subscribe ?? noSubscribe, rail?.getSnapshot ?? noRail)
  const memorySidebar = (embedded: boolean): ReactElement => (
    <MemorySidebar
      t={t}
      embedded={embedded}
      collapsed={!embedded && sidebarCollapsed}
      section={page === 'all' ? filters.section : undefined}
      allCount={overall.allCount}
      more={sidebar?.more}
      modelCount={mentalModels.length}
      recentCount={overall.recentCount}
      pinnedCount={overall.pinnedCount}
      reviewCount={overallCounted?.governanceQueue.filter(item => item.status === 'pending').length}
      procedureCount={overallCounted?.proceduralSkills.length}
      entityCount={overallCounted?.nodes.length}
      sourceCount={overallCounted?.episodes.length}
      layerCounts={overall.layerCounts}
      communities={overall.communities}
      onToggleCollapsed={() => { setSidebarCollapsed(c => !c) }}
      onSelectSection={(nextSection: MemoryNavSection) => {
        setHistoryOpen(false)
        if (page !== 'all') selectPage('all')
        else if (filters.section === nextSection) return
        setSearchSelection(null)
        setFilters(prev => ({ ...prev, section: nextSection, ...(nextSection.startsWith('layer:') ? { layers: [] } : {}) }))
        setInspectorOpen(false)
        setSelection({ kind: 'none' })
        setEditingFactId(null)
      }}
      onOpenPalette={() => { setPaletteInitialTab('jump'); setPaletteOpen(true) }}
      onOpenSettings={() => { setSettingsOpen(true) }}
    />
  )

  return (
    <div className={css.frame}>
      <section
        role="region"
        aria-label={t('memory.aria.explorer')}
        aria-busy={loading}
        data-memory-explorer=""
        data-memory-calm="true"
        className={css.workspace}
      >
        <div className={summaryCss.page}>
          <MemoryHeader
            t={t}
            tab={page}
            onSelectTab={selectPage}
            actions={{
              onAdd: handleOpenCreate,
              onSettings: () => { setSettingsOpen(true) },
              onSearch: () => { setPaletteInitialTab('ask'); setPaletteOpen(true) },
              onHistory: openHistory,
              onSync: () => { handleSyncWorkspace(false) },
              onConsolidate: handleConsolidate,
              onExport: handleExport,
              onFlushSession: handleFlushSession,
              flushingSession,
            }}
          />
          {page !== 'all' && loadError !== null && (
            <ErrorState
              title={t('memory.page.errorTitle')}
              desc={loadError}
              retryLabel={t('retry')}
              onRetry={() => { void fetchSnapshot() }}
            />
          )}
          {page !== 'all' && loadError === null && (waiting || (page === 'map' && snapshot !== null && mapWaits)) && (
            page === 'map' && !slow ? <MapLoading label={t('memory.loading')} /> : reading
          )}
          <div className={summaryCss.body}>
            {page === 'summary' && snapshot !== null && loadError === null && (
              <SummaryTab
                port={port}
                lease={lease}
                t={t}
                facts={current}
                history={[...model.facts.filter(fact => fact.invalidAt !== undefined), ...(everything?.archivedHistory ?? [])]}
                episodes={counted?.episodes ?? model.episodes}
                receipts={everything?.deletionReceipts}
                items={(counted?.governanceQueue ?? []).filter(item => item.status === 'pending' && item.kind !== 'skill-contract')}
                procedures={counted?.proceduralSkills ?? []}
                detailsReady={detailed !== null && !detailsFailed}
                more={snapshot.next !== undefined}
                onAdd={handleOpenCreate}
                models={mentalModels}
                modelsPending={!carried && !modelsSettled}
                modelsView={{
                  refreshing: refreshingModels,
                  refreshError: modelsError ?? reflectError,
                  llmConfigured: engineStatus?.llm.configured ?? true,
                  onRefresh: () => { void handleTriggerReflect() },
                  onOpenOrsusModelSettings,
                  onOpenFactSource: (fact) => { openInList(fact.id) },
                }}
                scopeNames={snapshot.scopeNames}
                check={{
                  onResolveGovernance: handleResolveGovernance,
                  onReviewProcedure: handleReviewProcedure,
                  onVerifyFact: handleVerifyFact,
                  onCorrectFact: handleUpdateFact,
                  onForgetFact: askForgetFact,
                }}
                onCreate={handleTellCreate}
                onCorrect={handleUpdateFact}
                onOpenFact={openInList}
                onOpenSection={openSectionFromSummary}
                onOpenReceipt={setLastDeletionReceipt}
                onOpenSource={openSource}
                limited={degraded}
                banner={<>{degraded && healthLine}{backlog}{refreshErrorBanner}{detailsErrorBanner}{receiptBanner}</>}
              />
            )}
            {mapGraph !== undefined && loadError === null && (
              <MemoryMap
                t={t}
                graph={mapGraph}
                factById={new Map(current.map(fact => [fact.id, fact]))}
                replacedBy={replacedBy}
                target={mapTarget}
                answer={mapAnswer}
                onClearAnswer={() => { setMapAnswer(undefined) }}
                onCorrect={handleUpdateFact}
                onForget={handleForgetFact}
                onEndRelation={handleInvalidateEdge}
                onAsk={(question) => { setPaletteInitialTab('ask'); setPaletteOpen(true); void handleAskMemory(question) }}
                onOpenFact={openInList}
                onOpenName={openNameInList}
                onOpenSource={openSource}
              />
            )}
            {railElement !== null && createPortal(memorySidebar(true), railElement)}
            {page === 'all' && (<>
              {railElement === null && memorySidebar(false)}

              <div className={css.main}>
                <MemoryToolbar
                  t={t}
                  title={toolbarTitle}
                  itemCount={filters.section === 'models' && toolbarCount !== undefined ? shownModels.length : toolbarCount}
                  more={snapshot?.next !== undefined
                    && (['all', 'recent', 'pinned'].includes(filters.section) || sectionLayer !== undefined)}
                  filters={filters}
                  inspectorOpen={inspectorOpen}
                  kindCounts={derived.kindCounts}
                  layerCounts={derived.layerCounts}
                  onUpdateFilters={(patch) => { setFilters(prev => ({ ...prev, ...patch })) }}
                  onResetFilters={resetFilters}
                  onToggleInspector={() => { setInspectorOpen(o => !o) }}
                />

                {degraded && healthLine !== undefined && <div className={css.healthTop}>{healthLine}</div>}
                <div className={css.healthTop}>{backlog}</div>
                {refreshErrorBanner !== null && <div className={css.healthTop}>{refreshErrorBanner}</div>}
                {detailsErrorBanner !== null && <div className={css.healthTop}>{detailsErrorBanner}</div>}
                <div className={css.stage}>
                  {highlightedRecalledIds.size > 0 && (
                    <div className={css.asOfBanner} role="status" data-recalled-banner="">
                      <span className={css.asOfBannerLead}>
                        <MemoryIcon name="sparkles" size={14} />
                        <span>{t('memory.focus.recalledBanner', { count: highlightedRecalledIds.size })}</span>
                      </span>
                      <Button size="xs" variant="ghost"
                        onClick={() => { setHighlightedRecalledIds(new Set()) }}
                      >
                        {t('memory.focus.clearRecalled')}
                      </Button>
                    </div>
                  )}
                  {receiptBanner}
                  {filters.asOf !== undefined && filters.asOf.length > 0 && (
                    <div className={css.asOfBanner} role="status" data-asof-banner="">
                      <span className={css.asOfBannerLead}>
                        <MemoryIcon name="history" size={14} />
                        <span>{t('memory.filter.asOfBanner', { time: formatDateTime(filters.asOf) })}</span>
                      </span>
                      <Button size="xs" variant="ghost"
                        onClick={() => { setFilters(prev => ({ ...prev, asOf: undefined })) }}
                      >
                        {t('memory.inspector.asOfReset')}
                      </Button>
                    </div>
                  )}
                  {historyOpen ? (
                    <HistoryView
                      port={port}
                      lease={lease}
                      t={t}
                      facts={model.facts}
                      scopeNames={snapshot?.scopeNames}
                      revision={historyRevision}
                      initialFactId={route?.tab === 'history' ? route.factId : undefined}
                      onOpenFact={openInList}
                    />
                  ) : filters.section === 'models' && modelsError !== null ? (
                    <div className={css.emptyCenter}>
                      <ErrorState
                        title={t('memory.models.loadErrorTitle')}
                        desc={modelsError}
                        retryLabel={t('retry')}
                        onRetry={() => { forcedModels.current = true; setModelsRevision(n => n + 1) }}
                      />
                    </div>
                  ) : waiting ? reading : filters.section === 'models' && readingModels && mentalModels.length === 0 ? (
                    <div className={css.loadingRows}>
                      <SkeletonRows rows={6} label={t('memory.loading')} />
                    </div>
                  ) : loadError !== null ? (
                    <div className={css.emptyCenter}>
                      <ErrorState
                        title={t('memory.page.errorTitle')}
                        desc={loadError}
                        retryLabel={t('retry')}
                        onRetry={() => { void fetchSnapshot() }}
                      />
                    </div>
                  ) : filters.section === 'models' ? (
                    <MemoryMentalModelsView
                      t={t}
                      models={shownModels}
                      filtering={hasActiveWorkspaceFilters(filters)}
                      onClearFilter={resetFilters}
                      refreshing={refreshingModels}
                      refreshError={reflectError}
                      llmConfigured={engineStatus?.llm.configured ?? true}
                      onRefresh={() => { void handleTriggerReflect() }}
                      onOpenOrsusModelSettings={onOpenOrsusModelSettings}
                      facts={current}
                      detailed
                      onOpenFactSource={(fact) => { openInList(fact.id) }}
                      end={listEnd}
                    />
                  ) : (
                    <MemoryList
                      t={t}
                      section={filters.section}
                      facts={derived.listFacts}
                      nodes={derived.nodes}
                      episodes={model.episodes}
                      governanceQueue={model.governanceQueue}
                      proceduralSkills={model.proceduralSkills}
                      recalledFactIds={highlightedRecalledIds}
                      groupBy={filters.groupBy}
                      selection={selection}
                      filtering={hasActiveWorkspaceFilters(filters)}
                      hasNextPage={snapshot?.next !== undefined}
                      loadingMore={loadingMore || loading}
                      loadMoreError={loadMoreError}
                      onSelectFact={handleSelectFact}
                      onEditFact={handleEditFact}
                      onSelectNode={handleSelectSingleNode}
                      onExploreNodeLocal={openNameOnMap}
                      onClearSelection={handleClearSelection}
                      onPinFact={handlePinFact}
                      onPauseFact={handlePauseFact}
                      onVerifyFact={handleVerifyFact}
                      onForgetFact={askForgetFact}
                      onRestoreFact={handleRestoreFact}
                      onBatchAction={askBatchAction}
                      onResolveGovernance={handleResolveGovernance}
                      onReviewProcedure={handleReviewProcedure}
                      onLoadMore={handleTriggerLoadMore}
                      onClearFilters={resetFilters}
                      onSyncWorkspace={() => { handleSyncWorkspace(false) }}
                      onForgetSource={askForgetSource}
                      onOpenSession={onOpenSession === undefined ? undefined : handleOpenSession}
                      end={listEnd}
                    />
                  )}
                </div>
              </div>

              <MemoryInspector
                t={t}
                open={inspectorOpen}
                width={inspectorWidth}
                selection={selection}
                editingFactId={editingFactId}
                model={model}
                visibleNodeCount={derived.nodes.length}
                visibleEdgeCount={derived.edgeCount}
                factHistory={factHistory}
                factHistoryLoading={factHistoryLoading}
                bitemporalEnabled={true}
                inspectAsOf={inspectAsOf}
                onChangeInspectAsOf={setInspectAsOf}
                onClose={() => { setInspectorOpen(false); setEditingFactId(null); setSearchSelection(null) }}
                onResize={setInspectorWidth}
                onSelectFact={(id) => { handleSelectFact(id, false) }}
                onSelectNode={(id) => { handleSelectNode(id, false) }}
                onSelectEdge={(id) => { setSelection({ kind: 'edge', id }); setInspectorOpen(true) }}
                onSelectCommunity={(id) => { setSelection({ kind: 'community', id }); setInspectorOpen(true) }}
                onExploreNodeLocal={openNameOnMap}
                onFocusCommunity={(commId) => {
                  setFilters(prev => ({ ...prev, section: `comm:${commId}` }))
                }}
                onStartEditFact={setEditingFactId}
                onUpdateFact={handleUpdateFact}
                onPinFact={handlePinFact}
                onPauseFact={handlePauseFact}
                onVerifyFact={handleVerifyFact}
                onForgetFact={askForgetFact}
                onRestoreFact={handleRestoreFact}
                onBatchAction={askBatchAction}
                onUpdateEntityProfile={handleUpdateEntityProfile}
                onMergeEntities={handleMergeEntities}
                onCreateEdge={handleCreateEdge}
                onInvalidateEdge={handleInvalidateEdge}
                onOpenSession={onOpenSession === undefined ? undefined : handleOpenSession}
              />
            </>)}
          </div>
        </div>

        <MemoryCommandPalette
          t={t}
          open={paletteOpen}
          initialTab={paletteInitialTab}
          model={model}
          askResult={askResult}
          asking={asking}
          onClose={() => { setPaletteOpen(false); askController.current?.abort(); setAsking(false) }}
          onSearch={searchMemories}
          onJumpFact={(factId, fact) => {
            if (fact !== undefined) setSearchSelection({ port, fact })
            setHistoryOpen(false)
            setPage('all')
            setFilters(prev => ({ ...prev, section: 'all' }))
            setSelection({ kind: 'fact', id: factId })
            setInspectorOpen(true)
          }}
          onJumpNode={(nodeId) => {
            openMap(nodeId)
          }}
          onJumpCommunity={(commId) => {
            setHistoryOpen(false)
            setPage('all')
            setFilters(prev => ({ ...prev, section: `comm:${commId}` }))
            setSelection({ kind: 'community', id: commId })
            setInspectorOpen(true)
          }}
          onAskMemory={handleAskMemory}
          onOpenSettings={() => { setPaletteOpen(false); setSettingsOpen(true) }}
          onClearAsk={() => { askController.current?.abort(); setAsking(false); setAskResult(null) }}
          onIlluminateInGraph={() => {
            const names = [...askResult?.seedEntities ?? [], ...(askResult?.pprPaths ?? []).flatMap(path => path.entities)]
            openMap()
            setMapAnswer(new Set(names.map(name => `ent:${normalizeEntityKey(name)}`)))
          }}
        />

        {forgetting !== null && (
          <Dialog
            soft
            size="sm"
            title={forgetting.kind === 'facts' ? t('memory.forget.many', { count: forgetting.ids.length })
              : t(FORGET_TITLE[forgetting.kind])}
            closeLabel={t('memory.page.cancel')}
            onClose={() => { setForgetting(null) }}
            footer={(
              <>
                <Button variant="ghost" onClick={() => { setForgetting(null) }}>{t('memory.page.cancel')}</Button>
                <Button variant="danger-solid" onClick={() => { forget(forgetting) }}>{t('memory.map.confirmForget')}</Button>
              </>
            )}
          >
            {forgetting.kind === 'fact' && <p>{model.facts.find(fact => fact.id === forgetting.id)?.statement}</p>}
            {forgetting.kind === 'procedure'
              && <p>{model.proceduralSkills.find(skill => skill.procedureId === forgetting.id)?.goalType}</p>}
            <p>{t('memory.forget.forGood')}</p>
          </Dialog>
        )}

        <MemoryCreateDialog
          t={t}
          open={createOpen}
          onClose={() => { setCreateOpen(false) }}
          onSubmit={handleCreate}
        />

        <MemorySettingsDialog
          t={t}
          open={settingsOpen}
          clientAcls={model.clientAcls}
          engine={engine}
          onClose={() => { setSettingsOpen(false) }}
          onSyncWorkspace={handleSyncWorkspace}
          onConsolidate={handleConsolidate}
          onExport={handleExport}
          onSetClientAcl={handleSetClientAcl}
          onOpenOrsusModelSettings={onOpenOrsusModelSettings}
        />

        {notice !== null && (
          <Toast
            key={notice.seq}
            text={notice.text}
            {...(notice.tone === undefined ? {} : { tone: notice.tone })}
            onDone={() => { setNotice(null) }}
          />
        )}
      </section>
    </div>
  )
}
