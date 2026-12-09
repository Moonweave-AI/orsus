/**
 * Production Memory Workspace (`MemoryExplorer`).
 * Implements the unified Linear/Raycast List + Cosmograph/Capacities/InfraNodus Force-Directed Graph
 * + Figma/Capacities Resizable Contextual Inspector + ⌘K Command Palette & Ask Memory experience,
 * backed directly by the upgraded bi-temporal Zep/Mem0 `knowledgePage` Remote service.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Toast } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerBatchAction,
  MemoryExplorerCreateRequest,
  MemoryExplorerFact,
  MemoryExplorerFactHistoryResult,
  MemoryExplorerGraphQueryResult,
  MemoryExplorerLayer,
  MemoryExplorerListRequest,
  MemoryExplorerSnapshot,
  MemoryExplorerTraceResult,
} from '../types.ts'
import { failureKey } from './failure.ts'
import type { KnowledgeKey } from './locales.ts'
import type { KnowledgePort } from './port.ts'
import type { KnowledgeTranslate } from './QuestionMode.tsx'
import { MemoryIcon } from './memory/design/icons.tsx'
import {
  DEFAULT_GRAPH_APPEARANCE,
  DEFAULT_GRAPH_PHYSICS,
  deriveWorkspaceView,
  hasActiveWorkspaceFilters,
  normalizeEntityKey,
  projectMemoryModel,
  type CameraSnapshot,
  type GraphAppearancePrefs,
  type GraphPhysicsPrefs,
  type GraphScopeMode,
  type MemoryNavSection,
  type MemorySelection,
  type MemoryViewMode,
  type MemoryWorkspaceFilters,
} from './memory/state/model.ts'
import { MemorySidebar } from './memory/components/MemorySidebar.tsx'
import { MemoryToolbar } from './memory/components/MemoryToolbar.tsx'
import { MemoryList } from './memory/components/MemoryList.tsx'
import { MemoryInspector } from './memory/components/MemoryInspector.tsx'
import { MemoryCommandPalette } from './memory/components/MemoryCommandPalette.tsx'
import { MemoryCreateDialog } from './memory/components/MemoryCreateDialog.tsx'
import { MemorySettingsDialog } from './memory/components/MemorySettingsDialog.tsx'
import { GraphCanvas, type GraphCommand } from './memory/graph/GraphCanvas.tsx'
import css from './memory/components/MemoryWorkspace.module.css'

/** Primary workspace view mode exported for callers. */
export type MemoryExplorerView = MemoryViewMode

/** Legacy scope alias retained for public type stability. */
export type MemoryScopeFilter = 'all' | 'personal' | 'workspace' | 'agent'

/** Props for {@link MemoryExplorer}. */
export interface MemoryExplorerProps {
  /** Authenticated Remote port to `knowledgePage`. */
  readonly port: KnowledgePort
  /** Active member access lease; aborts in-flight calls when revoked. */
  readonly lease: AbortSignal
  /** Namespace-bound translator for the knowledge locale dictionary. */
  readonly t: KnowledgeTranslate
  /** Optional initial search string (for example from the command palette input). */
  readonly initialSearch?: string | undefined
  /** Optional handler to jump from a session source card into its source session. */
  readonly onOpenSession?: ((sessionId: string, seq: number, signal: AbortSignal) => Promise<void>) | undefined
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

interface ToastNotice {
  readonly seq: number
  readonly text: string
  readonly tone?: 'success' | undefined
}

/**
 * Render the full-featured Memory Workspace with List, Force-Directed Graph (Global & Local),
 * Review Queue, Entities, Sources, Resizable Contextual Inspector, ⌘K Ask Memory, and Settings.
 * @param props - Remote port, member lease, translator, and optional session navigation hooks.
 * @returns memory workspace region element.
 */
export function MemoryExplorer({
  port,
  lease,
  t,
  initialSearch,
  onOpenSession,
  onClose,
}: MemoryExplorerProps): ReactElement {
  // Server data & pagination state
  const [snapshot, setSnapshot] = useState<MemoryExplorerSnapshot | null>(null)
  const [searchSelection, setSearchSelection] = useState<{ readonly port: KnowledgePort; readonly fact: MemoryExplorerFact } | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)

