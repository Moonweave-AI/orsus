/**
 * Reactive browser store bridging the Host `harnessFleet` Typert Remote namespace
 * into the Orca-style Harness Fleet & Worktree Console UI without adding any
 * static dependency cycle onto `client-ui-agent-team`.
 *
 * @module @moonweaveai/orsus-experimental-client-ui-agent-team/client/harness-fleet-store
 */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import type {
  CustomHarnessSpec,
  HarnessApprovalDecision,
  HarnessAuthStatus,
  HarnessBudgetSummary,
  HarnessCapabilities,
  HarnessCapabilityKey,
  HarnessCollaborationMode,
  HarnessDescriptor,
  HarnessDiffFile,
  HarnessDiffSummary,
  HarnessFamily,
  HarnessFanOutGroup,
  HarnessFleetSnapshot,
  HarnessHealthState,
  HarnessPendingApproval,
  HarnessPermissionMode,
  HarnessRunPriority,
  HarnessRunRecord,
  HarnessRunStatus,
  HarnessRunToolCallRecord,
  HarnessRunWorktreeActionResult,
  HarnessTelemetry,
  HarnessWorkspaceOption,
} from '@moonweaveai/orsus-subagent/harness-types'

/** Canonical harness family id. */
export type HarnessFleetFamily = HarnessFamily

/** Live probe health classification. */
export type HarnessFleetHealth = HarnessHealthState

/** Harness capability keys displayed as matrix badges. */
export type HarnessFleetCapabilityKey = HarnessCapabilityKey

/** Queue scheduling priority. */
export type HarnessFleetPriority = HarnessRunPriority

/** High-level collaboration intent for Paradev/Paseo-style orchestration. */
export type HarnessFleetCollaborationMode = HarnessCollaborationMode

/** Permission mode governing tool approvals for Fleet runs. */
export type HarnessFleetPermissionMode = HarnessPermissionMode

/** Operator decision resolving one pending interactive Fleet approval. */
export type HarnessFleetApprovalDecision = HarnessApprovalDecision

/** Lifecycle state of a scheduled harness run. */
export type HarnessFleetRunStatus = HarnessRunStatus

/** Pending interactive Fleet approval prompt surfaced in the Console UI. */
export type HarnessFleetPendingApproval = HarnessPendingApproval

/** Recorded tool call telemetry item attached to one harness run. */
export type HarnessFleetToolCall = HarnessRunToolCallRecord

/** Selectable workspace/repository directory surfaced in the Fleet Console. */
export type HarnessFleetWorkspaceOption = HarnessWorkspaceOption

/** Worktree accept/discard result for a single isolated-worktree run. */
export type HarnessFleetWorktreeActionResult = HarnessRunWorktreeActionResult

/** Live stream frame delivered over `harnessFleet/watchFleet`. */
export type HarnessFleetStreamEvent =
  | { readonly kind: 'snapshot'; readonly snapshot: HarnessFleetWireSnapshot }
  | {
    readonly kind: 'run-event'
    readonly event: {
      readonly kind: string
      readonly runId: string
      readonly harnessId: string
      readonly timestamp: number
      readonly text?: string | undefined
      readonly toolName?: string | undefined
      readonly callId?: string | undefined
      readonly status?: string | undefined
      readonly summary?: string | undefined
      readonly diff?: HarnessFleetDiffSummary | undefined
    }
  }
  | { readonly kind: 'approvals'; readonly pendingApprovals: readonly HarnessFleetPendingApproval[] }

/** Capability matrix attached to a harness descriptor. */
export type HarnessFleetCapabilities = HarnessCapabilities

/** Redacted auth status attached to a harness descriptor. */
export type HarnessFleetAuthStatus = HarnessAuthStatus

/** Browser view of one discovered or custom harness. */
export type HarnessFleetDescriptor = HarnessDescriptor

/** User-submitted custom ACP/CLI harness definition. */
export type HarnessFleetCustomSpec = Pick<
  CustomHarnessSpec,
  'id' | 'displayName' | 'description' | 'protocol' | 'command' | 'args' | 'authEnvVars' | 'maxConcurrent'
