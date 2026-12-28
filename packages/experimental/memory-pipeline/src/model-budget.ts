/**
 * Bounds on the model requests memory makes: the number of rejected answers one source window may
 * cost, the requests and tokens per rolling hour, and one dispatch per identical request.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/model-budget
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { HOURLY_LIMIT_REASON, MemoryPipelineError, RECALL_ENDED_REASON } from './errors.ts'
import type { MemoryModelPort } from './ports.ts'
import { estimateTokensConservative, isLlmNotConfiguredError, isTransientModelError, sha256Hex } from './utils.ts'

type ModelRequest = Parameters<MemoryModelPort['generateJson']>[0]
type ModelAnswer = Awaited<ReturnType<MemoryModelPort['generateJson']>>

const HOUR_MS = 3_600_000
const MAX_PAUSE_MS = 30_000

/** A member of the port, with methods still called on the port itself. */
function bound(target: MemoryModelPort, property: string | symbol): unknown {
  const value: unknown = Reflect.get(target, property)
  if (!(value instanceof Function)) return value
  const method: unknown = value.bind(target)
  return method
}

/** Requests and tokens memory may spend in any sixty minutes; zero means no limit. */
export interface ModelHourlyLimits {
  readonly requestsPerHour: number
  readonly tokensPerHour: number
}

/**
 * Limits for the number of requests a person chose; the configured tokens change in the same proportion, so that the
 * token limit does not stop memory long before the chosen number.
 */
function chosenLimits(base: ModelHourlyLimits, requestsPerHour: number | undefined): ModelHourlyLimits {
  if (requestsPerHour === undefined) return base
  const tokensPerRequest = base.requestsPerHour === 0 ? 0 : base.tokensPerHour / base.requestsPerHour
  return { requestsPerHour, tokensPerHour: Math.ceil(requestsPerHour * tokensPerRequest) }
}

/** What memory asked its models for in the last sixty minutes. */
export interface ModelHourlyUse {
  /** Limit on requests in force; zero means no limit. */
  readonly limit: number
  readonly requests: number
  readonly tokens: number
  /** Requests by the task they served, such as `retain_window` or `synthesize_community`. */
  readonly byTask: Readonly<Record<string, number>>
}

interface InFlight {
  readonly answer: Promise<ModelAnswer>
  readonly signal: AbortSignal | undefined
}

interface Spent {
  readonly at: number
  readonly task: string
  requests: number
  tokens: number
}

function isDeadline(error: unknown): boolean {
  return error instanceof MemoryPipelineError && error.code === 'DEADLINE_EXCEEDED'
}

/** Admits model requests within the hourly limit and joins identical requests that are in flight. */
export class ModelRequestGate {
  readonly #baseLimits: () => ModelHourlyLimits
  #chosen: number | undefined
  readonly #person = new AsyncLocalStorage<boolean>()
  readonly #now: () => number
  #spent: Spent[] = []
  readonly #inFlight = new Map<string, InFlight>()

  /**
   * @param limits - requests and tokens allowed in any sixty minutes, read again for every request.
   * @param now - clock in epoch milliseconds.
   */
  constructor(limits: ModelHourlyLimits | (() => ModelHourlyLimits), now: () => number = () => Date.now()) {
    this.#baseLimits = typeof limits === 'function' ? limits : () => limits
    this.#now = now
  }

  /**
   * Set the person's own number of requests per hour in place of the configured one.
   * @param requestsPerHour - zero removes both limits; undefined returns to the configured limits.
   */
  choose(requestsPerHour: number | undefined): void {
    this.#chosen = requestsPerHour
  }

  #limits(): ModelHourlyLimits {
    return chosenLimits(this.#baseLimits(), this.#chosen)
  }

  /**
   * Time until the hourly limit admits another request.
   * @returns zero when a request may be sent now.
   */
  blockedForMs(): number {
    const now = this.#recent()
    const { requestsPerHour, tokensPerHour } = this.#limits()
    const maxRequests = requestsPerHour === 0 ? Infinity : requestsPerHour
    const maxTokens = tokensPerHour === 0 ? Infinity : tokensPerHour
    let requests = this.#spent.reduce((sum, entry) => sum + entry.requests, 0)
    let tokens = this.#spent.reduce((sum, entry) => sum + entry.tokens, 0)
    let waitMs = 0
    for (const entry of this.#spent) {
      if (requests < maxRequests && tokens < maxTokens) break
      requests -= entry.requests
      tokens -= entry.tokens
      waitMs = entry.at + HOUR_MS - now
    }
    return waitMs
  }