  // Instance-scoped UI state (zero module-level singletons)
  const [view, setView] = useState<MemoryViewMode>('list')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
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

  // Graph state (Global | Local, hops, cameras, appearance, physics, time-travel)
  const [graphScope, setGraphScope] = useState<GraphScopeMode>('global')
  const [localFocusId, setLocalFocusId] = useState<string | null>(null)
  const [localHops, setLocalHops] = useState<1 | 2 | 3>(1)
  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(() => new Set())
  const [savedGlobalCam, setSavedGlobalCam] = useState<CameraSnapshot | null>(null)
  const [savedLocalCam, setSavedLocalCam] = useState<CameraSnapshot | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const [appearance, setAppearance] = useState<GraphAppearancePrefs>(DEFAULT_GRAPH_APPEARANCE)
  const [physics, setPhysics] = useState<GraphPhysicsPrefs>(DEFAULT_GRAPH_PHYSICS)
  const [graphCmd, setGraphCmd] = useState<GraphCommand | null>(null)
  const [timeTravelOpen, setTimeTravelOpen] = useState(false)
  const [timeTravelIndex, setTimeTravelIndex] = useState(Number.MAX_SAFE_INTEGER)
  const [graphOverride, setGraphOverride] = useState<MemoryExplorerGraphQueryResult | null>(null)

