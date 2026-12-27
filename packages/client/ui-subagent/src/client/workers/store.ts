/** The CLI workers and CLI agents the Host reports, kept live, and the actions on them. */
import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  CustomHarnessSpec, HarnessApprovalDecision, HarnessDescriptor, HarnessFleetSnapshot, HarnessFleetStreamEvent,
  HarnessPendingApproval, HarnessRunRecord, HarnessSettings, HarnessTranscriptItem,
} from '@moonweaveai/orsus-subagent/harness-types'
import type {} from '@moonweaveai/orsus-api-remotes/client'

type Reply<T> = Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly message: string } }>

/** The part of the generated `harnessFleet` Remote these views use. */
interface FleetRemote {
  listRuns(signal?: AbortSignal): Reply<HarnessFleetSnapshot>
  watchFleet(
    signal?: AbortSignal): AsyncIterable<HarnessFleetStreamEvent | { readonly ok: boolean; readonly value: HarnessFleetStreamEvent }>
  probeHarnesses(request: { force?: boolean }, signal?: AbortSignal): Reply<readonly HarnessDescriptor[]>
  runTranscript(runId: string, signal?: AbortSignal): Reply<readonly HarnessTranscriptItem[]>
  sendToRun(runId: string, message: string, signal?: AbortSignal): Reply<{ accepted: boolean }>
  cancelRun(runId: string, signal?: AbortSignal): Reply<{ cancelled: boolean }>
  resolveFleetApproval(approvalId: string, decision: HarnessApprovalDecision, signal?: AbortSignal): Reply<{ resolved: boolean }>
  updateHarnessSettings(harnessId: string, settings: HarnessSettings, signal?: AbortSignal): Reply<HarnessDescriptor>
  registerCustomHarness(spec: CustomHarnessSpec, signal?: AbortSignal): Reply<HarnessDescriptor>
  removeCustomHarness(id: string, signal?: AbortSignal): Reply<{ removed: boolean }>
  setRunModel(runId: string, model: string | null, signal?: AbortSignal): Reply<HarnessRunRecord>
  setConversationAccess(runId: string, allowed: boolean, signal?: AbortSignal): Reply<HarnessRunRecord>
}

/** What the worker views render. */
export interface WorkersState {
  readonly agents: readonly HarnessDescriptor[]
  /** Newest first. */
  readonly runs: readonly HarnessRunRecord[]
  readonly approvals: readonly HarnessPendingApproval[]
  readonly transcripts: Readonly<Record<string, readonly HarnessTranscriptItem[]>>
  /** A mention waiting to be written into one Session's composer. */
  readonly mention?: { readonly sessionId: string; readonly agent: HarnessDescriptor } | undefined
  /** True while the Host is being asked which CLIs are installed. */
  readonly checking: boolean
  readonly error?: string | undefined
  /** Finished workers the person keeps in the list above the composer. */
  readonly kept: readonly string[]
  /** Finished workers cleared from that list; they stay in the chat and the Session row. */
  readonly cleared: readonly string[]
}

const LIST_KEY = 'orsus.workers.list'

function readList(): Pick<WorkersState, 'kept' | 'cleared'> {
  try {
    const stored = JSON.parse(globalThis.localStorage.getItem(LIST_KEY) ?? '{}') as { kept?: unknown; cleared?: unknown }
    const ids = (value: unknown): readonly string[] => Array.isArray(value) ? value.filter(id => typeof id === 'string') : []
    return { kept: ids(stored.kept), cleared: ids(stored.cleared) }
  } catch (_unreadable) {
    // A stored value that is not JSON starts an empty list.
    return { kept: [], cleared: [] }
  }
}

const EMPTY: WorkersState = { agents: [], runs: [], approvals: [], transcripts: {}, checking: false, kept: [], cleared: [] }
const TRANSCRIPT_REFRESH_MS = 250

