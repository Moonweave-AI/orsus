/**
 * Host Typert `@Remote` controller exposing the `harnessFleet` RPC namespace
 * for Orca-style multi-harness discovery, custom ACP/CLI registration, single
 * and fan-out execution, live steering/cancellation, diff inspection, and
 * fan-out winner merge.
 *
 * @module @moonweaveai/orsus-subagent/harness-fleet-controller
 */

import { Context } from '@moonweaveai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import type {
  CustomHarnessSpec,
  HarnessAcceptWinnerResult,
  HarnessApprovalDecision,
  HarnessCancelResult,
  HarnessDescriptor,
  HarnessDiffSummary,
  HarnessDispatchRequest,
  HarnessFanOutGroup,
  HarnessFanOutRequest,
  HarnessFleetSnapshot,
  HarnessFleetStreamEvent,
  HarnessPauseResult,
  HarnessPendingApproval,
  HarnessProbeRequest,
  HarnessRemoveResult,
  HarnessResolveApprovalResult,
  HarnessRunRecord,
  HarnessSettings,
  HarnessTranscriptItem,
  HarnessRunWorktreeActionResult,
  HarnessSteerResult,
} from './harness-types.ts'
import type { HarnessRegistry } from './harness-registry.ts'
import type { HarnessScheduler } from './harness-scheduler.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host Remote controller backing the `harnessFleet` Typert namespace. */
    harnessFleet: HarnessFleetController
  }
}

declare module '@moonweaveai/orsus-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'harnessFleet/unavailable': Record<string, never>
    'harnessFleet/forbidden': Record<string, never>
    'harnessFleet/not-found': Record<string, never>
    'harnessFleet/bad-request': Record<string, never>
    'harnessFleet/probe-failed': Record<string, never>
    'harnessFleet/register-failed': Record<string, never>
    'harnessFleet/remove-failed': Record<string, never>
    'harnessFleet/dispatch-failed': Record<string, never>
    'harnessFleet/fanout-failed': Record<string, never>
    'harnessFleet/steer-failed': Record<string, never>
    'harnessFleet/pause-failed': Record<string, never>
    'harnessFleet/resume-failed': Record<string, never>
    'harnessFleet/cancel-failed': Record<string, never>
    'harnessFleet/diff-failed': Record<string, never>
    'harnessFleet/settings-failed': Record<string, never>
    'harnessFleet/accept-winner-failed': Record<string, never>
    'harnessFleet/worktree-failed': Record<string, never>
    'harnessFleet/approval-failed': Record<string, never>
  }
}

type HarnessFleetErrorCode =
  | 'harnessFleet/probe-failed'
  | 'harnessFleet/register-failed'
  | 'harnessFleet/remove-failed'
  | 'harnessFleet/dispatch-failed'
  | 'harnessFleet/fanout-failed'
  | 'harnessFleet/steer-failed'
  | 'harnessFleet/pause-failed'
  | 'harnessFleet/resume-failed'
  | 'harnessFleet/cancel-failed'
  | 'harnessFleet/diff-failed'
  | 'harnessFleet/settings-failed'
  | 'harnessFleet/accept-winner-failed'
  | 'harnessFleet/worktree-failed'
  | 'harnessFleet/approval-failed'

function rethrowAsRemoteError(error: unknown, fallbackCode: HarnessFleetErrorCode): never {
  if (error instanceof RemoteError) throw error
  const message = error instanceof Error ? error.message : String(error)
  if (/unknown\s+(harness|run|fan-out)/iu.test(message)) {
    throw new RemoteError('harnessFleet/not-found', message, {}, { cause: error })
  }
  if (
    /must\s+(not\s+be\s+empty|match|be\s+a\s+positive)|cannot\s+(register|be\s+unregistered)|requires\s+at\s+least/iu
      .test(message)
  ) {
    throw new RemoteError('harnessFleet/bad-request', message, {}, { cause: error })
  }
  throw new RemoteError(fallbackCode, message, {}, { cause: error })
}

/** Configuration options for {@link HarnessFleetController}. */
export interface HarnessFleetControllerConfig {
  /** Refuse all mutating RPC methods while keeping read and stream queries available. */
  readonly readOnly?: boolean | undefined
}

/**
 * Host Remote controller for the Orca-style Harness Fleet Console.
 * Delegates all state mutations and queries to `ctx.harnessRegistry` and
 * `ctx.harnessScheduler`, returning JSON-safe wire views over Typert.
 */
export class HarnessFleetController extends TypertRemoteService {
  private readonly readOnly: boolean

