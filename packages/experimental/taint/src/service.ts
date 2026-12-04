/**
 * Implementation of `ctx.taint`: the per-Session taint state, result labels, file labels, the sink gate, and
 * the egress signal.
 * @module @moonweaveai/dsh-experimental-taint/service
 */

import { existsSync } from 'node:fs'
import { resolve as resolvePath, sep } from 'node:path'
import { z } from 'zod'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-session-projection'
import type {} from '@moonweaveai/dsh-working-directory'
import { appendPluginRecord, pluginRecordOf, type Session, type SessionEvent } from '@moonweaveai/dsh-session'
import type { PreToolDecision, ToolExecution, ToolExecutionResult } from '@moonweaveai/dsh-tools'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { SinkAsk } from '@moonweaveai/dsh-experimental-autonomy'
import type { ToolApprovalClaim } from '@moonweaveai/dsh-experimental-human-inbox'
import type { TaintSpec } from './config.ts'
import { EgressSignal } from './egress.ts'
import { TAINT_DENIAL_NAME, TAINT_SINK_REFUSED } from './errors.ts'
import { canonicalPath, FileLabels } from './files.ts'
import { isLower, messageTrust } from './projection.ts'
import type {
  ResultCall, ResultLabeler, SinkCall, SinkClass, SinkClassifier, SinkPolicy, SinkVerdict, TaintCause, TaintLevel, TaintObservation,
  TaintService, TaintState,
} from './types.ts'
import { TAINT_OBSERVED_TYPE } from './vocabulary.ts'

const PASS: SinkVerdict = { kind: 'pass' }

/** State read while the projection is unavailable: no input can be vouched for. */
const UNAVAILABLE_STATE: TaintState = Object.freeze({
  level: 'untrusted', cause: Object.freeze({ kind: 'tool-result', ref: 'projection-unavailable', seq: -1 }),
})

/** Fields of a memory recall result that taint reads; the recall tool owns the rest. */
const recallSchema = z.object({ trustFloor: z.enum(['verified', 'internal', 'untrusted']) })

/** The recall result's `trustFloor`: the least trusted level among the returned facts and episodes. */
function recalledLevel(value: unknown): TaintLevel {
  const parsed = recallSchema.safeParse(value)
  // A recall result that cannot be read cannot be shown to hold only trusted facts.
  return parsed.success ? parsed.data.trustFloor : 'untrusted'
}

/** What the autonomy gate and the taint gate share about a sink call that needs a decision. */
interface SinkDecision {
  readonly sink: SinkClass
  readonly policy: Exclude<SinkPolicy, 'allow'>
  readonly cause: TaintCause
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
  private readonly claims = new WeakMap<ToolExecution, ToolApprovalClaim>()
  private readonly egress: EgressSignal