/** The actions the worker views call. */
export interface WorkerActions {
  /** Ask the Host again which CLI agents are installed and signed in. */
  readonly check: (force?: boolean) => Promise<void>
  /** Keep one worker's transcript current; returns the release. */
  readonly watchTranscript: (runId: string) => () => void
  readonly send: (runId: string, message: string) => Promise<boolean>
  readonly stop: (runId: string) => Promise<boolean>
  readonly answer: (approvalId: string, decision: HarnessApprovalDecision) => Promise<boolean>
  readonly update: (harnessId: string, settings: HarnessSettings) => Promise<boolean>
  readonly add: (spec: CustomHarnessSpec) => Promise<boolean>
  readonly remove: (harnessId: string) => Promise<boolean>
  /** Choose one worker's model; `null` is the CLI's default and repeats a turn a refused model failed. */
  readonly chooseModel: (runId: string, model: string | null) => Promise<boolean>
  /** The member allows one worker to read the conversation it belongs to, or stops that. */
  readonly allowConversation: (runId: string, allowed: boolean) => Promise<boolean>
  /** Keep a worker in the list above the composer, or release it. */
  readonly keep: (runId: string, kept: boolean) => void
  /** Take finished workers out of that list, except the kept ones. */
  readonly clearFinished: (runIds: readonly string[]) => void
  readonly requestMention: (sessionId: string, agent: HarnessDescriptor) => void
  readonly clearMention: () => void
  readonly dismissError: () => void
}

/**
 * Follow the Host's worker fleet for as long as the Remote is mounted.
 * @param ctx - client root context.
 * @returns the live store and its actions.
 */
