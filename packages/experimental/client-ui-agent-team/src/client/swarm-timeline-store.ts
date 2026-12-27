/** Durable full-lifecycle Swarm timeline store backed by `workspaceStore.act('querySwarmTimeline', ...)`. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SwarmTimelineBucket, SwarmTimelinePage } from '@moonweaveai/orsus-experimental-workspace-comms/types'

/** Time-range preset mode for the global Swarm timeline scrubber. */
export type SwarmTimelinePreset = 'live' | '15m' | '1h' | '24h' | '7d' | 'all' | 'custom'

/** Quick zoom preset durations in milliseconds. */
export const TIMELINE_PRESET_DURATIONS_MS: Readonly<Record<'15m' | '1h' | '24h' | '7d', number>> = {
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '24h': 24 * 60 * 60_000,
  '7d': 7 * 24 * 60 * 60_000,
}

export type { SwarmTimelineBucket }

/** Durable Space-scoped wave record returned by `querySwarmTimeline`. */
export interface SwarmHistoryWaveRecord {
  readonly id: string
  readonly spaceId: string
  readonly source: 'collab' | 'team' | 'harness'
  readonly label: string
  readonly status: string
  readonly startedAt: number
  readonly endedAt?: number
  readonly updatedAt: number
  readonly sessionId?: string
  readonly teamId?: string
  readonly threadId?: string
  readonly sourceKind?: 'group' | 'dm' | 'session' | 'task' | 'goal'
  readonly sourceId?: string
  readonly sourceLabel?: string
  readonly mode?: string
  readonly coordinatorAgentId?: string
  readonly summary?: string
  readonly taskIds?: readonly string[]
  readonly memberNames?: readonly string[]
}

/** Durable Space-scoped execution span record returned by `querySwarmTimeline`. */
export interface SwarmHistorySpanRecord {
  readonly id: string
  readonly spaceId: string
  readonly source: 'collab' | 'team' | 'bus' | 'work-run' | 'harness'
  readonly waveId?: string
  readonly parentSpanId?: string
  readonly sessionId?: string
  readonly teamId?: string
  readonly agentId: string
  readonly agentName: string
  readonly kind: 'orchestrator' | 'worker' | 'tool' | 'handoff' | 'synthesis' | 'human' | 'bus' | 'run' | 'insight'
  readonly label: string
  readonly startMs: number
  readonly endMs?: number
  readonly durationMs?: number
  readonly tokenIn: number
  readonly tokenOut: number
  readonly status: 'running' | 'ok' | 'error' | 'waiting' | 'stopped'
  readonly depth: number
}

/** Durable Space-scoped handoff record returned by `querySwarmTimeline`. */
export interface SwarmHistoryHandoffRecord {
  readonly id: string
  readonly spaceId: string
  readonly source: 'team' | 'bus' | 'collab'
  readonly sessionId?: string
  readonly fromAgent: string
  readonly toAgent: string
  readonly timestamp: number
  readonly objective: string
  readonly taskId?: string
  readonly threadId?: string
  readonly hop?: number
  readonly tokenBudget?: number
  readonly compressionRatio?: number
  readonly artifactPaths?: readonly string[]
}

/** Durable Space-scoped state-machine transition record returned by `querySwarmTimeline`. */
export interface SwarmHistoryStateTransitionRecord {
  readonly id: string
  readonly spaceId: string
  readonly source: 'team' | 'collab' | 'harness'
  readonly sessionId?: string
  readonly teamId?: string
  readonly agentName: string
  readonly from: string
  readonly to: string
  readonly timestamp: number
  readonly reason?: string
}

/** Durable Space-scoped task lifecycle record returned by `querySwarmTimeline`. */
export interface SwarmHistoryTaskEventRecord {
  readonly id: string
  readonly spaceId: string
  readonly source: 'team' | 'work'
  readonly sessionId?: string
  readonly taskId: string
  readonly revision: number
  readonly subject: string
  readonly status: string
  readonly ownerId?: string
  readonly blockedBy?: readonly string[]
  readonly writeScopes?: readonly string[]
  readonly timestamp: number
}

/** Wire payload returned inside `{ ok: true, value }` from `querySwarmTimeline`. */
export type SwarmTimelineQueryResult = SwarmTimelinePage<
  SwarmHistoryWaveRecord,
  SwarmHistorySpanRecord,
  SwarmHistoryHandoffRecord,
  SwarmHistoryStateTransitionRecord,
  SwarmHistoryTaskEventRecord
