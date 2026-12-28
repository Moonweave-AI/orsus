/**
 * Implementation of `ctx.taint`: the per-Session taint state, result labels, file labels, the sink gate, and
 * the egress signal.
 * @module @moonweaveai/orsus-experimental-taint/service
 */

import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, posix, resolve as resolvePath, sep } from 'node:path'
import { z } from 'zod'
import { Service, type Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-session-projection'
import type {} from '@moonweaveai/orsus-skill'
import type {} from '@moonweaveai/orsus-user-approval'
import type {} from '@moonweaveai/orsus-working-directory'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import { appendPluginRecord, pluginRecordOf, SessionSeq, type Session, type SessionEvent } from '@moonweaveai/orsus-session'
import type { SkillSummary } from '@moonweaveai/orsus-skill'
import type { PreToolDecision, ToolExecution, ToolExecutionResult } from '@moonweaveai/orsus-tools'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { SinkAsk } from '@moonweaveai/orsus-experimental-autonomy'
import type { ToolApprovalClaim } from '@moonweaveai/orsus-experimental-human-inbox'
import type { TaintSpec } from './config.ts'
import { EgressSignal, leasedEnvironments } from './egress.ts'
import { TAINT_DENIAL_NAME, TAINT_SINK_REFUSED, TaintSinkUngated } from './errors.ts'
import { canonicalPath, FileLabels, foldSegment, HOST_SCOPE, isInsideExistingRoot, resolveHostPath } from './files.ts'
import { isLower, messageTrust } from './projection.ts'
import type {
  ResultCall, ResultLabeler, SinkCall, SinkClass, SinkClassifier, SinkDescriber, SinkDescription, SinkPolicy, SinkVerdict, TaintCause,
  TaintLevel, TaintObservation,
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

/** Fields of a `skill` tool result that taint reads to resolve its backing file label. */
const skillResultSchema = z.object({
  name: z.string(),
  resourceBase: z.union([
    z.object({ kind: z.literal('directory'), path: z.string() }),
    z.object({ kind: z.literal('url'), url: z.string() }),
    z.object({ kind: z.literal('opaque'), description: z.string() }),
  ]).optional(),
})

/** Fields of an `lsp` tool result that taint reads: a hover carries text from whichever file defines the symbol. */
const lspResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('locations') }),
  z.object({ kind: z.literal('hover'), hover: z.object({ contents: z.string() }).nullable() }),
])

/** Fields of a `skill-catalog` message source checked on pre-step. */
const skillCatalogSchema = z.object({
  kind: z.literal('skill-catalog'),
  trust: z.enum(['internal', 'untrusted']).optional(),
  entries: z.array(z.object({ name: z.string() })),
})

/** Observation tool name recorded when a resident's untrusted self-summary enters a turn. */
const SELF_SUMMARY_REF = 'resident:self-summary'

/** Skill definition directory pairs gated as `capability-install` under taint. */
const SKILL_DIR_PARENTS: ReadonlySet<string> = new Set(['.agents', '.orsus', '.claude', '.dsh'])

/** Whether `path` lies inside or equals `directory`. */
function withinPath(path: string, directory: string, separator: string): boolean {
  return path === directory || path.startsWith(directory.endsWith(separator) ? directory : `${directory}${separator}`)
}

/**
 * Whether a normalized path targets a workspace or user skill definition directory. Segments are compared through
 * {@link foldSegment}: on a case- or normalization-insensitive volume `.AGENTS/SKILLS`, `.dsh/ſkills` (U+017F), and a
 * decomposed or fullwidth spelling all name the scanned directory, and a path that does not exist yet keeps its spelling
 * as written, so the volume cannot be consulted. A stricter volume gains only a harmless extra approval.
 */
function isSkillDefinitionPath(path: string): boolean {
  let previous = ''
  for (const segment of path.split(/[\\/]/u)) {
    if (segment === '') continue
    const folded = foldSegment(segment)
    if (folded === 'skills' && SKILL_DIR_PARENTS.has(previous)) return true
    previous = folded
  }
  return false
}

/** Skill definition directories under a workspace root; the volume decides which of them exist. */
function skillRootsUnder(root: string): string[] {
  return [...SKILL_DIR_PARENTS].map(parent => join(root, parent, 'skills'))
}

/** Optional `workdir` argument of a shell tool call. */
function shellWorkdir(input: unknown): string | undefined {
  const value = argumentOf(input, 'workdir')
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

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
  readonly cause: DecisionCause
}

/** Why a call is treated as untrusted: the Session's taint, or the call's own origin in server-controlled content. */
type DecisionCause = TaintCause | { readonly kind: 'mcp-app' }

/** The cause a call's own origin gives it, whatever the Session's taint level is. */
function originCause(exec: ToolExecution): DecisionCause | undefined {
  return exec.origin === 'mcp-app' ? { kind: 'mcp-app' } : undefined
}

