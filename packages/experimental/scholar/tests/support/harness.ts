/** Shared test harness: recorded-response transport, a deterministic clock, and a booted plugin over an in-memory storage domain. */

import { readFileSync } from 'node:fs'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { Clock, ClockCallback } from '@moonweaveai/cantilune-util-time'
import {
  Config,
  ScholarError,
  createScholarPlugin,
  resolveScholarSpec,
  type ConfigInput,
  type ScholarErrorCode,
  type ScholarHttpRequest,
  type ScholarHttpResponse,
  type ScholarService,
  type ScholarSpec,
  type ScholarTransport,
} from '../../src/index.ts'

/** Contact address used by every test; a reserved example domain, never a real person. */
export const CONTACT = 'scholar-tests@example.invalid'

/** Config every test starts from. */
export const BASE_CONFIG: ConfigInput = { contact: CONTACT }

/** Read one recorded response body from `tests/fixtures`. */
export function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)))
}

/** Build a response with lowercase header names. */
export function reply(status: number, body: Uint8Array | string = '', headers: Record<string, string> = {}): ScholarHttpResponse {
  return { status, headers, body: typeof body === 'string' ? new TextEncoder().encode(body) : body }
}

/** Build a 200 response from a recorded fixture. */
export function recorded(name: string, headers: Record<string, string> = {}): ScholarHttpResponse {
  return reply(200, fixture(name), headers)
}

/** A request the scripted transport saw, with its parsed URL. */
export interface SeenRequest {
  readonly request: ScholarHttpRequest
  readonly url: URL
}

/** Transport that answers from a handler and records every request. */
export interface ScriptedTransport {
  readonly transport: ScholarTransport
  readonly seen: SeenRequest[]
}

/**
 * Build a transport that answers each request with `handler`.
 * @param handler - receives the request, its URL, and the zero-based call number.
 * @returns the transport and the log of requests.
 */
export function scripted(handler: (request: ScholarHttpRequest, url: URL, call: number) => ScholarHttpResponse): ScriptedTransport {
  const seen: SeenRequest[] = []
  return {
    seen,
    transport: (request) => {
      const url = new URL(request.url)
      seen.push({ request, url })
      return Promise.resolve(handler(request, url, seen.length - 1))
    },
  }
}

class TestTimer {
  cancelled = false

  constructor(readonly callback: ClockCallback, readonly delayMs: number) {}
}

/** Clock whose timers fire on the next microtask and move its time by the delay; `hold` keeps them pending. */
export class AutoClock implements Clock {
  /** Delays of every timer scheduled, in order. */
  readonly sleeps: number[] = []
  /** When true, timers wait for {@link release}. */
  hold = false
  private nowMs: number
  private readonly held: TestTimer[] = []

  constructor(startMs = 1_700_000_000_000) {
    this.nowMs = startMs
  }

  now(): Date {
    return new Date(this.nowMs)
  }

  setTimeout(callback: ClockCallback, delayMs: number): object {
    const timer = new TestTimer(callback, delayMs)
    this.sleeps.push(delayMs)
    if (this.hold) this.held.push(timer)
    else queueMicrotask(() =>{  this.fire(timer) })
    return timer
  }

  clearTimeout(handle: object): void {
    if (handle instanceof TestTimer) handle.cancelled = true
  }

  setInterval(): object {
    throw new Error('the scholar service schedules no intervals')
  }

  clearInterval(): void {
    throw new Error('the scholar service schedules no intervals')
  }

  /** Move time forward without firing timers. */
  advance(ms: number): void {
    this.nowMs += ms
  }

  /** Fire every held timer and stop holding. */
  release(): void {
    this.hold = false
    for (const timer of this.held.splice(0)) this.fire(timer)
  }

  private fire(timer: TestTimer): void {
    if (timer.cancelled) return
    this.nowMs += timer.delayMs
    void timer.callback()
  }
}

/** Booted plugin with the handles tests observe. */
export interface BootedScholar {
  readonly ctx: Context
  readonly scholar: ScholarService
  readonly media: MemoryStorageMedia
  readonly clock: AutoClock
  dispose(): Promise<void>
}

/** Options of {@link bootScholar}. */
export interface BootScholarOptions {
  /** Plugin configuration; defaults to {@link BASE_CONFIG}. */
  readonly config?: ConfigInput
  /** Network port; defaults to a transport that fails the test when called. */
  readonly transport?: ScholarTransport
  /** Shared simulated disk; reuse it across boots to simulate a restart. */
  readonly media?: MemoryStorageMedia
  /** Shared clock. */
  readonly clock?: AutoClock
}

/**
 * Boot the plugin over an in-memory storage domain.
 * @param options - config, transport, disk, and clock.
 * @returns the mounted service.
 */
export async function bootScholar(options: BootScholarOptions = {}): Promise<BootedScholar> {
  const ctx = new Context()
  const clock = options.clock ?? new AutoClock()
  const media = options.media ?? new MemoryStorageMedia()
  await mountMemoryStorageDomain(ctx, { media })
  const transport = options.transport ?? (() => Promise.reject(new Error('unexpected network request')))
  await ctx.plugin(createScholarPlugin({ transport, clock }), Config(options.config ?? BASE_CONFIG))
  return { ctx, scholar: ctx.scholar, media, clock, dispose: () => ctx.fiber.dispose() }
}

/** Resolved spec for a config override, for tests that build the service directly. */
export function specFor(config: ConfigInput = {}): ScholarSpec {
  return resolveScholarSpec(Config({ ...BASE_CONFIG, ...config }))
}

/** Await a promise that must reject with a {@link ScholarError} of the given code. */
export async function rejectedWith(promise: Promise<unknown>, code: ScholarErrorCode): Promise<ScholarError> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught)
  if (!(error instanceof ScholarError)) throw new Error(`expected a ScholarError, got ${String(error)}`)
  if (error.code !== code) throw new Error(`expected ${code}, got ${error.code}: ${error.message}`)
  return error
}
