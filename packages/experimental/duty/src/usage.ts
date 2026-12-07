/**
 * Per-turn model usage folded from the usage that Session events record. Nothing is estimated: a turn
 * without a provider sample has no usage, and a turn whose samples report no fee has no cost.
 * @module @moonweaveai/cantilune-experimental-duty/usage
 */

import { lastAssistantStreamChunk, type TokenUsage } from '@moonweaveai/cantilune-llm'
import type {} from '@moonweaveai/cantilune-llm-retry/types'
import type { SessionEvent, SessionId } from '@moonweaveai/cantilune-session'
import type { DutyTurnUsage } from './types.ts'

interface StepUsage {
  readonly tokens: number
  readonly costUsd?: number | undefined
}

interface TurnSamples {
  readonly turn: number
  /** A later sample of a step replaces the earlier one unless a retry started between them. */
  readonly steps: Map<number, StepUsage>
  readonly retried: Set<number>
}

/** Folds the usage samples of each Session's latest turn. */
export class TurnUsageFold {
  private readonly turns = new Map<SessionId, TurnSamples>()

  /**
   * Fold one committed event.
   * @param sessionId - Session that committed the event.
   * @param event - committed event.
   * @returns the turn's usage so far when the event changed it, otherwise `undefined`.
   */
  observe(sessionId: SessionId, event: SessionEvent): DutyTurnUsage | undefined {
    if (event.type === 'llm/retry-started') {
      this.samplesOf(sessionId, event.data.turn).retried.add(event.data.step)
      return undefined
    }
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return undefined
    const reported = (event.type === 'assistant/message' ? event.data.usage : undefined)
      ?? lastAssistantStreamChunk(event.data.stream, 'usage')?.usage
    if (reported === undefined) return undefined
    const samples = this.samplesOf(sessionId, event.data.turn)
    const { step } = event.data
    const previous = samples.retried.delete(step) ? samples.steps.get(step) : undefined
    samples.steps.set(step, addStep(previous, stepUsage(reported)))
    let total: StepUsage = { tokens: 0 }
    for (const usage of samples.steps.values()) total = addStep(total, usage)
    return { sessionId, turn: samples.turn, at: event.time, ...total }
  }

  /**
   * Forget a Session's samples once its turn or the Session ends.
   * @param sessionId - Session to forget.
   */
  forget(sessionId: SessionId): void {
    this.turns.delete(sessionId)
  }

  private samplesOf(sessionId: SessionId, turn: number): TurnSamples {
    const current = this.turns.get(sessionId)
    if (current?.turn === turn) return current
    const next: TurnSamples = { turn, steps: new Map(), retried: new Set() }
    this.turns.set(sessionId, next)
    return next
  }
}

function stepUsage(usage: TokenUsage): StepUsage {
  const tokens = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  const fee = usage.costUsd
  return fee !== undefined && Number.isFinite(fee) && fee >= 0 ? { tokens, costUsd: fee } : { tokens }
}

function addStep(left: StepUsage | undefined, right: StepUsage): StepUsage {
  if (left === undefined) return right
  const costUsd = left.costUsd === undefined && right.costUsd === undefined
    ? undefined
    : (left.costUsd ?? 0) + (right.costUsd ?? 0)
  return { tokens: left.tokens + right.tokens, ...costUsd === undefined ? {} : { costUsd } }
}