>

/** Token and USD telemetry for one run or harness. */
export type HarnessFleetTelemetry = HarnessTelemetry

/** Per-file diff entry captured from a worktree. */
export type HarnessFleetDiffFile = HarnessDiffFile

/** Structured Git diff summary and unified patch for a run. */
export type HarnessFleetDiffSummary = HarnessDiffSummary

/** Scheduled harness run snapshot displayed in the Fleet Monitor. */
export type HarnessFleetRunRecord = HarnessRunRecord

/** Multi-harness fan-out comparison group snapshot. */
export type HarnessFleetFanOutGroup = HarnessFanOutGroup

/** Cross-harness aggregated token and USD budget totals. */
export type HarnessFleetBudgetSummary = HarnessBudgetSummary

/** Wire snapshot returned by `harnessFleet/listRuns`. */
export type HarnessFleetWireSnapshot = HarnessFleetSnapshot

/** Single-run dispatch parameters. */
export interface HarnessFleetDispatchInput {
  readonly prompt: string
  readonly label?: string | undefined
  readonly preferredHarness?: string | undefined
  readonly priority?: HarnessFleetPriority | undefined
  readonly isolateWorktree?: boolean | undefined
  readonly cwd?: string | undefined
  readonly permissionMode?: HarnessFleetPermissionMode | undefined
  readonly mode?: HarnessFleetCollaborationMode | undefined
  readonly readOnly?: boolean | undefined
}

/** Multi-harness fan-out dispatch parameters. */
export interface HarnessFleetFanOutInput {
  readonly prompt: string
  readonly label?: string | undefined
  readonly harnessIds: readonly string[]
  readonly priority?: HarnessFleetPriority | undefined
  readonly isolateWorktree?: boolean | undefined
  readonly cwd?: string | undefined
  readonly permissionMode?: HarnessFleetPermissionMode | undefined
  readonly mode?: HarnessFleetCollaborationMode | undefined
}

/** Winner merge receipt returned by `harnessFleet/acceptFanOutWinner`. */
export interface HarnessFleetAcceptWinnerResult {
  readonly fanOutId: string
  readonly winnerRunId: string
  readonly mergedBranch?: string | undefined
  readonly disposedWorktrees: readonly string[]
  readonly diff?: HarnessFleetDiffSummary | undefined
}

type RemoteEnvelope<T> =
  | T
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly message?: string | undefined } }