  /**
   * @param ctx - Host context with `sessionProjections` and `tools`; `egress`, `environments`, `residentBindings`
   * and `workingDirectory` are read when present.
   * @param spec - resolved settings.
   * @param files - labels of files the agent wrote.
   */
  constructor(private readonly ctx: Context, private readonly spec: TaintSpec, private readonly files: FileLabels) {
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
   * The sink decision of a call under the current taint.
   * @param exec - the pending call.
   * @returns undefined when the call needs no decision.
   */
  private decide(exec: ToolExecution): SinkDecision | undefined {
    const agent = exec.agent
    if (agent === undefined) return undefined
    const state = this.stateOf(agent.session)
    if (state.level !== 'untrusted') return undefined
    const verdict = this.verdictOf(exec)
    if (verdict.kind === 'pass' || verdict.policy === 'allow') return undefined
    return { sink: verdict.sink, policy: verdict.policy, cause: state.cause }
  }

  /**
   * The decision the autonomy gate applies to a pending call: a refusal is deferred to this plugin, an approval is asked once.
   * @param exec - the pending call.
   * @returns the decision, or undefined when the call is not a sink of a tainted Session.
   */
  sinkAsk(exec: ToolExecution): SinkAsk | undefined {
    const decision = this.decide(exec)
    if (decision === undefined) return undefined
    if (decision.policy === 'refuse') return { policy: 'refuse' }
    return { policy: 'approve', ...this.askText(exec, decision) }
  }

  private askText(exec: ToolExecution, decision: SinkDecision): Pick<SinkAsk, 'reason' | 'displayReason'> {
    const { cause, sink } = decision
    return {
      reason: `'${exec.name}' (${sink}) was requested while this turn carries untrusted input from ${causeText(cause)}; `
        + 'its arguments may come from that content.',
      displayReason: {
        en: `'${exec.name}' (${sink}) was requested after untrusted input from ${causeText(cause)}. Its arguments may come from that content.`,
        zh: `在收到来自${causeTextZh(cause)}的不可信输入后，请求了工具「${exec.name}」（${sink}），其参数可能来源于该内容。`,
      },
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
    // A lease taken since the last event is marked before this call can use it.
    if (state.level === 'untrusted') this.syncEgress(agent.session)
    const decision = this.decide(exec)
    if (decision === undefined) return next()
    if (decision.policy === 'refuse') {
      const reason = `Not executed: '${exec.name}' (${decision.sink}) cannot run while this turn carries untrusted input from `
        + `${causeText(decision.cause)}. Ask the user to send a new message before retrying.`
      return { kind: 'deny', reason, info: { name: TAINT_DENIAL_NAME, code: TAINT_SINK_REFUSED, reason } }
    }
    const downstream = await next()
    if (downstream.kind !== 'allow') return downstream
    // A human already approved this call, with its arguments and this warning, through the autonomy gate.
    if (this.ctx.get('autonomy')?.sinkApproved(exec) === true) return downstream
    const argumentsJson = JSON.stringify(exec.arguments ?? null)
    if (argumentsJson.length > this.spec.maxApprovalArgumentChars) {
      const reason = `Not executed: '${exec.name}' (${decision.sink}) needs a human approval, and its ${String(argumentsJson.length)} characters of `
        + `arguments exceed the ${String(this.spec.maxApprovalArgumentChars)} a human can review. Split the action into smaller calls.`
      return { kind: 'deny', reason, info: { name: TAINT_DENIAL_NAME, code: TAINT_SINK_REFUSED, reason } }
    }
    this.describeApproval(exec, agent, argumentsJson)
    return { kind: 'ask', ...this.askText(exec, decision) }
  }

  /** Give the inbox the whole call, so the approval item shows the arguments and no standing allowance satisfies it. */
  private describeApproval(exec: ToolExecution, agent: Agent, argumentsJson: string): void {
    const inbox = this.ctx.get('humanInbox')
    if (inbox === undefined) return
    try {
      this.claims.set(exec, inbox.describeToolApproval({
        sessionId: agent.session.id, callId: exec.callId, toolName: exec.name, arguments: argumentsJson, freshApproval: true,
      }))
    } catch (error) {
      // The inbox refuses a second description of one call; the approval then proceeds without arguments.
      this.ctx.logger.warn(`taint: the approval of '${exec.name}' was not described: ${String(error)}`)
    }
  }

  /**
   * The `tools/result` observer: labels the result, records file labels, and lowers the Session's taint.
   * @param exec - the finished call.
   * @param result - its final result.
   */
  observeResult(exec: ToolExecution, result: Readonly<ToolExecutionResult>): void {
    this.claims.get(exec)?.release()
    this.claims.delete(exec)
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
    if (this.isTainted(agent.session)) this.syncEgress(agent.session)
  }

  /** Bring the egress state of every live Session in line with its log; called when the plugin loads. */
  reconcile(): void {
    for (const session of this.ctx.get('sessions')?.list() ?? []) this.syncEgress(session)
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
    const shellText = this.shellText(exec.name, exec.arguments)
    if (shellText !== undefined && this.spec.shellEgress.some(pattern => pattern.test(shellText))) return 'external-write'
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
    if (this.fileOperation(call) === 'read') {
      // A search without a path covers the working directory.
      const path = this.pathOf(agent.session, call.input) ?? this.resolveOnHost(agent.session, '.')
      return { level: this.readLevel(path), reason: 'file' }
    }
    if (this.shellTouchesUntrusted(agent.session, call)) return { level: 'untrusted', reason: 'shell' }
    return undefined
  }

  /** How a call uses a file: by its operation argument when the tool has one, otherwise by tool name. */
  private fileOperation(call: SinkCall): 'read' | 'write' | 'edit' | undefined {
    const command = this.spec.fileCommands.get(call.toolName)
    if (command !== undefined) {
      const operation = argumentOf(call.input, command.argument)
      if (typeof operation === 'string' && command.read.has(operation)) return 'read'
      return typeof operation === 'string' && command.write.has(operation) ? 'write' : 'edit'
    }
    if (this.spec.fileReadTools.has(call.toolName)) return 'read'
    if (this.spec.fileWriteTools.has(call.toolName)) return 'write'
    return this.spec.fileEditTools.has(call.toolName) ? 'edit' : undefined
  }

  private recordWrite(session: Session, call: ResultCall): void {
    const operation = this.fileOperation(call)
    if (operation !== 'write' && operation !== 'edit') return
    const path = this.pathOf(session, call.input)
    if (path === undefined) return
    this.files.set(path, this.stateOf(session).level === 'untrusted' ? 'untrusted' : 'internal', operation === 'write')
  }

  /** The label of a file, or the lowest label under a directory the call searches. */
  private readLevel(path: string): TaintLevel {
    const own = this.fileLevel(path)
    return own === 'untrusted' || this.files.lowestUnder(path) !== 'untrusted' ? own : 'untrusted'
  }

  private fileLevel(path: string): TaintLevel {
    const written = this.files.get(path)
    if (written !== undefined) return written
    // Content the agent did not write is outside input it vouched for unless the deployment names its directory.
    return this.spec.trustedFileRoots.some(root => path === root || path.startsWith(`${root}${sep}`)) ? 'internal' : 'untrusted'
  }

  private shellText(toolName: string, input: unknown): string | undefined {
    const argument = this.spec.shellTools.get(toolName)
    const text = argument === undefined ? undefined : argumentOf(input, argument)
    return typeof text === 'string' ? text : undefined
  }

  /**
   * Whether shell, terminal, or program text may read untrusted file content. The files such text opens cannot be
   * tracked, so a file it names is judged like a `read` of it, and text that builds paths at run time counts as
   * touching an untrusted file whenever one exists.
   */
  private shellTouchesUntrusted(session: Session, call: ResultCall): boolean {
    if (call.isError) return false
    const text = this.shellText(call.toolName, call.input)
    if (text === undefined) return false
    if (this.files.hasUntrusted() && INDIRECTION.test(text)) return true
    for (const token of text.split(TOKEN_BREAKS)) {
      if (token.length === 0 || token.startsWith('-')) continue
      const path = this.resolveOnHost(session, token)
      if (existsSync(path) && this.readLevel(path) === 'untrusted') return true
    }
    return false
  }

  private resolveOnHost(session: Session, value: string): string {
    const base = this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd
    return canonicalPath(resolvePath(base ?? '/', value))
  }

  /** The canonical path a call names, or undefined when it names none. */
  private pathOf(session: Session, input: unknown): string | undefined {
    for (const name of this.spec.pathArguments) {
      const value = argumentOf(input, name)
      if (typeof value === 'string' && value.length > 0) return this.resolveOnHost(session, value)
    }
    return undefined
  }
}

/** Shell text that builds a path at run time or runs other text, so the files it opens cannot be listed. */
const INDIRECTION = /[$`*?]|\b(?:eval|source|exec|xargs)\b/u

/** Characters that end a word in shell text. */
const TOKEN_BREAKS = /[\s'"=;|&<>(){}]+/u

function argumentOf(input: unknown, name: string): unknown {
  return typeof input === 'object' && input !== null ? Reflect.get(input, name) : undefined
}
