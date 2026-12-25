/**
 * Mapping of Session events to OpenTelemetry GenAI spans.
 * @module @moonweaveai/orsus-experimental-otel-genai/spans
 */

import { SpanKind, SpanStatusCode, trace, ROOT_CONTEXT, type Context as OtelContext, type Span, type Tracer } from '@opentelemetry/api'
import type { ContentBlock } from '@moonweaveai/orsus-llm'
import type { SessionEvent, SessionId } from '@moonweaveai/orsus-session'
import { scrubCaptured } from './scrub.ts'

/** Version of the OpenTelemetry GenAI semantic conventions whose attribute names the spans use. */
export const GENAI_SEMCONV_VERSION = '1.37.0'

/** `gen_ai.operation.name` values this recorder emits. */
const OPERATION = { agent: 'invoke_agent', model: 'chat', tool: 'execute_tool' } as const

/** Settings that decide what content reaches a span. */
export interface SpanContentPolicy {
  /** Whether prompt, completion, and tool argument or result text is attached to spans. */
  readonly captureContent: boolean
  /** Maximum characters of each captured text value. */
  readonly maxContentChars: number
}

/** The session facts a span carries; the full Session is never read. */
export interface SpanSession {
  /** Session id, recorded as `gen_ai.conversation.id`. */
  readonly id: SessionId
  /** Agent preset name, recorded as `gen_ai.agent.name` when present. */
  readonly agentPreset?: string | undefined
}

interface ModelRoute {
  readonly provider: string
  readonly model: string
}

type CapturedInput =
  | { readonly role: 'user'; readonly text: string }
  | { readonly role: 'tool'; readonly callId: string; readonly text: string }

/** `gen_ai.tool.name` of a call whose name is not a registered tool. */
export const UNKNOWN_TOOL_NAME = 'unknown_tool'

interface OpenStep {
  readonly span: Span
  readonly context: OtelContext
}

interface SessionTrace {
  turn: { readonly span: Span; readonly context: OtelContext } | undefined
  step: OpenStep | undefined
  /** The model call of the open step until its assistant message arrives. */
  chat: Span | undefined
  /** Model attempts that settled without a message in the open step. */
  attempts: number
  readonly tools: Map<string, Span>
  route: ModelRoute | undefined
  inputs: CapturedInput[]
  /** Time of the latest observed event; open spans end there when the session closes. */
  lastTime: number
}

/** Joins the visible text of content blocks; images, files, reasoning, and tool changes contribute nothing. */
function textOf(content: readonly ContentBlock[]): string {
  const parts: string[] = []
  for (const block of content) if (block.type === 'text') parts.push(block.text)
  return parts.join('\n')
}

/**
 * Records one span tree per turn: `invoke_agent` (turn) > `orsus.agent.step` > `chat` (model call) and
 * `execute_tool`. Span times are the Session event times, so a replayed log yields the same spans.
 * Prompt, completion, and tool content is attached only under {@link SpanContentPolicy.captureContent}, after scrubbing.
 */
export class GenAiSpanRecorder {
  private readonly sessions = new Map<SessionId, SessionTrace>()

  /**
   * @param tracer - tracer of the span channel.
   * @param policy - content capture settings.
   * @param isRegisteredTool - whether a model-emitted tool name is registered; any other name is exported as {@link UNKNOWN_TOOL_NAME}.
   */
  constructor(
    private readonly tracer: Tracer,
    private readonly policy: SpanContentPolicy,
    private readonly isRegisteredTool: (name: string) => boolean,
  ) {}

