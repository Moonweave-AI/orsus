/** Organization structure and agent roster shared by the page and its drawers, bound to the current member access. */

import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type { AgentRoster } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { OrgChartPort } from '../chart/port.ts'
import type { OrgAssignmentCandidate, OrgChartView } from '../chart/types.ts'
import type { OrgKey } from './locales.ts'
import { failureKey } from './messages.ts'

/** Roster read served by the `residentProfile` Remote namespace. */
export interface OrgRosterPort {
  /**
   * Read the organization's humans and agents.
   * @param signal - cancels the read.
   * @returns the roster, or the failure the controller reported.
   */
  listRoster(signal?: AbortSignal): Promise<RemoteResult<AgentRoster>>
}

/** Why a read is not showing current data. `denied` withdraws the value. */
export interface OrgReadFailure {
  readonly kind: 'signed-out' | 'denied' | 'unavailable' | 'failed'
  readonly key: OrgKey
}

/** One independently loaded source. A failed reload keeps the last value. */
export interface OrgLoaded<T> {
  readonly value?: T
  readonly loading: boolean
  readonly failure?: OrgReadFailure
}

/** Everything read from the organization Remotes. */
export interface OrgData {
  readonly chart: OrgLoaded<OrgChartView>
  readonly roster: OrgLoaded<AgentRoster>
}

/** Result of one write. `stale` means member access changed, so the caller discards the result. */
export type OrgOutcome<T> =
  | { readonly status: 'done'; readonly value: T }
  | { readonly status: 'failed'; readonly key: OrgKey }
  | { readonly status: 'stale' }

/** Shared reads and guarded writes of the organization page. */
export interface OrgDataStore {
  readonly state: ObservableSnapshot<OrgData>
  /**
   * Keep the data loaded while a view is on screen.
   * @returns releases the view.
   */
  watch(): () => void
  /**
   * Reread both sources; a view must be watching.
   * @returns resolves when both reads settle.
   */
  reload(): Promise<void>
  /**
   * Run one organization write under the current member access, then reread.
   * @param call - the Remote call.
   * @returns the outcome. A call without a Remote result reports an unknown outcome.
   */
  readonly write: <T>(call: (port: OrgChartPort, signal: AbortSignal) => Promise<RemoteResult<T>>) => Promise<OrgOutcome<T>>
  /**
   * List the people and agents the owner may assign.
   * @returns the candidates, without rereading the organization.
   */
  readonly candidates: () => Promise<OrgOutcome<readonly OrgAssignmentCandidate[]>>
  /** Withdraw all data and stop following member access. */
  dispose(): void
}

const IDLE: OrgData = { chart: { loading: false }, roster: { loading: false } }

const SIGNED_OUT: OrgLoaded<never> = { loading: false, failure: { kind: 'signed-out', key: 'error.unauthenticated' } }

function rosterFailure(code: string): OrgReadFailure {
  if (code === 'resident-profile/unauthenticated') return { kind: 'signed-out', key: 'error.unauthenticated' }
  if (code === 'resident-profile/forbidden') return { kind: 'denied', key: 'notice.rosterForbidden' }
  return { kind: 'failed', key: 'notice.rosterFailed' }
}

function chartFailure(code: string, key: OrgKey): OrgReadFailure {
  if (code === 'org-chart/unauthenticated') return { kind: 'signed-out', key }
  if (code === 'org-chart/forbidden') return { kind: 'denied', key: 'notice.chartForbidden' }
  return { kind: 'failed', key }
}

async function read<T>(
  call: () => Promise<RemoteResult<T>>,
  classify: (error: Extract<RemoteResult<T>, { ok: false }>['error']) => OrgReadFailure,
  previous: T | undefined,
): Promise<OrgLoaded<T>> {
  let failure: OrgReadFailure
  try {
    const result = await call()
    if (result.ok) return { value: result.value, loading: false }
    failure = classify(result.error)
  } catch (error: unknown) {
    console.error('[client-ui-org] organization read failed before a Remote result', error)
    failure = { kind: 'failed', key: 'error.transport' }
  }
  const keep = failure.kind === 'failed' && previous !== undefined
  return { ...(keep ? { value: previous } : {}), loading: false, failure }
}

