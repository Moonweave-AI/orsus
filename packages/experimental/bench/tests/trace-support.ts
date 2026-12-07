import { createAssistantMessage, createToolResultMessage, ToolCallId } from '@moonweaveai/cantilune-llm'
import { Session, SessionId, type SessionEvent } from '@moonweaveai/cantilune-session'
import { HeartbeatTickId } from '@moonweaveai/cantilune-experimental-heartbeat'
import type { ApprovalOutcome } from '@moonweaveai/cantilune-user-approval'
import { ApprovalRequestId } from '@moonweaveai/cantilune-user-approval'
import { TraceConfig, resolveTraceSettings, type SessionTrace } from '../src/index.ts'

/** Builds a test double that implements only the members a test reads. */
export function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

/** Thresholds with every default, optionally overridden. */
export function thresholds(overrides: Partial<Parameters<typeof TraceConfig>[0]> = {}): ReturnType<typeof resolveTraceSettings> {
  return resolveTraceSettings(TraceConfig(overrides))
}

/** Appends real Session events of the kinds the trace graders read, so seeded traces carry the real event shapes. */
export class TraceBuilder {
  readonly session: Session
  private readonly log: SessionEvent[] = []
  private calls = 0
  private asks = 0
  private readonly turn = 1
  private step = 0

  constructor(id: string) {
    this.session = Session.create(SessionId(id))
    this.log.push(this.session.append('turn/start', { turn: this.turn }))
  }

  /** One model step, optionally with a fee. */
  assistant(costUsd?: number | null): this {
    this.step += 1
    this.log.push(this.session.append('step/start', { turn: this.turn, step: this.step }))
    this.log.push(this.session.append('assistant/message', {
      turn: this.turn,
      step: this.step,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'ok' }], source: { provider: 'p', model: 'm' } }),
      ...costUsd === null ? {} : { usage: { inputTokens: 1, outputTokens: 1, ...costUsd === undefined ? {} : { costUsd } } },
    }, { surfaceOp: 'append' }))
    return this
  }

  /** One tool call and its result. */
  call(name: string, args: unknown, result: { error?: string | true; text?: string; withReasoning?: boolean } = {}): ToolCallId {
    this.calls += 1
    const callId = ToolCallId(`call-${this.calls}`)
    this.step += 1
    this.log.push(this.session.append('tool/call', { turn: this.turn, step: this.step, callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }))
    const failed = result.error !== undefined
    this.log.push(this.session.append('tool/result', {
      turn: this.turn,
      step: this.step,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: result.text ?? (failed ? 'failed' : 'done') }, ...result.withReasoning === true ? [{ type: 'reasoning' as const, text: 'hm' }] : []], isError: failed }),
      ...typeof result.error === 'string' ? { error: { name: 'ToolError', code: result.error } } : {},
    }, { surfaceOp: 'append' }))
    return callId
  }

  /** One approval question and its decision. */
  approval(toolName: string, outcome: ApprovalOutcome = 'allowed-once', callId?: ToolCallId): this {
    this.asks += 1
    const id = ApprovalRequestId(`approval-${this.asks}`)
    this.log.push(this.session.append('approval/asked', { id, toolName, ...callId === undefined ? {} : { callId } }))
    this.log.push(this.session.append('approval/decided', { id, outcome }))
    return this
  }

  /** One heartbeat tick record. */
  tick(outcome: 'nothing-to-report' | 'reported' | 'deferred' | 'dropped' | 'misconfigured'): this {
    this.log.push(this.session.append('heartbeat/tick', {
      tick: HeartbeatTickId(`tick-${this.session.seq}`), at: this.session.seq, outcome, reason: 'test',
      agenda: { check: 0, prepare: 0, maintain: 0, learn: 0, reflect: 0 },
    }, { ignorable: true }))
    return this
  }

  /** The log as the graders read it. */
  trace(): SessionTrace {
    return { sessionId: this.session.id, events: this.log }
  }
}
