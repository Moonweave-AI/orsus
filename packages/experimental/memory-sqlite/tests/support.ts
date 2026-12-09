/** Shared fixtures: a manual clock, deferred promises, private temp homes, and a mounted provider. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context, type Fiber } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/orsus-session'
import { ResidentId, type MemoryWrite } from '@moonweaveai/orsus-experimental-memory'
import { afterEach } from 'vitest'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import { ReasoningEffortId } from '@moonweaveai/orsus-llm'
import SqliteMemory, { type Config, type MemorySqliteOptions } from '../src/index.ts'

/** A clock whose time moves only when a test says so; timers fire in order during {@link FakeClock.advance}. */
export class FakeClock implements Clock {
  private current: number
  private readonly timers = new Map<TimerHandle, { at: number; callback: () => void | Promise<void> }>()
  private readonly armed: Array<() => void> = []

  constructor(start: Date) {
    this.current = start.getTime()
  }

  now(): Date {
    return new Date(this.current)
  }

  set(date: Date): void {
    this.current = date.getTime()
  }

  setTimeout(callback: () => void | Promise<void>, delayMs: number): TimerHandle {
    const handle = {}
    this.timers.set(handle, { at: this.current + delayMs, callback })
    this.armed.splice(0).forEach((resolve) => { resolve() })
    return handle
  }

  setInterval(): TimerHandle {
    throw new Error('FakeClock: the provider arms no interval')
  }

  /** @returns a promise that resolves the next time a timer is set, so a test can wait for a re-arm without sleeping. */
  nextTimer(): Promise<void> {
    return new Promise((resolve) => { this.armed.push(resolve) })
  }

  clearTimeout(handle: TimerHandle): void {
    this.timers.delete(handle)
  }

  clearInterval(handle: TimerHandle): void {
    this.timers.delete(handle)
  }

  pendingTimers(): number {
    return this.timers.size
  }

  /** Move time forward, firing each due timer at its own instant. Callbacks run synchronously. */
  advance(ms: number): void {
    const end = this.current + ms
    for (;;) {
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (due === undefined) break
      this.timers.delete(due[0])
      this.current = due[1].at
      void due[1].callback()
    }
    this.current = end
  }
}

/** A promise resolved or rejected from outside. */
export function deferred<T = void>(): { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void } {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const homes: string[] = []
const fibers: Fiber[] = []

afterEach(async () => {
  await Promise.allSettled(fibers.splice(0).map(fiber => fiber.dispose()))
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

/** @returns a private directory removed after the test. */
export async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-memory-sqlite-'))
  homes.push(home)
  return home
}

/** Open the provider's file with a second connection for assertions on stored rows. */
export function inspect(path: string): DatabaseSync {
  return new DatabaseSync(path, { readOnly: true })
}

/** Day `n` of November 2026 at 00:00 UTC, plus optional hours. */
export const day = (n: number, hour = 0): Date => new Date(Date.UTC(2026, 10, n, hour))
export const alice = ResidentId('alice')
export const bob = ResidentId('bob')
export const owner = { kind: 'human', principal: 'owner' } as const
export const source = { session: SessionId('s1'), seq: 7 }

/** Build a fact write for Alice valid from day 1. */
export function write(statement: string, extra: Partial<MemoryWrite> = {}): MemoryWrite {
  return { resident: alice, statement, entities: [], validFrom: day(1), source, trust: 'internal', ...extra }
}

export interface Mounted {
  readonly ctx: Context
  readonly fiber: Fiber
  readonly memory: SqliteMemory
  readonly clock: FakeClock
}

/** Load the provider as a plugin on a fresh context with a fake clock at day 10. */
export async function mount(config: Config = {}, options: MemorySqliteOptions = {}, clock = new FakeClock(day(10))): Promise<Mounted> {
  const ctx = new Context()
  const fiber = ctx.plugin(class extends SqliteMemory {
    constructor(c: Context, cfg: Config) { super(c, cfg, { clock, ...options }) }
  }, { ...config.dshHome === undefined ? { path: ':memory:' } : {}, ...config })
  fibers.push(fiber)
  await fiber
  return { ctx, fiber, memory: ctx.get('memory') as SqliteMemory, clock }
}

/** Failure code and addressed fact of a rejected call, or `'resolved'`. */
export async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error) return [error.code, 'fact' in error ? error.fact : undefined]
    throw error
  }
  return 'resolved'
}

/** Recorded call captured by {@link provideMockLlm}. */
export interface MockLlmCall {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string | undefined
  readonly system: string
  readonly user: string
}

/**
 * Mount a realistic async `ctx.llm` mock supporting `listProviders`, async `listModels`, and `prepareCall`
 * with selectable reasoning efforts, recording every invocation for assertions.
 */
export function provideMockLlm(
  ctx: Context,
  respond: (call: MockLlmCall) => string | Promise<string>,
  options: {
    readonly provider?: string
    readonly models?: readonly { readonly id: string; readonly name: string }[]
  } = {},
): readonly MockLlmCall[] {
  const provider = options.provider ?? 'mock-llm'
  const models = options.models ?? [
    { id: 'heavy-pro-v2', name: 'Heavy Pro' },
    { id: 'fast-flash-v2', name: 'Fast Flash' },
  ]
  const calls: MockLlmCall[] = []
  ctx.provide('llm' as never, {
    listProviders: () => [{ id: provider, name: provider }],
    listModels: async (requestedProvider: string) => {
      if (requestedProvider !== provider) return []
      return models.map(m => ({ provider, id: m.id, name: m.name }))
    },
    prepareCall: async (
      request: { readonly provider: string; readonly model: string; readonly maxTokens?: number },
      _signal: AbortSignal,
      configure?: (
        controls: { readonly maxTokens?: number; readonly reasoningEffort?: ReasoningEffortId },
        model: {
          readonly provider: string
          readonly id: string
          readonly name: string
          readonly reasoning: { readonly efforts: readonly { readonly id: ReasoningEffortId; readonly name: string }[] }
        },
      ) => { readonly maxTokens?: number; readonly reasoningEffort?: ReasoningEffortId },
    ) => {
      const baseControls: { readonly maxTokens?: number; readonly reasoningEffort?: ReasoningEffortId } = {
        ...(request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens }),
      }
      const modelInfo = {
        provider: request.provider,
        id: request.model,
        name: request.model,
        reasoning: {
          efforts: [
            { id: ReasoningEffortId('off'), name: 'Off' },
            { id: ReasoningEffortId('high'), name: 'High' },
          ],
        },
      }
      const configured = configure !== undefined ? configure(baseControls, modelInfo) : baseControls
      const config = {
        provider: request.provider,
        model: request.model,
        ...configured,
      }
      return {
        config,
        retryPolicy: { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
        adapterDefaults: {},
        stream: async function* (gen: {
          readonly system?: string
          readonly messages: readonly { readonly content: readonly { readonly type: string; readonly text?: string }[] }[]
        }) {
          const user = gen.messages
            .flatMap(m => m.content)
            .filter(part => part.type === 'text' && typeof part.text === 'string')
            .map(part => part.text ?? '')
            .join('\n')
          const call: MockLlmCall = {
            provider: config.provider,
            model: config.model,
            ...(config.reasoningEffort === undefined ? {} : { reasoningEffort: String(config.reasoningEffort) }),
            system: gen.system ?? '',
            user,
          }
          calls.push(call)
          const reply = await respond(call)
          yield { type: 'text-delta', index: 0, text: reply }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  } as never)
  return calls
}