/**
 * Create the shared organization data.
 * @param sources - lazily resolved Remote namespaces and the current Space member access.
 * @returns the store; the owner disposes it.
 */
export function createOrgData(sources: {
  readonly chart: () => OrgChartPort
  readonly roster: () => OrgRosterPort | undefined
  readonly access: Context['uiSpaceMemberAccess']
}): OrgDataStore {
  const state = createSnapshotStore<OrgData>(IDLE)
  let watchers = 0
  let generation = 0
  let reading = new AbortController()
  let revision = sources.access.getSnapshot().revision

  const memberSignal = (): AbortSignal | undefined => {
    const { signal } = sources.access.getSnapshot()
    return signal === undefined || signal.aborted ? undefined : signal
  }

  const reload = async (): Promise<void> => {
    const current = ++generation
    reading.abort()
    reading = new AbortController()
    if (watchers === 0) return
    const member = memberSignal()
    if (member === undefined) {
      state.set({ chart: SIGNED_OUT, roster: SIGNED_OUT })
      return
    }
    const signal = AbortSignal.any([member, reading.signal])
    const before = state.getSnapshot()
    const roster = sources.roster()
    state.set({ chart: { ...before.chart, loading: true }, roster: { ...before.roster, loading: roster !== undefined } })
    const publish = <K extends keyof OrgData>(key: K, value: OrgData[K]): void => {
      if (current === generation && !signal.aborted) state.set({ ...state.getSnapshot(), [key]: value })
    }
    const chartRead = read(() => sources.chart().getChart(signal), error => chartFailure(error.code, failureKey(error)), before.chart.value)
      .then((value) => { publish('chart', value) })
    if (roster === undefined) publish('roster', { loading: false, failure: { kind: 'unavailable', key: 'notice.rosterUnavailable' } })
    await Promise.all([
      chartRead,
      roster === undefined
        ? Promise.resolve()
        : read(() => roster.listRoster(signal), error => rosterFailure(error.code), before.roster.value)
          .then((value) => { publish('roster', value) }),
    ])
  }

  const stop = sources.access.subscribe(() => {
    const next = sources.access.getSnapshot().revision
    if (next === revision) return
    revision = next
    state.set(IDLE)
    void reload()
  })

  return {
    state,
    watch: () => {
      watchers += 1
      if (watchers === 1) void reload()
      return () => { watchers -= 1 }
    },
    reload,
    write: async (call) => {
      const member = memberSignal()
      if (member === undefined) return { status: 'failed', key: 'error.unauthenticated' }
      const started = revision
      try {
        const result = await call(sources.chart(), member)
        if (started !== revision) return { status: 'stale' }
        await reload()
        return result.ok ? { status: 'done', value: result.value } : { status: 'failed', key: failureKey(result.error) }
      } catch (error: unknown) {
        console.error('[client-ui-org] organization write ended without a Remote result', error)
        if (started !== revision) return { status: 'stale' }
        await reload()
        return { status: 'failed', key: 'error.unknownOutcome' }
      }
    },
    candidates: async () => {
      const member = memberSignal()
      if (member === undefined) return { status: 'failed', key: 'error.unauthenticated' }
      const started = revision
      try {
        const result = await sources.chart().listAssignmentCandidates(member)
        if (started !== revision) return { status: 'stale' }
        return result.ok ? { status: 'done', value: result.value } : { status: 'failed', key: failureKey(result.error) }
      } catch (error: unknown) {
        console.error('[client-ui-org] assignment candidates failed before a Remote result', error)
        return started !== revision ? { status: 'stale' } : { status: 'failed', key: 'error.transport' }
      }
    },
    dispose: () => {
      stop()
      generation += 1
      reading.abort()
      state.set(IDLE)
    },
  }
}