  /**
   * Run work a person asked for and is waiting on. Its model requests are sent even while the hourly limit
   * is used up; they still count towards it.
   * @param work - the requested operation.
   * @returns what `work` returns.
   */
  forPerson<T>(work: () => Promise<T>): Promise<T> {
    return this.#person.run(true, work)
  }

  /**
   * What was asked of the models in the last sixty minutes.
   * @returns the limit in force and the requests and tokens spent, by task.
   */
  usage(): ModelHourlyUse {
    this.#recent()
    const byTask: Record<string, number> = {}
    let requests = 0
    let tokens = 0
    for (const entry of this.#spent) {
      byTask[entry.task] = (byTask[entry.task] ?? 0) + entry.requests
      requests += entry.requests
      tokens += entry.tokens
    }
    return { limit: this.#limits().requestsPerHour, requests, tokens, byTask }
  }

  /** Forget requests older than an hour and return the current time. */
  #recent(): number {
    const now = this.#now()
    this.#spent = this.#spent.filter(entry => entry.at + HOUR_MS > now)
    return now
  }

  /**
   * Send one request unless the same request is already in flight, in which case its answer is shared.
   * @param request - structured model request.
   * @param dispatch - sends the request to the model.
   * @returns the validated answer; a joined caller receives a run record that carries no token cost.
   * @throws MemoryPipelineError `RATE_LIMITED` when the hourly limit is used up.
   */
  async run(request: ModelRequest, dispatch: () => Promise<ModelAnswer>): Promise<ModelAnswer> {
    const key = sha256Hex(JSON.stringify([
      request.role, request.task_type, request.prompt_version, request.schema_version,
      request.response_schema ?? null, request.system, request.user, request.max_output_tokens ?? null,
    ]))
    const running = this.#inFlight.get(key)
    if (running !== undefined) {
      let answer: ModelAnswer
      try {
        answer = await running.answer
      } catch (error: unknown) {
        // The first caller gave up; a caller that still wants the answer sends its own request.
        if (running.signal?.aborted === true && request.signal?.aborted !== true) return this.run(request, dispatch)
        throw error
      }
      return {
        data: structuredClone(answer.data),
        model_run: {
          ...answer.model_run,
          run_id: `mrun_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
          input_source_ids: request.input_source_ids,
          usage: { input_tokens: 0, output_tokens: 0 },
          cache_hit: true,
        },
      }
    }
    const waitMs = this.#person.getStore() === true ? 0 : this.blockedForMs()
    if (waitMs > 0) {
      throw new MemoryPipelineError({
        code: 'RATE_LIMITED',
        message: `Memory used up its hourly model limit (${String(this.#limits().requestsPerHour)} requests). The messages are saved and are organised when the limit frees up in about ${String(Math.ceil(waitMs / 60_000))} minutes. The limit can be raised or removed in Memory settings.`,
        retryAfterMs: waitMs,
        details: { reason: HOURLY_LIMIT_REASON, repeat_later: true },
      })
    }
    const entry: Spent = {
      at: this.#now(), task: request.task_type, requests: 1, tokens: estimateTokensConservative(`${request.system}${request.user}`),
    }
    this.#spent.push(entry)
    const sent = dispatch().then((answer) => {
      const { usage, attempt } = answer.model_run
      entry.requests = Math.max(1, attempt)
      entry.tokens = usage.input_tokens + usage.output_tokens
      return answer
    }, (error: unknown) => {
      // A rejected answer was still paid for, including the adapter's one repair request.
      const attempts = error instanceof MemoryPipelineError ? error.details?.['attempts'] : undefined
      if (typeof attempts === 'number') entry.requests = attempts
      // Without an answer nothing was produced, so the try does not use up the allowance.
      else if (isLlmNotConfiguredError(error) || (isTransientModelError(error) && !isDeadline(error))) {
        this.#spent = this.#spent.filter(spent => spent !== entry)
      }
      throw error
    }).finally(() => { this.#inFlight.delete(key) })
    this.#inFlight.set(key, { answer: sent, signal: request.signal })
    return sent
  }
}

/**
 * Tie every model call of one recall to its cancellation and deadline: the call is told to stop, and the
 * recall stops waiting for it even when the model port ignores the signal.
 * @param models - model port whose other operations are passed through unchanged.
 * @param signal - aborted when the recall is cancelled or out of time.
 * @returns a model port with the same operations as `models`.
 */
export function boundModelPort(models: MemoryModelPort, signal: AbortSignal): MemoryModelPort {
  const ended = (): MemoryPipelineError => new MemoryPipelineError({
    code: 'DEADLINE_EXCEEDED',
    message: 'The memory recall ended before the model answered.',
    details: { reason: RECALL_ENDED_REASON },
  })
  const bounded = async <T>(dispatch: () => Promise<T>): Promise<T> => {
    if (signal.aborted) throw ended()
    const stopped = Promise.withResolvers<never>()
    const stop = (): void => { stopped.reject(ended()) }
    signal.addEventListener('abort', stop, { once: true })
    try {
      return await Promise.race([stopped.promise, dispatch()])
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
  const calls: Pick<MemoryModelPort, 'embed' | 'rerank' | 'generateJson'> = {
    embed: input => bounded(() => models.embed({ ...input, signal })),
    rerank: input => bounded(() => models.rerank({ ...input, signal })),
    generateJson: input => bounded(() => models.generateJson({ ...input, signal })),
  }
  return new Proxy(models, {
    get(target, property) {
      if (property === 'embed' || property === 'rerank' || property === 'generateJson') return calls[property]
      return bound(target, property)
    },
  })
}

/**
 * Build the gate for one resolved configuration.
 * @param config - runtime limits of the resolved pipeline config.
 * @param now - clock in epoch milliseconds.
 * @param chosenRequests - the person's own requests per hour, when set; zero removes both limits.
 * @returns a gate with an unused hourly allowance.
 */
export function createModelGate(
  config: { readonly runtime: { readonly model_requests_per_hour: number; readonly model_tokens_per_hour: number } },
  now?: () => number,
  chosenRequests?: () => number | undefined,
): ModelRequestGate {
  const configured = { requestsPerHour: config.runtime.model_requests_per_hour, tokensPerHour: config.runtime.model_tokens_per_hour }
  return new ModelRequestGate(() => chosenLimits(configured, chosenRequests?.()), now)
}

/**
 * Put every structured request of a model port behind one gate.
 * @param models - model port whose other operations are passed through unchanged.
 * @param gate - gate shared by all pipelines that spend the same allowance.
 * @returns a model port with the same operations as `models`.
 */
export function gateModelPort(models: MemoryModelPort, gate: ModelRequestGate): MemoryModelPort {
  const generateJson: MemoryModelPort['generateJson'] = input => gate.run(input, () => models.generateJson(input))
  return new Proxy(models, {
    get(target, property) {
      if (property === 'generateJson') return generateJson
      return bound(target, property)
    },
  })
}

/**
 * The tries one source window has left when the model's answers are rejected. Every rejection is
 * followed by a pause that doubles; the last one ends the window, and no further request is sent for it.
 */
export class InvalidAnswerBudget {
  readonly #limit: number
  readonly #pauseBaseMs: number
  readonly #sleep: (ms: number) => Promise<void>
  #rejected = 0
  #stopped: { readonly error: unknown } | undefined

  /**
   * @param limit - rejected answers after which the window is given up.
   * @param pauseBaseMs - pause after the first rejection.
   * @param sleep - waits between tries.
   */
  constructor(limit: number, pauseBaseMs: number, sleep: (ms: number) => Promise<void> = ms => new Promise((resolve) => {
    setTimeout(resolve, ms).unref()
  })) {
    this.#limit = limit
    this.#pauseBaseMs = pauseBaseMs
    this.#sleep = sleep
  }

  /** Throw the failure that ended this window, if one did. */
  assertOpen(): void {
    if (this.#stopped !== undefined) throw this.#stopped.error
  }

  /**
   * End the window: parts of it that have not been sent yet are not sent.
   * @param error - failure that ended the window.
   */
  stop(error: unknown): void {
    this.#stopped ??= { error }
  }

  /**
   * Count one rejected answer and wait before the caller asks again with smaller input.
   * @param error - rejection of the answer.
   * @throws the rejection when no tries are left, or the failure that already ended the window.
   */
  async rejected(error: unknown): Promise<void> {
    this.assertOpen()
    this.#rejected += 1
    if (this.#rejected >= this.#limit) {
      this.stop(error)
      this.assertOpen()
    }
    await this.#sleep(Math.min(MAX_PAUSE_MS, this.#pauseBaseMs * 2 ** (this.#rejected - 1)))
    this.assertOpen()
  }
}