/** Structural read-only client face for the Host `harnessFleet` Typert remote namespace. */
export interface HarnessFleetReadRemoteClient {
  listHarnesses(signal?: AbortSignal): Promise<RemoteEnvelope<readonly HarnessFleetDescriptor[]>>
  listRuns(signal?: AbortSignal): Promise<RemoteEnvelope<HarnessFleetWireSnapshot>>
  getRunDiff(
    runId: string,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<HarnessFleetDiffSummary>>
  listPendingApprovals?(
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<readonly HarnessFleetPendingApproval[]>>
  watchFleet?(signal?: AbortSignal): AsyncIterable<HarnessFleetStreamEvent | { readonly ok: true; readonly value: HarnessFleetStreamEvent }>
}

/** Structural client face for the Host `harnessFleet` Typert remote namespace. */
export interface HarnessFleetRemoteClient extends HarnessFleetReadRemoteClient {
  probeHarnesses(
    request: { readonly harnessId?: string | undefined; readonly force?: boolean | undefined },
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<readonly HarnessFleetDescriptor[]>>
  registerCustomHarness(
    spec: HarnessFleetCustomSpec,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<HarnessFleetDescriptor>>
  removeCustomHarness(
    id: string,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<{ readonly removed: boolean }>>
  dispatchRun(
    request: HarnessFleetDispatchInput,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<HarnessFleetRunRecord>>
  fanOutRuns(
    request: HarnessFleetFanOutInput,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<HarnessFleetFanOutGroup>>
  steerRun(
    runId: string,
    message: string,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<{ readonly accepted: boolean }>>
  pauseRun?(
    runId: string,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<{ readonly paused: boolean }>>
  resumeRun?(
    runId: string,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<{ readonly paused: boolean }>>
  cancelRun(
    runId: string,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<{ readonly cancelled: boolean }>>
  acceptFanOutWinner(
    fanOutId: string,
    runId: string,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<HarnessFleetAcceptWinnerResult>>
  acceptRunWorktree?(
    runId: string,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<HarnessFleetWorktreeActionResult>>
  discardRunWorktree?(
    runId: string,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<HarnessFleetWorktreeActionResult>>
  resolveFleetApproval?(
    approvalId: string,
    decision: HarnessFleetApprovalDecision,
    signal?: AbortSignal,
  ): Promise<RemoteEnvelope<{ readonly resolved: boolean }>>
}

/** Reactive client state consumed by the Agent cluster page. */
export interface HarnessFleetState {
  readonly connected: boolean
  readonly loading: boolean
  readonly probing: boolean
  readonly dispatching: boolean
  readonly error: string | null
  readonly harnesses: readonly HarnessFleetDescriptor[]
  readonly runs: readonly HarnessFleetRunRecord[]
  readonly fanOuts: readonly HarnessFleetFanOutGroup[]
  readonly budget: HarnessFleetBudgetSummary
  readonly diffsByRunId: Readonly<Record<string, HarnessFleetDiffSummary>>
  readonly loadingDiffRunIds: readonly string[]
  readonly acceptingFanOutId: string | null
  readonly pendingApprovals: readonly HarnessFleetPendingApproval[]
  readonly defaultCwd: string
  readonly workspaces: readonly HarnessFleetWorkspaceOption[]
  readonly busyWorktreeRunId: string | null
}

/** Read-only actions exposed to the U10 Agent Cluster monitor surface. */
export interface HarnessFleetReadActions {
  readonly refresh: () => Promise<void>
  readonly loadRunDiff: (runId: string) => Promise<HarnessFleetDiffSummary | undefined>
}

/** Interactive actions bound to the writable Harness Fleet Console UI. */
export interface HarnessFleetActions extends HarnessFleetReadActions {
  readonly probeHarnesses: (harnessId?: string) => Promise<void>
  readonly registerCustomHarness: (spec: HarnessFleetCustomSpec) => Promise<boolean>
  readonly removeCustomHarness: (id: string) => Promise<boolean>
  readonly dispatchRun: (request: HarnessFleetDispatchInput) => Promise<HarnessFleetRunRecord | undefined>
  readonly fanOutRuns: (request: HarnessFleetFanOutInput) => Promise<HarnessFleetFanOutGroup | undefined>
  readonly steerRun: (runId: string, message: string) => Promise<boolean>
  readonly pauseRun: (runId: string) => Promise<boolean>
  readonly resumeRun: (runId: string) => Promise<boolean>
  readonly cancelRun: (runId: string) => Promise<boolean>
  readonly acceptFanOutWinner: (fanOutId: string, runId: string) => Promise<HarnessFleetAcceptWinnerResult | undefined>
  readonly acceptRunWorktree?: (runId: string) => Promise<HarnessFleetWorktreeActionResult | undefined>
  readonly discardRunWorktree?: (runId: string) => Promise<HarnessFleetWorktreeActionResult | undefined>
  readonly resolveFleetApproval?: (approvalId: string, decision: HarnessFleetApprovalDecision) => Promise<boolean>
}

/** Reactive store + read-only actions returned by {@link createHarnessFleetMonitor}. */
export interface HarnessFleetMonitorController extends HarnessFleetReadActions {
  readonly store: SnapshotStore<HarnessFleetState>
}

/** Reactive store + interactive actions returned by {@link createHarnessFleetController}. */
export interface HarnessFleetController extends HarnessFleetActions {
  readonly store: SnapshotStore<HarnessFleetState>
}

/**
 * Narrow a fleet action bundle to the writable interface when mutating callbacks exist.
 * @param actions - Optional read-only or writable fleet action object.
 * @returns Whether the object carries writable fleet controls.
 */
export function isWritableFleetActions(
  actions: HarnessFleetReadActions | HarnessFleetActions | undefined,
): actions is HarnessFleetActions {
  return actions !== undefined
    && 'cancelRun' in actions
    && typeof actions.cancelRun === 'function'
    && 'dispatchRun' in actions
    && typeof actions.dispatchRun === 'function'
}

/**
 * Project any fleet action bundle to a frozen read-only surface containing only `refresh` and `loadRunDiff`.
 * @param actions - Source read-only or writable fleet action object.
 * @returns Frozen object without mutating methods.
 */
export function toReadOnlyFleetActions(actions: HarnessFleetReadActions): HarnessFleetReadActions {
  return Object.freeze({
    refresh: actions.refresh,
    loadRunDiff: actions.loadRunDiff,
  })
}

/** Initial baseline Harness Fleet state before Host RPC attaches. */
export const EMPTY_HARNESS_FLEET_STATE: HarnessFleetState = Object.freeze({
  connected: false,
  loading: false,
  probing: false,
  dispatching: false,
  error: null,
  harnesses: [],
  runs: [],
  fanOuts: [],
  budget: {
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalTokens: 0,
    totalCostUsd: 0,
    byHarness: {},
  },
  diffsByRunId: {},
  loadingDiffRunIds: [],
  acceptingFanOutId: null,
  pendingApprovals: [],
  defaultCwd: '',
  workspaces: [],
  busyWorktreeRunId: null,
})

const LIVE_POLL_INTERVAL_MS = 2_500
/** Longest wait before the next try while the fleet stream brings nothing. */
const STREAM_RETRY_MAX_MS = 60_000

/**
 * Read the fleet stream and open it again whenever it ends, until the signal aborts.
 * Every new stream starts with a full snapshot, so nothing missed in between stays missing.
 * @param open - opens one stream, or returns undefined when the Host offers none.
 * @param signal - ends the reading.
 * @param on - receives every frame, and a call each time a stream ended.
 */
export async function followFleetStream(
  open: () => AsyncIterable<HarnessFleetStreamEvent | { readonly ok: boolean; readonly value: HarnessFleetStreamEvent }> | undefined,
  signal: AbortSignal,
  on: { readonly frame: (frame: HarnessFleetStreamEvent) => void; readonly ended?: () => void },
): Promise<void> {
  const stopped = (): boolean => signal.aborted
  let waitMs = LIVE_POLL_INTERVAL_MS
  while (!stopped()) {
    try {
      const stream = open()
      if (stream === undefined) {
        on.ended?.()
        return
      }
      for await (const raw of stream) {
        if (stopped()) return
        waitMs = LIVE_POLL_INTERVAL_MS
        on.frame('ok' in raw ? raw.value : raw)
      }
    } catch (_streamEnded: unknown) {
      // The connection dropped; the loop opens the stream again.
    }
    if (stopped()) return
    on.ended?.()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, waitMs)
      function done(): void {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        resolve()
      }
      signal.addEventListener('abort', done)
    })
    waitMs = Math.min(waitMs * 2, STREAM_RETRY_MAX_MS)
  }
}

function unwrapRemote<T>(raw: RemoteEnvelope<T>): T {
  if (typeof raw === 'object' && raw !== null && 'ok' in raw) {
    if (raw.ok && 'value' in raw) {
      return raw.value
    }
    if ('error' in raw) {
      throw new Error(raw.error.message ?? 'Harness Fleet RPC failed')
    }
  }
  return raw
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface DuckRemoteContainer {
  readonly harnessFleet?: HarnessFleetRemoteClient | undefined
}

interface HarnessFleetReadCore<TClient extends HarnessFleetReadRemoteClient> {
  readonly store: SnapshotStore<HarnessFleetState>
  readonly refresh: () => Promise<void>
  readonly loadRunDiff: (runId: string) => Promise<HarnessFleetDiffSummary | undefined>
  readonly getClient: () => TClient | null
}

function createHarnessFleetReadCore<TClient extends HarnessFleetReadRemoteClient>(
  ctx: ClientContext,
  explicitClient?: TClient,
): HarnessFleetReadCore<TClient> {
  const store = createSnapshotStore<HarnessFleetState>(
    explicitClient === undefined
      ? EMPTY_HARNESS_FLEET_STATE
      : { ...EMPTY_HARNESS_FLEET_STATE, connected: true },
  )
  let activeClient: TClient | null = explicitClient ?? null
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let streamAbort: AbortController | undefined
  let streamActive = false

  const stopPolling = (): void => {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer)
      pollTimer = undefined
    }
  }

  const stopStream = (): void => {
    if (streamAbort !== undefined) {
      streamAbort.abort()
      streamAbort = undefined
    }
    streamActive = false
  }

  const applySnapshot = (snapshot: HarnessFleetWireSnapshot): void => {
    const prev = store.getSnapshot()
    const diffsByRunId = { ...prev.diffsByRunId }
    for (const run of snapshot.runs) {
      if (run.diff !== undefined) diffsByRunId[run.runId] = run.diff
    }
    store.set({
      ...prev,
      connected: true,
      loading: false,
      error: null,
      harnesses: snapshot.harnesses,
      runs: snapshot.runs,
      fanOuts: snapshot.fanOuts,
      budget: snapshot.budget,
      diffsByRunId,
      pendingApprovals: snapshot.pendingApprovals ?? prev.pendingApprovals,
      defaultCwd: snapshot.defaultCwd ?? prev.defaultCwd,
      workspaces: snapshot.workspaces ?? prev.workspaces,
    })
    if (!streamActive) syncPolling(snapshot.runs)
  }

  const startStream = (client: TClient): void => {
    stopStream()
    if (typeof client.watchFleet !== 'function') return
    const controller = new AbortController()
    streamAbort = controller
    streamActive = true
    stopPolling()
    void followFleetStream(() => client.watchFleet?.(controller.signal), controller.signal, {
      frame: (frame) => {
        streamActive = true
        stopPolling()
        applyFrame(frame)
      },
      ended: () => {
        streamActive = false
        syncPolling(store.getSnapshot().runs)
      },
    })
  }

  const applyFrame = (frame: HarnessFleetStreamEvent): void => {
    if (frame.kind === 'snapshot') {
      applySnapshot(frame.snapshot)
      return
    }
    if (frame.kind === 'approvals') {
      store.set({ ...store.getSnapshot(), pendingApprovals: frame.pendingApprovals })
      return
    }
    const ev = frame.event
    const prev = store.getSnapshot()
    const runs = prev.runs.map((run) => {
      if (run.runId !== ev.runId) return run
      if (ev.kind === 'output-chunk' && typeof ev.text === 'string') {
        const nextOut = run.output + ev.text
        return {
          ...run,
          output: nextOut,
          outputPreview: nextOut.length > 360 ? `…${nextOut.slice(nextOut.length - 360)}` : nextOut,
        }
      }
      if (ev.kind === 'tool-call' && typeof ev.toolName === 'string') {
        const status: HarnessFleetToolCall['status'] = ev.status === 'completed' || ev.status === 'denied' || ev.status === 'failed'
          ? ev.status
          : 'started'
        return {
          ...run,
          toolCalls: [
            ...(run.toolCalls ?? []),
            {
              toolName: ev.toolName,
              ...(ev.callId === undefined ? {} : { callId: ev.callId }),
              status,
              ...(ev.summary === undefined ? {} : { summary: ev.summary }),
              timestamp: ev.timestamp,
            },
          ],
        }
      }
      return run
    })
    const diffsByRunId = ev.kind === 'diff' && ev.diff !== undefined
      ? { ...prev.diffsByRunId, [ev.runId]: ev.diff }
      : prev.diffsByRunId
    store.set({ ...prev, runs, diffsByRunId })
  }

  const syncPolling = (runs: readonly HarnessFleetRunRecord[]): void => {
    const hasActive = runs.some(run => run.status === 'queued' || run.status === 'running')
    if (hasActive && activeClient !== null && !streamActive) {
      if (pollTimer === undefined) {
        pollTimer = setInterval(() => {
          void refresh()
        }, LIVE_POLL_INTERVAL_MS)
      }
    } else {
      stopPolling()
    }
  }

  const refresh = async (): Promise<void> => {
    const client = activeClient
    if (client === null) return
    store.set({ ...store.getSnapshot(), connected: true, loading: true, error: null })
    try {
      const snapshot = unwrapRemote(await client.listRuns())
      applySnapshot(snapshot)
    } catch (error: unknown) {
      store.set({
        ...store.getSnapshot(),
        loading: false,
        error: errorMessage(error),
      })
    }
  }

  const loadRunDiff = async (runId: string): Promise<HarnessFleetDiffSummary | undefined> => {
    const client = activeClient
    if (client === null) return undefined
    const prev = store.getSnapshot()
    if (!prev.loadingDiffRunIds.includes(runId)) {
      store.set({ ...prev, loadingDiffRunIds: [...prev.loadingDiffRunIds, runId] })
    }
    try {
      const diff = unwrapRemote(await client.getRunDiff(runId))
      const current = store.getSnapshot()
      store.set({
        ...current,
        diffsByRunId: { ...current.diffsByRunId, [runId]: diff },
        loadingDiffRunIds: current.loadingDiffRunIds.filter(id => id !== runId),
      })
      return diff
    } catch (error: unknown) {
      const current = store.getSnapshot()
      store.set({
        ...current,
        error: errorMessage(error),
        loadingDiffRunIds: current.loadingDiffRunIds.filter(id => id !== runId),
      })
      return undefined
    }
  }

  if (explicitClient === undefined) {
    ctx.inject(['remote.harnessFleet' as never], (scope) => {
      const remoteContainer = (scope as { get?: (name: string) => DuckRemoteContainer | undefined }).get?.('remote')
      const client = remoteContainer?.harnessFleet as TClient | undefined
      if (client === undefined) return
      scope.effect(() => {
        activeClient = client
        store.set({ ...store.getSnapshot(), connected: true })
        if (typeof client.watchFleet === 'function') {
          startStream(client)
        } else {
          void refresh()
        }
        return () => {
          stopStream()
          stopPolling()
          activeClient = null
          store.set(EMPTY_HARNESS_FLEET_STATE)
        }
      }, 'client-ui-agent-team: harness fleet remote bridge')
    })
  } else {
    ctx.effect(() => {
      if (typeof explicitClient.watchFleet === 'function') {
        startStream(explicitClient)
      } else {
        void refresh()
      }
      return () => {
        stopStream()
        stopPolling()
      }
    }, 'client-ui-agent-team: explicit harness fleet bridge')
  }

  return {
    store,
    refresh,
    loadRunDiff,
    getClient: () => activeClient,
  }
}

/**
 * Create a strictly read-only Harness Fleet monitor wired to `ctx.remote.harnessFleet`
 * (or an injected read-only client). Exposes only `store`, `refresh`, and `loadRunDiff`.
 * @param ctx - Client Cordis context.
 * @param explicitClient - Optional read-only remote client override for tests.
 * @returns Frozen read-only monitor controller with zero mutating methods.
 */
export function createHarnessFleetMonitor(
  ctx: ClientContext,
  explicitClient?: HarnessFleetReadRemoteClient,
): HarnessFleetMonitorController {
  const core = createHarnessFleetReadCore<HarnessFleetReadRemoteClient>(ctx, explicitClient)
  return Object.freeze({
    store: core.store,
    refresh: core.refresh,
    loadRunDiff: core.loadRunDiff,
  })
}

/**
 * Create a reactive Harness Fleet browser controller wired optionally to
 * `ctx.remote.harnessFleet` (or an injected client in tests).
 * @param ctx - Client Cordis context.
 * @param explicitClient - Optional test or direct remote client override.
 * @returns Reactive store and RPC action suite for the Harness Fleet Console UI.
 */
export function createHarnessFleetController(
  ctx: ClientContext,
  explicitClient?: HarnessFleetRemoteClient,
): HarnessFleetController {
  const core = createHarnessFleetReadCore<HarnessFleetRemoteClient>(ctx, explicitClient)
  const { store, refresh, loadRunDiff, getClient } = core

  const probeHarnesses = async (harnessId?: string, force = true): Promise<void> => {
    const client = getClient()
    if (client === null) return
    store.set({ ...store.getSnapshot(), probing: true, error: null })
    try {
      const request = harnessId === undefined
        ? (force ? { force: true } : {})
        : { harnessId, ...(force ? { force: true } : {}) }
      const harnesses = unwrapRemote(await client.probeHarnesses(request))
      store.set({
        ...store.getSnapshot(),
        probing: false,
        error: null,
        harnesses,
      })
    } catch (error: unknown) {
      store.set({
        ...store.getSnapshot(),
        probing: false,
        error: errorMessage(error),
      })
    }
  }

  const registerCustomHarness = async (spec: HarnessFleetCustomSpec): Promise<boolean> => {
    const client = getClient()
    if (client === null) return false
    store.set({ ...store.getSnapshot(), probing: true, error: null })
    try {
      unwrapRemote(await client.registerCustomHarness(spec))
      const harnesses = unwrapRemote(await client.listHarnesses())
      store.set({
        ...store.getSnapshot(),
        probing: false,
        error: null,
        harnesses,
      })
      return true
    } catch (error: unknown) {
      store.set({
        ...store.getSnapshot(),
        probing: false,
        error: errorMessage(error),
      })
      return false
    }
  }

  const removeCustomHarness = async (id: string): Promise<boolean> => {
    const client = getClient()
    if (client === null) return false
    try {
      const result = unwrapRemote(await client.removeCustomHarness(id))
      if (result.removed) {
        const harnesses = unwrapRemote(await client.listHarnesses())
        store.set({ ...store.getSnapshot(), error: null, harnesses })
      }
      return result.removed
    } catch (error: unknown) {
      store.set({ ...store.getSnapshot(), error: errorMessage(error) })
      return false
    }
  }

  const dispatchRun = async (
    request: HarnessFleetDispatchInput,
  ): Promise<HarnessFleetRunRecord | undefined> => {
    const client = getClient()
    if (client === null) return undefined
    store.set({ ...store.getSnapshot(), dispatching: true, error: null })
    try {
      const record = unwrapRemote(await client.dispatchRun(request))
      store.set({ ...store.getSnapshot(), dispatching: false })
      await refresh()
      return record
    } catch (error: unknown) {
      store.set({ ...store.getSnapshot(), dispatching: false, error: errorMessage(error) })
      return undefined
    }
  }

  const fanOutRuns = async (
    request: HarnessFleetFanOutInput,
  ): Promise<HarnessFleetFanOutGroup | undefined> => {
    const client = getClient()
    if (client === null) return undefined
    store.set({ ...store.getSnapshot(), dispatching: true, error: null })
    try {
      const group = unwrapRemote(await client.fanOutRuns(request))
      store.set({ ...store.getSnapshot(), dispatching: false })
      await refresh()
      return group
    } catch (error: unknown) {
      store.set({ ...store.getSnapshot(), dispatching: false, error: errorMessage(error) })
      return undefined
    }
  }

  const steerRun = async (runId: string, message: string): Promise<boolean> => {
    const client = getClient()
    if (client === null) return false
    try {
      const res = unwrapRemote(await client.steerRun(runId, message))
      await refresh()
      return res.accepted
    } catch (error: unknown) {
      store.set({ ...store.getSnapshot(), error: errorMessage(error) })
      return false
    }
  }

  const pauseRun = async (runId: string): Promise<boolean> => {
    const client = getClient()
    if (client === null || client.pauseRun === undefined) return false
    try {
      const res = unwrapRemote(await client.pauseRun(runId))
      await refresh()
      return res.paused
    } catch (error: unknown) {
      store.set({ ...store.getSnapshot(), error: errorMessage(error) })
      return false
    }
  }

  const resumeRun = async (runId: string): Promise<boolean> => {
    const client = getClient()
    if (client === null || client.resumeRun === undefined) return false
    try {
      const res = unwrapRemote(await client.resumeRun(runId))
      await refresh()
      return !res.paused
    } catch (error: unknown) {
      store.set({ ...store.getSnapshot(), error: errorMessage(error) })
      return false
    }
  }

  const cancelRun = async (runId: string): Promise<boolean> => {
    const client = getClient()
    if (client === null) return false
    try {
      const res = unwrapRemote(await client.cancelRun(runId))
      await refresh()
      return res.cancelled
    } catch (error: unknown) {
      store.set({ ...store.getSnapshot(), error: errorMessage(error) })
      return false
    }
  }

  const acceptFanOutWinner = async (
    fanOutId: string,
    runId: string,
  ): Promise<HarnessFleetAcceptWinnerResult | undefined> => {
    const client = getClient()
    if (client === null) return undefined
    store.set({ ...store.getSnapshot(), acceptingFanOutId: fanOutId, error: null })
    try {
      const result = unwrapRemote(await client.acceptFanOutWinner(fanOutId, runId))
      store.set({ ...store.getSnapshot(), acceptingFanOutId: null })
      await refresh()
      return result
    } catch (error: unknown) {
      store.set({
        ...store.getSnapshot(),
        acceptingFanOutId: null,
        error: errorMessage(error),
      })
      return undefined
    }
  }

  const acceptRunWorktree = async (
    runId: string,
  ): Promise<HarnessFleetWorktreeActionResult | undefined> => {
    const client = getClient()
    if (client === null || client.acceptRunWorktree === undefined) return undefined
    store.set({ ...store.getSnapshot(), busyWorktreeRunId: runId, error: null })
    try {
      const result = unwrapRemote(await client.acceptRunWorktree(runId))
      store.set({
        ...store.getSnapshot(),
        busyWorktreeRunId: null,
        ...(result.action === 'blocked' && result.blockedReason !== undefined
          ? { error: result.blockedReason }
          : {}),
      })
      await refresh()
      return result
    } catch (error: unknown) {
      store.set({
        ...store.getSnapshot(),
        busyWorktreeRunId: null,
        error: errorMessage(error),
      })
      return undefined
    }
  }

  const discardRunWorktree = async (
    runId: string,
  ): Promise<HarnessFleetWorktreeActionResult | undefined> => {
    const client = getClient()
    if (client === null || client.discardRunWorktree === undefined) return undefined
    store.set({ ...store.getSnapshot(), busyWorktreeRunId: runId, error: null })
    try {
      const result = unwrapRemote(await client.discardRunWorktree(runId))
      store.set({ ...store.getSnapshot(), busyWorktreeRunId: null })
      await refresh()
      return result
    } catch (error: unknown) {
      store.set({
        ...store.getSnapshot(),
        busyWorktreeRunId: null,
        error: errorMessage(error),
      })
      return undefined
    }
  }

  const resolveFleetApproval = async (
    approvalId: string,
    decision: HarnessFleetApprovalDecision,
  ): Promise<boolean> => {
    const client = getClient()
    if (client === null || client.resolveFleetApproval === undefined) return false
    try {
      const res = unwrapRemote(await client.resolveFleetApproval(approvalId, decision))
      if (res.resolved) {
        const prev = store.getSnapshot()
        store.set({
          ...prev,
          pendingApprovals: prev.pendingApprovals.filter(item => item.approvalId !== approvalId),
        })
      }
      await refresh()
      return res.resolved
    } catch (error: unknown) {
      store.set({ ...store.getSnapshot(), error: errorMessage(error) })
      return false
    }
  }

  return {
    store,
    refresh,
    probeHarnesses,
    registerCustomHarness,
    removeCustomHarness,
    dispatchRun,
    fanOutRuns,
    steerRun,
    pauseRun,
    resumeRun,
    cancelRun,
    loadRunDiff,
    acceptFanOutWinner,
    acceptRunWorktree,
    discardRunWorktree,
    resolveFleetApproval,
  }
}
