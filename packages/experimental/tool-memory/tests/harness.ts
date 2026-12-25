/** Test fixture: a real agent loop with scripted model turns, an in-memory `ctx.memory`, and a link double. */

import { vi } from 'vitest'
import { Context, type Message } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/orsus-agent-loop-testkit'
import { createUserMessage, ToolCallId } from '@moonweaveai/orsus-llm'
import { FactId, MemoryError, ResidentId, type MemoryService } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as ToolMemory from '../src/index.ts'
import { ForgetRequestId, ResidentMemoryLink, type ForgetReceipt, type ForgetRequest } from '@moonweaveai/orsus-experimental-resident'

export const alice = ResidentId('alice')
export const NOW = new Date('2026-11-08T12:00:00.000Z')

/** Link double: every Session in `owners` belongs to its resident; requests are kept in memory. */
export class TestLink extends ResidentMemoryLink {
  readonly owners = new Map<SessionId, ResidentId>()
  readonly requests: ForgetRequest[] = []
  private readonly receipts = new Map<string, ForgetReceipt>()

  async residentOf(session: SessionId): Promise<ResidentId | undefined> {
    return this.owners.get(session)
  }

  async requestForget(request: ForgetRequest): Promise<ForgetReceipt> {
    const key = `${request.resident}/${request.fact}`
    const earlier = this.receipts.get(key)
    if (earlier !== undefined) return { id: earlier.id, status: 'already-pending' }
    if (request.fact === FactId('missing')) throw new MemoryError('unknown fact missing', 'MEMORY_FACT_NOT_FOUND', { fact: request.fact })
    this.requests.push(request)
    const receipt: ForgetReceipt = { id: ForgetRequestId(`forget-${this.requests.length}`), status: 'pending' }
    this.receipts.set(key, receipt)
    return receipt
  }
}

/** The instant the provider records writes at; a test moves it to write in the past. */
export const recordingClock = { value: NOW }

class FixedClockMemory extends InMemoryMemory {
  constructor(ctx: Context) {
    super(ctx, () => recordingClock.value)
  }
}

export interface Fixture {
  readonly ctx: Context
  readonly memory: InMemoryMemory
  readonly link: TestLink
  readonly agent: Agent
  readonly adapter: MockAdapter
  readonly retain: ReturnType<typeof vi.fn<NonNullable<MemoryService['retainConversationTurn']>>>
  /** Warnings logged by any plugin in `ctx`. */
  readonly warnings: readonly Message[]
}

/**
 * Mount the services and one resident Agent.
 * @param script - scripted model responses, consumed in order.
 * @param config - tool plugin configuration.
 * @param resident - whether the Agent's Session belongs to a resident.
 * @param supportsRetention - whether the memory provider supports publishing completed turns.
 */
export async function setup(
  script: ConstructorParameters<typeof MockAdapter>[0] = [],
  config: ToolMemory.ConfigInput = {},
  resident = true,
  supportsRetention = true,
): Promise<Fixture> {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  recordingClock.value = NOW
  const ctx = new Context()
  contexts.add(ctx)
  const warnings: Message[] = []
  // Application boot exports warnings (`levels: { default: 2 }`); the default test exporter drops them.
  ctx.logger.exporter({ levels: { default: 2 }, export: (message) => { if (message.type === 'warn') warnings.push(message) } })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(FixedClockMemory)
  await ctx.plugin(TestLink)
  const memory = ctx.memory as InMemoryMemory
  const retain = vi.fn<NonNullable<MemoryService['retainConversationTurn']>>().mockResolvedValue(undefined)
  if (supportsRetention) memory.retainConversationTurn = retain
  await ctx.plugin(ToolMemory, config)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await ctx.agentLoop.create(SessionId('resident-session'), { provider: 'mock', model: 'mock' })
  const testLink = ctx.residentMemory as TestLink
  if (resident) testLink.owners.set(agent.session.id, alice)
  return { ctx, memory, link: testLink, agent, adapter, retain, warnings }
}

const contexts = new Set<Context>()

/** Dispose every context a test mounted. */
export async function teardown(): Promise<void> {
  for (const ctx of contexts) await ctx.fiber.dispose()
  contexts.clear()
  vi.useRealTimers()
}

let callNumber = 0

/** Run one tool call through the registry as the given Agent, after logging its `tool/call` event as the agent loop does. */
export function call(
  ctx: Context,
  agent: Agent | undefined,
  name: string,
  args: unknown,
  signal: AbortSignal = new AbortController().signal,
  options: {
    readonly logCall?: boolean
    readonly between?: () => void
    readonly callId?: ToolCallId
    readonly rootCallId?: ToolCallId
  } = {},
) {
  const callId = options.callId ?? ToolCallId(`memory-call-${++callNumber}`)
  if (agent !== undefined && options.logCall !== false) {
    agent.session.append('tool/call', { turn: 0, step: 0, callId: options.rootCallId ?? callId, name, arguments: JSON.stringify(args) })
  }
  options.between?.()
  return ctx.tools.execute({
    callId,
    ...options.rootCallId === undefined ? {} : { rootCallId: options.rootCallId },
    name,
    arguments: args,
    signal,
    ...agent === undefined ? {} : { agent },
  })
}

/** Positions of the `tool/call` events in the Agent's Session, in log order. */
export function toolCallSeqs(agent: Agent): number[] {
  return agent.session.snapshotEvents().filter(event => event.type === 'tool/call').map(event => event.seq as number)
}

/** Join the text blocks of a result. */
export function textOf(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  return result.content.map(block => block.text ?? '').join('')
}

/** Commit one event so the Session has a position to cite. */
export function commitEvent(agent: Agent): void {
  agent.session.append('permission/preset', { preset: 'danger-full-access' })
}

/** Run one user turn to idle. */
export async function runTurn(agent: Agent, text: string): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await agent.whenIdle()
}

/** The canonical value of a successful `memory_recall`. */
export interface RecallValue {
  readonly limit: number
  readonly count: number
  readonly trustFloor: string
  readonly tokens: number
  readonly omitted: number
  readonly facts: readonly {
    readonly id: string
    readonly source: { readonly session: string; readonly seq: number }
    readonly trust: string
    readonly invalidAt?: string
  }[]
  readonly episodes: readonly { readonly id: string; readonly summary: string; readonly trust: string; readonly untrusted: boolean }[]
  readonly contradictions: readonly {
    readonly entity: string
    readonly predicate: string
    readonly preferred: string
    readonly facts: readonly string[]
  }[]
}

/** The canonical value of a successful `memory_remember`. */
export interface RememberValue {
  readonly id: string
  readonly source: { readonly session: string; readonly seq: number }
  readonly trust: string
}

type TextResult = { readonly content: readonly { readonly type: string; readonly text?: string }[] }

/** Parse the logged JSON text of a `memory_recall` result as its canonical value. */
export function recallValue(result: TextResult): RecallValue {
  return JSON.parse(textOf(result)) as RecallValue
}

/** Parse the logged JSON text of a `memory_remember` result as its canonical value. */
export function rememberValue(result: TextResult): RememberValue {
  return JSON.parse(textOf(result)) as RememberValue
}