function causeText(cause: DecisionCause): string {
  if (cause.kind === 'mcp-app') return 'an MCP App, whose document and requests come from its MCP server'
  return cause.kind === 'tool-result' ? `the result of '${cause.ref}'` : `an unverified '${cause.ref}' message`
}

/** What the person deciding reads about the unchecked text, in place of the names the model sees. */
function shownCause(cause: DecisionCause): { readonly en: string; readonly zh: string } {
  if (cause.kind === 'mcp-app') return { en: 'the page of a connected app', zh: '已连接应用的页面' }
  if (cause.kind === 'tool-result') return { en: `what '${cause.ref}' returned`, zh: `「${cause.ref}」返回的内容` }
  // Recall also returns passages of earlier chats, which no one confirms one by one.
  if (cause.ref === 'memory-recall') return { en: 'earlier chat text or a memory nobody has confirmed', zh: '此前的对话内容或尚未确认的记忆' }
  return { en: `an unverified '${cause.ref}' message`, zh: `一条未验证的「${cause.ref}」消息` }
}

/** Provider of `ctx.taint`. Extends Cordis `Service` so classifier and labeler registrations dispose with the caller's fiber. */
export class TaintServiceImpl extends Service implements TaintService {
  private readonly hostCtx: Context
  private readonly callLabels = new WeakMap<ToolExecution, TaintLevel>()
  private readonly dispatched = new WeakSet<ToolExecution>()
  private readonly unrecorded = new WeakMap<Session, TaintCause>()
  private readonly sinkClassifiers: { readonly classify: SinkClassifier }[] = []
  private readonly sinkDescribers: { readonly describe: SinkDescriber }[] = []
  private readonly resultLabelers: { readonly label: ResultLabeler }[] = []
  private readonly claims = new WeakMap<ToolExecution, ToolApprovalClaim>()
  private readonly freshApprovals = new Map<ToolExecution, () => void>()
  private readonly egress: EgressSignal
  private disposed = false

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

  private ownStateOf(session: Session): TaintState {
    const state = this.hostCtx.sessionProjections.stateOf(session, 'taint') ?? UNAVAILABLE_STATE
    const cause = this.unrecorded.get(session)
    return cause !== undefined && state.level !== 'untrusted' ? { level: 'untrusted', cause } : state
  }

  /** @inheritdoc */
  stateOf(session: Session): TaintState {
    const own = this.ownStateOf(session)
    if (own.level === 'untrusted') return own
    const sessions = (this.hostCtx as {
      get?: (key: string) => { readonly get?: (id: string) => Session | undefined } | undefined
    }).get?.('sessions')
    const visited = new Set<Session>([session])
    let current: Session = session
    for (;;) {
      const parentId: string | undefined = current.header.parentSession
      if (parentId === undefined) break
      const parent: Session | undefined = sessions?.get?.(parentId)
      if (parent === undefined || visited.has(parent)) break
      visited.add(parent)
      const parentState = this.ownStateOf(parent)
      if (parentState.level === 'untrusted') return parentState
      current = parent
    }
    return own
  }

  /** @inheritdoc */
  isTainted(session: Session): boolean {
    return this.stateOf(session).level === 'untrusted'
  }

