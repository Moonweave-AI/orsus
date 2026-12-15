/** Final-only preload for the pinned bridge's existing consolidated-arm endpoint. */

import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { IncomingMessage, Server, ServerResponse } from 'node:http'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { createV8FrozenBudget } from './v8-frozen-budget.ts'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const option = process.argv.indexOf('--v8-controls-plan')
const planPath = option < 0 ? undefined : process.argv[option + 1]
if (planPath === undefined || process.argv.includes('--v8-final-plan-sha256') || !process.argv.includes('--val-receipts')) {
  throw new Error('The frozen controls preload requires its plan and a metered bridge')
}
const bytes = readFileSync(planPath)
const plan: unknown = JSON.parse(bytes.toString('utf8'))
const artifactSha = createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex')
if (!record(plan) || plan['schema'] !== 'orsus_v8_frozen.v1' || plan['controls_adapter_sha256'] !== artifactSha
  || typeof plan['full_history_budget_usd'] !== 'number' || !Number.isFinite(plan['full_history_budget_usd'])) {
  throw new Error('The final-only controls artifact does not match the frozen plan')
}
const planSha = createHash('sha256').update(bytes).digest('hex')
const historyLimit = plan['full_history_budget_usd']
const requestBudget = new AsyncLocalStorage<ReturnType<typeof createV8FrozenBudget>>()
const reservedFetch = new AsyncLocalStorage<boolean>()
const fetchOutsideRequest = globalThis.fetch
globalThis.fetch = (input, init) => {
  if (reservedFetch.getStore() === true) return fetchOutsideRequest(input, init)
  if (typeof input !== 'string') throw new Error('Final gateway expected a registered URL')
  const budget = requestBudget.getStore()
  if (budget !== undefined) return reservedFetch.run(true, () => budget.fetchImpl(input, init))
  const url = new URL(input)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('Cloud dispatch outside a frozen history')
  return fetchOutsideRequest(input, init)
}

function attachFields(response: ServerResponse, getFields: () => Readonly<Record<string, unknown>>): void {
  const end = response.end
  Object.defineProperty(response, 'end', {
    value(...args: unknown[]) {
      const chunk = args[0]
      if (typeof chunk !== 'string') throw new Error('Frozen bridge expected a JSON response')
      const body: unknown = JSON.parse(chunk)
      if (!record(body)) throw new Error('Frozen bridge returned an invalid response')
      return Reflect.apply(end, response, [JSON.stringify({ ...body, ...getFields() }), ...args.slice(1)])
    },
  })
}

// The preload runs in the dedicated evaluator process before the original bridge imports Node HTTP.
const httpModule: typeof import('node:http') = createRequire(import.meta.url)('node:http')
const createServer = httpModule.createServer
Object.defineProperty(httpModule, 'createServer', {
  value(...args: unknown[]): Server {
    const server: unknown = Reflect.apply(createServer, httpModule, args)
    if (!(server instanceof Server)) throw new Error('The frozen controls preload expected a Node HTTP server')
    const emit = server.emit
    server.emit = (event: string | symbol, ...eventArgs: unknown[]): boolean => {
      const dispatch = (): boolean => Boolean(Reflect.apply(emit, server, [event, ...eventArgs]))
      const [request, response] = eventArgs
      if (event !== 'request' || !(request instanceof IncomingMessage) || !(response instanceof ServerResponse)) return dispatch()
      if (request.method === 'GET' && request.url === '/health') {
        attachFields(response, () => ({
          release_plan_sha256: planSha,
          frozen_controls_adapter_sha256: artifactSha,
          pg_instance: {
            host: process.env.MEMORY_PG_HOST ?? '127.0.0.1',
            port: Number(process.env.MEMORY_PG_PORT ?? 5439),
            database: process.env.POSTGRES_DB ?? 'agent_memory',
          },
        }))
        return dispatch()
      }
      const grouped = request.url === '/eval/run_consolidated_arms'
      const standalone = request.url === '/eval/run_cluster'
      const allowance = Number(request.headers['x-orsus-v8-bridge-limit-usd'])
      if (request.method !== 'POST' || (!grouped && !standalone) || request.headers['x-orsus-eval-release'] !== planSha
        || !Number.isFinite(allowance) || (allowance !== 0 && Math.abs(allowance - historyLimit) > 1e-10)
        || (grouped && allowance === 0)) {
        response.writeHead(409, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: 'Frozen controls request did not match the release' }))
        return true
      }
      // The original non-final handler accepts no release header. The preload already authenticated it.
      delete request.headers['x-orsus-eval-release']
      const budget = createV8FrozenBudget(allowance)
      attachFields(response, () => ({ frozen_history_budget: budget.snapshot() }))
      return requestBudget.run(budget, dispatch)
    }
    return server
  },
})
syncBuiltinESMExports()