  /**
   * Register the `harnessFleet` Remote namespace on the owning Host context.
   * @param ctx - Host Cordis context carrying `harnessRegistry` and `harnessScheduler`.
   * @param config - Optional controller policy; `readOnly: true` rejects every mutating RPC.
   */
  constructor(ctx: Context, config: HarnessFleetControllerConfig = {}) {
    super(ctx, 'harnessFleet', { namespace: 'harnessFleet' })
    this.readOnly = config.readOnly === true
  }

  /**
   * List all built-in and custom harnesses with their latest health, version,
   * redacted auth readiness, capabilities, and live concurrency slot counts.
   * @param signal - Request cancellation signal.
   * @returns Detached harness descriptors.
   */
  @Remote
  listHarnesses(signal: AbortSignal): Promise<readonly HarnessDescriptor[]> {
    signal.throwIfAborted()
    return Promise.resolve(this.requireRegistry().listHarnesses())
  }

  /**
   * Probe one harness (when `request.harnessId` is set) or all registered harnesses.
   * @param request - Optional target harness id.
   * @param signal - Request cancellation signal.
   * @returns Updated descriptors for all harnesses.
   */
  @Remote
  async probeHarnesses(
    request: HarnessProbeRequest,
    signal: AbortSignal,
  ): Promise<readonly HarnessDescriptor[]> {
    signal.throwIfAborted()
    this.assertWritable('probeHarnesses')
    const registry = this.requireRegistry()
    const options = request.force === true ? { force: true } : { acceptKept: true }
    try {
      if (request.harnessId !== undefined && request.harnessId.trim().length > 0) {
        await registry.probeHarness(request.harnessId.trim(), signal, options)
        return registry.listHarnesses()
      }
      return await registry.probeAll(signal, options)
    } catch (error: unknown) {
      signal.throwIfAborted()
      rethrowAsRemoteError(error, 'harnessFleet/probe-failed')
    }
  }

  /**
   * Register, persist, and immediately probe a user-configured generic ACP or CLI harness.
   * @param spec - Custom harness definition.
   * @param signal - Request cancellation signal.
   * @returns Probed descriptor for the registered harness.
   */
  @Remote
  async registerCustomHarness(
    spec: CustomHarnessSpec,
    signal: AbortSignal,
  ): Promise<HarnessDescriptor> {
    signal.throwIfAborted()
    this.assertWritable('registerCustomHarness')
    try {
      return await this.requireRegistry().registerCustomHarness(spec, signal)
    } catch (error: unknown) {
      signal.throwIfAborted()
      rethrowAsRemoteError(error, 'harnessFleet/register-failed')
    }
  }

  /**
   * Remove a previously registered custom harness from registry and persistence.
   * @param id - Custom harness identifier.
   * @param signal - Request cancellation signal.
   * @returns Whether a custom harness was removed.
   */
  @Remote
  async removeCustomHarness(
    id: string,
    signal: AbortSignal,
  ): Promise<HarnessRemoveResult> {
    signal.throwIfAborted()
    this.assertWritable('removeCustomHarness')
    try {
      const removed = await this.requireRegistry().unregisterCustomHarness(id)
      return { removed }
    } catch (error: unknown) {
      signal.throwIfAborted()
      rethrowAsRemoteError(error, 'harnessFleet/remove-failed')
    }
  }

  /**
   * Return the complete live fleet snapshot: harnesses, runs, fan-out groups,
   * and cross-harness token/USD budget accounting.
   * @param signal - Request cancellation signal.
   * @returns Fleet snapshot.
   */
  @Remote
  listRuns(signal: AbortSignal): Promise<HarnessFleetSnapshot> {
    signal.throwIfAborted()
    return Promise.resolve(this.requireScheduler().getSnapshot())
  }

  /**
   * Dispatch a single scheduled task onto the best eligible harness with optional
   * worktree isolation and automatic failover.
   * @param request - Single-run dispatch parameters.
   * @param signal - Request cancellation signal.
   * @returns Created run snapshot.
   */
  @Remote
  async dispatchRun(
    request: HarnessDispatchRequest,
    signal: AbortSignal,
  ): Promise<HarnessRunRecord> {
    signal.throwIfAborted()
    this.assertWritable('dispatchRun')
    try {
      return await Promise.resolve(this.requireScheduler().dispatch(request, { fromPerson: true }))
    } catch (error: unknown) {
      rethrowAsRemoteError(error, 'harnessFleet/dispatch-failed')
    }
  }

