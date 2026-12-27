/**
 * Single shared controller and visibility-scoped store for the Agent cluster page.
 * Reads `workspaceStore` kinds (`run`, `task`, `inbox`, org entities), `remote.residentProfile`
 * (`listRoster`, `agentActivity`), `remote.harnessFleet`, and `querySwarmTimeline` only while
 * the page is visible, cancelling in-flight requests via `AbortSignal` when hidden or closed.
 */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { SwarmTrace, SwarmWorkSearch, SwarmWorkSet } from './work-types.ts'
import {
  EMPTY_HARNESS_FLEET_STATE,
  type HarnessFleetDescriptor,
  type HarnessFleetState,
  followFleetStream,
  type HarnessFleetStreamEvent,
  type HarnessFleetWireSnapshot,
} from './harness-fleet-store.ts'
import {
  DEFAULT_OBSERVATORY_SCOPE,
  EMPTY_ORG_SNAPSHOT,
  EMPTY_SWARM_SPACE_SCOPE,
  flushOrgSnapshotStore,
  type OrgSnapshot,
  type SwarmSpaceScope,
} from './org-swarm-store.ts'
import {
  EMPTY_SWARM_TIMELINE_STATE,
  type SwarmTimelineController,
  type SwarmTimelineState,
} from './swarm-timeline-store.ts'
import {
  createClusterMutationHandlers,
  type ClusterActFailure,
  type ClusterRemoteBag,
  type ClusterWorkspaceAct,
} from './cluster-actions.ts'
import type {
  ClusterAgentActivity,
  ClusterAgentItem,
  ClusterDetailsSection,
  ClusterPageActions,
  ClusterPageState,
  ClusterPrimaryTab,
  ClusterRosterSnapshot,
  ClusterTab,
  ClusterZoomWindow,
} from './cluster-types.ts'

const PAGE_KINDS = ['person', 'team', 'role', 'session', 'group', 'run', 'goal', 'task', 'project', 'inbox', 'block'] as const
/** Events that arrive within this time are answered by one read of the work set. */
const WORK_EVENT_MS = 500
/** Pause before the next batch of older Session logs is asked for. */
const WORK_FILL_MS = 100
const ZOOM_ORDER: readonly ClusterZoomWindow[] = ['15m', '1h', '4h', '24h']

interface DuckKindSlice {
  readonly status?: string
  readonly error?: { readonly message?: string }
}

interface DuckWorkspaceSnapshot {
  readonly link?: string
  readonly linkError?: { readonly message?: string }
  readonly kinds: Readonly<Record<string, DuckKindSlice | undefined>>
}

interface DuckWorkspaceStore extends ClusterWorkspaceAct {
  getSnapshot(): DuckWorkspaceSnapshot
  subscribe(listener: () => void): () => void
}

interface DuckSpaceAccess {
  getSnapshot(): {
    readonly spaceId?: string | null
    readonly unbound?: boolean
    readonly signal?: AbortSignal
  }
  subscribe?(listener: () => void): () => void
}

interface DuckSessionsService {
  readonly list?: {
    getSnapshot(): { readonly phase?: string }
    subscribe?(listener: () => void): () => void
  }
  refresh?(): Promise<void>
}

interface CachedSpaceBatch {
  readonly org: OrgSnapshot
  readonly roster: ClusterRosterSnapshot | null
  readonly activities: readonly ClusterAgentActivity[]
  readonly timeline: SwarmTimelineState
}

type RemoteEnvelope<T> =
  | T
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly message?: string | undefined } }

function unwrapEnvelope<T>(raw: RemoteEnvelope<T>): T {
  if (typeof raw === 'object' && raw !== null && 'ok' in raw) {
    if (raw.ok) return raw.value
    throw new Error(raw.error.message ?? 'Remote request failed')
  }
  return raw
}

const brandedActivities = new WeakMap<readonly kit.LiveActivity[], readonly ClusterAgentActivity[]>()

/** The pushed activities, or undefined without a frame. One frame always gives the same list. */
function liveActivities(): readonly ClusterAgentActivity[] | undefined {
  const live = kit.getLiveWork()?.activities
  if (live === undefined) return undefined
  const held = brandedActivities.get(live)
  if (held !== undefined) return held
  // The shared store keeps ids as plain text; these are the Session ids of the Host's frame.
  const activities = live.map(({ sessionId, ...activity }) => (
    sessionId === undefined ? activity : { ...activity, sessionId: SessionId(sessionId) }
  ))
  brandedActivities.set(live, activities)
  return activities
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && error.name === 'AbortError')
}

/**
 * Map any current or legacy tab token into its primary tab and optional `Details` section.
 * @param raw - Primary or legacy tab name.
 * @returns Resolved primary tab and optional `Details` section.
 */