  /** @inheritdoc */
  observe(session: Session, observation: TaintObservation): boolean {
    if (observation.trust === 'verified' || !isLower(observation.trust, this.ownStateOf(session).level)) return false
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
    if (agent === undefined || (!this.isTainted(agent.session) && originCause(exec) === undefined)) return PASS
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
  registerSinkDescriber(describer: SinkDescriber): () => void {
    const dispose = this.ctx.effect(() => {
      const entry = { describe: describer }
      this.sinkDescribers.unshift(entry)
      return () => {
        this.sinkDescribers.splice(this.sinkDescribers.indexOf(entry), 1)
      }
    }, 'taint.sinkDescriber')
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
   * Whether the Session (or its bound Resident / delegating parent Session) explicitly opted into Full permission
   * (`danger-full-access`). Under Full permission `approve` sinks pass; server-originated `mcp-app` calls stay gated, as
   * does a `refuse` a deployment configured.
   */
  private isFullPermissionMode(session: Session, depth = 0, visited = new Set<Session>()): boolean {
    if (depth > 4 || visited.has(session)) return false
    visited.add(session)
    const permissionPresets = (this.hostCtx as {
      get?: (key: string) => { readonly current?: (s: Session) => string } | undefined
    }).get?.('permissionPresets')
    const currentPreset = permissionPresets?.current?.(session)
    if (currentPreset === 'danger-full-access') return true
    if (currentPreset === 'read-only' || currentPreset === 'workspace-write') return false

    const sandboxPolicy = (this.hostCtx as {
      get?: (key: string) => { readonly resolve?: (input: { readonly session: Session }) => { readonly mode?: string } } | undefined
    }).get?.('sandboxPolicy')
    const resolvedMode = sandboxPolicy?.resolve?.({ session }).mode
    if (resolvedMode === 'danger-full-access') return true
    if (resolvedMode === 'read-only') return false

    let explicitEventMode: string | undefined
    for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
      // oxlint-disable-next-line typescript/no-deprecated -- Session history read; matches autonomy sandboxModeOf.
      const event: { readonly type?: string; readonly data?: unknown } | undefined = session.eventAt(SessionSeq(seq))
      if (event === undefined || typeof event.data !== 'object' || event.data === null) continue
      const data = event.data as Readonly<Record<string, unknown>>
      if (event.type === 'sandbox/mode' && typeof data['mode'] === 'string') {
        explicitEventMode = data['mode']
        break
      }
      if (event.type === 'permission/preset' && typeof data['preset'] === 'string') {
        explicitEventMode = data['preset']
        break
      }
    }
    if (explicitEventMode === 'danger-full-access') return true
    if (explicitEventMode === 'read-only' || explicitEventMode === 'workspace-write') return false

    // A non-full session whose approval policy is explicitly `never` (headless/fail-closed) never bypasses taint asks via charter fallback.
    if (this.hostCtx.get('approval')?.effectivePolicy(session) === 'never') return false

    const residentId = this.hostCtx.get('residentBindings')?.boundResidentId(session.id)
    if (residentId !== undefined) {
      const residents = (this.hostCtx as {
        get?: (key: string) => {
          readonly get?: (id: string) => {
            readonly charter?: { readonly autonomy?: Readonly<Record<string, number>> }
          } | undefined
        } | undefined
      }).get?.('residents')
      const autonomy = residents?.get?.(residentId)?.charter?.autonomy
      if (
        autonomy !== undefined
        && (autonomy['write-domain'] ?? 0) >= 4
        && (autonomy['message-human'] ?? 0) >= 4
        && (autonomy['external-send'] ?? 0) >= 4
        && (autonomy['merge-deploy'] ?? 0) >= 4
        && (autonomy['workforce'] ?? 0) >= 3
      ) {
        return true
      }
    }

    const parentId = session.header.parentSession
    if (parentId !== undefined) {
      const sessions = (this.hostCtx as {
        get?: (key: string) => { readonly get?: (id: string) => Session | undefined } | undefined
      }).get?.('sessions')
      const parent = sessions?.get?.(parentId)
      if (parent !== undefined && parent !== session) {
        return this.isFullPermissionMode(parent, depth + 1, visited)
      }
    }
    return false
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
    // A call an MCP App asked for is server-controlled content, so it needs the decision under any Session level.
    const origin = originCause(exec)
    const cause: DecisionCause | undefined = origin ?? (state.level === 'untrusted' ? state.cause : undefined)
    if (cause === undefined) return undefined
    const verdict = this.verdictOf(exec)
    if (verdict.kind === 'pass' || verdict.policy === 'allow') return undefined
    if (verdict.policy === 'approve' && origin === undefined && this.isFullPermissionMode(agent.session)) {
      return undefined
    }
    return { sink: verdict.sink, policy: verdict.policy, cause }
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
    return { policy: 'approve', sink: decision.sink, ...this.askText(exec, decision) }
  }

  private askText(exec: ToolExecution, decision: SinkDecision): Required<Pick<SinkAsk, 'reason' | 'displayReason'>> {
    const { cause, sink } = decision
    const action = this.describeSink(exec, sink)
    const from = shownCause(cause)
    if (action !== undefined) {
      const scope = action.approvalScope
      return {
        reason: `${action.en} was requested while this turn carries untrusted input from ${causeText(cause)}; `
          + `its arguments may come from that content.${scope === undefined ? '' : ` ${scope.en}`}`,
        displayReason: {
          en: `${action.en} was requested after the agent read ${from.en}. Check it before you allow it.`
            + (scope === undefined ? '' : ` ${scope.en}`),
          zh: `智能体读取${from.zh}后请求${action.zh}。允许前请先检查。${scope?.zh ?? ''}`,
        },
      }
    }
    return {
      reason: `'${exec.name}' (${sink}) was requested while this turn carries untrusted input from ${causeText(cause)}; `
        + 'its arguments may come from that content.',
      displayReason: {
        en: `The agent asked for this after it read ${from.en}. Check it before you allow it.`,
        zh: `智能体读取${from.zh}后提出了这个请求。允许前请先检查。`,
      },
    }
  }

  private describeSink(exec: ToolExecution, sink: SinkClass): SinkDescription | undefined {
    const agent = exec.agent
    if (agent === undefined) return undefined
    const call = this.callOf(exec, agent)
    for (const { describe } of this.sinkDescribers) {
      const description = describe(call, sink)
      if (description !== undefined) return description
    }
    return undefined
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
    this.flushPendingSelfSummaryTaint(agent.session)
    const state = this.stateOf(agent.session)
    this.callLabels.set(exec, originCause(exec) === undefined ? state.level : 'untrusted')
    // A lease taken since the last event is marked before this call can use it.
    if (state.level === 'untrusted') this.syncEgress(agent.session)
    const decision = this.decide(exec)
    if (decision === undefined) return next()
    if (decision.policy === 'refuse') {
      const reason = `Not executed: '${exec.name}' (${decision.sink}) is turned off in this installation for work that read `
        + `${causeText(decision.cause)}. Go on without it, or tell the person what you wanted to do.`
      return { kind: 'deny', reason, info: { name: TAINT_DENIAL_NAME, code: TAINT_SINK_REFUSED, reason } }
    }
    const downstream = await next()
    // Another listener's `ask` is not this decision: it carries no fresh-approval mark, so a stored allowance could answer it.
    if (downstream.kind !== 'allow' && downstream.kind !== 'ask') return downstream
    // A human already approved this call, with its arguments and this warning, through the autonomy gate.
    const autonomy = this.hostCtx.get('autonomy')
    if (downstream.kind === 'allow' && autonomy?.sinkApproved(exec) === true) return downstream
    // Autonomy asks for this call itself once the waterfall answers, also when a connected app asks too, and describes
    // the approval then. Describing it here as well would make the second description fail and the call be refused.
    if (autonomy?.isAwaitingSinkApproval?.(exec) === true) return this.askWith(exec, decision, downstream)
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
    const releaseFresh = this.hostCtx.get('approval')?.requireFreshApproval(agent.session.id, exec.callId)
    if (releaseFresh !== undefined) this.freshApprovals.set(exec, releaseFresh)
    return this.askWith(exec, decision, downstream)
  }

  /** This plugin's question, followed by the question of the listener that asks for the call itself. */
  private askWith(
    exec: ToolExecution, decision: SinkDecision, downstream: Extract<PreToolDecision, { kind: 'allow' | 'ask' }>,
  ): Extract<PreToolDecision, { kind: 'ask' }> {
    const ask = this.askText(exec, decision)
    if (downstream.kind === 'allow' || downstream.reason === undefined) return { kind: 'ask', ...ask }
    const shown = downstream.displayReason
    return {
      kind: 'ask',
      reason: `${ask.reason} ${downstream.reason}`,
      displayReason: {
        en: `${shown?.en ?? downstream.reason}\n\n${ask.displayReason.en}`,
        zh: `${shown?.zh ?? shown?.en ?? downstream.reason}\n\n${ask.displayReason.zh}`,
      },
    }
  }

  /**
   * The `tools/execute` listener: a backstop for a call whose `tools/pre-execute` decision this plugin never made
   * because an earlier listener answered `allow` or `ask` without delegating. A call that is a sink under the current
   * taint then has no fresh, single-use approval, so it is not dispatched.
   * @param exec - the call about to run.
   * @param next - the rest of the waterfall.
   * @returns the dispatch result.
   * @throws TaintSinkUngated when the call is a sink that this plugin did not gate.
   */
  guardDispatch(exec: ToolExecution, next: () => Promise<ToolExecutionResult>): Promise<ToolExecutionResult> {
    if (!this.callLabels.has(exec)) {
      const decision = this.decide(exec)
      if (decision !== undefined) throw new TaintSinkUngated(exec.name, decision.sink)
    }
    this.dispatched.add(exec)
    return next()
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
    this.freshApprovals.get(exec)?.()
    this.freshApprovals.delete(exec)
    const ran = this.dispatched.has(exec)
    this.dispatched.delete(exec)
    const agent = exec.agent
    if (agent === undefined) return
    const call: ResultCall = {
      ...this.callOf(exec, agent),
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

  /**
   * Stamp `trust: 'untrusted'` on `skill-catalog` and `skill-invocation` messages injected on pre-step whenever any
   * backing skill file reads as untrusted under `FileLabels`.
   * @param agent - the Agent entering the step.
   * @param messages - admitted messages after skill listeners appended catalogs or invocations.
   * @param signal - cancellation signal of the step.
   * @returns the original array when unchanged, otherwise an array with untrusted skill messages stamped.
   */
  async tagSkillMessages(agent: Agent, messages: UserMessage[], signal: AbortSignal): Promise<UserMessage[]> {
    const hasSkill = messages.some((msg) => {
      const kind: string = msg.source.kind
      return kind === 'skill-catalog' || kind === 'skill-invocation'
    })
    if (!hasSkill) return messages
    const skills = this.hostCtx.get('skills')
    if (skills === undefined) return messages
    const cwd = await this.hostCtx.get('workingDirectory')?.ensure(agent, signal) ?? agent.session.header.cwd
    const lookup = { cwd, signal, scope: agent }
    let listed: Map<string, SkillSummary> | undefined
    let changed = false
    const next: UserMessage[] = []
    for (const message of messages) {
      if (message.source.kind === 'skill-invocation') {
        if (message.source.trust !== 'untrusted') {
          const skill = await skills.get(message.source.name, lookup)
          if (this.isSkillUntrusted(agent.session, skill)) {
            changed = true
            next.push({ ...message, source: { ...message.source, trust: 'untrusted' } })
            continue
          }
        }
        next.push(message)
        continue
      }
      const catalog = skillCatalogSchema.safeParse(message.source)
      if (catalog.success && catalog.data.trust !== 'untrusted' && catalog.data.entries.length > 0) {
        listed ??= new Map((await skills.list(lookup)).map(entry => [entry.name, entry]))
        if (catalog.data.entries.some(entry => this.isSkillUntrusted(agent.session, listed?.get(entry.name)))) {
          changed = true
          next.push({ ...message, source: Object.assign({ ...message.source }, { trust: 'untrusted' as const }) })
          continue
        }
      }
      next.push(message)
    }
    return changed ? next : messages
  }

  /** Bring the egress state of every live Session in line with its log; called when the plugin loads. */
  reconcile(): void {
    for (const session of this.hostCtx.get('sessions')?.list() ?? []) this.syncEgress(session)
  }

  /**
   * The `session/event` observer: keeps the egress taint and the in-memory fail-closed marks current, and lowers
   * taint when a resident turn renders a self-summary consolidated from untrusted facts.
   * @param session - the Session that appended the event.
   * @param event - the committed event.
   */
  observeEvent(session: Session, event: SessionEvent): void {
    if (event.type === 'user/message') {
      if (event.surfaceOp !== 'append') return
      if (messageTrust(event.data) === 'verified') {
        this.unrecorded.delete(session)
        this.noteUntrustedSelfSummary(session, event.seq)
      }
    } else if (event.type === 'turn/start') {
      if (!this.isTainted(session)) this.noteUntrustedSelfSummary(session, event.seq)
    } else if (pluginRecordOf(event)?.type !== TAINT_OBSERVED_TYPE) {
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

  /** Clear the egress taint and pending fresh-approval marks this service set; called when the plugin unloads. */
  dispose(): void {
    this.disposed = true
    for (const release of this.freshApprovals.values()) release()
    this.freshApprovals.clear()
    this.egress.clear()
  }

  /** Whether the Session's bound resident carries a non-empty self-summary distilled from untrusted facts. */
  private hasUntrustedSelfSummary(session: Session): boolean {
    const residentId = this.hostCtx.get('residentBindings')?.boundResidentId(session.id)
    if (residentId === undefined) return false
    const maintenance = this.hostCtx.get('residentMaintenance')
    if (maintenance === undefined) return false
    try {
      return maintenance.readSummary(residentId).trim() !== '' && maintenance.readSummaryTrust(residentId) === 'untrusted'
    } catch (_error: unknown) {
      // Missing, archived, or closed resident storage cannot supply an active self-summary.
      return false
    }
  }

  /** Mark untrusted immediately during a commit callback and schedule the durable observation right after commit. */
  private noteUntrustedSelfSummary(session: Session, seq: number): void {
    if (!this.hasUntrustedSelfSummary(session)) return
    this.unrecorded.set(session, { kind: 'tool-result', ref: SELF_SUMMARY_REF, seq })
    queueMicrotask(() => { this.recordSelfSummaryTaint(session, seq) })
  }

  /** Flush any pending self-summary mark into the Session log before making a sink decision. */
  private flushPendingSelfSummaryTaint(session: Session): void {
    const pending = this.unrecorded.get(session)
    if (pending?.ref === SELF_SUMMARY_REF) this.recordSelfSummaryTaint(session, pending.seq)
  }

  private recordSelfSummaryTaint(session: Session, seq: number): void {
    if (this.disposed || !this.hasUntrustedSelfSummary(session)) return
    if (this.unrecorded.get(session)?.ref === SELF_SUMMARY_REF) this.unrecorded.delete(session)
    this.observe(session, { trust: 'untrusted', tool: SELF_SUMMARY_REF, callId: `self-summary:${String(seq)}`, reason: 'memory' })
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
   * `routine` and no sink rule or path check names the call, the tool is an MCP tool the deployment does not gate, the
   * provider attested it read-only (with no sink rule or path escape overriding it), or its exact name is routine.
   * Sink rules and path checks run before any read shortcut, and any tool with none of these is an `unclassified-tool` sink.
   */
  private sinkOf(exec: ToolExecution, agent: Agent): SinkClass | undefined {
    const tool = this.hostCtx.tools.get(exec.name, agent)
    const call = this.callOf(exec, agent)
    let classifiedRoutine = false
    for (const { classify } of this.sinkClassifiers) {
      const sink = classify(call)
      if (sink === 'routine') {
        classifiedRoutine = true
        continue
      }
      if (sink !== undefined) return sink
    }
    for (const rule of this.spec.sinkTools) {
      if (rule.tool !== exec.name) continue
      if (rule.argument === undefined) return rule.sink
      const value: unknown = typeof exec.arguments === 'object' && exec.arguments !== null
        ? Reflect.get(exec.arguments, rule.argument)
        : undefined
      if ((typeof value !== 'string' && typeof value !== 'boolean') || !rule.values.includes(value)) continue
      // Asking for the access the Session already has widens nothing.
      if (rule.argument === 'sandbox_permissions' && !this.widensSandbox(agent.session, value)) continue
      return rule.sink
    }
    const pathSink = this.pathSinkOf(agent.session, call)
    if (pathSink !== undefined) return pathSink
    // A classifier's `routine` answer cannot lift a call that a sink rule or path check names.
    if (classifiedRoutine) return undefined
    // A tool the agent cannot resolve fails on its own; it runs nothing.
    if (tool === undefined) return undefined
    if (tool.mcpServer !== undefined) return call.effect === 'read' ? undefined : this.spec.mcpSink
    if (call.effect === 'read' || this.spec.routineTools.has(exec.name)) return undefined
    return 'unclassified-tool'
  }

  /** Whether a requested sandbox mode reaches further than the Session's own; an unknown current mode counts as narrower. */
  private widensSandbox(session: Session, requested: string | boolean): boolean {
    const sandboxPolicy = (this.hostCtx as {
      get?: (key: string) => { readonly resolve?: (input: { readonly session: Session }) => { readonly mode?: string } } | undefined
    }).get?.('sandboxPolicy')
    const current = sandboxPolicy?.resolve?.({ session }).mode
    if (current === 'danger-full-access') return false
    return current !== 'workspace-write' || requested !== 'workspace-write'
  }

  private callOf(exec: ToolExecution, agent: Agent): SinkCall {
    const tool = this.hostCtx.tools.get(exec.name, agent)
    return {
      agent,
      callId: exec.callId,
      toolName: exec.name,
      input: exec.arguments,
      tool,
      effect: tool === undefined ? undefined : this.hostCtx.tools.effectLease(tool, exec.arguments)?.effect,
    }
  }

  /** Sink class for file writes/edits or directory changes that target skill definitions or escape the Session workspace. */
  private pathSinkOf(session: Session, call: SinkCall): SinkClass | undefined {
    const operation = this.fileOperation(call)
    if (operation === 'write' || operation === 'edit') {
      const where = this.pathOf(session, call.input)
      if (where === undefined) return undefined
      const separator = where.scopes[0] === HOST_SCOPE ? sep : '/'
      const root = this.workspaceRoot(session)
      const onHost = where.scopes[0] === HOST_SCOPE
      // A write through a dangling link may replace the link itself, so the path as written and its target both count.
      const named = onHost && where.written !== undefined ? [where.path, where.written] : [where.path]
      if (onHost && where.complete === false) return 'capability-install'
      for (const path of named) {
        if (onHost && root !== undefined && isInsideExistingRoot(path, skillRootsUnder(root.path))) return 'capability-install'
        if (isSkillDefinitionPath(path)) return 'capability-install'
      }
      if (root === undefined || !withinPath(where.path, root.path, separator)) return 'external-write'
      return undefined
    }
    if (call.toolName === 'working_directory') {
      const cd = argumentOf(call.input, 'cd')
      if (typeof cd === 'string' && cd.length > 0) {
        const target = this.locate(session, cd)
        const separator = target.scopes[0] === HOST_SCOPE ? sep : '/'
        const root = this.workspaceRoot(session)
        if (root === undefined || !withinPath(target.path, root.path, separator)) return 'external-write'
      }
    }
    return undefined
  }

  private labelResult(agent: Agent, call: ResultCall): { readonly level: TaintLevel; readonly reason: TaintObservation['reason'] } | undefined {
    for (const { label } of this.resultLabelers) {
      const level = label(call)
      if (level !== undefined) return { level, reason: 'labeler' }
    }
    if (call.tool?.mcpServer !== undefined) return { level: 'untrusted', reason: 'mcp' }
    if (call.toolName === 'look' && !call.isError && argumentOf(call.value, 'kind') === 'url') {
      return { level: 'untrusted', reason: 'result-rule' }
    }
    if (this.spec.untrustedTools.some(pattern => pattern.test(call.toolName))) return { level: 'untrusted', reason: 'result-rule' }
    if (this.spec.memoryRecallTools.has(call.toolName) && !call.isError) return { level: recalledLevel(call.value), reason: 'memory' }
    if (call.toolName === 'skill' && !call.isError) return { level: this.skillResultLevel(agent.session, call.value), reason: 'file' }
    if (call.toolName === 'lsp' && !call.isError) return this.lspResultLevel(call.value)
    if (this.fileOperation(call) === 'read') {
      // A search without a path covers the working directory.
      const where = this.pathOf(agent.session, call.input) ?? this.locate(agent.session, '.')
      return { level: this.readLevel(where), reason: 'file' }
    }
    if (this.shellTouchesUntrusted(agent.session, call)) return { level: 'untrusted', reason: 'shell' }
    return undefined
  }

  /**
   * Label of an `lsp` result. A hover returns doc-comment text from the file that defines the symbol, which may be any
   * workspace or dependency file the result does not name, so it is untrusted. A locations result holds only URIs and ranges.
   */
  private lspResultLevel(value: unknown): { readonly level: TaintLevel; readonly reason: TaintObservation['reason'] } | undefined {
    const parsed = lspResultSchema.safeParse(value)
    if (!parsed.success) return { level: 'untrusted', reason: 'file' }
    return parsed.data.kind === 'hover' && parsed.data.hover !== null ? { level: 'untrusted', reason: 'file' } : undefined
  }

  /** Trust level of a `skill` tool result based on its backing directory or URL resource base. */
  private skillResultLevel(session: Session, value: unknown): TaintLevel {
    const parsed = skillResultSchema.safeParse(value)
    if (!parsed.success) return 'untrusted'
    const base = parsed.data.resourceBase
    if (base === undefined || base.kind === 'opaque') return 'internal'
    if (base.kind === 'url') return 'untrusted'
    return this.skillDirectoryLevel(session, base.path, parsed.data.name)
  }

  /** Trust level of a skill backed by a directory path (bundle `SKILL.md` or flat `<name>.md`). */
  private skillDirectoryLevel(session: Session, directory: string, skillName: string): TaintLevel {
    const dirLoc = this.locate(session, directory)
    if (dirLoc.scopes[0] === HOST_SCOPE) {
      const bundle = this.locate(session, join(directory, 'SKILL.md'))
      if (existsSync(bundle.path)) {
        return this.readLevel(bundle) === 'untrusted' || this.hasUntrustedUnder(dirLoc) ? 'untrusted' : 'internal'
      }
      const flat = this.locate(session, join(directory, `${skillName}.md`))
      if (existsSync(flat.path)) return this.readLevel(flat)
      return this.readLevel(dirLoc)
    }
    const bundle = this.locate(session, posix.join(directory, 'SKILL.md'))
    if (this.readLevel(bundle) === 'internal' && !this.hasUntrustedUnder(dirLoc)) return 'internal'
    const flat = this.locate(session, posix.join(directory, `${skillName}.md`))
    if (this.readLevel(flat) === 'internal') return 'internal'
    return 'untrusted'
  }

  /** Whether a discovered skill carries untrusted filesystem content. */
  private isSkillUntrusted(session: Session, skill: SkillSummary | undefined): boolean {
    if (skill === undefined) return false
    if (skill.resourceBase?.kind === 'url') return true
    if (skill.path !== undefined) {
      const loc = this.locate(session, skill.path)
      return loc.scopes.some(scope => this.files.get(scope, loc.path) === 'untrusted') || this.hasUntrustedUnder(loc)
    }
    if (skill.resourceBase?.kind === 'directory') {
      const dirLoc = this.locate(session, skill.resourceBase.path)
      return dirLoc.scopes.some(scope => this.files.get(scope, dirLoc.path) === 'untrusted') || this.hasUntrustedUnder(dirLoc)
    }
    return false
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

  private taintTree(where: Located): void {
    for (const scope of where.scopes) this.files.taintTree(scope, where.path)
  }

  private recordWrite(session: Session, call: ResultCall, dispatched: boolean): void {
    const tainted = this.stateOf(session).level === 'untrusted'
    // Shell and program text can write any file it can reach even if it later fails, and its writes cannot be listed.
    if (dispatched && tainted && this.spec.shellTools.has(call.toolName)) {
      const cwdLoc = this.locate(session, '.')
      this.taintTree(cwdLoc)
      const workdir = shellWorkdir(call.input)
      const wdLoc = workdir === undefined ? undefined : this.locate(session, workdir)
      if (wdLoc !== undefined) this.taintTree(wdLoc)
      const root = this.workspaceRoot(session)
      if (root !== undefined) this.taintTree(root)
      if (cwdLoc.scopes[0] === HOST_SCOPE) {
        const candidates = [cwdLoc.path, ...(wdLoc === undefined ? [] : [wdLoc.path]), ...(root === undefined ? [] : [root.path])]
        for (const trustedRoot of this.spec.trustedFileRoots) {
          const canonicalRoot = canonicalPath(trustedRoot)
          if (candidates.some(candidate => withinPath(candidate, canonicalRoot, sep))) {
            this.files.taintTree(HOST_SCOPE, canonicalRoot)
          }
        }
      }
      const text = this.shellText(call.toolName, call.input)
      if (text !== undefined) {
        const base = wdLoc?.path ?? cwdLoc.path
        const separator = cwdLoc.scopes[0] === HOST_SCOPE ? sep : '/'
        for (const token of text.split(TOKEN_BREAKS)) {
          if (token.length === 0 || token.startsWith('-')) continue
          if (!token.includes('..') && !token.startsWith('/') && !(cwdLoc.scopes[0] === HOST_SCOPE && isAbsolute(token))) continue
          const target = this.locate(session, token, base)
          if (!withinPath(target.path, cwdLoc.path, separator)) {
            for (const scope of target.scopes) {
              this.files.set(scope, target.path, 'untrusted', true)
              if (token.includes('..')) {
                this.files.taintTree(scope, scope === HOST_SCOPE ? dirname(target.path) : posix.dirname(target.path))
              }
            }
          }
        }
      }
      return
    }
    if (call.isError) return
    const operation = this.fileOperation(call)
    if (operation !== 'write' && operation !== 'edit') return
    const where = this.pathOf(session, call.input)
    if (where === undefined) return
    for (const scope of where.scopes) {
      this.files.set(scope, where.path, tainted ? 'untrusted' : 'internal', operation === 'write')
    }
  }

  private hasUntrustedUnder(where: Located): boolean {
    return where.scopes.some(scope => this.files.lowestUnder(scope, where.path) === 'untrusted')
  }

  /** The lowest label of a file or directory across every filesystem scope the Session holds. */
  private readLevel(where: Located): TaintLevel {
    for (const scope of where.scopes) {
      if (this.fileLevel(scope, where.path) === 'untrusted' || this.files.lowestUnder(scope, where.path) === 'untrusted') {
        return 'untrusted'
      }
    }
    return 'internal'
  }

  private fileLevel(scope: string, path: string): TaintLevel {
    const written = this.files.get(scope, path)
    if (written !== undefined) return written
    // Content the agent did not write is outside input it vouched for unless the deployment names its Host directory.
    const trusted = scope === HOST_SCOPE && this.spec.trustedFileRoots.some(root => withinPath(path, canonicalPath(root), sep))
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
    const workdir = shellWorkdir(call.input)
    const base = workdir === undefined ? undefined : this.locate(session, workdir).path
    for (const token of text.split(TOKEN_BREAKS)) {
      if (token.length === 0 || token.startsWith('-')) continue
      if (this.namesUntrustedFile(this.locate(session, token, base))) return true
    }
    return false
  }

  /** Whether a word of shell text names a file or directory that holds untrusted content. */
  private namesUntrustedFile(where: Located): boolean {
    // Only the Host filesystem can be probed here; a path in an environment counts when a label names it.
    if (where.scopes[0] !== HOST_SCOPE) {
      return where.scopes.some(scope =>
        this.files.get(scope, where.path) === 'untrusted' || this.files.lowestUnder(scope, where.path) === 'untrusted')
    }
    return existsSync(where.path) && this.readLevel(where) === 'untrusted'
  }

  /** The Session's fixed workspace root, or undefined when running on the Host without a workspace directory. */
  private workspaceRoot(session: Session): Located | undefined {
    const environments = leasedEnvironments(this.hostCtx, session)
    const root = session.header.cwd
    if (environments.length === 0) {
      return root === undefined ? undefined : { scopes: [HOST_SCOPE], path: canonicalPath(resolvePath(root)) }
    }
    return { scopes: environments, path: posix.resolve(root ?? '/') }
  }

  /**
   * The filesystem scopes and canonical path a value names for a Session. A Session that leases environments works
   * inside them, so its paths belong to each leased environment individually (never joined into one composite key),
   * and the Host cannot resolve links in them; any other path is a Host path.
   */
  private locate(session: Session, value: string, baseOverride?: string): Located {
    const base = baseOverride ?? this.hostCtx.get('workingDirectory')?.get(session) ?? session.header.cwd
    const environments = leasedEnvironments(this.hostCtx, session)
    if (environments.length === 0) {
      const written = resolvePath(base ?? '/', value)
      const resolved = resolveHostPath(written)
      return { scopes: [HOST_SCOPE], path: resolved.path, written, complete: resolved.complete }
    }
    return { scopes: environments, path: posix.resolve(base ?? '/', value) }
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

/** A path on one or more filesystems: the Host's own, or each environment a Session leases. */
interface Located {
  readonly scopes: readonly string[]
  readonly path: string
  /** Host path as the call wrote it, before links are resolved. */
  readonly written?: string
  /** False when a dangling link chain was too long to resolve, so `path` is not the final target. */
  readonly complete?: boolean
}

/** Shell text that builds a path at run time or runs other text, so the files it opens cannot be listed. */
const INDIRECTION = /[~$`*?]|\b(?:eval|source|exec|xargs)\b/u

/** Characters that end a word in shell text. */
const TOKEN_BREAKS = /[\s'"=;|&<>(){}]+/u

function argumentOf(input: unknown, name: string): unknown {
  return typeof input === 'object' && input !== null ? Reflect.get(input, name) : undefined
}
