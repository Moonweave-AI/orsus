/**
 * Execution and message delivery stage of the duty admission pipeline.
 * @module @moonweaveai/orsus-experimental-duty/execution
 */

import type { Agent } from '@moonweaveai/orsus-agent'
import { createUserMessage, type ContentBlock, type UserMessage } from '@moonweaveai/orsus-llm'
import type { DutyId, DutySpec, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import type { ResidentIdentityFields, ResidentService } from '@moonweaveai/orsus-experimental-resident'
import type { MemoryService } from '@moonweaveai/orsus-experimental-memory'
import type { ActivatedDecision, CoalescedDecision, DutyTriggerExperiment, TriggerEvent } from './types.ts'

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    'duty-trigger': {
      readonly kind: 'duty-trigger'
      readonly dutyId?: string | undefined
      readonly eventId?: string | undefined
      readonly source?: string | undefined
      readonly ref?: string | undefined
      readonly trust?: string | undefined
      /** Charter fields of the experiment version this message must render. Absent for an ordinary trigger. */
      readonly experiment?: DutyTriggerExperiment | undefined
      /** Permission a person chose for the work this message starts; it governs the Session until other work starts. */
      readonly permission?: 'ask' | 'auto' | 'full' | undefined
      /** Tokens all turns that serve this message may use together. */
      readonly tokenLimit?: number | undefined
    }
  }
}

/**
 * Read experiment identity from a user message.
 * @param message - a queued or claimed user message.
 * @returns the charter fields when the message is a duty trigger that carries them, otherwise `undefined`.
 */
export function readDutyTriggerIdentity(message: UserMessage): ResidentIdentityFields | undefined {
  if (message.source.kind !== 'duty-trigger') return undefined
  return message.source.experiment
}

/**
 * Derive a topic key from a template rule and trigger event.
 *
 * @param template - topic key template with optional placeholders `{dutyId}`, `{kind}`, `{topicHint}`, `{dedupeKey}`.
 * @param event - incoming trigger event.
 * @param dutyId - duty identifier.
 * @returns validated topic key.
 */
export function deriveTopicKey(template: string, event: TriggerEvent, dutyId: DutyId): TopicKey {
  const rendered = template
    .replaceAll('{dutyId}', dutyId)
    .replaceAll('{kind}', event.kind)
    .replaceAll('{topicHint}', event.topicHint ?? dutyId)
    .replaceAll('{dedupeKey}', event.dedupeKey)
    .trim()
  return TopicKey(rendered || `duty:${dutyId}`)
}

/**
 * Whether the producer of an event decided in code that it needs a model and assembled its own context.
 * Admission skips triage and memory recall for such an event; every other admission stage still applies.
 * @param event - the trigger event.
 * @returns true for a `heartbeat` event.
 */
export function carriesOwnContext(event: TriggerEvent): boolean {
  return event.kind === 'heartbeat'
}

/** Format recalled memory items into a structured block. */
function formatMemoryBlock(items: readonly { statement: string; untrustedMarker?: boolean }[]): string {
  const lines = ['[resident:memory]']
  for (const item of items) {
    lines.push(`- ${item.statement}${item.untrustedMarker ? ' (untrusted)' : ''}`)
  }
  return lines.join('\n')
}

/** Keep dynamic JSON values on one visible line, including Unicode line and direction controls. */
function frameJson(value: string | readonly ContentBlock[]): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\p{Cf}]/gu, character =>
    character.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''),
  )
}

/**
 * Execute admission: open thread, inject memory recall if available, deliver trigger message,
 * and return whether the thread was activated or coalesced.
 *
 * @param event - incoming trigger event.
 * @param residentId - target resident id.
 * @param duty - duty being executed.
 * @param explicitTopicKey - override topic key (e.g. from triage), when specified.
 * @param residents - resident service to open threads.
 * @param memory - optional memory service for relevant fact recall.
 * @param memoryRecallLimit - maximum memory items to inject.
 * @param experiment - identity of the assigned experiment version. Omit it when the trigger has no assignment.
 * @param gate - synchronous final admission check. A result withholds both messages. Omit to deliver without this check.
 * @param budget - time memory recall may take, and the signal that cancels it. Omit to wait for recall.
 * @returns activated or coalesced admission decision, or the withholding result from the gate.
 */