export function resolveClusterTabTarget(raw: ClusterTab): {
  readonly tab: ClusterPrimaryTab
  readonly details?: ClusterDetailsSection
} {
  switch (raw) {
    case 'live':
    case 'lanes': return { tab: 'live' }
    case 'map':
    case 'crew':
    case 'org': return { tab: 'map' }
    case 'queue': return { tab: 'queue' }
    case 'state':
    case 'detail': return { tab: 'live', details: 'trace' }
    case 'memory': return { tab: 'live', details: 'context' }
  }
}

/** Baseline state before the Agent cluster page mounts. */
export const INITIAL_CLUSTER_PAGE_STATE: ClusterPageState = Object.freeze({
  visible: false,
  loading: false,
  error: null,
  offline: false,
  readOnly: false,
  tab: 'live',
  zoomWindow: '1h',
  statusFilter: 'all',
  selectedAgentId: null,
  detailsSection: null,
  showAllFinished: false,
  work: null,
  workFailed: false,
  search: null,
  traces: {},
  queueOrder: [],
  scope: DEFAULT_OBSERVATORY_SCOPE,
  spaceScope: EMPTY_SWARM_SPACE_SCOPE,
  org: EMPTY_ORG_SNAPSHOT,
  roster: null,
  activities: [],
  fleet: EMPTY_HARNESS_FLEET_STATE,
  timeline: EMPTY_SWARM_TIMELINE_STATE,
})

/** Dependencies connecting {@link createClusterPageController} to sibling plugin handles. */
export interface ClusterControllerDeps {
  readonly orgStore: SnapshotStore<OrgSnapshot>
  readonly spaceScopeStore: SnapshotStore<SwarmSpaceScope>
  readonly timeline: SwarmTimelineController
  readonly createSwarmSession: (options?: { readonly teamId?: string; readonly agentIds?: readonly string[] }) => Promise<SessionId | void>
  readonly openSession: (leadId: SessionId, memberId?: SessionId) => void
  /** Text for an action the workspace refused. */
  readonly refusedText: (result: ClusterActFailure) => string
  readonly openOrgPage: () => void
  readonly configureAgent: (residentId: string) => void
  readonly adoptAgent: (agent: ClusterAgentItem) => Promise<void>
  readonly navigateSource: (sourceKind: 'session' | 'group' | 'task' | 'goal', sourceId: string) => void
}

/** Bundle returned by {@link createClusterPageController}. */
export interface ClusterPageController {
  readonly store: SnapshotStore<ClusterPageState>
  readonly actions: ClusterPageActions
  readonly resetForSpaceSwitch: () => void
  /**
   * Show a failure that happened outside the page, also when the page only opens now.
   * @param message - what went wrong.
   */
  readonly showFailure: (message: string) => void
}

function computeWorkspaceFlags(ws: DuckWorkspaceStore | undefined, org: OrgSnapshot, roster: ClusterRosterSnapshot | null) {
  const snap = ws?.getSnapshot()
  const offline = snap !== undefined && (snap.link === 'closed' || snap.link === 'reconnecting')
  const personKind = snap?.kinds['person']
  const taskKind = snap?.kinds['task']
  const wsError = snap?.linkError?.message ?? personKind?.error?.message ?? taskKind?.error?.message ?? null
  const readOnly = org.people.some(p => p.self === true && p.spaceRole === 'guest')
    || (roster !== null && !roster.canManage && org.people.some(p => p.self === true && p.spaceRole === 'viewer'))
  return { offline, readOnly, wsError }
}

function spaceKeyOf(spaceId: string | null): string {
  return spaceId ?? '$default'
}

/**
 * Create the visibility-gated shared page controller and store for `SwarmPage`.
 * @param ctx - Client Cordis context.
 * @param deps - Shared Org, Space, Timeline, and navigation callbacks.
 * @returns Reactive store, action callbacks, and Space-switch reset hook.
 */
