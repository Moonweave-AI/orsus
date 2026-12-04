/**
 * Implementation of `ctx.taint`: the per-Session taint state, result labels, file labels, the sink gate, and
 * the egress signal.
 * @module @moonweaveai/dsh-experimental-taint/service
 */

import { resolve as resolvePath, sep } from 'node:path'
import { z } from 'zod'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-session-projection'
import type {} from '@moonweaveai/dsh-working-directory'
import { appendPluginRecord, pluginRecordOf, type Session, type SessionEvent } from '@moonweaveai/dsh-session'
import type { PreToolDecision, ToolExecution, ToolExecutionResult } from '@moonweaveai/dsh-tools'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { TaintSpec } from './config.ts'
import { EgressSignal } from './egress.ts'
import { TAINT_DENIAL_NAME, TAINT_SINK_REFUSED } from './errors.ts'
import { FileLabels } from './files.ts'
import { isLower, messageTrust } from './projection.ts'
import type {
  ResultCall, ResultLabeler, SinkCall, SinkClass, SinkClassifier, SinkVerdict, TaintCause, TaintLevel, TaintObservation,
  TaintService, TaintState,
} from './types.ts'
import { TAINT_OBSERVED_TYPE } from './vocabulary.ts'

const PASS: SinkVerdict = { kind: 'pass' }

/** State read while the projection is unavailable: no input can be vouched for. */
const UNAVAILABLE_STATE: TaintState = { level: 'untrusted', cause: { kind: 'tool-result', ref: 'projection-unavailable', seq: -1 } }

/** Facts of a memory recall result; the recall tool owns the full result fields. */
const recallSchema = z.object({
  items: z.array(z.object({ trust: z.string().optional(), untrusted: z.boolean().optional() })),
})

/** The recall result's lowest trust: `untrusted` for any untrusted fact, `internal` when only internal facts, else `verified`. */
function recalledLevel(value: unknown): TaintLevel {
  const parsed = recallSchema.safeParse(value)
  // A recall result that cannot be read cannot be shown to hold only trusted facts.
  if (!parsed.success) return 'untrusted'
  let level: TaintLevel = 'verified'
  for (const item of parsed.data.items) {
    if (item.untrusted === true || item.trust === 'untrusted') return 'untrusted'
    if (item.trust === 'internal') level = 'internal'
  }
  return level
}

function causeText(cause: TaintCause): string {
  return cause.kind === 'tool-result' ? `the result of '${cause.ref}'` : `a '${cause.ref}' message`
}

function causeTextZh(cause: TaintCause): string {
  return cause.kind === 'tool-result' ? `「${cause.ref}」的结果` : `「${cause.ref}」消息`
}

/** Provider of `ctx.taint`. */
export class TaintServiceImpl implements TaintService {
  private readonly callLabels = new WeakMap<ToolExecution, TaintLevel>()
  private readonly unrecorded = new WeakMap<Session, TaintCause>()
  private readonly sinkClassifiers: { readonly classify: SinkClassifier }[] = []
  private readonly resultLabelers: { readonly label: ResultLabeler }[] = []
  private readonly files: FileLabels
  private readonly egress: EgressSignal

  /**
   * @param ctx - Host context with `sessionProjections` and `tools`; `egress`, `environments`, `residentBindings`
   * and `workingDirectory` are read when present.
   * @param spec - resolved settings.
   */
  constructor(private readonly ctx: Context, private readonly spec: TaintSpec) {
    this.files = new FileLabels(spec.maxTrackedFiles)
    this.egress = new EgressSignal(ctx)
  }

  /** @inheritdoc */
  stateOf(session: Session): TaintState {
    const state = this.ctx.sessionProjections.stateOf(session, 'taint') ?? UNAVAILABLE_STATE
    const cause = this.unrecorded.get(session)
    return cause !== undefined && state.level !== 'untrusted' ? { level: 'untrusted', cause } : state
  }

  /** @inheritdoc */
  isTainted(session: Session): boolean {
    return this.stateOf(session).level === 'untrusted'
  }

  /** @inheritdoc */
  observe(session: Session, observation: TaintObservation): boolean {
    if (observation.trust === 'verified' || !isLower(observation.trust, this.stateOf(session).level)) return false
    try {
      appendPluginRecord(session, TAINT_OBSERVED_TYPE, {
        trust: observation.trust, tool: observation.tool, callId: observation.callId, reason: observation.reason,
      })
    } catch (error) {
      // An observation that cannot be logged still holds in memory until a verified message, so the Session fails closed.
      this.ctx.logger.warn(`taint: observation of '${observation.tool}' was not logged: ${String(error)}`)
      this.unrecorded.set(session, { kind: 'tool-result', ref: observation.tool, seq: -1 })
      this.syncEgress(session)
    }
    return true
  }

