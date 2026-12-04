/**
 * Implementation of `ctx.taint`: the per-Session taint state, result labels, file labels, the sink gate, and
 * the egress signal.
 * @module @moonweaveai/dsh-experimental-taint/service
 */

import { existsSync } from 'node:fs'
import { posix, resolve as resolvePath, sep } from 'node:path'
import { z } from 'zod'
import { Service, type Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-session-projection'
import type {} from '@moonweaveai/dsh-working-directory'
import { appendPluginRecord, pluginRecordOf, type Session, type SessionEvent } from '@moonweaveai/dsh-session'
import type { PreToolDecision, ToolExecution, ToolExecutionResult } from '@moonweaveai/dsh-tools'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { SinkAsk } from '@moonweaveai/dsh-experimental-autonomy'
import type { ToolApprovalClaim } from '@moonweaveai/dsh-experimental-human-inbox'
import type { TaintSpec } from './config.ts'
import { EgressSignal, leasedEnvironments } from './egress.ts'
import { TAINT_DENIAL_NAME, TAINT_SINK_REFUSED } from './errors.ts'
import { canonicalPath, FileLabels, HOST_SCOPE } from './files.ts'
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

/** Provider of `ctx.taint`. Extends Cordis `Service` so classifier and labeler registrations dispose with the caller's fiber. */
export class TaintServiceImpl extends Service implements TaintService {
  private readonly hostCtx: Context
  private readonly callLabels = new WeakMap<ToolExecution, TaintLevel>()
  private readonly dispatched = new WeakSet<ToolExecution>()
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
  constructor(ctx: Context, private readonly spec: TaintSpec, private readonly files: FileLabels) {
    super(ctx, 'taint')
    this.hostCtx = ctx
    this.egress = new EgressSignal(ctx)
  }

  /** @inheritdoc */
  stateOf(session: Session): TaintState {
    const state = this.hostCtx.sessionProjections.stateOf(session, 'taint') ?? UNAVAILABLE_STATE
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
      this.hostCtx.logger.warn(`taint: observation of '${observation.tool}' was not logged: ${String(error)}`)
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
    const dispose = this.ctx.effect(() => {
      const entry = { classify: classifier }
      this.sinkClassifiers.unshift(entry)
      return () => {
        this.sinkClassifiers.splice(this.sinkClassifiers.indexOf(entry), 1)
      }
    }, 'taint.sinkClassifier')
    return () => { void dispose() }
  }

  /** @inheritdoc */
  registerResultLabeler(labeler: ResultLabeler): () => void {
    const dispose = this.ctx.effect(() => {
      const entry = { label: labeler }
      this.resultLabelers.unshift(entry)
      return () => {
        this.resultLabelers.splice(this.resultLabelers.indexOf(entry), 1)
      }
    }, 'taint.resultLabeler')
    return () => { void dispose() }
  }

  /**
   * Mark a call that entered `tools/execute`, so a tainted shell or program call that fails partway still taints the
   * working directory tree while a denied or rejected call does not.
   * @param exec - the dispatched call.
   */
  noteDispatched(exec: ToolExecution): void {
    this.dispatched.add(exec)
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
    if (this.hostCtx.get('autonomy')?.sinkApproved(exec) === true) return downstream
    const argumentsJson = JSON.stringify(exec.arguments ?? null)
    if (argumentsJson.length > this.spec.maxApprovalArgumentChars) {
      const reason = `Not executed: '${exec.name}' (${decision.sink}) needs a human approval, and its ${String(argumentsJson.length)} characters of `
        + `arguments exceed the ${String(this.spec.maxApprovalArgumentChars)} a human can review. Split the action into smaller calls.`
      return { kind: 'deny', reason, info: { name: TAINT_DENIAL_NAME, code: TAINT_SINK_REFUSED, reason } }
    }
    if (!this.describeApproval(exec, agent, argumentsJson)) {
      const reason = `Not executed: '${exec.name}' (${decision.sink}) needs a human approval of this call alone, and the approval could not be prepared.`
      return { kind: 'deny', reason, info: { name: TAINT_DENIAL_NAME, code: TAINT_SINK_REFUSED, reason } }
    }
    return { kind: 'ask', ...this.askText(exec, decision) }
  }

  /**
   * Give the inbox the whole call, so the approval item shows the arguments and no standing allowance satisfies it.
   * @returns false when the inbox cannot describe the call; the call is then refused, never approved without that guarantee.
   */
  private describeApproval(exec: ToolExecution, agent: Agent, argumentsJson: string): boolean {
    const inbox = this.hostCtx.get('humanInbox')
    if (inbox === undefined) return true
    try {
      this.claims.set(exec, inbox.describeToolApproval({
        sessionId: agent.session.id, callId: exec.callId, toolName: exec.name, arguments: argumentsJson, freshApproval: true,
      }))
      return true
    } catch (error) {
      // A second description of one call would let the first one's standing allowance answer this approval.
      this.hostCtx.logger.warn(`taint: the approval of '${exec.name}' was not described: ${String(error)}`)
      return false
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
    const ran = this.dispatched.has(exec)
    this.dispatched.delete(exec)
    const agent = exec.agent
    if (agent === undefined) return
    const tool = this.hostCtx.tools.get(exec.name, agent)
    const call: ResultCall = {
      toolName: exec.name,
      input: exec.arguments,
      tool,
      effect: tool === undefined ? undefined : this.hostCtx.tools.effectLease(tool, exec.arguments)?.effect,
      isError: result.isError,
      value: result.isError ? undefined : result.value,
    }
    const label = this.labelResult(agent, call)
    if (label !== undefined) {
      this.observe(agent.session, { trust: label.level, tool: exec.name, callId: exec.callId, reason: label.reason })
    }
    this.recordWrite(agent.session, call, ran)
    if (this.isTainted(agent.session)) this.syncEgress(agent.session)
  }

  /** Bring the egress state of every live Session in line with its log; called when the plugin loads. */
  reconcile(): void {
    for (const session of this.hostCtx.get('sessions')?.list() ?? []) this.syncEgress(session)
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
      this.hostCtx.logger.warn(`taint: switching egress to strict failed: ${String(error)}`)
    }
  }

  /**
   * The sink class of a call, or undefined when the call is classified as needing no decision: a classifier answered
   * `routine`, the tool is an MCP tool the deployment does not gate, the provider attested it read-only, or its name is
   * routine. A tool with none of these is an `unclassified-tool` sink, so a tool added later cannot act unasked.
   */
  private sinkOf(exec: ToolExecution, agent: Agent): SinkClass | undefined {
    const tool = this.hostCtx.tools.get(exec.name, agent)
    const call: SinkCall = {
      toolName: exec.name,
      input: exec.arguments,
      tool,
      effect: tool === undefined ? undefined : this.hostCtx.tools.effectLease(tool, exec.arguments)?.effect,
    }
    for (const { classify } of this.sinkClassifiers) {
      const sink = classify(call)
      if (sink === 'routine') return undefined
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
    // A tool the agent cannot resolve fails on its own; it runs nothing.
    if (tool === undefined) return undefined
    if (tool.mcpServer !== undefined) return call.effect === 'read' ? undefined : this.spec.mcpSink
    if (call.effect === 'read' || this.spec.routineTools.some(pattern => pattern.test(exec.name))) return undefined
    return 'unclassified-tool'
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
      const where = this.pathOf(agent.session, call.input) ?? this.locate(agent.session, '.')
      return { level: this.readLevel(where), reason: 'file' }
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

  private recordWrite(session: Session, call: ResultCall, dispatched: boolean): void {
    const tainted = this.stateOf(session).level === 'untrusted'
    // Shell and program text can write any file it can reach even if it later fails, and its writes cannot be listed.
    if (dispatched && tainted && this.spec.shellTools.has(call.toolName)) {
      const { scope, path } = this.locate(session, '.')
      this.files.taintTree(scope, path)
      return
    }
    if (call.isError) return
    const operation = this.fileOperation(call)
    if (operation !== 'write' && operation !== 'edit') return
    const where = this.pathOf(session, call.input)
    if (where === undefined) return
    this.files.set(where.scope, where.path, tainted ? 'untrusted' : 'internal', operation === 'write')
  }

  /** The label of a file, or the lowest label under a directory the call searches. */
  private readLevel(where: Located): TaintLevel {
    const own = this.fileLevel(where)
    return own === 'untrusted' || this.files.lowestUnder(where.scope, where.path) !== 'untrusted' ? own : 'untrusted'
  }

  private fileLevel({ scope, path }: Located): TaintLevel {
    const written = this.files.get(scope, path)
    if (written !== undefined) return written
    // Content the agent did not write is outside input it vouched for unless the deployment names its Host directory.
    const trusted = scope === HOST_SCOPE && this.spec.trustedFileRoots.some(root => path === root || path.startsWith(`${root}${sep}`))
    return trusted ? 'internal' : 'untrusted'
  }

  private shellText(toolName: string, input: unknown): string | undefined {
    const argument = this.spec.shellTools.get(toolName)?.argument
    const text = argument === undefined ? undefined : argumentOf(input, argument)
    return typeof text === 'string' ? text : undefined
  }

  /**
   * Whether shell, terminal, or program text may read untrusted file content. The files such text opens cannot be
   * tracked, so a file it names is judged like a `read` of it, text that builds paths at run time counts as touching an
   * untrusted file, and a program that opens files by its own means always does.
   */
  private shellTouchesUntrusted(session: Session, call: ResultCall): boolean {
    if (call.isError) return false
    const text = this.shellText(call.toolName, call.input)
    if (text === undefined) return false
    if (this.spec.shellTools.get(call.toolName)?.dynamic === true || INDIRECTION.test(text)) return true
    for (const token of text.split(TOKEN_BREAKS)) {
      if (token.length === 0 || token.startsWith('-')) continue
      if (this.namesUntrustedFile(this.locate(session, token))) return true
    }
    return false
  }

  /** Whether a word of shell text names a file or directory that holds untrusted content. */
  private namesUntrustedFile(where: Located): boolean {
    // Only the Host filesystem can be probed here; a path in an environment counts when a label names it.
    if (where.scope !== HOST_SCOPE) {
      return this.files.get(where.scope, where.path) === 'untrusted' || this.files.lowestUnder(where.scope, where.path) === 'untrusted'
    }
    return existsSync(where.path) && this.readLevel(where) === 'untrusted'
  }

  /**
   * The filesystem and canonical path a value names for a Session. A Session that leases environments works inside
   * them, so its paths belong to the environments, which the Host cannot resolve links in; any other path is a Host path.
   */
  private locate(session: Session, value: string): Located {
    const base = this.hostCtx.get('workingDirectory')?.get(session) ?? session.header.cwd
    const environments = leasedEnvironments(this.hostCtx, session)
    if (environments.length === 0) return { scope: HOST_SCOPE, path: canonicalPath(resolvePath(base ?? '/', value)) }
    return { scope: environments.join(','), path: posix.resolve(base ?? '/', value) }
  }

  /** The location a call names, or undefined when it names none. */
  private pathOf(session: Session, input: unknown): Located | undefined {
    for (const name of this.spec.pathArguments) {
      const value = argumentOf(input, name)
      if (typeof value === 'string' && value.length > 0) return this.locate(session, value)
    }
    return undefined
  }
}

/** A path on one filesystem: the Host's own, or that of the environments a Session leases. */
interface Located {
  readonly scope: string
  readonly path: string
}

/** Shell text that builds a path at run time or runs other text, so the files it opens cannot be listed. */
const INDIRECTION = /[~$`*?]|\b(?:eval|source|exec|xargs)\b/u

/** Characters that end a word in shell text. */
const TOKEN_BREAKS = /[\s'"=;|&<>(){}]+/u

function argumentOf(input: unknown, name: string): unknown {
  return typeof input === 'object' && input !== null ? Reflect.get(input, name) : undefined
}