export function createClusterPageController(ctx: ClientContext, deps: ClusterControllerDeps): ClusterPageController {
  const store = createSnapshotStore<ClusterPageState>({
    ...INITIAL_CLUSTER_PAGE_STATE,
    loading: true,
    org: deps.orgStore.getSnapshot(),
    spaceScope: deps.spaceScopeStore.getSnapshot(),
    timeline: deps.timeline.store.getSnapshot(),
  })

  const getWs = (): DuckWorkspaceStore | undefined => kit.optionalService(ctx, 'workspaceStore') as DuckWorkspaceStore | undefined
  const getAccess = (): DuckSpaceAccess | undefined => kit.optionalService(ctx, 'uiSpaceMemberAccess') as DuckSpaceAccess | undefined
  type SpaceMembers = { getSnapshot(): { readonly spaceId?: string | null } }
  const getMembers = (): SpaceMembers | undefined => kit.optionalService(ctx, 'uiSpaceMembers') as SpaceMembers | undefined
  const getSessions = (): DuckSessionsService | undefined => kit.optionalService(ctx, 'sessions') as DuckSessionsService | undefined

  const readAccessSpaceId = (): string | null | undefined =>
    getAccess()?.getSnapshot().spaceId ?? getMembers()?.getSnapshot().spaceId

  const isAccessUnbound = (): boolean => {
    const snap = getAccess()?.getSnapshot()
    return snap?.unbound === true && snap.signal === undefined
  }

  let mountedCount = 0
  let activeAbort: AbortController | null = null
  let watchedSignal: AbortSignal | null = null
  let activityRefreshTimer: ReturnType<typeof setTimeout> | undefined
  let inFlightBatchCount = 0
  let hasAnySettledBatch = false
  const settledSpaces = new Map<string, CachedSpaceBatch>()
  let currentSpaceKey = spaceKeyOf(deps.spaceScopeStore.getSnapshot().activeSpaceId)
  let lastAccessSpaceId = readAccessSpaceId()

  // Each Remote namespace is a service of its own; an absent one leaves its part of the page out.
  const getRemotes = (): ClusterRemoteBag => {
    const read = <K extends keyof ClusterRemoteBag>(key: K): ClusterRemoteBag[K] =>
      kit.optionalService(ctx, `remote.${key}`) as ClusterRemoteBag[K]
    return { residentProfile: read('residentProfile'), harnessFleet: read('harnessFleet'), userQuestions: read('userQuestions') }
  }
  const patch = (partial: Partial<ClusterPageState>): void => { store.set({ ...store.getSnapshot(), ...partial }) }

  const snapshotSpaceCache = (key: string): void => {
    if (!settledSpaces.has(key)) return
    const cur = store.getSnapshot()
    settledSpaces.set(key, { org: cur.org, roster: cur.roster, activities: cur.activities, timeline: cur.timeline })
  }

  const isLocalHeldDataAvailable = (remoteLeaseSwitched: boolean): boolean => {
    if (remoteLeaseSwitched || !hasAnySettledBatch) return false
    const wsSnap = getWs()?.getSnapshot()
    if (wsSnap !== undefined && (wsSnap.link === 'idle' || wsSnap.link === 'connecting')) return false
    const cur = store.getSnapshot()
    return cur.org.people.length > 0 || cur.roster !== null
  }

  const syncMirrors = (): void => {
    const spaceScope = deps.spaceScopeStore.getSnapshot()
    const nextKey = spaceKeyOf(spaceScope.activeSpaceId)
    if (nextKey !== currentSpaceKey) {
      snapshotSpaceCache(currentSpaceKey)
      const nextAccessSpaceId = readAccessSpaceId()
      const remoteLeaseSwitched = nextAccessSpaceId !== undefined
        && lastAccessSpaceId !== undefined
        && nextAccessSpaceId !== lastAccessSpaceId
      const defaultBatch = !remoteLeaseSwitched && currentSpaceKey === '$default'
        ? settledSpaces.get('$default')
        : undefined
      if (defaultBatch !== undefined && !settledSpaces.has(nextKey)) {
        settledSpaces.set(nextKey, defaultBatch)
      } else if (!settledSpaces.has(nextKey) && isLocalHeldDataAvailable(remoteLeaseSwitched)) {
        const cur = store.getSnapshot()
        settledSpaces.set(nextKey, {
          org: deps.orgStore.getSnapshot(),
          roster: cur.roster,
          activities: cur.activities,
          timeline: deps.timeline.store.getSnapshot(),
        })
      }
      currentSpaceKey = nextKey
      lastAccessSpaceId = nextAccessSpaceId
    }
    const isSettled = settledSpaces.has(currentSpaceKey)
    if (!isSettled && inFlightBatchCount > 0) return
    const cur = store.getSnapshot()
    if (!isSettled) {
      const flags = computeWorkspaceFlags(getWs(), EMPTY_ORG_SNAPSHOT, null)
      store.set({
        ...cur,
        org: EMPTY_ORG_SNAPSHOT,
        spaceScope,
        timeline: EMPTY_SWARM_TIMELINE_STATE,
        roster: null,
        activities: [],
        loading: true,
        offline: flags.offline,
        readOnly: false,
        error: null,
      })
      return
    }
    const org = deps.orgStore.getSnapshot()
    const rawTimeline = deps.timeline.store.getSnapshot()
    const timeline = rawTimeline.loading && cur.timeline.spans.length > 0 && rawTimeline.spans.length === 0
      ? cur.timeline
      : rawTimeline
    const flags = computeWorkspaceFlags(getWs(), org, cur.roster)
    store.set({
      ...cur,
      org,
      spaceScope,
      timeline,
      loading: false,
      offline: flags.offline,
      readOnly: flags.readOnly,
      error: flags.wsError ?? cur.error,
    })
  }

  const applyFleet = (wire: HarnessFleetWireSnapshot, prev: HarnessFleetState): HarnessFleetState => ({
    ...prev, connected: true, loading: false, runs: wire.runs, fanOuts: wire.fanOuts, budget: wire.budget,
    harnesses: wire.harnesses.length > 0 ? wire.harnesses : prev.harnesses,
    ...(wire.pendingApprovals === undefined ? {} : { pendingApprovals: wire.pendingApprovals }),
    ...(wire.defaultCwd === undefined ? {} : { defaultCwd: wire.defaultCwd }),
    ...(wire.workspaces === undefined ? {} : { workspaces: wire.workspaces }),
  })

  const waitForWorkspaceStore = (signal: AbortSignal): Promise<DuckWorkspaceStore | undefined> => {
    const existing = getWs()
    if (existing !== undefined) return Promise.resolve(existing)
    if (kit.optionalService(ctx, 'remote.workspace') === undefined || isAccessUnbound() || signal.aborted) {
      return Promise.resolve(undefined)
    }
    return new Promise<DuckWorkspaceStore | undefined>((resolve) => {
      let done = false
      const cleanups: (() => void)[] = []
      const finish = (ws: DuckWorkspaceStore | undefined): void => {
        if (done) return
        done = true
        while (cleanups.length > 0) cleanups.pop()?.()
        resolve(ws)
      }
      const onAbort = (): void => { finish(undefined) }
      signal.addEventListener('abort', onAbort, { once: true })
      cleanups.push(() => { signal.removeEventListener('abort', onAbort) })
      const stopAccess = getAccess()?.subscribe?.(() => {
        if (isAccessUnbound()) finish(undefined)
      })
      if (stopAccess !== undefined) cleanups.push(stopAccess)
      ctx.inject(['workspaceStore' as never], () => { finish(getWs()) })
    })
  }

  const loadWorkspaceKinds = async (ws: DuckWorkspaceStore, signal: AbortSignal): Promise<void> => {
    const isAborted = (): boolean => signal.aborted
    const load = typeof ws.load === 'function' ? ws.load.bind(ws) : undefined
    if (load !== undefined) {
      await Promise.allSettled(PAGE_KINDS.map(kind => load(kind)))
    }
    if (isAborted()) return
    const isAttaching = (): boolean => {
      const link = ws.getSnapshot().link
      return (link === 'idle' || link === 'connecting') && !isAccessUnbound()
    }
    if (isAttaching()) {
      await new Promise<void>((resolve) => {
        let done = false
        const cleanups: (() => void)[] = []
        const finish = (): void => {
          if (done) return
          done = true
          while (cleanups.length > 0) cleanups.pop()?.()
          resolve()
        }
        signal.addEventListener('abort', finish, { once: true })
        cleanups.push(() => { signal.removeEventListener('abort', finish) })
        cleanups.push(ws.subscribe(() => { if (!isAttaching()) finish() }))
        const stopAccess = getAccess()?.subscribe?.(() => { if (!isAttaching()) finish() })
        if (stopAccess !== undefined) cleanups.push(stopAccess)
        if (!isAttaching()) finish()
      })
    }
    if (isAborted() || load === undefined || ws.getSnapshot().link !== 'live') return
    const snap = ws.getSnapshot()
    const unsettled = PAGE_KINDS.filter((kind) => {
      const status = snap.kinds[kind]?.status
      return status !== 'ready' && status !== 'error'
    })
    if (unsettled.length > 0) {
      await Promise.allSettled(unsettled.map(kind => load(kind)))
    }
  }

  /** A failure from outside the page that the next finished batch must not clear. */
  let failureToShow: string | null = null
  // Frames that arrive during the first batch; they are newer than the batch and apply right after it.
  let heldFrames: HarnessFleetStreamEvent[] = []
  const applyFrame = (frame: HarnessFleetStreamEvent): void => {
    scheduleWork()
    const { fleet } = store.getSnapshot()
    if (frame.kind === 'snapshot') patch({ fleet: applyFleet(frame.snapshot, fleet) })
    else if (frame.kind === 'approvals') patch({ fleet: { ...fleet, pendingApprovals: frame.pendingApprovals } })
  }

  const startFleetStream = (hf: NonNullable<ClusterRemoteBag['harnessFleet']>, signal: AbortSignal): void => {
    if (typeof hf.watchFleet !== 'function' || watchedSignal === signal) return
    watchedSignal = signal
    heldFrames = []
    void followFleetStream(() => hf.watchFleet?.(signal), signal, {
      frame: (frame) => {
        if (store.getSnapshot().loading) heldFrames.push(frame)
        else applyFrame(frame)
      },
    })
  }

  const fetchVisibleData = async (signal: AbortSignal): Promise<void> => {
    const batchSpaceKey = currentSpaceKey
    const isInitialBatch = !settledSpaces.has(batchSpaceKey)
    if (isInitialBatch && !store.getSnapshot().loading) {
      const flags = computeWorkspaceFlags(getWs(), deps.orgStore.getSnapshot(), store.getSnapshot().roster)
      patch({ loading: true, error: null, offline: flags.offline, readOnly: flags.readOnly })
    }

    inFlightBatchCount += 1
    try {
      const remotes = getRemotes()
      const errors: string[] = []

      const wsTask = (async (): Promise<void> => {
        const ws = await waitForWorkspaceStore(signal)
        if (ws !== undefined && !signal.aborted) {
          await loadWorkspaceKinds(ws, signal)
        }
      })()

      const sessionsSvc = getSessions()
      const sessionsTask: Promise<boolean> = sessionsSvc?.list === undefined
        ? Promise.resolve(false)
        : sessionsSvc.list.getSnapshot().phase === 'pending' && typeof sessionsSvc.refresh === 'function'
          ? sessionsSvc.refresh().then(() => true, () => true)
          : Promise.resolve(true)

      const timelineTask: Promise<void> = typeof deps.timeline.whenSettled === 'function'
        ? deps.timeline.whenSettled().then(() => undefined, () => undefined)
        : Promise.resolve()

      const residentTask: Promise<{
        readonly roster?: ClusterRosterSnapshot
        readonly activities?: readonly ClusterAgentActivity[]
      }> = remotes.residentProfile === undefined
        ? Promise.resolve({})
        : (async () => {
          const rp = remotes.residentProfile
          if (rp === undefined) return {}
          // The pushed frame already holds the activities; the Host is asked only while there is none.
          const [resR, resA] = await Promise.allSettled([
            rp.listRoster(signal), liveActivities() ?? rp.agentActivity(signal),
          ])
          if (signal.aborted) return {}
          let roster: ClusterRosterSnapshot | undefined
          let activities: readonly ClusterAgentActivity[] | undefined
          if (resR.status === 'fulfilled') {
            try {
              roster = unwrapEnvelope<ClusterRosterSnapshot>(resR.value)
            } catch (err: unknown) {
              if (!isAbortError(err, signal)) errors.push(err instanceof Error ? err.message : String(err))
            }
          } else if (!isAbortError(resR.reason, signal)) {
            errors.push(resR.reason instanceof Error ? resR.reason.message : String(resR.reason))
          }
          if (resA.status === 'fulfilled') {
            try {
              activities = unwrapEnvelope<readonly ClusterAgentActivity[]>(resA.value)
            } catch (err: unknown) {
              if (!isAbortError(err, signal)) errors.push(err instanceof Error ? err.message : String(err))
            }
          } else if (!isAbortError(resA.reason, signal)) {
            errors.push(resA.reason instanceof Error ? resA.reason.message : String(resA.reason))
          }
          return {
            ...(roster === undefined ? {} : { roster }),
            ...(activities === undefined ? {} : { activities }),
          }
        })()

      const fleetTask: Promise<HarnessFleetState | undefined> = remotes.harnessFleet === undefined
        ? Promise.resolve(undefined)
        : (async () => {
          const hf = remotes.harnessFleet
          if (hf === undefined) return undefined
          startFleetStream(hf, signal)
          const [resRuns, resH] = await Promise.allSettled([hf.listRuns(signal), hf.listHarnesses(signal)])
          if (signal.aborted) return undefined
          const prevFleet = store.getSnapshot().fleet
          let runsSnap: HarnessFleetWireSnapshot | undefined
          let harnesses: readonly HarnessFleetDescriptor[] | undefined
          let fleetErr: string | null = null
          if (resRuns.status === 'fulfilled') {
            try {
              runsSnap = unwrapEnvelope<HarnessFleetWireSnapshot>(resRuns.value)
            } catch (err: unknown) {
              if (!isAbortError(err, signal)) fleetErr = err instanceof Error ? err.message : String(err)
            }
          } else if (!isAbortError(resRuns.reason, signal)) {
            fleetErr = resRuns.reason instanceof Error ? resRuns.reason.message : String(resRuns.reason)
          }
          if (resH.status === 'fulfilled') {
            try {
              harnesses = unwrapEnvelope<readonly HarnessFleetDescriptor[]>(resH.value)
            } catch (err: unknown) {
              if (!isAbortError(err, signal)) fleetErr ??= err instanceof Error ? err.message : String(err)
            }
          } else if (!isAbortError(resH.reason, signal)) {
            fleetErr ??= resH.reason instanceof Error ? resH.reason.message : String(resH.reason)
          }
          if (runsSnap !== undefined) {
            const merged = applyFleet({ ...runsSnap, harnesses: harnesses ?? runsSnap.harnesses }, prevFleet)
            return fleetErr === null ? merged : { ...merged, error: fleetErr }
          }
          return {
            ...prevFleet,
            loading: false,
            ...(harnesses === undefined || harnesses.length === 0 ? {} : { harnesses }),
            error: fleetErr,
          }
        })()

      // The work set belongs to the first paint: the page shows no number before the Host has answered.
      const workTask = wsTask.then(() => signal.aborted ? undefined : readWork())
      const [, sessionsSettled, , residentResult, nextFleet] = await Promise.all([
        workTask,
        sessionsTask,
        timelineTask,
        residentTask,
        fleetTask,
      ])
      if (!signal.aborted && typeof deps.timeline.whenSettled === 'function') {
        await deps.timeline.whenSettled().then(() => undefined, () => undefined)
      }
      if (signal.aborted) return

      flushOrgSnapshotStore(deps.orgStore)
      const org = deps.orgStore.getSnapshot()
      const spaceScope = deps.spaceScopeStore.getSnapshot()
      const cur = store.getSnapshot()
      const roster = residentResult.roster ?? cur.roster
      const activities = liveActivities() ?? residentResult.activities ?? cur.activities
      const fleet = nextFleet ?? cur.fleet
      const timeline = deps.timeline.store.getSnapshot()
      const flags = computeWorkspaceFlags(getWs(), org, roster)
      const batchError = flags.wsError ?? errors[0] ?? failureToShow
      failureToShow = null
      const settledBatch: CachedSpaceBatch = { org, roster, activities, timeline }
      settledSpaces.set(batchSpaceKey, settledBatch)
      settledSpaces.set(currentSpaceKey, settledBatch)
      hasAnySettledBatch = true
      lastAccessSpaceId = readAccessSpaceId()
      store.set({
        ...cur,
        org,
        spaceScope,
        timeline,
        roster,
        activities,
        fleet,
        loading: false,
        sessionListSettled: sessionsSettled || cur.sessionListSettled === true,
        offline: flags.offline,
        readOnly: flags.readOnly,
        error: batchError,
      })
      const frames = heldFrames
      heldFrames = []
      for (const frame of frames) applyFrame(frame)
    } finally {
      inFlightBatchCount = Math.max(0, inFlightBatchCount - 1)
    }
  }

  const stopActiveReads = (): void => {
    if (activityRefreshTimer !== undefined) {
      clearTimeout(activityRefreshTimer)
      activityRefreshTimer = undefined
    }
    activeAbort?.abort()
    activeAbort = null
    watchedSignal = null
    clearTimeout(workTimer)
    clearTimeout(workEventTimer)
    workTimer = undefined
    workEventTimer = undefined
    deps.timeline.setActive?.(false)
  }

  const openTraces = new Set<string>()
  const workBySpace = new Map<string, SwarmWorkSet>()
  let workTimer: ReturnType<typeof setTimeout> | undefined
  let workEventTimer: ReturnType<typeof setTimeout> | undefined
  let readingWork = false
  /** An event arrived while a read was under way; its answer may be older than the event. */
  let workStale = false
  let searchRound = 0

  /** Read again soon, once for a burst of events. */
  const scheduleWork = (): void => {
    if (!store.getSnapshot().visible) return
    if (readingWork) { workStale = true; return }
    workEventTimer ??= setTimeout(() => {
      workEventTimer = undefined
      void readWork()
    }, WORK_EVENT_MS)
  }

  /** Whether a push announces every change of a running item: a live Session frame, or the CLI fleet stream. */
  const isPushed = (itemId: string): boolean => itemId.startsWith('worker:')
    ? watchedSignal !== null
    : kit.getLiveWork()?.sessions.some(session => `session:${session.sessionId}` === itemId) === true

  /**
   * Read again without an event only while older logs are still unread, or while something runs that no push
   * announces, such as an automation run: its trace grows without a change the page is told about.
   */
  const followWork = (): void => {
    clearTimeout(workTimer)
    workTimer = undefined
    const { work, visible } = store.getSnapshot()
    if (!visible || work === null) return
    const wait = work.pending ? WORK_FILL_MS
      : work.items.some(item => (item.state === 'running' || item.state === 'waiting') && !isPushed(item.id))
        ? work.refreshMs : undefined
    if (wait !== undefined) workTimer = setTimeout(() => { void readWork() }, wait)
  }

  /** Ask the Host for one read-only answer; a refusal or a Host without the action leaves the page as it is. */
  const ask = async (action: string, input: Readonly<Record<string, unknown>>): Promise<unknown> => {
    const answer = await getWs()?.act?.(action, input).catch((_unreachable: unknown) => undefined)
    const result = answer as { readonly ok?: unknown; readonly value?: unknown } | undefined
    return result?.ok === true ? result.value : undefined
  }

  const readTrace = async (itemId: string): Promise<void> => {
    const trace = await ask('querySwarmTrace', { itemId }) as SwarmTrace | undefined
    if (!Array.isArray(trace?.nodes)) return
    const { traces } = store.getSnapshot()
    if (JSON.stringify(traces[itemId]) !== JSON.stringify(trace)) patch({ traces: { ...traces, [itemId]: trace } })
  }

  /** Read the set, then the traces of unfolded items that changed or still run. */
  const readWork = async (): Promise<void> => {
    if (readingWork || !store.getSnapshot().visible) return
    readingWork = true
    try {
      const space = currentSpaceKey
      const work = await ask('querySwarmWork', {}) as SwarmWorkSet | undefined
      if (space !== currentSpaceKey) { workStale = true; return }
      if (work === undefined) {
        if (store.getSnapshot().work === null) patch({ workFailed: true })
        return
      }
      const previous = store.getSnapshot().work
      // A running item's log grows while the set stays the same, so its trace is read in either case.
      if (JSON.stringify(previous) !== JSON.stringify(work) || store.getSnapshot().workFailed) patch({ work, workFailed: false })
      const before = new Map(previous?.items.map(item => [item.id, item.updatedAt]))
      await Promise.all(work.items
        .filter(item => openTraces.has(item.id) && (item.state === 'running' || before.get(item.id) !== item.updatedAt))
        .map(item => readTrace(item.id)))
    } finally {
      readingWork = false
      followWork()
      if (workStale) {
        workStale = false
        scheduleWork()
      }
    }
  }

  const readSearch = async (query: string, kind: string | undefined, pages: number): Promise<void> => {
    const round = ++searchRound
    if (query === '' && kind === undefined) {
      if (store.getSnapshot().search !== null) patch({ search: null })
      return
    }
    const found = await ask('searchSwarmWork', { query, pages, ...(kind === undefined ? {} : { kind }) }) as SwarmWorkSearch | undefined
    if (round !== searchRound || !Array.isArray(found?.itemIds)) return
    patch({ search: { ...found, query, kind, pages } })
  }

  const evaluateVisibility = (): void => {
    const docVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden'
    const shouldBeVisible = mountedCount > 0 && docVisible
    if (shouldBeVisible === store.getSnapshot().visible) return
    patch({ visible: shouldBeVisible })
    if (!shouldBeVisible) {
      stopActiveReads()
      return
    }
    const controller = new AbortController()
    activeAbort = controller
    deps.timeline.setActive?.(true)
    void fetchVisibleData(controller.signal)
  }

  /**
   * Show what every agent is doing, after the shared state or the organization changed. The pushed frame answers;
   * without one, one read per burst asks the Host.
   */
  const refreshActivity = (): void => {
    if (!store.getSnapshot().visible || activeAbort === null || inFlightBatchCount > 0) return
    const live = liveActivities()
    if (live !== undefined) {
      if (store.getSnapshot().activities !== live) patch({ activities: live })
      return
    }
    const signal = activeAbort.signal
    const rp = getRemotes().residentProfile
    if (rp === undefined || activityRefreshTimer !== undefined) return
    activityRefreshTimer = setTimeout(() => {
      activityRefreshTimer = undefined
      if (signal.aborted) return
      void rp.agentActivity(signal).then((res) => {
        if (!signal.aborted) patch({ activities: unwrapEnvelope<readonly ClusterAgentActivity[]>(res) })
      }).catch(() => undefined)
    }, 200)
  }

  ctx.effect(() => {
    const unsubOrg = deps.orgStore.subscribe(() => {
      syncMirrors()
      refreshActivity()
      scheduleWork()
    })
    const unsubActivity = kit.subscribeAgentActivity(() => {
      refreshActivity()
      scheduleWork()
    })
    const unsubLive = kit.subscribeLiveWork(() => {
      refreshActivity()
      scheduleWork()
    })
    const unsubSessions = getSessions()?.list?.subscribe?.(scheduleWork)
    const unsubSpace = deps.spaceScopeStore.subscribe(syncMirrors)
    const unsubTimeline = deps.timeline.store.subscribe(syncMirrors)
    const onDocVis = (): void => { evaluateVisibility() }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onDocVis)
    return () => {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onDocVis)
      stopActiveReads()
      unsubOrg()
      unsubActivity()
      unsubLive()
      unsubSessions?.()
      unsubSpace()
      unsubTimeline()
    }
  }, 'client-ui-agent-team: cluster page visibility store')

  const mutations = createClusterMutationHandlers({
    ctx: ctx as never,
    getWs,
    getRemotes,
    refusedText: deps.refusedText,
    getSignal: () => activeAbort?.signal,
    createSwarmSession: deps.createSwarmSession,
    openSession: deps.openSession,
    onRefreshVisible: () => { if (activeAbort !== null) void fetchVisibleData(activeAbort.signal) },
  })

  const showFailure = (message: string): void => {
    failureToShow = message
    patch({ error: message })
  }

  /** Run one action and show its failure on the page. */
  const shown = async <T>(work: () => Promise<T>, otherwise: T): Promise<T> => {
    patch({ error: null })
    try {
      return await work()
    } catch (error) {
      patch({ error: error instanceof Error ? error.message : String(error) })
      return otherwise
    }
  }

  const actions: ClusterPageActions = {
    openAgentSession: (...args) => shown(() => mutations.openAgentSession(...args), undefined),
    decidePrompt: (...args) => shown(async () => { await mutations.decidePrompt(...args); return true }, false),
    sendAgentMessage: (...args) => shown(() => mutations.sendAgentMessage(...args), false),
    sendPlanWish: (...args) => shown(() => mutations.sendPlanWish(...args), false),
    searchWork: (query, kind, pages) => { void readSearch(query, kind, pages) },
    stopAgentWork: (...args) => shown(() => mutations.stopAgentWork(...args), undefined),
    toggleAgentPaused: (...args) => shown(() => mutations.toggleAgentPaused(...args), undefined),
    assignQueueTask: (...args) => shown(() => mutations.assignQueueTask(...args), undefined),
    setQueueTaskPriority: (...args) => shown(() => mutations.setQueueTaskPriority(...args), undefined),
    runQueueTaskNow: (...args) => shown(() => mutations.runQueueTaskNow(...args), undefined),
    setPageVisible(visible) {
      mountedCount = Math.max(0, mountedCount + (visible ? 1 : -1))
      evaluateVisibility()
    },
    setTab(raw) {
      const res = resolveClusterTabTarget(raw)
      patch({ tab: res.tab, ...(res.details === undefined ? {} : { detailsSection: res.details }) })
    },
    setScope(scope) { patch({ scope }) },
    setZoomWindow(zoomWindow) {
      // The lanes cut their own data to this window; a history window of the timeline would stop live updates.
      patch({ zoomWindow })
    },
    stepZoom(direction) {
      const idx = ZOOM_ORDER.indexOf(store.getSnapshot().zoomWindow)
      const next = ZOOM_ORDER[direction === 'in' ? Math.max(0, idx - 1) : Math.min(ZOOM_ORDER.length - 1, idx + 1)]
      if (next !== undefined) actions.setZoomWindow(next)
    },
    setStatusFilter(f) { patch({ statusFilter: store.getSnapshot().statusFilter === f ? 'all' : f }) },
    selectAgent(selectedAgentId) { patch({ selectedAgentId }) },
    loadTrace(itemId) {
      openTraces.add(itemId)
      void readTrace(itemId)
    },
    setDetailsSection(detailsSection) {
      patch({ detailsSection })
      // A history window chosen in Details belongs to Details; the page behind it shows the present again.
      if (detailsSection === null && deps.timeline.store.getSnapshot().preset !== 'live') deps.timeline.setPreset('live')
    },
    setShowAllFinished(showAllFinished) { patch({ showAllFinished }) },
    async reorderQueue(queueOrder) {
      // The new order shows at once; the stored ranks replace it, also when the write is refused.
      patch({ queueOrder })
      await shown(() => mutations.storeQueueOrder(queueOrder), undefined)
      patch({ queueOrder: [] })
    },
    async startNewMission() {
      const s = store.getSnapshot().scope
      const options = s.kind === 'team' && s.teamId !== undefined ? { teamId: s.teamId } : undefined
      await shown(async () => { await deps.createSwarmSession(options) }, undefined)
    },
    openOrgPage: deps.openOrgPage,
    resolveText: text => ctx.locale.resolveText(text),
    configureAgent: deps.configureAgent,
    adoptAgent: agent => shown(() => deps.adoptAgent(agent), undefined),
    navigateSource: deps.navigateSource,
    async retry() {
      patch({ workFailed: false })
      activeAbort?.abort()
      const controller = new AbortController()
      activeAbort = controller
      await fetchVisibleData(controller.signal)
    },
  }

  const resetForSpaceSwitch = (): void => {
    snapshotSpaceCache(currentSpaceKey)
    const leaving = store.getSnapshot().work
    if (leaving !== null) workBySpace.set(currentSpaceKey, leaving)
    const spaceScope = deps.spaceScopeStore.getSnapshot()
    const nextKey = spaceKeyOf(spaceScope.activeSpaceId)
    const nextAccessSpaceId = readAccessSpaceId()
    const remoteLeaseSwitched = nextAccessSpaceId !== undefined
      && lastAccessSpaceId !== undefined
      && nextAccessSpaceId !== lastAccessSpaceId
    currentSpaceKey = nextKey
    lastAccessSpaceId = nextAccessSpaceId

    const cached = settledSpaces.get(nextKey)
    const localHeld = isLocalHeldDataAvailable(remoteLeaseSwitched)
    const cur = store.getSnapshot()

    if (cached !== undefined || localHeld) {
      const held: CachedSpaceBatch = cached ?? {
        org: deps.orgStore.getSnapshot(),
        roster: cur.roster,
        activities: cur.activities,
        timeline: cur.timeline,
      }
      settledSpaces.set(nextKey, held)
      store.set({
        ...cur,
        scope: DEFAULT_OBSERVATORY_SCOPE,
        selectedAgentId: null,
        detailsSection: null,
        work: workBySpace.get(nextKey) ?? null,
        workFailed: false,
        search: null,
        traces: {},
        queueOrder: [],
        error: null,
        spaceScope,
        org: held.org,
        roster: held.roster,
        activities: held.activities,
        timeline: held.timeline,
        loading: false,
      })
    } else {
      store.set({
        ...cur,
        scope: DEFAULT_OBSERVATORY_SCOPE,
        selectedAgentId: null,
        detailsSection: null,
        work: workBySpace.get(nextKey) ?? null,
        workFailed: false,
        search: null,
        traces: {},
        queueOrder: [],
        error: null,
        spaceScope,
        org: EMPTY_ORG_SNAPSHOT,
        roster: null,
        activities: [],
        timeline: EMPTY_SWARM_TIMELINE_STATE,
        loading: true,
      })
    }
    if (store.getSnapshot().visible) void actions.retry()
  }

  return { store, actions, resetForSpaceSwitch, showFailure }
}
