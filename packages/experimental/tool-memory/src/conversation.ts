/**
 * Every-turn memory for ordinary Work Sessions and their subagents. A completed top-level turn's eligible text is
 * published to the memory provider, which derives facts from it later. When a step claims a prompt, memory recalled for
 * that prompt is logged as a `memory-recall` context message ahead of the request. The Resident package
 * handles its own registered threads.
 * @module
 */

import type { Agent, PreStepDecision } from '@moonweaveai/orsus-agent'
import {
  formatCompiledMemoryPrompt,
  type CanonicalMemoryScopes,
  type MemoryExtractionSource,
  type MemoryScope,
  type MemoryService,
} from '@moonweaveai/orsus-experimental-memory'
import { collectSessionEvidence, unlessAborted } from '@moonweaveai/orsus-experimental-resident'
import { createUserMessage, type UserMessage } from '@moonweaveai/orsus-llm'
import type { Session, SessionEvent } from '@moonweaveai/orsus-session'
import type { MemoryCaller } from './caller.ts'

/** Source kind of the logged context message carrying recalled memory. */
export const MEMORY_RECALL_SOURCE = 'memory-recall'

/** Recalled memory text and the trust of its least trusted item. */
interface Recalled {
  readonly text: string
  readonly trust: 'internal' | 'untrusted'
}

/** Resolved every-turn memory behavior. */
export interface ConversationMemorySpec {
  /** Publish each completed turn's eligible text when retention is enabled and supported. */
  readonly retainTurn: MemoryService['retainConversationTurn']
  /** Log memory recalled for each claimed prompt ahead of its request. */
  readonly recall: boolean
  /** Most facts and episodes one prompt recall considers. */
  readonly recallLimit: number
  /** Estimated tokens the recalled block may use; undefined lets the provider decide. */
  readonly recallTokenBudget: (contextWindow: number | undefined) => number | undefined
  /** Longest a step waits for recall, in milliseconds; after one runs out, the rest of that turn goes without memory. */
  readonly recallBudgetMs: number
}

/** Host capabilities the every-turn memory controller uses. */
export interface ConversationMemoryDeps {
  /** The mounted memory provider. */
  readonly memory: () => MemoryService
  /** Resolve the memory owner and scopes, or `undefined` when the Session binding excludes conversation memory. */
  readonly resolveCaller: (session: Session) => Promise<MemoryCaller | undefined>
  /** Report a contained failure; memory never fails a turn. */
  readonly warn: (message: string, error: unknown) => void
}

/** The `agent/pre-step` fields the recall reads. */
export interface ConversationPreStep {
  readonly agent: Agent
  /** Messages the step claimed from the inbox. */
  readonly messages: readonly UserMessage[]
  readonly signal: AbortSignal
}

/**
 * Choose the bound resident's private agent scope, or, for an unbound Work Session, its Space or global scope.
 * @param canonical - the Session's resolved memory scopes.
 * @returns the scope receiving the Session's turns.
 */
export function conversationScope(canonical: CanonicalMemoryScopes): MemoryScope {
  if (canonical.residentId !== undefined) return canonical.writeScopes.agent
  return canonical.spaceId === undefined ? canonical.writeScopes.global : canonical.writeScopes.space
}

/** Sources that carry something to answer: a person, another agent, or a timed task. */
const PROMPT_SOURCES: ReadonlySet<string> = new Set(['user', 'agent-message', 'schedule'])

/**
 * Text of the newest prompt among claimed messages.
 * @param messages - messages one step claimed.
 * @returns the prompt text, or `undefined` when the step claimed no nonblank person prompt.
 */
export function claimedPromptText(messages: readonly UserMessage[]): string | undefined {
  for (const message of messages.toReversed()) {
    if (!PROMPT_SOURCES.has(message.source.kind)) continue
    const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('\n').trim()
    if (text !== '') return text
  }
  return undefined
}

/**
 * Owns every-turn memory for one plugin lifetime: buffers each top-level turn's events, publishes the eligible
 * text when the turn completes, and adds recalled memory to steps that claim a person's prompt.
 */
export class ConversationMemory {
  private readonly turns = new WeakMap<Session, SessionEvent[]>()
  private readonly pending = new Set<Promise<void>>()
  /** Sessions whose running turn goes without memory because a recall did not answer in time. */
  private readonly overdue = new WeakSet<Session>()
  private accepting = true

  constructor(private readonly spec: ConversationMemorySpec, private readonly deps: ConversationMemoryDeps) {}

