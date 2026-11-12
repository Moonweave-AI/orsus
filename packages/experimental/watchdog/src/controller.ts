/**
 * Host RPC namespace `watchdog.*`: the restricted control interface for the watchdog principal.
 * @module @moonweaveai/dsh-experimental-watchdog/controller
 */

import type { ZodType } from 'zod'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remote-access'
import { Remote, RemoteError, TypertRemoteService, type PeerScope } from '@moonweaveai/dsh-typert-protocol'
import {
  type ActiveTurnInfo,
  type BudgetRatesParams,
  type CancelTurnParams,
  type ControlAck,
  type DutyLedgerObservation,
  type DutyLedgerParams,
  type FreezeThreadParams,
  type LowerAutonomyParams,
  type NotifyParams,
  type RecordedAck,
  type PauseAdmissionsParams,
  type ResidentSpendRate,
  type WatchdogHostService,
  type WatchdogIncidentId,
} from './types.ts'
import {
  budgetRatesRequest,
  cancelTurnRequest,
  dutyLedgerRequest,
  freezeThreadRequest,
  lowerAutonomyRequest,
  notifyRequest,
  pauseAdmissionsRequest,
} from './wire.ts'

/** Host controller requiring the private watchdog Peer for every Remote method. */
export class WatchdogHostController extends TypertRemoteService {
  static inject = ['typert']

  /**
   * @param ctx - Host context.
   * @param service - backing watchdog Host service.
   * @param isWatchdogPeer - Host-only check of the exact admitted Peer and its expiry.
   */
  constructor(
    ctx: Context,
    private readonly service: WatchdogHostService,
    private readonly isWatchdogPeer: (peer: PeerScope) => boolean,
  ) {
    super(ctx, 'watchdogControl', { namespace: 'watchdog' })
  }

  /**
   * Liveness probe.
   * @returns liveness and the Host clock.
   */
  @Remote('heartbeat')
  async heartbeat(): Promise<{ alive: boolean; timestamp: number }> {
    this.requireWatchdog()
    return this.service.heartbeat()
  }

  /**
   * Read turns in progress.
   * @returns active turns with last-event times and tool-call digests.
   */
  @Remote('queryActiveTurns')
  async queryActiveTurns(): Promise<readonly ActiveTurnInfo[]> {
    this.requireWatchdog()
    const result = await this.service.queryActiveTurns()
    this.requireWatchdog()
    return result
  }

  /**
   * Read bounded, redacted Duty ledger records for one resident.
   * @param request - resident and lookback bounds.
   * @returns the observation, or null when Duty is unavailable.
   */
  @Remote('queryDutyLedger')
  async queryDutyLedger(request: DutyLedgerParams): Promise<DutyLedgerObservation | null> {
    this.requireWatchdog()
    const result = await this.service.queryDutyLedger(parseRequest(dutyLedgerRequest, request))
    this.requireWatchdog()
    return result
  }

  /**
   * Read spend against daily budgets.
   * @param request - breaker window.
   * @returns per-resident spend in the window.
   */
  @Remote('queryBudgetRates')
  async queryBudgetRates(request: BudgetRatesParams): Promise<readonly ResidentSpendRate[]> {
    this.requireWatchdog()
    const result = await this.service.queryBudgetRates(parseRequest(budgetRatesRequest, request))
    this.requireWatchdog()
    return result
  }

  /**
   * Cancel an active turn.
   * @param request - session and reason.
   * @returns acknowledgement.
   */
  @Remote('cancelTurn')
  async cancelTurn(request: CancelTurnParams): Promise<ControlAck> {
    this.requireWatchdog()
    return this.service.cancelTurn(parseRequest(cancelTurnRequest, request))
  }

  /**
   * Record a thread freeze request.
   * @param request - thread and reason.
   * @returns a recorded-only acknowledgement.
   */
  @Remote('freezeThread')
  async freezeThread(request: FreezeThreadParams): Promise<RecordedAck> {
    this.requireWatchdog()
    return this.service.freezeThread(parseRequest(freezeThreadRequest, request))
  }

  /**
   * Pause duty admissions for one resident.
   * @param request - resident and reason.
   * @returns acknowledgement.
   */
  @Remote('pauseAdmissions')
  async pauseAdmissions(request: PauseAdmissionsParams): Promise<ControlAck> {
    this.requireWatchdog()
    return this.service.pauseAdmissions(parseRequest(pauseAdmissionsRequest, request))
  }

  /**
   * Clamp a resident's autonomy to level 1.
   * @param request - resident and reason.
   * @returns a recorded-only acknowledgement.
   */
  @Remote('lowerAutonomy')
  async lowerAutonomy(request: LowerAutonomyParams): Promise<RecordedAck> {
    this.requireWatchdog()
    return this.service.lowerAutonomy(parseRequest(lowerAutonomyRequest, request))
  }

  /**
   * Store an incident and emit an alert event.
   * @param request - notification.
   * @returns a recorded-only acknowledgement with the incident id.
   */
  @Remote('notify')
  async notify(request: NotifyParams): Promise<RecordedAck & { incidentId: WatchdogIncidentId }> {
    this.requireWatchdog()
    return this.service.notify(parseRequest(notifyRequest, request))
  }

  private requireWatchdog(): void {
    const invocation = this.ctx.invocation
    if (invocation !== undefined && this.isWatchdogPeer(invocation.peer)) return
    throw new RemoteError('remote-access/denied', 'A current watchdog credential is required', {
      action: `watchdog/${invocation?.request.method ?? 'unknown'}`,
      reason: 'watchdog-peer-required',
    })
  }
}

function parseRequest<T>(schema: ZodType<T>, request: T): T {
  const parsed = schema.safeParse(request)
  if (!parsed.success) {
    throw new RemoteError('gateway/bad-request', 'Invalid watchdog request', {})
  }
  return parsed.data
}
