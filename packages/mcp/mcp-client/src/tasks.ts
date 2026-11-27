/** Modern Tasks wire adaptation before SDK result decoding; ordinary results retain SDK validation. */
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { ProtocolError, type Client, type JSONRPCResponse, type Transport } from '@modelcontextprotocol/client'
import { z } from 'zod'
import type { Branded } from '@moonweaveai/dsh-brand'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { MAX_TIMER_DELAY_MS } from '@moonweaveai/dsh-timeout'

/** Default local minimum and fallback polling interval in milliseconds. */
export const DEFAULT_TASK_POLL_INTERVAL_MS = 1000

/** Official extension identifier used in per-request client and discovery capabilities. */
export const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks'

type McpTaskId = Branded<'McpTaskId'>

const taskFields = {
  taskId: z.string().min(1).transform(value => value as McpTaskId),
  createdAt: z.iso.datetime({ offset: true }),
  lastUpdatedAt: z.iso.datetime({ offset: true }),
  ttlMs: z.number().int().nonnegative().nullable(),
  pollIntervalMs: z.number().int().nonnegative().max(MAX_TIMER_DELAY_MS).optional(),
}
const seedSchema = z.object({ ...taskFields, status: z.enum(['working', 'input_required', 'completed', 'failed', 'cancelled']) })
const inputRequest = z.object({ method: z.string(), params: z.record(z.string(), z.unknown()).optional() })
const taskSchema = z.discriminatedUnion('status', [
  z.object({ ...taskFields, status: z.literal('working') }),
  z.object({ ...taskFields, status: z.literal('input_required'), inputRequests: z.record(z.string(), inputRequest) }),
  z.object({ ...taskFields, status: z.literal('completed'), result: z.record(z.string(), z.unknown()) }),
  z.object({ ...taskFields, status: z.literal('failed'), error: z.object({ code: z.number().int(), message: z.string() }) }),
  z.object({ ...taskFields, status: z.literal('cancelled') }),
])
const acknowledgement = z.object({})
const wireResult = z.looseObject({ resultType: z.literal('complete') })

/**
 * Intercept modern task handles on an already negotiated transport without changing SDK probe ownership.
 * Polling shares the original request deadline; cancellation requests remote cancellation without claiming it succeeded.
 * Elicitation is declined; other input methods fail and request task cancellation. Closing aborts and awaits every driver.
 * @param client - SDK client whose transport has finished negotiation.
 * @param transport - Transport owned by this connection generation.
 * @param pollIntervalMs - Local minimum and fallback polling interval.
 * @param timeoutMs - Timeout for task requests and cancellation acknowledgements.
 * @param report - Report cancellation failures with their unknown remote outcome.
 * @returns Stop operation awaited before closing the connection generation.
 */
