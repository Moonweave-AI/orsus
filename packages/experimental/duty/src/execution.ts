/**
 * Execution and message delivery stage of the duty admission pipeline.
 * @module @moonweaveai/dsh-experimental-duty/execution
 */

import type { Agent } from '@moonweaveai/dsh-agent'
import { createUserMessage, type ContentBlock } from '@moonweaveai/dsh-llm'
import type { DutyId, DutySpec, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { TopicKey } from '@moonweaveai/dsh-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type { MemoryService } from '@moonweaveai/dsh-experimental-memory'
import type { ActivatedDecision, CoalescedDecision, TriggerEvent } from './types.ts'

/** The trigger ceiling could not be installed, so the resident was not followed up. */
export class DutyTriggerLimitError extends Error {
  /** Admission drop reason this failure maps to. */
  readonly reason = 'autonomy-cap' as const
  constructor() {
    super('the autonomy cap could not be installed before the resident ran')
    this.name = 'DutyTriggerLimitError'
  }
}

declare module '@moonweaveai/dsh-llm' {
  interface MessageSourceMap {
    'duty-trigger': {
      readonly kind: 'duty-trigger'
      readonly dutyId?: string | undefined
      readonly eventId?: string | undefined
      readonly source?: string | undefined
      readonly ref?: string | undefined
      readonly trust?: string | undefined
    }
  }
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
 * @param installLimits - installs trigger ceilings before follow-up. Required when the event carries limits.
 * @returns activated or coalesced admission decision.
 * @throws DutyTriggerLimitError when the event carries limits and they cannot be installed.
 */
export async function executeAdmission(
  event: TriggerEvent,
  residentId: ResidentId,
  duty: DutySpec,
  explicitTopicKey: TopicKey | undefined,
  residents: ResidentService,
  memory?: MemoryService,
  memoryRecallLimit = 10,
  installLimits?: (agent: Agent) => boolean,
): Promise<ActivatedDecision | CoalescedDecision> {
  const topicKey = explicitTopicKey ?? deriveTopicKey(duty.topicKey.template, event, duty.id)
  const agent = await residents.openThread(residentId, topicKey)
  if (event.limits !== undefined && installLimits?.(agent) !== true) throw new DutyTriggerLimitError()
  const isRunning = agent.status === 'running'

  // If idle, inject relevant recalled memory before delivery
  if (!isRunning && memory !== undefined) {
    const textBlocks: string[] = []
    for (const block of event.payload) {
      if (block.type === 'text' && typeof (block as { text?: unknown }).text === 'string') {
        textBlocks.push((block as { text: string }).text)
      }
    }
    const queryText = textBlocks.join('\n').trim()
    if (queryText.length > 0) {
      try {
        const recalled = await memory.recall({
          resident: residentId,
          text: queryText,
          limit: memoryRecallLimit,
        })
        if (recalled.length > 0) {
          const memoryContent = formatMemoryBlock(recalled)
          agent.inject(createUserMessage({
            content: [{ type: 'text', text: memoryContent }],
            source: { kind: 'user' },
          }))
        }
      } catch {
        // Recall failure does not block execution of the duty
      }
    }
  }

  agent.followup(createUserMessage({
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
    },
  }))

  if (isRunning) {
    return {
      decision: 'coalesced',
      eventId: event.id,
      residentId,
      dutyId: duty.id,
      topicKey,
      sessionId: agent.id,
    }
  }

  return {
    decision: 'activated',
    eventId: event.id,
    residentId,
    dutyId: duty.id,
    topicKey,
    sessionId: agent.id,
  }
}