  /**
   * Fold one appended Session event into the session's open spans.
   * @param session - session facts for the event.
   * @param event - the appended event.
   */
  observe(session: SpanSession, event: SessionEvent): void {
    const state = this.stateOf(session.id)
    state.lastTime = event.time
    switch (event.type) {
      case 'turn/start': {
        this.closeTurn(state, event.time, 'turn_replaced')
        const name = session.agentPreset
        const span = this.tracer.startSpan(name === undefined ? OPERATION.agent : `${OPERATION.agent} ${name}`, {
          kind: SpanKind.INTERNAL, startTime: event.time,
          attributes: {
            'gen_ai.operation.name': OPERATION.agent,
            'gen_ai.conversation.id': session.id,
            'orsus.turn.number': event.data.turn,
            ...name === undefined ? {} : { 'gen_ai.agent.name': name },
          },
        }, ROOT_CONTEXT)
        state.turn = { span, context: trace.setSpan(ROOT_CONTEXT, span) }
        return
      }
      case 'turn/end': {
        const failed = event.data.reason.kind === 'error'
        state.turn?.span.setAttribute('orsus.turn.end_reason', event.data.reason.kind)
        this.closeTurn(state, event.time, failed ? 'turn_error' : undefined)
        return
      }
      case 'step/start': {
        this.closeStep(state, event.time, 'step_replaced')
        const parent = state.turn?.context ?? ROOT_CONTEXT
        const span = this.tracer.startSpan('orsus.agent.step', {
          kind: SpanKind.INTERNAL, startTime: event.time,
          attributes: { 'gen_ai.conversation.id': session.id, 'orsus.turn.number': event.data.turn, 'orsus.step.number': event.data.step },
        }, parent)
        const context = trace.setSpan(parent, span)
        const chat = this.tracer.startSpan(OPERATION.model, {
          kind: SpanKind.CLIENT, startTime: event.time,
          attributes: { 'gen_ai.operation.name': OPERATION.model, 'gen_ai.conversation.id': session.id },
        }, context)
        state.step = { span, context }
        state.chat = chat
        state.attempts = 0
        return
      }
      case 'step/end':
        this.closeStep(state, event.time, undefined)
        return
      case 'request/header':
        state.route = { provider: event.data.header.config.provider, model: event.data.header.config.model }
        return
      case 'user/message':
        if (this.policy.captureContent) state.inputs.push({ role: 'user', text: textOf(event.data.content) })
        return
      case 'assistant/attempt':
        state.attempts += 1
        return
      case 'assistant/message':
        this.endChat(state, event)
        return
      case 'tool/call': {
        const parent = state.step?.context ?? state.turn?.context ?? ROOT_CONTEXT
        const toolName = this.isRegisteredTool(event.data.name) ? event.data.name : UNKNOWN_TOOL_NAME
        const span = this.tracer.startSpan(`${OPERATION.tool} ${toolName}`, {
          kind: SpanKind.INTERNAL, startTime: event.time,
          attributes: {
            'gen_ai.operation.name': OPERATION.tool,
            'gen_ai.tool.name': toolName,
            'gen_ai.tool.call.id': event.data.callId,
            'gen_ai.tool.type': 'function',
            'gen_ai.conversation.id': session.id,
            ...this.policy.captureContent ? { 'gen_ai.tool.call.arguments': scrubCaptured(event.data.arguments, this.policy.maxContentChars) } : {},
          },
        }, parent)
        state.tools.set(event.data.callId, span)
        return
      }
      case 'tool/result': {
        const callId = event.data.message.toolCallId
        const span = state.tools.get(callId)
        const text = textOf(event.data.message.content)
        if (this.policy.captureContent) state.inputs.push({ role: 'tool', callId, text })
        if (span === undefined) return
        state.tools.delete(callId)
        if (this.policy.captureContent) span.setAttribute('gen_ai.tool.call.result', scrubCaptured(text, this.policy.maxContentChars))
        if (event.data.effectKind !== undefined) span.setAttribute('orsus.tool.effect_kind', event.data.effectKind)
        if (event.data.message.isError === true) {
          span.setAttribute('error.type', event.data.error?.code ?? 'tool_error')
          span.setStatus({ code: SpanStatusCode.ERROR })
        }
        span.end(event.time)
        return
      }
      default:
        return
    }
  }

