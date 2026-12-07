/**
 * Host RPC namespace `watchdog.*`: the restricted control interface for the watchdog principal.
 * @module @moonweaveai/cantilune-experimental-watchdog/controller
 */

import type { ZodType } from 'zod'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-api-remote-access'
import { Remote, RemoteError, TypertRemoteService, type PeerScope } from '@moonweaveai/cantilune-typert-protocol'
import {
  type ActiveTurnInfo,
  type BudgetRatesParams,
  type CancelTurnParams,
  type ControlAck,
  type DutyLedgerObservation,
  type DutyLedgerParams,
  type EnvironmentSamplesParams,
  type SuspendEnvironmentParams,
  type WatchdogEnvironmentSample,
  type FreezeThreadParams,
  type LowerAutonomyParams,
  type NotifyParams,
  type EnforcementAck,
  type RecordedAck,
  type EnforceFreezeThreadParams,
  type EnforceLowerAutonomyParams,
  type WatchdogHeartbeat,
  type WatchdogEnforcementMethod,
  type PauseAdmissionsParams,
  type ResidentSpendRate,
  type WatchdogHostService,
  type WatchdogIncidentId,
} from './types.ts'
import {
  budgetRatesRequest,
  enforceFreezeThreadRequest,
  enforceLowerAutonomyRequest,
  cancelTurnRequest,
  dutyLedgerRequest,
  freezeThreadRequest,
  lowerAutonomyRequest,
  notifyRequest,
  pauseAdmissionsRequest,
  queryEnvironmentsRequest,
  suspendEnvironmentRequest,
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
  async heartbeat(): Promise<WatchdogHeartbeat> {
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
   * Record a legacy freeze request.
   * @param request - thread, owner, and reason.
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
   * Record a legacy autonomy cap request.
   * @param request - resident and reason.
   * @returns a recorded-only acknowledgement.
   */
  @Remote('lowerAutonomy')
  async lowerAutonomy(request: LowerAutonomyParams): Promise<RecordedAck> {
    this.requireWatchdog()
    return this.service.lowerAutonomy(parseRequest(lowerAutonomyRequest, request))
  }

  /**
   * Store an incident once and deliver its alert through Human Inbox.
   * @param request - notification.
   * @returns a recorded-only acknowledgement with the incident id.
   */
  @Remote('notify')
  async notify(request: NotifyParams): Promise<RecordedAck & { incidentId: WatchdogIncidentId }> {
    this.requireWatchdog()
    return this.service.notify(parseRequest(notifyRequest, request))
  }

  /**
   * Freeze an observed thread through Resident.
   * @param request - exact Session and resident binding.
   * @returns the owning service's enforcement acknowledgement.
   */
  @Remote('enforceFreezeThread')
  async enforceFreezeThread(request: EnforceFreezeThreadParams): Promise<EnforcementAck> {
    this.requireWatchdog()
    return this.service.enforceFreezeThread(parseRequest(enforceFreezeThreadRequest, request))
  }

  /**
   * Persist a resident cap through Autonomy.
   * @param request - exact observed Session and resident binding.
   * @returns the owning service's enforcement acknowledgement.
   */
  @Remote('enforceLowerAutonomy')
  async enforceLowerAutonomy(request: EnforceLowerAutonomyParams): Promise<EnforcementAck> {
    this.requireWatchdog()
    return this.service.enforceLowerAutonomy(parseRequest(enforceLowerAutonomyRequest, request))
  }

  /**
   * Store and deliver an incident through Human Inbox.
   * @param request - incident notification with a stable id for retries.
   * @returns the inbox delivery acknowledgement.
   */
  @Remote('deliverNotification')
  async deliverNotification(request: NotifyParams): Promise<EnforcementAck & { incidentId: WatchdogIncidentId }> {
    this.requireWatchdog()
    return this.service.deliverNotification(parseRequest(notifyRequest, request))
  }

  /**
   * Read metered state of the running environments.
   * @param request - counting window.
   * @returns one sample per running environment.
   */
  @Remote('queryEnvironments')
  async queryEnvironments(request: EnvironmentSamplesParams): Promise<readonly WatchdogEnvironmentSample[]> {
    this.requireWatchdog()
    const result = await this.service.queryEnvironments(parseRequest(queryEnvironmentsRequest, request))
    this.requireWatchdog()
    return result
  }

  /**
   * Suspend one running environment and record who asked and why in the audit stream.
   * @param request - environment, rule, and reason.
   * @returns the owning service's enforcement acknowledgement.
   */
  @Remote('suspendEnvironment')
  async suspendEnvironment(request: SuspendEnvironmentParams): Promise<EnforcementAck> {
    this.requireWatchdog()
    return this.service.suspendEnvironment(parseRequest(suspendEnvironmentRequest, request))
  }

  /**
   * Report the enforcement operations this Host supports.
   * @returns owner-confirmed operations this Host supports.
   */
  @Remote('queryCapabilities')
  async queryCapabilities(): Promise<readonly WatchdogEnforcementMethod[]> {
    this.requireWatchdog()
    return this.service.queryCapabilities()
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