  /**
   * Dispatch ONE prompt simultaneously across multiple selected harnesses in
   * isolated Git worktrees for side-by-side comparison.
   * @param request - Fan-out prompt, selected harnesses, priority, and worktree flag.
   * @param signal - Request cancellation signal.
   * @returns Created fan-out comparison group.
   */
  @Remote
  async fanOutRuns(
    request: HarnessFanOutRequest,
    signal: AbortSignal,
  ): Promise<HarnessFanOutGroup> {
    signal.throwIfAborted()
    this.assertWritable('fanOutRuns')
    try {
      return await Promise.resolve(this.requireScheduler().fanOut(request, { fromPerson: true }))
    } catch (error: unknown) {
      rethrowAsRemoteError(error, 'harnessFleet/fanout-failed')
    }
  }

  /**
   * Send a message to a worker: steer it while it works, or start its next turn when it has finished.
   * @param runId - target worker.
   * @param message - the member's message.
   * @param signal - request cancellation signal.
   * @returns acceptance receipt.
   */
  @Remote
  async sendToRun(runId: string, message: string, signal: AbortSignal): Promise<HarnessSteerResult> {
    signal.throwIfAborted()
    this.assertWritable('sendToRun')
    try {
      return { accepted: await this.requireScheduler().sendToRun(runId, message, { fromPerson: true }) }
    } catch (error: unknown) {
      rethrowAsRemoteError(error, 'harnessFleet/steer-failed')
    }
  }

  /**
   * Choose one worker's model; `null` is the CLI's own default.
   * @param runId - target worker.
   * @param model - model id or `null`.
   * @param signal - request cancellation signal.
   * @returns the updated record.
   */
  @Remote
  async setRunModel(runId: string, model: string | null, signal: AbortSignal): Promise<HarnessRunRecord> {
    signal.throwIfAborted()
    this.assertWritable('setRunModel')
    try {
      return await this.requireScheduler().setRunModel(runId, model)
    } catch (error: unknown) {
      rethrowAsRemoteError(error, 'harnessFleet/settings-failed')
    }
  }

  /**
   * The member lets one worker read the conversation it belongs to, or stops that.
   * @param runId - target worker.
   * @param allowed - the member's choice.
   * @param signal - request cancellation signal.
   * @returns the updated record.
   */
  @Remote
  async setConversationAccess(runId: string, allowed: boolean, signal: AbortSignal): Promise<HarnessRunRecord> {
    signal.throwIfAborted()
    this.assertWritable('setConversationAccess')
    try {
      return await Promise.resolve(this.requireScheduler().setConversationAccess(runId, allowed))
    } catch (error: unknown) {
      rethrowAsRemoteError(error, 'harnessFleet/settings-failed')
    }
  }

  /**
   * One worker's conversation so far.
   * @param runId - target worker.
   * @param signal - request cancellation signal.
   * @returns transcript entries in order.
   */
  @Remote
  runTranscript(runId: string, signal: AbortSignal): Promise<readonly HarnessTranscriptItem[]> {
    signal.throwIfAborted()
    return Promise.resolve(this.requireScheduler().transcript(runId))
  }

  /**
   * Store the member's choices for one CLI agent.
   * @param harnessId - target CLI agent.
   * @param settings - fields to change.
   * @param signal - request cancellation signal.
   * @returns the updated descriptor.
   */
  @Remote
  async updateHarnessSettings(harnessId: string, settings: HarnessSettings, signal: AbortSignal): Promise<HarnessDescriptor> {
    signal.throwIfAborted()
    this.assertWritable('updateHarnessSettings')
    try {
      return await this.requireRegistry().updateSettings(harnessId, settings)
    } catch (error: unknown) {
      rethrowAsRemoteError(error, 'harnessFleet/settings-failed')
    }
  }

  /**
   * Deliver a mid-run steering instruction to an active or queued run.
   * @param runId - Target run identifier.
   * @param message - Steering instruction text.
   * @param signal - Request cancellation signal.
   * @returns Acceptance receipt.
   */
  @Remote
  async steerRun(
    runId: string,
    message: string,
    signal: AbortSignal,
  ): Promise<HarnessSteerResult> {
    signal.throwIfAborted()
    this.assertWritable('steerRun')
    try {
      const accepted = await this.requireScheduler().steerRun(runId, message, { fromPerson: true })
      return { accepted }
    } catch (error: unknown) {
      signal.throwIfAborted()
      rethrowAsRemoteError(error, 'harnessFleet/steer-failed')
    }
  }