  /**
   * Forget a disposed session, ending its open spans as interrupted at the time of its latest event.
   * @param id - the disposed session.
   */
  closeSession(id: SessionId): void {
    const state = this.sessions.get(id)
    if (state === undefined) return
    this.closeTurn(state, state.lastTime, 'session_closed')
    this.sessions.delete(id)
  }

  /**
   * End every open span of every session, for plugin teardown.
   */
  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.closeSession(id)
  }

  private stateOf(id: SessionId): SessionTrace {
    let state = this.sessions.get(id)
    if (state === undefined) {
      state = {
        turn: undefined, step: undefined, chat: undefined, attempts: 0, tools: new Map(), route: undefined, inputs: [], lastTime: 0,
      }
      this.sessions.set(id, state)
    }
    return state
  }

  private endChat(state: SessionTrace, event: SessionEvent<'assistant/message'>): void {
    const { chat } = state
    if (chat === undefined) return
    state.chat = undefined
    const { message, usage } = event.data
    const requested = state.route
    const provider = message.source.provider
    chat.updateName(`${OPERATION.model} ${message.source.model}`)
    chat.setAttributes({
      'gen_ai.provider.name': provider,
      'gen_ai.request.model': requested?.model ?? message.source.model,
      'gen_ai.response.model': message.source.model,
    })
    const hasToolCalls = message.content.some(block => block.type === 'tool-call')
    const finishReason = event.data.interrupted === true ? 'cancelled' : hasToolCalls ? 'tool_calls' : 'stop'
    chat.setAttribute('gen_ai.response.finish_reasons', [finishReason])
    if (usage !== undefined) {
      chat.setAttributes({
        'gen_ai.usage.input_tokens': usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0),
        'gen_ai.usage.output_tokens': usage.outputTokens,
      })
    }
    if (this.policy.captureContent) {
      const max = this.policy.maxContentChars
      chat.setAttribute('gen_ai.input.messages', JSON.stringify(state.inputs.map(input => ({
        role: input.role,
        parts: [input.role === 'tool'
          ? { type: 'tool_call_response', id: input.callId, response: scrubCaptured(input.text, max) }
          : { type: 'text', content: scrubCaptured(input.text, max) }],
      }))))
      const parts: { type: string; [field: string]: unknown }[] = []
      for (const block of message.content) {
        if (block.type === 'text') parts.push({ type: 'text', content: scrubCaptured(block.text, max) })
        else if (block.type === 'tool-call') parts.push({ type: 'tool_call', id: block.id, name: block.name, arguments: scrubCaptured(block.arguments, max) })
      }
      chat.setAttribute('gen_ai.output.messages', JSON.stringify([{ role: 'assistant', parts, finish_reason: finishReason }]))
    }
    state.inputs = []
    chat.end(event.time)
  }

  private closeStep(state: SessionTrace, time: number, interrupted: string | undefined): void {
    const step = state.step
    if (step === undefined) return
    state.step = undefined
    for (const [callId, span] of state.tools) {
      span.setAttribute('error.type', interrupted ?? 'tool_without_result')
      span.setStatus({ code: SpanStatusCode.ERROR })
      span.end(time)
      state.tools.delete(callId)
    }
    if (state.chat !== undefined) {
      state.chat.setAttribute('error.type', interrupted ?? 'model_call_failed')
      state.chat.setAttribute('orsus.model.failed_attempts', state.attempts)
      state.chat.setStatus({ code: SpanStatusCode.ERROR })
      state.chat.end(time)
      state.chat = undefined
    }
    if (interrupted !== undefined) {
      step.span.setAttribute('error.type', interrupted)
      step.span.setStatus({ code: SpanStatusCode.ERROR })
    }
    step.span.end(time)
  }

  private closeTurn(state: SessionTrace, time: number, failure: string | undefined): void {
    this.closeStep(state, time, failure)
    const turn = state.turn
    if (turn === undefined) return
    state.turn = undefined
    if (failure !== undefined) {
      turn.span.setAttribute('error.type', failure)
      turn.span.setStatus({ code: SpanStatusCode.ERROR })
    }
    turn.span.end(time)
  }
}