>

/** Reactive timeline state observed by `SwarmPage`. */
export interface SwarmTimelineState {
  readonly connected: boolean
  readonly loading: boolean
  readonly loadingMore: boolean
  readonly error: string | null
  readonly preset: SwarmTimelinePreset
  readonly earliestMs: number | null
  readonly latestMs: number | null
  readonly windowFromMs: number | null
  readonly windowToMs: number | null
  readonly bucketMs: number
  readonly overviewBuckets: readonly SwarmTimelineBucket[]
  readonly windowBuckets: readonly SwarmTimelineBucket[]
  readonly totalWaves: number
  readonly totalSpans: number
  readonly totalHandoffs: number
  readonly totalStateTransitions: number
  readonly totalTaskEvents: number
  readonly waves: readonly SwarmHistoryWaveRecord[]
  readonly spans: readonly SwarmHistorySpanRecord[]
  readonly handoffs: readonly SwarmHistoryHandoffRecord[]
  readonly stateTransitions: readonly SwarmHistoryStateTransitionRecord[]
  readonly taskEvents: readonly SwarmHistoryTaskEventRecord[]
  readonly nextCursor: string | null
  readonly playheadMs: number | null
  readonly playing: boolean
}

/** Empty baseline timeline state before history is fetched. */
export const EMPTY_SWARM_TIMELINE_STATE: SwarmTimelineState = Object.freeze({
  connected: false,
  loading: false,
  loadingMore: false,
  error: null,
  preset: 'live',
  earliestMs: null,
  latestMs: null,
  windowFromMs: null,
  windowToMs: null,
  bucketMs: 60_000,
  overviewBuckets: [],
  windowBuckets: [],
  totalWaves: 0,
  totalSpans: 0,
  totalHandoffs: 0,
  totalStateTransitions: 0,
  totalTaskEvents: 0,
  waves: [],
  spans: [],
  handoffs: [],
  stateTransitions: [],
  taskEvents: [],
  nextCursor: null,
  playheadMs: null,
  playing: false,
})

/** Interactive controls for querying, zooming, scrubbing, and paginating durable Swarm history. */
export interface SwarmTimelineActions {
  /** Coalesce work session updates with team events in live mode. */
  readonly notifyLiveWaveActivity?: () => void
  /** Select a quick zoom preset (`live`, `15m`, `1h`, `24h`, `7d`, `all`). */
  readonly setPreset: (preset: Exclude<SwarmTimelinePreset, 'custom'>) => void
  /** Select a custom `[fromMs, toMs]` historical range from drag, resize handles, or wheel zoom. */
  readonly setRange: (fromMs: number, toMs: number) => void
  /** Move or clear the historical playback cursor without re-querying the backend. */
  readonly setPlayhead: (ms: number | null) => void
  /** Toggle smooth historical playback across the active window. */
  readonly setPlaying: (playing: boolean) => void
  /** Fetch the next cursor page for the active window when `nextCursor !== null`. */
  readonly loadMore: () => Promise<void>
  /** Force a fresh query of the global overview histogram and active window. */
  readonly refresh: () => Promise<void>
}

/** Store + controller returned by {@link createSwarmTimelineController}. */
export interface SwarmTimelineController extends SwarmTimelineActions {
  /** Observable snapshot store for React selector binding. */
  readonly store: SnapshotStore<SwarmTimelineState>
  /** Notify the controller that live Org waves updated so `'live'` mode refreshes incrementally. */
  readonly notifyLiveWaveActivity: () => void
  /** Clear timeline history and reload for a newly selected Space. */
  readonly resetForSpaceSwitch: () => void
  /** Enable or pause queries according to page visibility. */
  readonly setActive?: (active: boolean) => void
  /** Resolve once any currently in-flight timeline query has settled. */
  readonly whenSettled?: () => Promise<void>
}

const BUCKET_STEPS_MS: readonly number[] = [
  1_000,
  5_000,
  15_000,
  30_000,
  60_000,
  5 * 60_000,
  15 * 60_000,
  30 * 60_000,
  3_600_000,
  3 * 3_600_000,
  6 * 3_600_000,
  12 * 3_600_000,
  86_400_000,
]

const DEFAULT_QUERY_LIMIT = 600
const MIN_WINDOW_SPAN_MS = 1_000
const RANGE_DEBOUNCE_MS = 120
const LIVE_INCREMENTAL_COALESCE_MS = 1_000

