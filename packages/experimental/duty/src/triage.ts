/**
 * Daily resident triage session: one triage thread per resident per day
 * evaluated with structured JSON output and a configurable low-cost model route.
 * @module @moonweaveai/dsh-experimental-duty/triage
 */

import { z } from 'zod'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { createUserMessage } from '@moonweaveai/dsh-llm'
import type { ContentBlock, LlmCallConfig, MessageId } from '@moonweaveai/dsh-llm'
import type { SessionEvent, SessionId } from '@moonweaveai/dsh-session'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { ResidentId, TopicKey, type ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type {
  TriageCandidate, TriageDecision, TriageHandler,
} from './types.ts'

declare module '@moonweaveai/dsh-llm' {
  interface MessageSourceMap {
    'duty-triage': {
      kind: 'duty-triage'
      residentId: ResidentId
      day: string
    }
  }
}

/** Structured JSON schema for model triage replies. */
export const triageReplySchema = z.object({
  act: z.boolean(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
  topicKey: z.string().min(1).optional(),
  reason: z.string().optional(),
})

/** Parsed triage model output. */
export type TriageReply = z.infer<typeof triageReplySchema>

/** Function that reads session events asynchronously from persistence or memory. */
export type SessionEventReader = (
  sessionId: SessionId,
  from?: number,
  length?: number,
) => Promise<readonly SessionEvent[]>

/**
 * Split a model specifier into optional provider and model identifier.
 * @param route - specifier string such as 'provider/model' or 'model'.
 * @returns parsed provider and model components.
 */
export function parseModelRoute(route: string): { provider?: string | undefined; model: string } {
  const slash = route.indexOf('/')
  if (slash === -1) {
    return { model: route }
  }
  return {
    provider: route.slice(0, slash),
    model: route.slice(slash + 1),
  }
}

/**
 * Format the triage prompt for one candidate trigger event and duty.
 * @param candidate - candidate trigger event and target resident/duty.
 * @returns prompt text instructing the model to return structured triage JSON.
 */
export function formatTriagePrompt(candidate: TriageCandidate): string {
  const { event, dutyId, residentId } = candidate
  const payloadJson = JSON.stringify(event.payload, null, 2)
  return [
    `You are the triage evaluator for resident agent "${residentId}".`,
    `Evaluate whether to activate duty "${dutyId}" for the following incoming trigger event:`,
    '',
    `- Event ID: ${event.id}`,
    `- Kind: ${event.kind}`,
    `- Source: ${event.origin.source}${event.origin.ref ? ` (${event.origin.ref})` : ''}`,
    `- Trust: ${event.trust}`,
    `- Occurred At: ${event.occurredAt.toISOString()}`,
    '- Payload:',
    payloadJson,
    '',
    'Evaluate whether this event requires action. Return ONLY a valid JSON object matching this schema:',
    '{',
    '  "act": boolean,',
    '  "priority"?: "low" | "normal" | "high" | "urgent",',
    '  "topicKey"?: string,',
    '  "reason"?: string',
    '}',
  ].join('\n')
}

/**
 * Extract the completed assistant text reply corresponding to a duty-triage prompt message.
 * @param events - session log events to search.
 * @param messageId - user message ID of the triage prompt.
 * @returns extracted sequence and text, or undefined when no completed response was found.
 */
export function extractTriageReply(
  events: readonly SessionEvent[],
  messageId: MessageId,
): { eventSeq: number; text: string } | undefined {
  let openTurn: number | undefined
  let targetTurn: number | undefined
  let assistantEvent: Extract<SessionEvent, { type: 'assistant/message' }> | undefined

  for (const event of events) {
    if (event.type === 'turn/start') {
      openTurn = event.data.turn
    }
    if (
      event.type === 'user/message'
      && event.data.id === messageId
      && event.data.source.kind === 'duty-triage'
    ) {
      targetTurn = openTurn
    }
    if (targetTurn === undefined) continue
    if (event.type === 'assistant/message' && event.data.turn === targetTurn) {
      assistantEvent = event
    }
    if (event.type === 'turn/end' && event.data.turn === targetTurn) {
      if (
        event.data.reason.kind === 'completed'
        && assistantEvent !== undefined
        && !assistantEvent.data.interrupted
      ) {
        return {
          eventSeq: assistantEvent.seq,
          text: textContent(assistantEvent.data.message.content),
        }
      }
      return undefined
    }
  }
  return undefined
}

function textContent(blocks: readonly ContentBlock[]): string {
  let text = ''
  for (const block of blocks) {
    if (block.type === 'text') text += block.text
  }
  return text
}

/**
 * Parse raw model output into a validated {@link TriageReply}.
 * Strips markdown code blocks if present.
 * @param rawText - raw model response string.
 * @returns validated reply or null when parsing/validation fails.
 */
export function parseTriageOutput(rawText: string): TriageReply | null {
  let cleaned = rawText.trim()
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  }
  try {
    const json: unknown = JSON.parse(cleaned)
    const result = triageReplySchema.safeParse(json)
    return result.success ? result.data : null
  } catch {
    return null
  }
}

/** Configuration options for {@link createTriageSessionHandler}. */
export interface TriageSessionHandlerOptions {
  /** Clock source for determining calendar days. */
  readonly clock: Clock
  /** Configured low-cost model route for triage evaluations. */
  readonly triageModel?: string | undefined
  /** Asynchronous reader for retrieving session events from persistence or storage. */
  readonly readSessionEvents?: SessionEventReader | undefined
}

/**
 * Create a triage handler that runs triage evaluations in daily resident triage sessions.
 * Each resident has at most one triage thread per day (`triage:YYYY-MM-DD`).
 * @param residents - resident service for opening resident threads.
 * @param options - clock, model route, and session event reader options.
 * @returns triage handler for the duty admission pipeline.
 */
export function createTriageSessionHandler(
  residents: ResidentService,
  options: TriageSessionHandlerOptions,
): TriageHandler {
  return async (candidates: readonly TriageCandidate[]): Promise<readonly TriageDecision[]> => {
    const decisions: TriageDecision[] = []
    const day = options.clock.now().toISOString().slice(0, 10)
    const topicKey = TopicKey(`triage:${day}`)

    for (const candidate of candidates) {
      try {
        const agent = await residents.openThread(candidate.residentId, topicKey)
        const promptText = formatTriagePrompt(candidate)
        const message = createUserMessage({
          source: {
            kind: 'duty-triage',
            residentId: candidate.residentId,
            day,
          },
          content: [{ type: 'text', text: promptText }],
        })

        agent.followup(message)
        if (typeof agent.whenIdle === 'function') {
          await agent.whenIdle()
        }

        if (options.readSessionEvents === undefined) {
          decisions.push({
            eventId: candidate.event.id,
            act: true,
            dutyId: candidate.dutyId,
          })
          continue
        }

        const events = await options.readSessionEvents(agent.session.id)
        const reply = extractTriageReply(events, message.id)

        if (reply === undefined) {
          decisions.push({
            eventId: candidate.event.id,
            act: false,
            dutyId: candidate.dutyId,
            reason: 'Triage turn failed to produce completed output',
          })
          continue
        }

        const parsed = parseTriageOutput(reply.text)
        if (parsed === null) {
          decisions.push({
            eventId: candidate.event.id,
            act: false,
            dutyId: candidate.dutyId,
            reason: 'Triage output could not be parsed as valid JSON',
          })
          continue
        }

        decisions.push({
          eventId: candidate.event.id,
          act: parsed.act,
          dutyId: candidate.dutyId,
          ...(parsed.priority !== undefined ? { priority: parsed.priority } : {}),
          ...(parsed.topicKey !== undefined ? { topicKey: TopicKey(parsed.topicKey) } : {}),
          ...(parsed.reason !== undefined ? { reason: parsed.reason } : {}),
        })
      } catch (error: unknown) {
        decisions.push({
          eventId: candidate.event.id,
          act: false,
          dutyId: candidate.dutyId,
          reason: `Triage evaluation failed: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }

    return decisions
  }
}

/**
 * Install a waterfall listener on `agent/request` to redirect triage thread requests
 * to the configured low-cost triage model route.
 * @param ctx - plugin or host context.
 * @param triageModel - low-cost model route.
 * @param isTriageAgent - predicate determining whether an agent is running a triage turn.
 * @returns disposer function for the listener.
 */
export function installTriageModelRoute(
  ctx: Context,
  triageModel: string,
  isTriageAgent: (session: SessionId) => boolean,
): () => void {
  const { provider, model } = parseModelRoute(triageModel)
  return ctx.on('agent/request', async (payload: { agent: Agent; turn: number; step: number; signal: AbortSignal }, next: () => Promise<LlmCallConfig>) => {
    const resolved = await next()
    if (isTriageAgent(payload.agent.session.id)) {
      return {
        ...resolved,
        ...(provider !== undefined ? { provider } : {}),
        model,
      }
    }
    return resolved
  })
}