export function installTasks(
  client: Client,
  transport: Transport,
  pollIntervalMs: number,
  timeoutMs: number,
  report: (error: unknown) => void,
): () => Promise<void> {
  const requests = new Map<string | number, { controller: AbortController; meta: Record<string, unknown> }>()
  const replies = new Map<string, (response: JSONRPCResponse) => void>()
  const driving = new Set<string | number>()
  const pending = new Set<Promise<void>>()
  const send = transport.send.bind(transport)
  const receive = transport.onmessage
  const close = transport.onclose
  const disconnected = new AbortController()
  let stopped = false
  let stopping = false

  transport.send = async (message, options) => {
    if ('method' in message && message.method === 'tools/call' && 'id' in message) {
      if (stopping) throw new ProtocolError(-32603, 'MCP Tasks connection is stopping')
      const controller = new AbortController()
      requests.set(message.id, { controller, meta: message.params?._meta ?? {} })
      const abort = (): void => { controller.abort() }
      controller.signal.addEventListener('abort', () => {
        if (!driving.has(message.id)) {
          requests.delete(message.id)
        }
      }, { once: true })
      options?.requestSignal?.addEventListener('abort', abort, { once: true, signal: controller.signal })
      if (options?.requestSignal?.aborted) abort()
      try {
        await send(message, options)
      } catch (error) {
        requests.delete(message.id)
        controller.abort()
        throw error
      }
      return
    }
    if ('method' in message && message.method === 'notifications/cancelled') {
      const id: unknown = message.params?.requestId
      if (typeof id === 'string' || typeof id === 'number') {
        const task = driving.has(id)
        requests.get(id)?.controller.abort()
        if (task) return
      }
    }
    await send(message, options)
  }

  transport.onmessage = (message, extra) => {
    if (!('id' in message) || 'method' in message) return receive?.(message, extra)
    if (typeof message.id === 'string') {
      const reply = replies.get(message.id)
      if (reply !== undefined) {
        reply(message)
        return
      }
    }
    if (message.id === undefined) return receive?.(message, extra)
    const context = requests.get(message.id)
    if (context === undefined) return receive?.(message, extra)
    const { controller, meta } = context
    if (!('result' in message) || message.result.resultType !== 'task') {
      requests.delete(message.id)
      controller.abort()
      return receive?.(message, extra)
    }
    if (driving.has(message.id)) return
    driving.add(message.id)
    const finish = async (): Promise<void> => {
      let response: JSONRPCResponse
      try {
        if (client.getServerCapabilities()?.extensions?.[TASKS_EXTENSION] === undefined) {
          throw new ProtocolError(-32603, 'Server returned a task without declaring the Tasks extension')
        }
        const task = seedSchema.parse(message.result)
        const result = await poll(task, controller.signal, meta)
        response = { jsonrpc: '2.0', id: message.id, result: { ...result, resultType: 'complete' } }
      } catch (error) {
        response = {
          jsonrpc: '2.0', id: message.id,
          error: { code: error instanceof ProtocolError ? error.code : -32603, message: String(error) },
        }
      }
      driving.delete(message.id)
      requests.delete(message.id)
      const cancelled = controller.signal.aborted
      controller.abort()
      if (!stopped && !cancelled) receive?.(response, extra)
    }
    const work = finish()
    pending.add(work)
    void work.finally(() => pending.delete(work))
  }
  transport.onclose = () => {
    stopped = true
    stopping = true
    for (const { controller } of requests.values()) controller.abort()
    disconnected.abort()
    close?.()
  }

  async function request<T>(
    method: string, params: Record<string, unknown>, schema: z.ZodType<T>, meta: Record<string, unknown>, signal?: AbortSignal,
  ): Promise<T> {
    const id = `dsh-task-${randomUUID()}`
    const deadline = AbortSignal.timeout(timeoutMs)
    const cancelled = AbortSignal.any([disconnected.signal, deadline, ...signal === undefined ? [] : [signal]])
    cancelled.throwIfAborted()
    return new Promise<T>((resolve, reject) => {
      const cleanup = (): void => {
        replies.delete(id)
        cancelled.removeEventListener('abort', abort)
      }
      const abort = (): void => {
        cleanup()
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the caller-owned AbortSignal reason.
        reject(cancelled.reason)
      }
      cancelled.addEventListener('abort', abort, { once: true })
      replies.set(id, (response) => {
        cleanup()
        try {
          if ('error' in response) throw new ProtocolError(response.error.code, response.error.message)
          const { resultType: _type, ...result } = wireResult.parse(response.result)
          resolve(schema.parse(result))
        } catch (error) {
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the parser or protocol failure value.
          reject(error)
        }
      })
      void send({ jsonrpc: '2.0', id, method, params: { ...params, _meta: meta } }, { requestSignal: cancelled })
        .catch((error: unknown) => {
          cleanup()
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the transport failure value.
          reject(error)
        })
    })
  }

  async function poll(
    seed: z.infer<typeof seedSchema>, signal: AbortSignal, meta: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    let interval = seed.pollIntervalMs
    let task: z.infer<typeof taskSchema>
    const answered = new Set<string>()
    let terminal = false
    try {
      while (true) {
        signal.throwIfAborted()
        await delay(Math.max(pollIntervalMs, interval ?? pollIntervalMs), undefined, { signal })
        task = await request('tasks/get', { taskId: seed.taskId }, taskSchema, meta, signal)
        if (task.taskId !== seed.taskId) throw new ProtocolError(-32603, 'MCP task response changed taskId')
        interval = task.pollIntervalMs
        switch (task.status) {
          case 'completed': terminal = true; return task.result
          case 'failed': terminal = true; throw new ProtocolError(task.error.code, task.error.message)
          case 'cancelled': terminal = true; throw new ProtocolError(-32603, 'MCP task was cancelled by the server')
          case 'input_required': {
            const inputResponses = Object.fromEntries(Object.entries(task.inputRequests)
              .filter(([key]) => !answered.has(key))
              .map(([key, input]) => {
                if (input.method !== 'elicitation/create') {
                  throw new ProtocolError(-32601, `Unsupported client input method: ${input.method}`)
                }
                return [key, { action: 'decline' }]
              }))
            if (Object.keys(inputResponses).length > 0) {
              await request('tasks/update', { taskId: task.taskId, inputResponses }, acknowledgement, meta, signal)
              for (const key of Object.keys(inputResponses)) answered.add(key)
            }
            break
          }
          case 'working': break
          /* v8 ignore next -- taskSchema rejects unknown statuses before this closed switch. */
          default: assertNever(task)
        }
      }
    } finally {
      if (!terminal && !stopped) {
        try {
          await request('tasks/cancel', { taskId: seed.taskId }, acknowledgement, meta)
        } catch (error) {
          report(error)
        }
      }
    }
  }

  return async () => {
    stopping = true
    for (const { controller } of requests.values()) controller.abort()
    await Promise.all(pending)
    stopped = true
    requests.clear()
  }
}