  // Dialogs, Ask Memory & Fact History
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [paletteInitialTab, setPaletteInitialTab] = useState<'jump' | 'ask'>('jump')
  const [createOpen, setCreateOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [askResult, setAskResult] = useState<MemoryExplorerTraceResult | null>(null)
  const [asking, setAsking] = useState(false)
  const [factHistory, setFactHistory] = useState<MemoryExplorerFactHistoryResult | null>(null)
  const [factHistoryLoading, setFactHistoryLoading] = useState(false)
  const [notice, setNotice] = useState<ToastNotice | null>(null)

  const requestSeqRef = useRef(0)
  const toastSeqRef = useRef(0)
  const loadMoreAbortRef = useRef<AbortController | null>(null)
  const fetchAbortRef = useRef<AbortController | null>(null)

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

  // Workspace keyboard shortcuts: ⌘K (Palette), ] (Inspector), Escape (Exit fullscreen)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        e.stopPropagation()
        setPaletteInitialTab('jump')
        setPaletteOpen(open => !open)
        return
      }
      const tag = (document.activeElement?.tagName ?? '').toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return
      if (e.key === ']') {
        e.preventDefault()
        setInspectorOpen(open => !open)
      } else if (e.key === 'Escape' && fullscreen) {
        e.preventDefault()
        setFullscreen(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true) }
  }, [fullscreen])

  const serverQuery = useMemo((): MemoryExplorerListRequest & { readonly layer: 'all' | MemoryExplorerLayer } => ({
    layer: filters.section.startsWith('layer:') ? filters.section.slice(6) as MemoryExplorerLayer : filters.layers.length === 1 ? filters.layers[0] ?? 'all' : 'all',
    ...(!filters.section.startsWith('layer:') && filters.layers.length > 1 ? { layers: filters.layers } : {}),
    ...(filters.kinds.length > 0 ? { kinds: filters.kinds } : {}),
    ...(filters.trust === 'all' ? {} : { trust: filters.trust }),
    ...(filters.section === 'pinned' ? { pinnedOnly: true } : {}),
    ...(filters.status === 'paused' ? { pausedOnly: true } : {}),
    ...(filters.status === 'active' ? { includePaused: false } : {}),
    ...(filters.search.trim().length > 0 ? { search: filters.search.trim() } : {}),
    includeArchived: filters.status === 'active' ? false : filters.includeArchived,
    limit: 150,
  }), [filters.section, filters.layers, filters.kinds, filters.trust, filters.status, filters.search, filters.includeArchived])

  const searchMemories = useCallback((query: string, signal: AbortSignal) => port.listMemories({
    search: query, layer: 'all', includeArchived: filters.includeArchived, limit: 8, lite: true,
  }, AbortSignal.any([lease, signal])), [port, lease, filters.includeArchived])

  const fetchSnapshot = useCallback(async (opts?: { readonly silent?: boolean }): Promise<void> => {
    fetchAbortRef.current?.abort()
    loadMoreAbortRef.current?.abort()
    const controller = new AbortController()
    fetchAbortRef.current = controller
    const seq = ++requestSeqRef.current
    if (opts?.silent !== true) setLoading(true)
    setLoadError(null)
    setLoadMoreError(null)
    setLoadingMore(false)
    const signal = AbortSignal.any([lease, controller.signal])
    try {
      const result = await port.listMemories(serverQuery, signal)
      if (seq !== requestSeqRef.current || signal.aborted) return
      if (!result.ok) {
        setLoadError(t(failureKey(result.error)))
        return
      }
      setSnapshot(result.value)
    } catch (_err: unknown) {
      if (seq !== requestSeqRef.current || signal.aborted) return
      setLoadError(t('memory.loadError'))
    } finally {
      if (seq === requestSeqRef.current) setLoading(false)
    }
  }, [port, lease, serverQuery, t])

  useEffect(() => {
    void fetchSnapshot()
    return () => {
      fetchAbortRef.current?.abort()
      loadMoreAbortRef.current?.abort()
    }
  }, [fetchSnapshot])

  const handleLoadMore = useCallback(async (): Promise<void> => {
    const cursor = snapshot?.next
    if (cursor === undefined || loadingMore) return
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
  }, [snapshot?.next, loadingMore, lease, port, serverQuery, t])

  // Fetch exact bi-temporal history whenever a fact is inspected
  const inspectedFactId = selection.kind === 'fact' ? selection.id : null
  useEffect(() => {
    if (inspectedFactId === null || typeof port.getFactHistory !== 'function') {
      setFactHistory(null)
      setFactHistoryLoading(false)
      return
    }
    const controller = new AbortController()
    const signal = AbortSignal.any([lease, controller.signal])
    setFactHistoryLoading(true)
    void port.getFactHistory({ factId: inspectedFactId }, signal).then((res) => {
      if (signal.aborted) return
      if (res.ok) setFactHistory(res.value)
      else setFactHistory(null)
    }).catch(() => {
      if (!signal.aborted) setFactHistory(null)
    }).finally(() => {
      if (!signal.aborted) setFactHistoryLoading(false)
    })
    return () => { controller.abort() }
  }, [inspectedFactId, port, lease])

  // Distinct sorted timestamps for bi-temporal graph time-travel
  const timeTravelTimestamps = useMemo(() => {
    const stamps = new Set<string>()
    for (const edge of snapshot?.edges ?? []) {
      if (edge.validFrom.length >= 10) stamps.add(edge.validFrom)
      if (edge.invalidatedAt !== undefined && edge.invalidatedAt.length >= 10) stamps.add(edge.invalidatedAt)
    }
    return [...stamps].sort()
  }, [snapshot?.edges])

  const handleChangeTimeTravelIndex = useCallback((idx: number): void => {
    setTimeTravelIndex(idx)
    if (idx >= timeTravelTimestamps.length) {
      setGraphOverride(null)
      return
    }
    const asOf = timeTravelTimestamps[idx]
    if (asOf === undefined || typeof port.queryGraph !== 'function') return
    void port.queryGraph({ asOf, includeInvalidated: true, limit: 300 }, lease).then((res) => {
      if (res.ok) setGraphOverride(res.value)
    })
  }, [timeTravelTimestamps, port, lease])

  // Project live model & derived filtered views
  const selectedSearchFact = searchSelection?.port === port && inspectorOpen && selection.kind === 'fact' && selection.id === searchSelection.fact.id ? searchSelection.fact : undefined
  const model = useMemo(
    () => {
      const selectedSnapshot = snapshot !== null && selectedSearchFact !== undefined
        && !snapshot.facts.some(item => item.id === selectedSearchFact.id)
        ? { ...snapshot, facts: [...snapshot.facts, selectedSearchFact] }
        : snapshot
      return projectMemoryModel(selectedSnapshot, graphOverride, timeTravelOpen && timeTravelIndex < timeTravelTimestamps.length)
    },
    [snapshot, selectedSearchFact, graphOverride, timeTravelOpen, timeTravelIndex, timeTravelTimestamps.length],
  )

  const highlightedEntities = useMemo(() => askResult?.seedEntities ?? [], [askResult])
  const highlightedPaths = useMemo(() => askResult?.pprPaths ?? [], [askResult])

  const derived = useMemo(
    () => deriveWorkspaceView(
      model,
      filters,
      graphScope,
      localFocusId,
      localHops,
      expandedNodeIds,
      highlightedEntities,
      highlightedPaths,
    ),
    [model, filters, graphScope, localFocusId, localHops, expandedNodeIds, highlightedEntities, highlightedPaths],
  )

  // Mutation helpers
  const runMutation = useCallback(async <T,>(
    work: () => Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly code: string } }>,
    onSuccess: (value: T) => void,
    refreshAfter = true,
  ): Promise<boolean> => {
    try {
      const res = await work()
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return false
      }
      onSuccess(res.value)
      if (refreshAfter) await fetchSnapshot({ silent: true })
      return true
    } catch (_err: unknown) {
      showToast(t('error.generic'))
      return false
    }
  }, [fetchSnapshot, showToast, t])

  const handleCreate = useCallback((req: MemoryExplorerCreateRequest): Promise<boolean> =>
    runMutation(
      () => port.createMemory(req, lease),
      () => { showToast(t('memory.create.created'), 'success') },
    ), [port, lease, runMutation, showToast, t])

  const handleUpdateFact = useCallback(async (factId: string, statement: string, tags: readonly string[]): Promise<void> => {
    await runMutation(
      () => port.updateMemory({ factId, statement, ...(tags.length > 0 ? { tags } : {}) }, lease),
      (val) => {
        if (val.factId !== undefined) setSelection({ kind: 'fact', id: val.factId })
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

  const handleForgetFact = useCallback((factId: string): void => {
    void runMutation(
      () => port.forgetMemory({ factId }, lease),
      () => {
        if (selection.kind === 'fact' && selection.id === factId) setSelection({ kind: 'none' })
        showToast(t('memory.toast.archived'), 'success')
      },
    )
  }, [port, lease, runMutation, selection, showToast, t])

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
    const fn = port.batchMutateMemories
    if (factIds.length === 0 || typeof fn !== 'function') return
    void runMutation(
      () => fn({ factIds, action }, lease),
      (res) => {
        setSelection({ kind: 'none' })
        showToast(t('memory.toast.batchDone', { count: res.succeeded.length }), 'success')
      },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleResolveGovernance = useCallback((itemId: string, action: 'approve' | 'keep-existing' | 'reject'): void => {
    void runMutation(
      () => port.resolveGovernance({ itemId, action }, lease),
      () => { showToast(t('memory.toast.resolved'), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleUpdateEntityProfile = useCallback(async (entityName: string, summary: string, entityType: string): Promise<void> => {
    const fn = port.updateEntityProfile
    if (typeof fn !== 'function') return
    await runMutation(
      () => fn({ entityName, summary, entityType }, lease),
      () => { showToast(t('memory.toast.entityUpdated'), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleMergeEntities = useCallback(async (canonicalName: string, aliasName: string): Promise<void> => {
    const fn = port.mergeEntities
    if (typeof fn !== 'function') return
    await runMutation(
      () => fn({ canonicalName, aliasNames: [aliasName] }, lease),
      (res) => { showToast(t('memory.toast.entityMerged', { count: res.updatedReferences }), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleCreateEdge = useCallback(async (sourceEntity: string, relation: string, targetEntity: string): Promise<void> => {
    const fn = port.createEdge
    if (typeof fn !== 'function') return
    await runMutation(
      () => fn({ sourceEntity, relation, targetEntity, layer: 'space' }, lease),
      () => { showToast(t('memory.toast.edgeCreated'), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleInvalidateEdge = useCallback((edgeId: string): void => {
    const fn = port.invalidateEdge
    if (typeof fn !== 'function') return
    void runMutation(
      () => fn({ edgeId }, lease),
      () => {
        if (selection.kind === 'edge' && selection.id === edgeId) setSelection({ kind: 'none' })
        showToast(t('memory.toast.edgeInvalidated'), 'success')
      },
    )
  }, [port, lease, runMutation, selection, showToast, t])

  const handleSyncWorkspace = useCallback((force = false): void => {
    const fn = port.triggerBackfill
    if (typeof fn !== 'function') return
    void runMutation(
      () => fn({ force }, lease),
      (res) => {
        showToast(t('memory.toast.synced', { facts: res.ingestedFacts, edges: res.ingestedEdges }), 'success')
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
    const fn = port.exportMemories
    if (typeof fn !== 'function') return
    void runMutation(
      () => fn({ format, includeArchived: filters.includeArchived }, lease),
      (res) => {
        try {
          const mime = res.format === 'json' ? 'application/json' : 'text/markdown'
          const blob = new Blob([res.content], { type: mime })
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          a.download = res.filename
          a.click()
          URL.revokeObjectURL(url)
        } catch (_blobErr: unknown) {
          // Blob downloads are unavailable in non-DOM test runtimes; toast still confirms export.
        }
        showToast(t('memory.toast.exported', { count: res.factCount }), 'success')
      },
      false,
    )
  }, [port, lease, filters.includeArchived, runMutation, showToast, t])

  const handleSetClientAcl = useCallback((clientId: string, patch: { paused?: boolean; canRead?: boolean; canWrite?: boolean }): void => {
    const fn = port.setClientAcl
    if (typeof fn !== 'function') return
    void runMutation(
      () => fn({ clientId, ...patch }, lease),
      () => { showToast(t('memory.toast.aclUpdated'), 'success') },
    )
  }, [port, lease, runMutation, showToast, t])

  const handleAskMemory = useCallback(async (query: string): Promise<void> => {
    setAsking(true)
    try {
      const res = await port.traceRecall({ query, layer: serverQuery.layer, limit: 20, tokenBudget: 1200 }, lease)
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return
      }
      setAskResult(res.value)
    } catch (_err: unknown) {
      showToast(t('error.generic'))
    } finally {
      setAsking(false)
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

  const handleExploreNodeLocal = useCallback((nodeId: string): void => {
    const targetId = model.nodeById.has(nodeId)
      ? nodeId
      : `ent:${normalizeEntityKey(nodeId)}`
    if (!model.nodeById.has(targetId)) return
    setView('graph')
    setFilters(prev => (prev.section === 'review' || prev.section === 'sources' ? { ...prev, section: 'all' } : prev))
    setGraphScope('local')
    setLocalFocusId(targetId)
    setExpandedNodeIds(new Set())
    setSelection({ kind: 'node', id: targetId })
    setInspectorOpen(true)
  }, [model.nodeById])

  const handleSetGraphScope = useCallback((nextScope: GraphScopeMode, focusId: string | null, cam?: CameraSnapshot): void => {
    if (cam !== undefined) {
      if (graphScope === 'global') setSavedGlobalCam(cam)
      else setSavedLocalCam(cam)
    }
    if (nextScope === 'local') {
      const target = focusId ?? localFocusId ?? derived.graphNodes[0]?.id ?? null
      if (target === null) return
      setGraphScope('local')
      setLocalFocusId(target)
      setExpandedNodeIds(new Set())
    } else {
      setGraphScope('global')
    }
  }, [graphScope, localFocusId, derived.graphNodes])

  const handleExpandNeighbors = useCallback((nodeId: string, neighborIds: readonly string[], cam?: CameraSnapshot): void => {
    if (graphScope !== 'local') {
      if (cam !== undefined) setSavedGlobalCam(cam)
      setGraphScope('local')
      setLocalFocusId(nodeId)
    }
    setExpandedNodeIds((prev) => {
      const next = new Set(prev)
      for (const id of neighborIds) next.add(id)
      return next
    })
  }, [graphScope])

  // Sidebar & Toolbar derived metadata
  const recentCount = useMemo(() => {
    const cutoff = Date.now() - 7 * 86_400_000
    return model.facts.filter(f => (Date.parse(f.validFrom) || 0) >= cutoff && f.invalidAt === undefined).length
  }, [model.facts])
  const pinnedCount = useMemo(
    () => model.facts.filter(f => f.pinned && f.invalidAt === undefined).length,
    [model.facts],
  )
  const pendingReviewCount = useMemo(
    () => model.governanceQueue.filter(item => item.status === 'pending').length,
    [model.governanceQueue],
  )

  const toolbarTitle = useMemo((): string => {
    const sec = filters.section
    if (sec === 'all') return t('memory.nav.all')
    if (sec === 'recent') return t('memory.nav.recent')
    if (sec === 'pinned') return t('memory.nav.pinned')
    if (sec === 'review') return t('memory.nav.review')
    if (sec === 'entities') return t('memory.nav.entities')
    if (sec === 'sources') return t('memory.nav.sources')
    if (sec.startsWith('layer:')) {
      const layer = sec.slice(6) as MemoryExplorerLayer
      return t(LAYER_TITLE_KEYS[layer])
    }
    if (sec.startsWith('comm:')) {
      return model.communityById.get(sec.slice(5))?.label ?? t('memory.nav.clusters')
    }
    return t('memory.nav.all')
  }, [filters.section, model.communityById, t])

  const toolbarCount = filters.section === 'review'
    ? pendingReviewCount
    : filters.section === 'sources'
      ? model.episodes.length
      : filters.section === 'entities' || view === 'graph'
        ? derived.graphNodes.length
        : derived.listFacts.length

  const selectedNodeIds = useMemo(() => {
    if (selection.kind === 'node') return new Set([selection.id])
    if (selection.kind === 'multi-nodes') return new Set(selection.ids)
    return new Set<string>()
  }, [selection])

  const selectedEdgeId = selection.kind === 'edge' ? selection.id : null
  const isSpecialListSection = filters.section === 'review' || filters.section === 'sources'

  const resetFilters = useCallback((): void => {
    setFilters(prev => ({
      ...prev,
      search: '',
      kinds: [],
      layers: [],
      trust: 'all',
      status: 'all',
      includeArchived: false,
    }))
  }, [])

  return (
    <section
      role="region"
      aria-label={t('memory.aria.explorer')}
      aria-busy={loading}
      data-memory-explorer=""
      data-fullscreen={fullscreen || undefined}
      className={css.workspace}
    >
      <MemorySidebar
        t={t}
        collapsed={sidebarCollapsed}
        section={filters.section}
        allCount={model.facts.length}
        recentCount={recentCount}
        pinnedCount={pinnedCount}
        reviewCount={pendingReviewCount}
        entityCount={model.nodes.length}
        sourceCount={model.episodes.length}
        layerCounts={derived.layerCounts}
        communities={model.communities}
        onToggleCollapsed={() => { setSidebarCollapsed(c => !c) }}
        onSelectSection={(nextSection: MemoryNavSection) => {
          setFilters(prev => ({ ...prev, section: nextSection }))
          if (nextSection === 'review' || nextSection === 'sources') setView('list')
        }}
        onOpenPalette={() => { setPaletteInitialTab('jump'); setPaletteOpen(true) }}
        onOpenSettings={() => { setSettingsOpen(true) }}
      />

      <div className={css.main}>
        <MemoryToolbar
          t={t}
          title={toolbarTitle}
          itemCount={toolbarCount}
          view={view}
          filters={filters}
          inspectorOpen={inspectorOpen}
          kindCounts={derived.kindCounts}
          layerCounts={derived.layerCounts}
          onSetView={setView}
          onUpdateFilters={(patch) => { setFilters(prev => ({ ...prev, ...patch })) }}
          onResetFilters={resetFilters}
          onToggleInspector={() => { setInspectorOpen(o => !o) }}
          onOpenCreate={() => { setCreateOpen(true) }}
          onOpenPalette={() => { setPaletteInitialTab('ask'); setPaletteOpen(true) }}
          onOpenSettings={() => { setSettingsOpen(true) }}
          onSyncWorkspace={() => { handleSyncWorkspace(false) }}
          onConsolidate={handleConsolidate}
          onExport={handleExport}
        />

        <div className={css.stage}>
          {loading && snapshot === null ? (
            <div className={css.emptyCenter} role="status">
              <span className={css.emptyIcon}><MemoryIcon name="brain-circuit" size={24} /></span>
              <p className={css.emptyBody}>{t('memory.loading')}</p>
            </div>
          ) : loadError !== null ? (
            <div className={css.emptyCenter} role="alert">
              <p className={css.emptyTitle}>{loadError}</p>
              <button type="button" className={css.actionBtn} onClick={() => { void fetchSnapshot() }}>
                {t('retry')}
              </button>
            </div>
          ) : isSpecialListSection || view === 'list' ? (
            <MemoryList
              t={t}
              section={filters.section}
              facts={derived.listFacts}
              nodes={derived.graphNodes}
              episodes={model.episodes}
              governanceQueue={model.governanceQueue}
              groupBy={filters.groupBy}
              selection={selection}
              filtering={hasActiveWorkspaceFilters(filters)}
              hasNextPage={snapshot?.next !== undefined}
              loadingMore={loadingMore}
              loadMoreError={loadMoreError}
              onSelectFact={handleSelectFact}
              onEditFact={(id) => {
                setSelection({ kind: 'fact', id })
                setEditingFactId(id)
                setInspectorOpen(true)
              }}
              onSelectNode={(id) => { handleSelectNode(id, false) }}
              onExploreNodeLocal={handleExploreNodeLocal}
              onClearSelection={() => { setSelection({ kind: 'none' }) }}
              onPinFact={handlePinFact}
              onPauseFact={handlePauseFact}
              onVerifyFact={handleVerifyFact}
              onForgetFact={handleForgetFact}
              onRestoreFact={handleRestoreFact}
              onBatchAction={handleBatchAction}
              onResolveGovernance={handleResolveGovernance}
              onLoadMore={() => { void handleLoadMore() }}
              onClearFilters={resetFilters}
              onOpenCreate={() => { setCreateOpen(true) }}
              onOpenSession={onOpenSession === undefined ? undefined : handleOpenSession}
            />
          ) : (
            <GraphCanvas
              t={t}
              model={model}
              nodes={derived.graphNodes}
              edges={derived.graphEdges}
              scope={graphScope}
              localFocusId={localFocusId}
              localHops={localHops}
              fullscreen={fullscreen}
              savedCamera={graphScope === 'global' ? savedGlobalCam : savedLocalCam}
              selectedNodeIds={selectedNodeIds}
              selectedEdgeId={selectedEdgeId}
              matchedNodeIds={derived.matchedNodeIds}
              highlightedEdgeIds={derived.highlightedEdgeIds}
              appearance={appearance}
              physics={physics}
              filtering={hasActiveWorkspaceFilters(filters)}
              command={graphCmd}
              timeTravelOpen={timeTravelOpen}
              timeTravelTimestamps={timeTravelTimestamps}
              timeTravelIndex={Math.min(timeTravelIndex, timeTravelTimestamps.length)}
              onSelectNode={handleSelectNode}
              onSelectMultipleNodes={(ids) => {
                setSelection({ kind: 'multi-nodes', ids })
                setInspectorOpen(true)
              }}
              onSelectEdge={(edgeId) => {
                setSelection({ kind: 'edge', id: edgeId })
                setInspectorOpen(true)
              }}
              onSelectCommunity={(commId) => {
                setSelection({ kind: 'community', id: commId })
                setInspectorOpen(true)
              }}
              onClearSelection={() => { setSelection({ kind: 'none' }) }}
              onSetScope={handleSetGraphScope}
              onReturnGlobal={() => { setGraphScope('global') }}
              onSetLocalHops={setLocalHops}
              onExpandNeighbors={handleExpandNeighbors}
              onSaveCamera={(sc, snap) => {
                if (sc === 'global') setSavedGlobalCam(snap)
                else setSavedLocalCam(snap)
              }}
              onToggleFullscreen={() => { setFullscreen(f => !f) }}
              onToggleTimeTravel={() => {
                setTimeTravelOpen((open) => {
                  if (open) {
                    setGraphOverride(null)
                    setTimeTravelIndex(Number.MAX_SAFE_INTEGER)
                  } else {
                    setTimeTravelIndex(timeTravelTimestamps.length)
                  }
                  return !open
                })
              }}
              onChangeTimeTravelIndex={handleChangeTimeTravelIndex}
              onJumpLiveTime={() => {
                setTimeTravelIndex(timeTravelTimestamps.length)
                setGraphOverride(null)
              }}
              onClearFilters={resetFilters}
              onInvalidateEdge={handleInvalidateEdge}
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
        visibleNodeCount={derived.graphNodes.length}
        visibleEdgeCount={derived.graphEdges.length}
        factHistory={factHistory}
        factHistoryLoading={factHistoryLoading}
        onClose={() => { setInspectorOpen(false) }}
        onResize={setInspectorWidth}
        onSelectFact={(id) => { handleSelectFact(id, false) }}
        onSelectNode={(id) => { handleSelectNode(id, false) }}
        onSelectEdge={(id) => { setSelection({ kind: 'edge', id }); setInspectorOpen(true) }}
        onSelectCommunity={(id) => { setSelection({ kind: 'community', id }); setInspectorOpen(true) }}
        onExploreNodeLocal={handleExploreNodeLocal}
        onFocusCommunity={(commId) => {
          setFilters(prev => ({ ...prev, section: `comm:${commId}` }))
          setView('graph')
          setGraphScope('global')
        }}
        onStartEditFact={setEditingFactId}
        onUpdateFact={handleUpdateFact}
        onPinFact={handlePinFact}
        onPauseFact={handlePauseFact}
        onVerifyFact={handleVerifyFact}
        onForgetFact={handleForgetFact}
        onRestoreFact={handleRestoreFact}
        onBatchAction={handleBatchAction}
        onUpdateEntityProfile={handleUpdateEntityProfile}
        onMergeEntities={handleMergeEntities}
        onCreateEdge={handleCreateEdge}
        onInvalidateEdge={handleInvalidateEdge}
        onOpenSession={onOpenSession === undefined ? undefined : handleOpenSession}
      />

      <MemoryCommandPalette
        t={t}
        open={paletteOpen}
        initialTab={paletteInitialTab}
        model={model}
        askResult={askResult}
        asking={asking}
        onClose={() => { setPaletteOpen(false) }}
        onSearch={searchMemories}
        onJumpFact={(factId, fact) => {
          if (fact !== undefined) setSearchSelection({ port, fact })
          setView('list')
          setFilters(prev => ({ ...prev, section: 'all' }))
          setSelection({ kind: 'fact', id: factId })
          setInspectorOpen(true)
        }}
        onJumpNode={(nodeId) => {
          setView('graph')
          setSelection({ kind: 'node', id: nodeId })
          setInspectorOpen(true)
          setGraphCmd(prev => ({ seq: (prev?.seq ?? 0) + 1, kind: 'focus-node', nodeId }))
        }}
        onJumpCommunity={(commId) => {
          setFilters(prev => ({ ...prev, section: `comm:${commId}` }))
          setSelection({ kind: 'community', id: commId })
          setInspectorOpen(true)
        }}
        onAskMemory={handleAskMemory}
        onClearAsk={() => { setAskResult(null) }}
        onIlluminateInGraph={() => {
          setView('graph')
          setFilters(prev => (prev.section === 'review' || prev.section === 'sources' ? { ...prev, section: 'all' } : prev))
          setGraphScope('global')
          setGraphCmd(prev => ({ seq: (prev?.seq ?? 0) + 1, kind: 'fit' }))
        }}
      />

      <MemoryCreateDialog
        t={t}
        open={createOpen}
        onClose={() => { setCreateOpen(false) }}
        onSubmit={handleCreate}
      />

      <MemorySettingsDialog
        t={t}
        open={settingsOpen}
        appearance={appearance}
        physics={physics}
        clientAcls={model.clientAcls}
        clientAnalytics={model.clientAnalytics}
        onClose={() => { setSettingsOpen(false) }}
        onUpdateAppearance={(patch) => { setAppearance(prev => ({ ...prev, ...patch })) }}
        onUpdatePhysics={(patch) => { setPhysics(prev => ({ ...prev, ...patch })) }}
        onReheatGraph={() => { setGraphCmd(prev => ({ seq: (prev?.seq ?? 0) + 1, kind: 'reheat' })) }}
        onSyncWorkspace={handleSyncWorkspace}
        onConsolidate={handleConsolidate}
        onExport={handleExport}
        onSetClientAcl={handleSetClientAcl}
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
  )
}