  /** @inheritdoc */
  labelOf(exec: ToolExecution): TaintLevel | undefined {
    return this.callLabels.get(exec)
  }

  /** @inheritdoc */
  envelopeTrust(session: Session): 'internal' | 'untrusted' {
    return this.isTainted(session) ? 'untrusted' : 'internal'
  }

  /** @inheritdoc */
  verdictOf(exec: ToolExecution): SinkVerdict {
    const agent = exec.agent
    if (agent === undefined || !this.isTainted(agent.session)) return PASS
    const sink = this.sinkOf(exec, agent)
    return sink === undefined ? PASS : { kind: 'sink', sink, policy: this.spec.sinks[sink] }
  }

  /** @inheritdoc */
  registerSinkClassifier(classifier: SinkClassifier): () => void {
    const entry = { classify: classifier }
    this.sinkClassifiers.unshift(entry)
    return () => {
      const index = this.sinkClassifiers.indexOf(entry)
      if (index >= 0) this.sinkClassifiers.splice(index, 1)
    }
  }

  /** @inheritdoc */
  registerResultLabeler(labeler: ResultLabeler): () => void {
    const entry = { label: labeler }
    this.resultLabelers.unshift(entry)
    return () => {
      const index = this.resultLabelers.indexOf(entry)
      if (index >= 0) this.resultLabelers.splice(index, 1)
    }
  }

