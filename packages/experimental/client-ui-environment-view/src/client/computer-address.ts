/** Which Session a `#/computer…` address opens. @module */
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ComputerUsePlace } from '../types.ts'

/** The parts of the Session list a computer address reads. */
export interface ComputerSessionList {
  readonly phase: string
  readonly ids: readonly SessionId[]
  readonly byId: Readonly<Record<string, {
    readonly updatedAt: number
    readonly running?: boolean | undefined
    readonly origin?: string | undefined
  } | undefined>>
  readonly projectionsBySession: Readonly<Record<string, { readonly values: object } | undefined>>
}

/** Live status of the Sessions the Client has heard about. */
export type ComputerSessionStatuses = ReadonlyMap<SessionId, {
  readonly running: boolean | undefined
  readonly pendingInteraction: unknown
}>

/**
 * The computer an address names: `#/computer/browser`, `/screen` and `/vm`; other addresses name none.
 * @param kind - address segment after `#/computer/`, in any letter case.
 * @returns the named computer, or undefined.
 */
export function placeOfAddress(kind: string | undefined): ComputerUsePlace | undefined {
  switch (kind?.toLowerCase()) {
    case 'browser': return 'tab'
    case 'screen': return 'mine'
    case 'vm': return 'own'
    default: return undefined
  }
}

/**
 * The computer Session an address opens: the most recently updated one that is running or waits for a person,
 * otherwise the most recently updated one.
 * @param list - Sessions of the active Space.
 * @param statuses - live running and pending-interaction facts.
 * @param excluded - archived Sessions.
 * @param place - restricts the choice to one computer when the address names it.
 * @returns the Session and its computer, or undefined when no Session has operated that computer.
 */
export function pickComputerSession(
  list: ComputerSessionList,
  statuses: ComputerSessionStatuses,
  excluded: ReadonlySet<SessionId>,
  place?: ComputerUsePlace,
): { readonly sessionId: SessionId; readonly place: ComputerUsePlace } | undefined {
  let best: { sessionId: SessionId; place: ComputerUsePlace; live: boolean; updatedAt: number } | undefined
  for (const sessionId of list.ids) {
    const summary = list.byId[sessionId]
    if (summary === undefined || summary.origin === 'subagent' || sessionId.startsWith('resident-') || excluded.has(sessionId)) continue
    // The projections belong to optional plugins, so their wire values are read untyped and checked here.
    const values = (list.projectionsBySession[sessionId]?.values ?? {}) as Readonly<Record<string, unknown>>
    const used = values['computerUse']
    if (used !== 'tab' && used !== 'mine' && used !== 'own') continue
    if (place !== undefined && used !== place) continue
    const status = statuses.get(sessionId)
    const activity = values['sessionActivity']
    const approvals = typeof activity === 'object' && activity !== null && 'openApprovals' in activity ? activity.openApprovals : 0
    const live = (status?.running ?? summary.running) === true || status?.pendingInteraction !== undefined
      || (typeof approvals === 'number' && approvals > 0) || values['computerSignIn'] === true
    if (best === undefined || (live && !best.live) || (live === best.live && summary.updatedAt > best.updatedAt)) {
      best = { sessionId, place: used, live, updatedAt: summary.updatedAt }
    }
  }
  return best === undefined ? undefined : { sessionId: best.sessionId, place: best.place }
}