  /**
   * Pause a queued or active harness run.
   * @param runId - Target run identifier.
   * @param signal - Request cancellation signal.
   * @returns Resulting paused state.
   */
  @Remote
  async pauseRun(
    runId: string,
    signal: AbortSignal,
  ): Promise<HarnessPauseResult> {
    signal.throwIfAborted()
    this.assertWritable('pauseRun')
    try {
      const paused = await this.requireScheduler().pauseRun(runId)
      return { paused }
    } catch (error: unknown) {
      signal.throwIfAborted()
      rethrowAsRemoteError(error, 'harnessFleet/pause-failed')
    }
  }

  /**
   * Resume a paused harness run.
   * @param runId - Target run identifier.
   * @param signal - Request cancellation signal.
   * @returns Resulting paused state (`false` when resumed).
   */
  @Remote
  async resumeRun(
    runId: string,
    signal: AbortSignal,
  ): Promise<HarnessPauseResult> {
    signal.throwIfAborted()
    this.assertWritable('resumeRun')
    try {
      const resumed = await this.requireScheduler().resumeRun(runId)
      return { paused: !resumed }
    } catch (error: unknown) {
      signal.throwIfAborted()
      rethrowAsRemoteError(error, 'harnessFleet/resume-failed')
    }
  }

  /**
   * Cancel a queued, paused, or running harness task.
   * @param runId - Target run identifier.
   * @param signal - Request cancellation signal.
   * @returns Cancellation receipt.
   */
  @Remote
  async cancelRun(
    runId: string,
    signal: AbortSignal,
  ): Promise<HarnessCancelResult> {
    signal.throwIfAborted()
    this.assertWritable('cancelRun')
    try {
      const cancelled = await this.requireScheduler().cancelRun(runId, 'person')
      return { cancelled }
    } catch (error: unknown) {
      signal.throwIfAborted()
      rethrowAsRemoteError(error, 'harnessFleet/cancel-failed')
    }
  }

  /**
   * Capture or read the structured Git diff summary and unified patch for a run.
   * @param runId - Target run identifier.
   * @param signal - Request cancellation signal.
   * @returns Structured diff summary.
   */
  @Remote
  async getRunDiff(
    runId: string,
    signal: AbortSignal,
  ): Promise<HarnessDiffSummary> {
    signal.throwIfAborted()
    try {
      return await this.requireScheduler().getRunDiff(runId, signal)
    } catch (error: unknown) {
      signal.throwIfAborted()
      rethrowAsRemoteError(error, 'harnessFleet/diff-failed')
    }
  }

  /**
   * Accept and merge the winning branch of a fan-out comparison group and
   * dispose all losing worktrees.
   * @param fanOutId - Fan-out group identifier.
   * @param runId - Winning run identifier.
   * @param signal - Request cancellation signal.
   * @returns Winner merge and cleanup summary.
   */
  @Remote
  async acceptFanOutWinner(
    fanOutId: string,
    runId: string,
    signal: AbortSignal,
  ): Promise<HarnessAcceptWinnerResult> {
    signal.throwIfAborted()
    this.assertWritable('acceptFanOutWinner')
    try {
      return await this.requireScheduler().acceptWinner(fanOutId, runId, signal)
    } catch (error: unknown) {
      signal.throwIfAborted()
      rethrowAsRemoteError(error, 'harnessFleet/accept-winner-failed')
    }
  }

  /**
   * Accept and merge the isolated Git worktree branch of a single run back into
   * the source checkout, then clean up the worktree.
   * @param runId - Target run identifier.
   * @param signal - Request cancellation signal.
   * @returns Worktree merge and cleanup summary.
   */
  @Remote
  async acceptRunWorktree(
    runId: string,
    signal: AbortSignal,
  ): Promise<HarnessRunWorktreeActionResult> {
    signal.throwIfAborted()
    this.assertWritable('acceptRunWorktree')
    try {
      return await this.requireScheduler().acceptRunWorktree(runId, signal)
    } catch (error: unknown) {
      signal.throwIfAborted()
      rethrowAsRemoteError(error, 'harnessFleet/worktree-failed')
    }
  }

  /**
   * Discard the isolated Git worktree checkout and branch of a single run without merging.
   * @param runId - Target run identifier.
   * @param signal - Request cancellation signal.
   * @returns Worktree disposal receipt.
   */
  @Remote
  async discardRunWorktree(
    runId: string,
    signal: AbortSignal,
  ): Promise<HarnessRunWorktreeActionResult> {
    signal.throwIfAborted()
    this.assertWritable('discardRunWorktree')
    try {
      return await this.requireScheduler().discardRunWorktree(runId, signal)
    } catch (error: unknown) {
      signal.throwIfAborted()
      rethrowAsRemoteError(error, 'harnessFleet/worktree-failed')
    }
  }