export function createWorkers(ctx: Context): { readonly store: SnapshotStore<WorkersState>; readonly actions: WorkerActions } {
  const store = createSnapshotStore<WorkersState>({ ...EMPTY, ...readList() }, { flush: 'sync' })
  const patch = (next: Partial<WorkersState>): void => { store.set({ ...store.getSnapshot(), ...next }) }
  let remote: FleetRemote | undefined
  const watched = new Map<string, number>()
  const stale = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined

  const saveList = (next: Pick<WorkersState, 'kept' | 'cleared'>): void => {
    try {
      globalThis.localStorage.setItem(LIST_KEY, JSON.stringify(next))
    } catch (_storageUnavailable) {
      // Restricted or full storage keeps the updated list in memory.
    }
    patch(next)
  }

  const loadTranscript = async (runId: string): Promise<void> => {
    const reply = await remote?.runTranscript(runId)
    if (reply?.ok === true) patch({ transcripts: { ...store.getSnapshot().transcripts, [runId]: reply.value } })
  }
  const refreshSoon = (runId: string): void => {
    if (!watched.has(runId)) return
    stale.add(runId)
    timer ??= setTimeout(() => {
      timer = undefined
      for (const id of stale) void loadTranscript(id)
      stale.clear()
    }, TRANSCRIPT_REFRESH_MS)
  }
  const snapshot = (next: HarnessFleetSnapshot): void => {
    patch({ agents: next.harnesses, runs: next.runs, approvals: next.pendingApprovals ?? [] })
  }
  const frame = (event: HarnessFleetStreamEvent): void => {
    if (event.kind === 'snapshot') snapshot(event.snapshot)
    else if (event.kind === 'approvals') patch({ approvals: event.pendingApprovals })
    else refreshSoon(event.event.runId)
  }

  const follow = async (client: FleetRemote, signal: AbortSignal): Promise<void> => {
    let waitMs = 500
    while (!signal.aborted) {
      try {
        for await (const raw of client.watchFleet(signal)) {
          waitMs = 500
          frame('ok' in raw ? raw.value : raw)
          for (const runId of watched.keys()) refreshSoon(runId)
        }
      } catch (_streamEnded: unknown) {
        // The connection dropped; the loop opens the stream again.
      }
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- The signal ends while the stream above is read.
      if (signal.aborted) return
      await new Promise<void>((resume) => {
        const onAbort = (): void => {
          clearTimeout(reconnectTimer)
          resume()
        }
        const reconnectTimer = setTimeout(() => {
          signal.removeEventListener('abort', onAbort)
          resume()
        }, waitMs)
        signal.addEventListener('abort', onAbort, { once: true })
      })
      waitMs = Math.min(waitMs * 2, 30_000)
    }
  }

  const call = async <T>(run: (client: FleetRemote) => Reply<T>): Promise<T | undefined> => {
    if (remote === undefined) return undefined
    try {
      const reply = await run(remote)
      if (reply.ok) return reply.value
      ctx.logger.warn(reply.error.message, 'ui-subagent: worker request refused')
      patch({ error: 'worker.actionFailed' })
    } catch (error: unknown) {
      ctx.logger.warn(error, 'ui-subagent: worker request failed')
      patch({ error: 'worker.actionFailed' })
    }
    return undefined
  }
  const reread = async (): Promise<void> => {
    const next = await call(client => client.listRuns())
    if (next !== undefined) snapshot(next)
  }

  ctx.inject(['remote.harnessFleet' as never], (scope) => {
    const client = kit.optionalService(scope, 'remote.harnessFleet') as FleetRemote | undefined
    if (client === undefined) return
    scope.effect(() => {
      const abort = new AbortController()
      remote = client
      void follow(client, abort.signal)
      void actions.check(false)
      return () => {
        abort.abort()
        clearTimeout(timer)
        timer = undefined
        remote = undefined
        store.set({ ...EMPTY, ...readList() })
      }
    }, 'ui-subagent: CLI workers')
  })

  const actions: WorkerActions = {
    async check(force = true) {
      patch({ checking: true })
      const agents = await call(client => client.probeHarnesses({ force }))
      patch({ checking: false, ...agents === undefined ? {} : { agents } })
    },
    watchTranscript(runId) {
      watched.set(runId, (watched.get(runId) ?? 0) + 1)
      void loadTranscript(runId)
      return () => {
        const count = (watched.get(runId) ?? 1) - 1
        if (count <= 0) watched.delete(runId)
        else watched.set(runId, count)
      }
    },
    async send(runId, message) {
      const sent = await call(client => client.sendToRun(runId, message))
      if (sent?.accepted === true) await loadTranscript(runId)
      return sent?.accepted === true
    },
    async stop(runId) {
      return (await call(client => client.cancelRun(runId)))?.cancelled === true
    },
    async answer(approvalId, decision) {
      const before = store.getSnapshot().approvals
      // The card leaves at once; a failed answer brings it back.
      patch({ approvals: before.filter(item => item.approvalId !== approvalId) })
      const resolved = (await call(client => client.resolveFleetApproval(approvalId, decision)))?.resolved === true
      if (!resolved) patch({ approvals: before })
      return resolved
    },
    async update(harnessId, settings) {
      const next = await call(client => client.updateHarnessSettings(harnessId, settings))
      if (next !== undefined) await reread()
      return next !== undefined
    },
    async add(spec) {
      const next = await call(client => client.registerCustomHarness(spec))
      if (next !== undefined) await reread()
      return next !== undefined
    },
    async remove(harnessId) {
      const removed = (await call(client => client.removeCustomHarness(harnessId)))?.removed === true
      if (removed) await reread()
      return removed
    },
    async chooseModel(runId, model) {
      const next = await call(client => client.setRunModel(runId, model))
      if (next !== undefined) await reread()
      return next !== undefined
    },
    async allowConversation(runId, allowed) {
      const next = await call(client => client.setConversationAccess(runId, allowed))
      if (next !== undefined) await reread()
      return next !== undefined
    },
    keep(runId, kept) {
      const state = store.getSnapshot()
      const rest = state.kept.filter(id => id !== runId)
      saveList({ kept: kept ? [...rest, runId] : rest, cleared: state.cleared.filter(id => id !== runId) })
    },
    clearFinished(runIds) {
      const { kept, cleared } = store.getSnapshot()
      saveList({ kept, cleared: [...new Set([...cleared, ...runIds.filter(id => !kept.includes(id))])] })
    },
    requestMention(sessionId, agent) { patch({ mention: { sessionId, agent } }) },
    clearMention() { patch({ mention: undefined }) },
    dismissError() { patch({ error: undefined }) },
  }
  return { store, actions }
}

/**
 * Tell a running or queued worker from a finished one.
 * @param run - a worker.
 * @returns whether it is still working or waiting to work.
 */
export function isLive(run: HarnessRunRecord): boolean {
  return run.status === 'queued' || run.status === 'running' || run.status === 'paused'
}

/**
 * Pick the CLI workers that one Session started.
 * @param runs - every worker.
 * @param sessionId - one Session.
 * @returns that Session's workers, newest first; the built-in agent is not a CLI worker.
 */
export function sessionWorkers(runs: readonly HarnessRunRecord[], sessionId: string): readonly HarnessRunRecord[] {
  return runs.filter(run => run.conversation === `session:${sessionId}` && run.harnessId !== 'orsus')
}