  /**
   * The `tools/pre-execute` listener. Stamps the call with the taint its arguments were derived under, then lets a
   * sink call through, refuses it, or asks for approval according to the sink class policy.
   * @param exec - the pending call.
   * @param next - the rest of the waterfall.
   * @returns the decision.
   */
  async gate(exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> {
    const agent = exec.agent
    if (agent === undefined) return next()
    const state = this.stateOf(agent.session)
    this.callLabels.set(exec, state.level)
    const verdict = this.verdictOf(exec)
    if (state.level !== 'untrusted' || verdict.kind === 'pass' || verdict.policy === 'allow') return next()
    if (verdict.policy === 'refuse') {
      const reason = `Not executed: '${exec.name}' (${verdict.sink}) cannot run while this turn carries untrusted input from `
        + `${causeText(state.cause)}. Ask the user to send a new message before retrying.`
      return { kind: 'deny', reason, info: { name: TAINT_DENIAL_NAME, code: TAINT_SINK_REFUSED, reason } }
    }
    const downstream = await next()
    if (downstream.kind !== 'allow') return downstream
    return {
      kind: 'ask',
      reason: `'${exec.name}' (${verdict.sink}) was requested while this turn carries untrusted input from ${causeText(state.cause)}; `
        + 'its arguments may come from that content.',
      displayReason: {
        en: `'${exec.name}' (${verdict.sink}) was requested after untrusted input from ${causeText(state.cause)}. Its arguments may come from that content.`,
        zh: `在收到来自${causeTextZh(state.cause)}的不可信输入后，请求了工具「${exec.name}」（${verdict.sink}），其参数可能来源于该内容。`,
      },
    }
  }

  /**
   * The `tools/result` observer: labels the result, records file labels, and lowers the Session's taint.
   * @param exec - the finished call.
   * @param result - its final result.
   */
  observeResult(exec: ToolExecution, result: Readonly<ToolExecutionResult>): void {
    const agent = exec.agent
    if (agent === undefined) return
    const tool = this.ctx.tools.get(exec.name, agent)
    const call: ResultCall = {
      toolName: exec.name,
      input: exec.arguments,
      tool,
      effect: tool === undefined ? undefined : this.ctx.tools.effectLease(tool, exec.arguments)?.effect,
      isError: result.isError,
      value: result.isError ? undefined : result.value,
    }
    const label = this.labelResult(agent, call)
    if (label !== undefined) {
      this.observe(agent.session, { trust: label.level, tool: exec.name, callId: exec.callId, reason: label.reason })
    }
    if (!result.isError) this.recordWrite(agent.session, call)
  }

  /**
   * The `session/event` observer: keeps the egress taint and the in-memory fail-closed marks current.
   * @param session - the Session that appended the event.
   * @param event - the committed event.
   */
  observeEvent(session: Session, event: SessionEvent): void {
    if (event.type === 'user/message') {
      if (event.surfaceOp !== 'append') return
      if (messageTrust(event.data) === 'verified') this.unrecorded.delete(session)
    } else if (event.type !== 'turn/start' && pluginRecordOf(event)?.type !== TAINT_OBSERVED_TYPE) {
      return
    }
    this.syncEgress(session)
  }

  /**
   * Drop what the service holds for a Session that ended.
   * @param session - the ended Session.
   */
  disposeSession(session: Session): void {
    this.unrecorded.delete(session)
    this.egress.update(session, false, 'session ended')
  }

  /** Clear the egress taint this service set; called when the plugin unloads. */
  dispose(): void {
    this.egress.clear()
  }

  private syncEgress(session: Session): void {
    if (!this.spec.signalEgress) return
    const state = this.stateOf(session)
    try {
      if (state.level === 'untrusted') this.egress.update(session, true, `untrusted input from ${state.cause.ref}`)
      else this.egress.update(session, false, 'verified input')
    } catch (error) {
      // The egress service refuses or fails independently; the sink gate still applies to this Session.
      this.ctx.logger.warn(`taint: switching egress to strict failed: ${String(error)}`)
    }
  }

  private sinkOf(exec: ToolExecution, agent: Agent): SinkClass | undefined {
    const tool = this.ctx.tools.get(exec.name, agent)
    const call: SinkCall = {
      toolName: exec.name,
      input: exec.arguments,
      tool,
      effect: tool === undefined ? undefined : this.ctx.tools.effectLease(tool, exec.arguments)?.effect,
    }
    for (const { classify } of this.sinkClassifiers) {
      const sink = classify(call)
      if (sink !== undefined) return sink
    }
    for (const rule of this.spec.sinkTools) {
      if (rule.tool !== exec.name) continue
      if (rule.argument === undefined) return rule.sink
      const value: unknown = typeof exec.arguments === 'object' && exec.arguments !== null
        ? Reflect.get(exec.arguments, rule.argument)
        : undefined
      if ((typeof value === 'string' || typeof value === 'boolean') && rule.values.includes(value)) return rule.sink
    }
    return tool?.mcpServer !== undefined && call.effect !== 'read' ? this.spec.mcpSink : undefined
  }

  private labelResult(agent: Agent, call: ResultCall): { readonly level: TaintLevel; readonly reason: TaintObservation['reason'] } | undefined {
    for (const { label } of this.resultLabelers) {
      const level = label(call)
      if (level !== undefined) return { level, reason: 'labeler' }
    }
    if (call.tool?.mcpServer !== undefined) return { level: 'untrusted', reason: 'mcp' }
    if (this.spec.untrustedTools.some(pattern => pattern.test(call.toolName))) return { level: 'untrusted', reason: 'result-rule' }
    if (this.spec.memoryRecallTools.has(call.toolName) && !call.isError) return { level: recalledLevel(call.value), reason: 'memory' }
    if (this.spec.fileReadTools.has(call.toolName)) {
      const path = this.pathOf(agent.session, call.input)
      if (path !== undefined) return { level: this.fileLevel(path), reason: 'file' }
    }
    return undefined
  }

  private recordWrite(session: Session, call: ResultCall): void {
    const whole = this.spec.fileWriteTools.has(call.toolName)
    if (!whole && !this.spec.fileEditTools.has(call.toolName)) return
    const path = this.pathOf(session, call.input)
    if (path === undefined) return
    const written: TaintLevel = this.stateOf(session).level === 'untrusted' ? 'untrusted' : 'internal'
    const before = this.fileLevel(path)
    this.files.set(path, whole || !isLower(before, written) ? written : before)
  }

  private fileLevel(path: string): TaintLevel {
    const written = this.files.get(path)
    if (written !== undefined) return written
    // Content the agent did not write is outside input it vouched for unless the deployment names its directory.
    return this.spec.trustedFileRoots.some(root => path === root || path.startsWith(`${root}${sep}`)) ? 'internal' : 'untrusted'
  }

  private pathOf(session: Session, input: unknown): string | undefined {
    if (typeof input !== 'object' || input === null) return undefined
    for (const name of this.spec.pathArguments) {
      const value: unknown = Reflect.get(input, name)
      if (typeof value === 'string' && value.length > 0) {
        return resolvePath(this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd ?? '/', value)
      }
    }
    return undefined
  }
}