/**
 * Compute an adaptive LOD bucket width in milliseconds so wide ranges (days/weeks/months) stay
 * O(<=targetBuckets) while zoomed-in intervals expose fine-grained activity density.
 * @param rangeMs - selected time interval duration in milliseconds.
 * @param targetBuckets - approximate desired histogram column count (default `120`).
 * @returns snapped bucket duration in milliseconds.
 */
export function computeAdaptiveBucketMs(rangeMs: number, targetBuckets = 120): number {
  const safeRange = Math.max(1_000, Number.isFinite(rangeMs) ? rangeMs : 60_000)
  const safeTarget = Math.max(12, Math.min(400, Math.floor(targetBuckets)))
  const raw = Math.ceil(safeRange / safeTarget)
  for (const step of BUCKET_STEPS_MS) {
    if (step >= raw) return step
  }
  return Math.ceil(raw / 86_400_000) * 86_400_000
}

function mergeById<T extends { readonly id: string }>(
  existing: readonly T[],
  incoming: readonly T[],
): readonly T[] {
  if (existing.length === 0) return incoming
  if (incoming.length === 0) return existing
  const map = new Map<string, T>()
  for (const item of existing) map.set(item.id, item)
  for (const item of incoming) map.set(item.id, item)
  return [...map.values()]
}

function isTimelineResult(raw: unknown): raw is SwarmTimelineQueryResult {
  if (typeof raw !== 'object' || raw === null) return false
  const rec = raw as Readonly<Record<string, unknown>>
  return typeof rec['bucketMs'] === 'number'
    && Array.isArray(rec['buckets'])
    && Array.isArray(rec['waves'])
    && Array.isArray(rec['spans'])
    && Array.isArray(rec['handoffs'])
    && Array.isArray(rec['stateTransitions'])
    && Array.isArray(rec['taskEvents'])
}

function extractTimelineValue(raw: unknown): SwarmTimelineQueryResult | undefined {
  if (isTimelineResult(raw)) return raw
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Readonly<Record<string, unknown>>
  if (rec['ok'] === true && isTimelineResult(rec['value'])) return rec['value']
  if (rec['status'] === 'applied' && isTimelineResult(rec['value'])) return rec['value']
  return undefined
}

/** Whether every table of a new first page reaches back to the records already loaded, so that none is missing in between. */
function meets(loaded: SwarmTimelineState, page: SwarmTimelineQueryResult): boolean {
  const joined = (older: readonly { readonly id: string }[], newer: readonly { readonly id: string }[]): boolean => {
    if (newer.length < DEFAULT_QUERY_LIMIT) return true
    const known = new Set(older.map(record => record.id))
    return newer.some(record => known.has(record.id))
  }
  return joined(loaded.waves, page.waves) && joined(loaded.spans, page.spans) && joined(loaded.handoffs, page.handoffs)
    && joined(loaded.stateTransitions, page.stateTransitions) && joined(loaded.taskEvents, page.taskEvents)
}

/** What a refused query says, for the page to show that history is missing. */
function refusalOf(raw: unknown): string {
  const error = typeof raw === 'object' && raw !== null ? (raw as Readonly<Record<string, unknown>>)['error'] : undefined
  const message = typeof error === 'object' && error !== null ? (error as Readonly<Record<string, unknown>>)['message'] : error
  return typeof message === 'string' && message !== '' ? message : 'querySwarmTimeline was refused'
}

interface DuckWorkspaceStoreWithAct {
  act?(action: string, input: Readonly<Record<string, unknown>>): Promise<unknown>
}

/** Options configuring {@link createSwarmTimelineController}. */
export interface SwarmTimelineControllerOptions {
  /** Wait until `setActive(true)` before issuing the initial `querySwarmTimeline` request. */
  readonly lazy?: boolean
}

/**
 * Create a reactive full-lifecycle Swarm timeline controller wired to `ctx.workspaceStore`'s
 * `querySwarmTimeline` action (without adding a hard static Cordis dependency).
 * @param ctx - Client Cordis context.
 * @param options - Optional lazy activation flag for visibility-gated pages.
 * @returns {@link SwarmTimelineController} managing durable history queries, LOD buckets, zoom presets, and playhead state.
 */