  /**
   * List all pending interactive Fleet approval prompts raised by UI-dispatched runs.
   * @param signal - Request cancellation signal.
   * @returns Pending approval prompts ordered oldest-first.
   */
  @Remote
  listPendingApprovals(signal: AbortSignal): Promise<readonly HarnessPendingApproval[]> {
    signal.throwIfAborted()
    return Promise.resolve(this.requireScheduler().listPendingApprovals())
  }

  /**
   * Resolve one pending interactive Fleet approval prompt.
   * @param approvalId - Pending approval identifier.
   * @param decision - Operator verdict; see {@link HarnessApprovalDecision}.
   * @param signal - Request cancellation signal.
   * @returns Whether the pending approval was found and resolved.
   */
  @Remote
  async resolveFleetApproval(
    approvalId: string,
    decision: HarnessApprovalDecision,
    signal: AbortSignal,
  ): Promise<HarnessResolveApprovalResult> {
    signal.throwIfAborted()
    this.assertWritable('resolveFleetApproval')
    try {
      const resolved = this.requireScheduler().resolveFleetApproval(approvalId, decision)
      return await Promise.resolve({ resolved })
    } catch (error: unknown) {
      rethrowAsRemoteError(error, 'harnessFleet/approval-failed')
    }
  }

  /**
   * Stream live Fleet Console snapshots, normalized run events (output chunks, tool calls,
   * telemetry, diff captures, status changes), and pending interactive approvals until aborted.
   * @param signal - Stream cancellation signal.
   * @returns Async stream of {@link HarnessFleetStreamEvent} frames.
   */
  @Remote({ mode: 'stream' })
  watchFleet(signal: AbortSignal): AsyncIterable<HarnessFleetStreamEvent> {
    return this.streamFleet(signal)
  }

  private async *streamFleet(signal: AbortSignal): AsyncGenerator<HarnessFleetStreamEvent> {
    signal.throwIfAborted()
    const scheduler = this.requireScheduler()
    const queue: HarnessFleetStreamEvent[] = []
    let wake: (() => void) | undefined

    const push = (frame: HarnessFleetStreamEvent): void => {
      queue.push(frame)
      if (wake !== undefined) {
        const resolve = wake
        wake = undefined
        resolve()
      }
    }

    const stopEvents = scheduler.onEvent((event) => {
      push({ kind: 'run-event', event })
      if (event.kind === 'status' || event.kind === 'diff' || event.kind === 'telemetry') {
        push({ kind: 'snapshot', snapshot: scheduler.getSnapshot() })
      }
    })
    const stopApprovals = scheduler.onApprovalsChanged((pendingApprovals) => {
      push({ kind: 'approvals', pendingApprovals })
    })
    const onAbort = (): void => {
      if (wake !== undefined) {
        const resolve = wake
        wake = undefined
        resolve()
      }
    }
    signal.addEventListener('abort', onAbort, { once: true })
    // A check that finishes after its request was answered reaches the page here.
    const stopHarnesses = this.ctx.on('harness/changed', () => {
      push({ kind: 'snapshot', snapshot: scheduler.getSnapshot() })
    })

    try {
      const isAborted = (): boolean => signal.aborted
      yield { kind: 'snapshot', snapshot: scheduler.getSnapshot() }
      while (!isAborted()) {
        while (queue.length > 0 && !isAborted()) {
          const next = queue.shift()
          if (next !== undefined) yield next
        }
        if (isAborted()) break
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      stopEvents()
      stopApprovals()
      stopHarnesses()
    }
  }

  private assertWritable(operation: string): void {
    if (this.readOnly) {
      throw new RemoteError(
        'harnessFleet/forbidden',
        `Harness Fleet controller is read-only; "${operation}" is not permitted`,
        {},
      )
    }
  }

  private requireRegistry(): HarnessRegistry {
    const registry = this.ctx.get('harnessRegistry')
    if (registry === undefined) {
      throw new RemoteError('harnessFleet/unavailable', 'HarnessRegistry service is not mounted', {})
    }
    return registry
  }

  private requireScheduler(): HarnessScheduler {
    const scheduler = this.ctx.get('harnessScheduler')
    if (scheduler === undefined) {
      throw new RemoteError('harnessFleet/unavailable', 'HarnessScheduler service is not mounted', {})
    }
    return scheduler
  }
}

export default HarnessFleetController
