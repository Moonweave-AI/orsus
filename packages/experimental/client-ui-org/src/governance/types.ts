/** Organization governance requests and read models. */
import type { BusAct, BusThreadState, DeliveryState, ThreadId, CircleId } from '@moonweaveai/dsh-experimental-agent-bus'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident'
import type { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'

/** Maximum objective size accepted by the organization dispatch Remote, in UTF-16 code units. */
export const DISPATCH_OBJECTIVE_LIMIT = 4000

/** A circle that can scope the operator's topology and dispatch targets. */
export interface GovernanceCircle {
  readonly id: CircleId
  readonly name: string
  readonly coordinatorId?: ResidentId
}

/** A resident the operator may see and select when available for new work. */
export interface GovernanceTarget {
  readonly id: ResidentId
  readonly name: string
  readonly circleIds: readonly CircleId[]
  readonly canDispatch: boolean
}

/** An authorized Bus thread and its latest authorized edge. */
export interface GovernanceThread {
  readonly id: ThreadId
  readonly state: BusThreadState
  readonly circleIds: readonly CircleId[]
  readonly route: readonly string[]
  readonly topic?: string
  readonly activity?: {
    readonly from: string
    readonly to: string
    readonly act: BusAct
    readonly hop: number
    readonly maxHop: number
    readonly delivery: DeliveryState
  }
  readonly tokens: number
  readonly canResume: boolean
}

/** A current watchdog alert delivered to the operator about a visible resident. */
export interface GovernanceAlert {
  readonly id: InboxItemId
  readonly residentId: ResidentId
  readonly title: string
  readonly body: string
}

/** Board data scoped by the current Host organization and viewer. */
export interface GovernanceBoard {
  readonly circles: readonly GovernanceCircle[]
  readonly targets: readonly GovernanceTarget[]
  readonly threads: readonly GovernanceThread[]
  readonly alerts: readonly GovernanceAlert[]
  readonly watchdogAvailable: boolean
}

/** An objective to deliver to one named resident. */
export interface DispatchGovernanceRequest {
  readonly residentId: ResidentId
  readonly objective: string
  /** Stable client-generated identity for retrying one dispatch. */
  readonly requestKey: string
}

/** State change against the thread the operator is currently viewing. */
export interface ChangeGovernanceThreadRequest {
  readonly threadId: ThreadId
  readonly frozen: boolean
}

/** Identity of the thread after a successful write. */
export interface GovernanceThreadResult {
  readonly threadId: ThreadId
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The current actor or target cannot perform the requested governance action. */
    'org-governance/refused': {
      readonly reason: 'forbidden' | 'invalid' | 'unavailable' | 'delivery-failed' | 'state-changed'
    }
  }
}