export async function executeAdmission<Withheld = never>(
  event: TriggerEvent,
  residentId: ResidentId,
  duty: DutySpec,
  explicitTopicKey: TopicKey | undefined,
  residents: ResidentService,
  memory?: MemoryService,
  memoryRecallLimit = 10,
  experiment?: DutyTriggerExperiment,
  gate?: (agent: Agent) => Withheld | undefined,
  budget?: RecallBudget,
): Promise<ActivatedDecision | CoalescedDecision | Withheld> {
  const topicKey = explicitTopicKey ?? deriveTopicKey(duty.topicKey.template, event, duty.id)
  const agent = await residents.openThread(residentId, topicKey)
  const textBlocks: string[] = []
  for (const block of event.payload) {
    if (block.type === 'text' && typeof (block as { text?: unknown }).text === 'string') {
      textBlocks.push((block as { text: string }).text)
    }
  }
  const recalled = await recallForThread(agent, residentId, textBlocks.join('\n'), memory, memoryRecallLimit, budget)

  const triggerMessage = createUserMessage({
    content: [{
      type: 'text',
      text: [
        '[DUTY TRIGGER]',
        `This message is a trigger delivered to your duty ${frameJson(duty.id).slice(1, -1)} from ${frameJson(event.origin.source).slice(1, -1)}`,
        `trust: ${event.trust}`,
        `dedupe_key_json: ${frameJson(event.dedupeKey)}`,
        `payload_json: ${frameJson(event.payload)}`,
      ].join('\n'),
    }],
    source: {
      kind: 'duty-trigger',
      dutyId: duty.id,
      eventId: event.id,
      source: event.origin.source,
      ...(event.origin.ref === undefined ? {} : { ref: event.origin.ref }),
      trust: event.trust,
      ...(experiment === undefined ? {} : { experiment }),
      ...(event.limits?.permission === undefined ? {} : { permission: event.limits.permission }),
      ...(event.limits === undefined ? {} : { tokenLimit: event.limits.budgetCap }),
    },
  })
  const queued = queueOnThread(agent, triggerMessage, recalled.message, gate)
  if ('withheld' in queued) return queued.withheld
  return {
    decision: queued.decision,
    eventId: event.id,
    residentId,
    dutyId: duty.id,
    topicKey,
    sessionId: agent.id,
    ...(recalled.withoutMemory === true ? { withoutMemory: true } : {}),
  }
}

/**
 * Queue one admitted message on an open work thread. Recalled memory precedes it only on an idle thread.
 * @param agent - the resident work thread.
 * @param message - the message to queue.
 * @param memoryMessage - recalled memory from {@link recallForThread}.
 * @param gate - synchronous final admission check. A result withholds both messages.
 * @returns how the message joined the thread, or the withholding result from the gate.
 */
export function queueOnThread<Withheld>(
  agent: Agent,
  message: UserMessage,
  memoryMessage: UserMessage | undefined,
  gate?: (agent: Agent) => Withheld | undefined,
): { readonly decision: 'activated' | 'coalesced' } | { readonly withheld: Withheld } {
  const withheld = gate?.(agent)
  if (withheld !== undefined) return { withheld }

  const isRunning = agent.status === 'running'
  if (!isRunning && memoryMessage !== undefined) agent.inject(memoryMessage)
  agent.followup(message)
  return { decision: isRunning ? 'coalesced' : 'activated' }
}

/** Limit on one memory recall. */
export interface RecallBudget {
  /** Time after which the turn starts without recalled memory. */
  readonly budgetMs: number
  /** Cancels the recall when the delivery is cancelled. */
  readonly signal?: AbortSignal | undefined
}

/** What recall gives an idle thread before its input. */
export interface ThreadRecall {
  /** Message to inject: the recalled items, or the statement that memory did not answer in time. */
  readonly message?: UserMessage | undefined
  /** Set when memory did not answer within the budget. */
  readonly withoutMemory?: true | undefined
}

/**
 * Recall memory relevant to admitted input before it starts an idle thread. A recall that fails yields nothing; one
 * that exceeds its budget is aborted, and the thread is told that it starts without memory.
 * @param agent - the resident work thread.
 * @param residentId - resident whose memory to read.
 * @param text - the query text; blank text recalls nothing.
 * @param memory - optional memory service.
 * @param limit - maximum memory items to inject.
 * @param budget - time and cancellation limit. Omit to wait for recall.
 * @returns what to inject.
 */
export async function recallForThread(
  agent: Agent,
  residentId: ResidentId,
  text: string,
  memory: MemoryService | undefined,
  limit: number,
  budget?: RecallBudget,
): Promise<ThreadRecall> {
  if (agent.status !== 'idle' || memory === undefined || text.trim().length === 0) return {}
  if (budget?.signal?.aborted === true) return {}
  const abort = new AbortController()
  const cancel = (): void => { abort.abort() }
  budget?.signal?.addEventListener('abort', cancel, { once: true })
  const expiry = new Error('memory recall budget exceeded')
  const timer = budget === undefined ? undefined : setTimeout(() => { abort.abort(expiry) }, budget.budgetMs)
  let recalled: Awaited<ReturnType<MemoryService['recall']>> | undefined
  try {
    const stopped = new Promise<undefined>((resolve) => {
      abort.signal.addEventListener('abort', () => { resolve(undefined) }, { once: true })
    })
    recalled = await Promise.race([
      memory.recall({
        resident: residentId,
        text: text.trim(),
        limit,
        modelSteps: false,
        signal: abort.signal,
        ...(budget === undefined ? {} : { deadlineMs: budget.budgetMs }),
      }),
      stopped,
    ])
  } catch (_error: unknown) {
    // Recall failure does not block input that still passes admission.
    recalled = undefined
  } finally {
    clearTimeout(timer)
    budget?.signal?.removeEventListener('abort', cancel)
  }
  if (abort.signal.reason === expiry && budget !== undefined) {
    return {
      withoutMemory: true,
      message: createUserMessage({
        content: [{
          type: 'text',
          text: `[resident:memory] Memory did not answer within ${budget.budgetMs / 1000} s. This turn starts without recalled memory.`,
        }],
        source: { kind: 'memory-recall', trust: 'internal' },
      }),
    }
  }
  if (recalled === undefined || recalled.length === 0) return {}
  return {
    message: createUserMessage({
      content: [{ type: 'text', text: formatMemoryBlock(recalled) }],
      source: { kind: 'memory-recall', trust: recalled.some(item => item.untrustedMarker) ? 'untrusted' : 'internal' },
    }),
  }
}