export function createSwarmTimelineController(
  ctx: ClientContext,
  options?: SwarmTimelineControllerOptions,
): SwarmTimelineController {
  const store = createSnapshotStore<SwarmTimelineState>(EMPTY_SWARM_TIMELINE_STATE)
  let activeAct: ((action: string, input: Readonly<Record<string, unknown>>) => Promise<unknown>) | null = null
  let isPageActive = options?.lazy !== true
  let requestSeq = 0
  let rangeDebounceTimer: ReturnType<typeof setTimeout> | undefined
  let liveRefreshTimer: ReturnType<typeof setTimeout> | undefined
  let lastLiveRefreshAt = 0
  let inFlightQuery: Promise<void> = Promise.resolve()
  /** Set while the shown window holds pages loaded with `loadMore`. */
  let hasOlderPages = false

  const clearTimers = (): void => {
    if (rangeDebounceTimer !== undefined) {
      clearTimeout(rangeDebounceTimer)
      rangeDebounceTimer = undefined
    }
    if (liveRefreshTimer !== undefined) {
      clearTimeout(liveRefreshTimer)
      liveRefreshTimer = undefined
    }
  }

  const runQuery = (params: {
    readonly fromMs?: number
    readonly toMs?: number
    readonly bucketMs?: number
    readonly cursor?: string
    readonly append?: boolean
    readonly updateOverview?: boolean
  }): Promise<void> => {
    const act = activeAct
    if (act === null) return Promise.resolve()
    const seq = ++requestSeq
    const append = params.append === true
    if (!append && params.fromMs === undefined && params.toMs === undefined) {
      lastLiveRefreshAt = Date.now()
    }
    store.set({
      ...store.getSnapshot(),
      connected: true,
      loading: !append,
      loadingMore: append,
      error: null,
    })

    const task = (async (): Promise<void> => {
      try {
        const payload: Record<string, unknown> = {
          limit: DEFAULT_QUERY_LIMIT,
          // The first page holds the newest records, and `loadMore` goes back in time.
          order: 'newest',
        }
        if (params.fromMs !== undefined) payload['fromMs'] = Math.floor(params.fromMs)
        if (params.toMs !== undefined) payload['toMs'] = Math.floor(params.toMs)
        if (params.bucketMs !== undefined) payload['bucketMs'] = Math.max(1_000, Math.floor(params.bucketMs))
        if (params.cursor !== undefined) payload['cursor'] = params.cursor

        const raw = await act('querySwarmTimeline', payload)
        if (seq !== requestSeq) return
        const result = extractTimelineValue(raw)
        if (result === undefined) {
          store.set({
            ...store.getSnapshot(),
            loading: false,
            loadingMore: false,
            error: refusalOf(raw),
          })
          return
        }

        const prev = store.getSnapshot()
        // A refresh brings the newest page of the same window; pages loaded by hand before it stay while the two meet.
        const keepsOlder = append || (hasOlderPages && meets(prev, result))
        hasOlderPages = keepsOlder
        const isFullHistoryResponse = params.fromMs === undefined && params.toMs === undefined
        const overviewBuckets = (isFullHistoryResponse || params.updateOverview === true || prev.overviewBuckets.length === 0)
          ? result.buckets
          : prev.overviewBuckets

        const windowFromMs = params.fromMs ?? result.windowFromMs ?? result.earliestMs
        const windowToMs = params.toMs ?? result.windowToMs ?? result.latestMs

        store.set({
          ...prev,
          connected: true,
          loading: false,
          loadingMore: false,
          error: null,
          earliestMs: result.earliestMs,
          latestMs: result.latestMs,
          windowFromMs,
          windowToMs,
          bucketMs: result.bucketMs,
          overviewBuckets,
          windowBuckets: result.buckets,
          totalWaves: result.totalWaves,
          totalSpans: result.totalSpans,
          totalHandoffs: result.totalHandoffs,
          totalStateTransitions: result.totalStateTransitions,
          totalTaskEvents: result.totalTaskEvents,
          waves: keepsOlder ? mergeById(prev.waves, result.waves) : result.waves,
          spans: keepsOlder ? mergeById(prev.spans, result.spans) : result.spans,
          handoffs: keepsOlder ? mergeById(prev.handoffs, result.handoffs) : result.handoffs,
          stateTransitions: keepsOlder ? mergeById(prev.stateTransitions, result.stateTransitions) : result.stateTransitions,
          taskEvents: keepsOlder ? mergeById(prev.taskEvents, result.taskEvents) : result.taskEvents,
          nextCursor: keepsOlder && !append ? prev.nextCursor : result.nextCursor,
        })
      } catch (error) {
        if (seq !== requestSeq) return
        const message = error instanceof Error ? error.message : String(error)
        store.set({
          ...store.getSnapshot(),
          loading: false,
          loadingMore: false,
          error: message,
        })
      }
    })()
    inFlightQuery = task
    return task
  }

  const refreshOverviewAndWindow = async (): Promise<void> => {
    const state = store.getSnapshot()
    if (state.preset === 'live' || state.preset === 'all') {
      await runQuery({ updateOverview: true })
      return
    }
    if (state.windowFromMs !== null && state.windowToMs !== null) {
      const rangeMs = Math.max(MIN_WINDOW_SPAN_MS, state.windowToMs - state.windowFromMs)
      await runQuery({
        fromMs: state.windowFromMs,
        toMs: state.windowToMs,
        bucketMs: computeAdaptiveBucketMs(rangeMs),
      })
      return
    }
    await runQuery({ updateOverview: true })
  }

  const setPreset = (preset: Exclude<SwarmTimelinePreset, 'custom'>): void => {
    clearTimers()
    hasOlderPages = false
    const current = store.getSnapshot()
    if (preset === 'live') {
      store.set({
        ...current,
        preset: 'live',
        playheadMs: null,
        playing: false,
      })
      void runQuery({ updateOverview: true })
      return
    }
    if (preset === 'all') {
      store.set({
        ...current,
        preset: 'all',
        windowFromMs: current.earliestMs,
        windowToMs: current.latestMs,
        playheadMs: null,
        playing: false,
      })
      void runQuery({ updateOverview: true })
      return
    }
    const durationMs = TIMELINE_PRESET_DURATIONS_MS[preset]
    const anchorEnd = Math.max(current.latestMs ?? Date.now(), current.earliestMs ?? 0)
    const rawFrom = anchorEnd - durationMs
    const fromMs = current.earliestMs !== null ? Math.max(current.earliestMs, rawFrom) : Math.max(0, rawFrom)
    const toMs = Math.max(fromMs + MIN_WINDOW_SPAN_MS, anchorEnd)
    store.set({
      ...current,
      preset,
      windowFromMs: fromMs,
      windowToMs: toMs,
      playheadMs: null,
      playing: false,
    })
    void runQuery({
      fromMs,
      toMs,
      bucketMs: computeAdaptiveBucketMs(toMs - fromMs),
    })
  }

  const setRange = (rawFromMs: number, rawToMs: number): void => {
    hasOlderPages = false
    // An answer for the window before this one must not land in the new one.
    requestSeq += 1
    const current = store.getSnapshot()
    let fromMs = Math.min(rawFromMs, rawToMs)
    let toMs = Math.max(rawFromMs, rawToMs)
    if (current.earliestMs !== null && current.latestMs !== null) {
      const minBound = current.earliestMs
      const maxBound = Math.max(current.earliestMs + MIN_WINDOW_SPAN_MS, current.latestMs)
      fromMs = Math.max(minBound, Math.min(maxBound - MIN_WINDOW_SPAN_MS, fromMs))
      toMs = Math.max(fromMs + MIN_WINDOW_SPAN_MS, Math.min(maxBound, toMs))
    } else if (toMs - fromMs < MIN_WINDOW_SPAN_MS) {
      toMs = fromMs + MIN_WINDOW_SPAN_MS
    }
    const nextPlayhead = current.playheadMs === null
      ? null
      : Math.max(fromMs, Math.min(toMs, current.playheadMs))
    store.set({
      ...current,
      preset: 'custom',
      windowFromMs: fromMs,
      windowToMs: toMs,
      playheadMs: nextPlayhead,
      playing: false,
      loading: false,
      loadingMore: false,
    })
    if (rangeDebounceTimer !== undefined) clearTimeout(rangeDebounceTimer)
    rangeDebounceTimer = setTimeout(() => {
      rangeDebounceTimer = undefined
      void runQuery({
        fromMs,
        toMs,
        bucketMs: computeAdaptiveBucketMs(toMs - fromMs),
      })
    }, RANGE_DEBOUNCE_MS)
  }

  const setPlayhead = (ms: number | null): void => {
    const current = store.getSnapshot()
    if (ms === null) {
      if (current.playheadMs === null && !current.playing) return
      store.set({ ...current, playheadMs: null, playing: false })
      return
    }
    const minBound = current.windowFromMs ?? current.earliestMs ?? ms
    const maxBound = current.windowToMs ?? current.latestMs ?? ms
    const clamped = Math.max(minBound, Math.min(maxBound, Math.round(ms)))
    if (current.playheadMs === clamped) return
    store.set({
      ...current,
      preset: current.preset === 'live' ? 'all' : current.preset,
      windowFromMs: current.windowFromMs ?? current.earliestMs,
      windowToMs: current.windowToMs ?? current.latestMs,
      playheadMs: clamped,
    })
  }

  const setPlaying = (playing: boolean): void => {
    const current = store.getSnapshot()
    if (!playing) {
      if (!current.playing) return
      store.set({ ...current, playing: false })
      return
    }
    const fromMs = current.windowFromMs ?? current.earliestMs
    const toMs = current.windowToMs ?? current.latestMs
    if (fromMs === null || toMs === null || toMs <= fromMs) return
    const startPlayhead = current.playheadMs === null || current.playheadMs >= toMs
      ? fromMs
      : Math.max(fromMs, current.playheadMs)
    store.set({
      ...current,
      preset: current.preset === 'live' ? 'all' : current.preset,
      windowFromMs: fromMs,
      windowToMs: toMs,
      playheadMs: startPlayhead,
      playing: true,
    })
  }

  const loadMore = async (): Promise<void> => {
    const current = store.getSnapshot()
    // While a new range waits for its first page, the cursor still belongs to the old one.
    if (current.nextCursor === null || current.loading || current.loadingMore || rangeDebounceTimer !== undefined) return
    const isFull = current.preset === 'live' || current.preset === 'all'
    await runQuery({
      ...isFull || current.windowFromMs === null ? {} : { fromMs: current.windowFromMs },
      ...isFull || current.windowToMs === null ? {} : { toMs: current.windowToMs },
      bucketMs: current.bucketMs,
      cursor: current.nextCursor,
      append: true,
    })
  }

  const notifyLiveWaveActivity = (): void => {
    const current = store.getSnapshot()
    if (!isPageActive || activeAct === null || current.preset !== 'live') return
    const now = Date.now()
    // A refresh would drop the answer to a page that is being loaded, so it waits its turn.
    const elapsed = current.loadingMore ? 0 : now - lastLiveRefreshAt
    if (elapsed >= LIVE_INCREMENTAL_COALESCE_MS) {
      lastLiveRefreshAt = now
      void runQuery({ updateOverview: true })
      return
    }
    if (liveRefreshTimer === undefined) {
      liveRefreshTimer = setTimeout(() => {
        liveRefreshTimer = undefined
        notifyLiveWaveActivity()
      }, LIVE_INCREMENTAL_COALESCE_MS - elapsed)
    }
  }

  const resetForSpaceSwitch = (): void => {
    clearTimers()
    hasOlderPages = false
    requestSeq += 1
    store.set({
      ...EMPTY_SWARM_TIMELINE_STATE,
      connected: activeAct !== null,
    })
    if (activeAct !== null && isPageActive) {
      void runQuery({ updateOverview: true })
    }
  }

  const setActive = (active: boolean): void => {
    if (isPageActive === active) return
    isPageActive = active
    if (!active) {
      clearTimers()
      requestSeq += 1
      // The answer on its way is not read any more, so nothing may keep waiting for it.
      const snap = store.getSnapshot()
      if (snap.playing || snap.loading || snap.loadingMore) store.set({ ...snap, playing: false, loading: false, loadingMore: false })
      return
    }
    if (activeAct !== null) void refreshOverviewAndWindow()
  }

  ctx.inject(['workspaceStore' as never], (scope) => {
    const ws = (scope as { get?: (name: string) => DuckWorkspaceStoreWithAct | undefined }).get?.('workspaceStore')
    if (ws === undefined || typeof ws.act !== 'function') return
    const boundAct = ws.act.bind(ws)
    scope.effect(() => {
      activeAct = boundAct
      store.set({ ...store.getSnapshot(), connected: true })
      if (isPageActive) void runQuery({ updateOverview: true })
      return () => {
        clearTimers()
        requestSeq += 1
        hasOlderPages = false
        activeAct = null
        store.set(EMPTY_SWARM_TIMELINE_STATE)
      }
    }, 'client-ui-agent-team: swarm timeline history bridge')
  })

  const whenSettled = async (): Promise<void> => {
    let pending = inFlightQuery
    await pending
    while (pending !== inFlightQuery) {
      pending = inFlightQuery
      await pending
    }
  }

  return {
    store,
    setPreset,
    setRange,
    setPlayhead,
    setPlaying,
    loadMore,
    refresh: refreshOverviewAndWindow,
    notifyLiveWaveActivity,
    resetForSpaceSwitch,
    setActive,
    whenSettled,
  }
}
