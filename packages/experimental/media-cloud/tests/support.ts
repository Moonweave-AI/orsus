/**
 * Shared test setup: recorded-exchange replay through an injected `fetch`, fake credentials, and instant sleeps.
 * @module
 */

import { readFileSync } from 'node:fs'
import { expect } from 'vitest'
import { MediaError } from '@moonweaveai/cantilune-experimental-media'
import { solidPng } from '@moonweaveai/cantilune-experimental-media/replay'
import type { CloudDeps, FetchLike } from '../src/http.ts'

/** The credential value every test provider reads. It is a stand-in, never a real key. */
export const TEST_KEY = 'test-key-0123456789abcdef'

/** A signal that never aborts. */
export const NEVER = new AbortController().signal

const PLACEHOLDERS: Readonly<Record<string, string>> = {
  '{{png}}': Buffer.from(solidPng(2, 2, [200, 30, 30])).toString('base64'),
  '{{png2}}': Buffer.from(solidPng(2, 2, [30, 200, 30])).toString('base64'),
  '{{pcm}}': Buffer.from(new Uint8Array(480)).toString('base64'),
}

/** One recorded request and the response it received. */
export interface Exchange {
  readonly request: {
    readonly method: string
    /** URL path after the configured endpoint, or the full URL when it starts with `http`. */
    readonly path: string
    /** Fields the JSON request body must contain. */
    readonly json?: Readonly<Record<string, unknown>>
  }
  readonly response: {
    readonly status: number
    readonly headers?: Readonly<Record<string, string>>
    readonly json?: unknown
    readonly text?: string
    /** Raw body as base64; placeholders such as `{{pcm}}` expand first. */
    readonly bodyBase64?: string
  }
}

/** A request the fake `fetch` received. */
export interface Call {
  readonly url: string
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string | FormData | undefined
}

/**
 * Load recorded exchanges from a fixture file, expanding placeholders.
 * @param name - file name under `tests/fixtures`.
 * @returns the exchanges in order.
 */
export function loadFixture(name: string): readonly Exchange[] {
  let text = readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
  for (const [placeholder, value] of Object.entries(PLACEHOLDERS)) text = text.split(placeholder).join(value)
  return (JSON.parse(text) as { exchanges: Exchange[] }).exchanges
}

/** The pieces a spec drives. */
export interface Harness {
  readonly deps: CloudDeps
  readonly calls: Call[]
  /** Milliseconds each `sleep` was asked for. */
  readonly sleeps: number[]
  /** Credential references read, in order. */
  readonly lookups: string[]
  /** Replace the stored credential value. */
  key: string | undefined
  /** Fail unless every exchange was consumed. */
  done(): void
}

/** Options of {@link harness}. */
export interface HarnessOptions {
  /** Answers instead of replaying exchanges. */
  readonly fetch?: FetchLike
  readonly baseUrl?: string
}

/**
 * Build dependencies whose `fetch` replays exchanges in order and checks each request against its recording.
 * @param exchanges - recorded exchanges.
 * @param base - endpoint that relative exchange paths extend.
 * @param options - replacement `fetch`.
 * @returns the dependencies and what they saw.
 */
export function harness(exchanges: readonly Exchange[], base: string, options: HarnessOptions = {}): Harness {
  const calls: Call[] = []
  const sleeps: number[] = []
  const lookups: string[] = []
  let next = 0
  const state: { key: string | undefined } = { key: TEST_KEY }
  const replay: FetchLike = (url, init) => {
    const body = init.body as string | FormData | undefined
    const exchange = exchanges[next]
    next += 1
    expect(exchange, `unexpected request ${init.method} ${url}`).toBeDefined()
    const { request, response } = exchange as Exchange
    expect(init.method).toBe(request.method)
    expect(url).toBe(request.path.startsWith('http') ? request.path : `${base}${request.path}`)
    if (request.json !== undefined) expect(JSON.parse(body as string)).toMatchObject(request.json)
    const payload = response.json !== undefined
      ? JSON.stringify(response.json)
      : response.bodyBase64 !== undefined ? Buffer.from(response.bodyBase64, 'base64') : response.text ?? ''
    return Promise.resolve(new Response(payload, { status: response.status, headers: response.headers ?? {} }))
  }
  return {
    calls, sleeps, lookups,
    deps: {
      fetch: (url, init) => {
        const headers = { ...init.headers as Record<string, string> }
        calls.push({ url, method: init.method as string, headers, body: init.body as string | FormData | undefined })
        return (options.fetch ?? replay)(url, init)
      },
      sleep: (ms) => { sleeps.push(ms); return Promise.resolve() },
      credentials: (ref) => { lookups.push(ref); return Promise.resolve(state.key) },
    },
    get key() { return state.key },
    set key(value: string | undefined) { state.key = value },
    done: () => { expect(next, 'recorded exchanges left unused').toBe(exchanges.length) },
  }
}

/**
 * Await a promise that must reject with a media error.
 * @param promise - operation under test.
 * @returns the error, for assertions on its code and message.
 */
export async function failure(promise: Promise<unknown>): Promise<MediaError> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(MediaError)
  return error as MediaError
}

/** A `fetch` that never answers and fails when its signal aborts. */
export const hangUntilAborted: FetchLike = (_url, init) => new Promise((_resolve, reject) => {
  init.signal?.addEventListener('abort', () => { reject(new Error('fetch aborted')) })
})

/** @returns a response with a JSON body. */
export function jsonResponse(status: number, json: unknown): Response {
  return new Response(JSON.stringify(json), { status })
}