  /**
   * Feed one committed Session event; register this as a `session/event` listener.
   * @param session - the Session whose log grew.
   * @param event - the appended event.
   */
  observe(session: Session, event: SessionEvent): void {
    if (event.type === 'turn/end') this.overdue.delete(session)
    const retainTurn = this.spec.retainTurn
    if (!this.accepting || retainTurn === undefined || session.header.parentSession !== undefined) return
    if (event.type === 'turn/start') {
      this.turns.set(session, [event])
      return
    }
    const turn = this.turns.get(session)
    if (turn === undefined) return
    turn.push(event)
    if (event.type !== 'turn/end') return
    this.turns.delete(session)
    if (event.data.reason.kind !== 'completed') return
    const sources = [...collectSessionEvidence(turn).values()]
    if (!sources.some(source => source.role === 'user')) return
    this.track(this.retain(retainTurn, session, sources))
  }

  /**
   * Append recalled memory to a step that claimed a person's prompt; register this as an `agent/pre-step` listener.
   * @param step - the step's Agent, claimed messages, and cancellation signal.
   * @param next - the rest of the waterfall.
   * @returns the decision from the rest of the waterfall, with the recalled memory appended when there is any.
   */
  async preStep(step: ConversationPreStep, next: () => Promise<PreStepDecision>): Promise<PreStepDecision> {
    const decision = await next()
    if (decision.kind === 'reject' || step.signal.aborted || !this.accepting || !this.spec.recall) return decision
    const { session } = step.agent
    const query = claimedPromptText(step.messages)
    if (query === undefined || this.overdue.has(session)) return decision
    const budget = AbortSignal.timeout(this.spec.recallBudgetMs)
    const signal = AbortSignal.any([step.signal, budget])
    let recalled = await unlessAborted(this.recall(session, query, signal), signal)
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- The step can be aborted while recall is awaited.
    if (step.signal.aborted) return decision
    if (budget.aborted) {
      this.overdue.add(session)
      this.deps.warn(`Memory recall did not answer within ${this.spec.recallBudgetMs} ms; this turn goes on without it.`, budget.reason)
      recalled = {
        text: `[memory] Memory did not answer within ${this.spec.recallBudgetMs / 1000} s. This turn goes on without recalled memory.`,
        trust: 'internal',
      }
    }
    if (recalled === undefined) return decision
    const { text, trust } = recalled
    return {
      ...decision,
      messages: [
        ...decision.messages,
        createUserMessage({
          content: [{ type: 'text', text }],
          source: { kind: MEMORY_RECALL_SOURCE, trust, form: 'snapshot', sections: [{ name: MEMORY_RECALL_SOURCE, text }] },
        }),
      ],
    }
  }

  /**
   * Stop accepting turns and wait for publications already started.
   * @returns after every started publication settled.
   */
  async close(): Promise<void> {
    this.accepting = false
    await Promise.allSettled([...this.pending])
  }

  private async retain(
    retainTurn: NonNullable<MemoryService['retainConversationTurn']>,
    session: Session,
    sources: readonly MemoryExtractionSource[],
  ): Promise<void> {
    const caller = await this.deps.resolveCaller(session)
    if (caller === undefined) return
    await retainTurn(conversationScope(caller.canonical), session.id, sources)
  }

  private async recall(session: Session, query: string, signal: AbortSignal): Promise<Recalled | undefined> {
    try {
      const caller = await this.deps.resolveCaller(session)
      if (caller === undefined || signal.aborted) return undefined
      const contextWindow = session.requestContext()?.contextWindow
      const tokenBudget = this.spec.recallTokenBudget(contextWindow)
      const bundle = await this.deps.memory().compileLayered({
        ...caller.scopeInput,
        query,
        limit: this.spec.recallLimit,
        ...(tokenBudget === undefined ? { contextWindow } : { tokenBudget }),
        recordUse: false,
        includeProcedures: true,
        signal,
        deadlineMs: this.spec.recallBudgetMs,
        modelSteps: false,
      })
      const text = formatCompiledMemoryPrompt(bundle)
      return text === '' ? undefined : { text, trust: bundle.trustFloor === 'untrusted' ? 'untrusted' : 'internal' }
    } catch (error) {
      if (signal.aborted) return undefined
      this.deps.warn('Memory recall failed; the step continues without recalled memory.', error)
      return undefined
    }
  }

  private track(work: Promise<void>): void {
    const settled = work.catch((error: unknown) => {
      this.deps.warn('Memory could not save a completed turn.', error)
    }).finally(() => { this.pending.delete(settled) })
    this.pending.add(settled)
  }
}
