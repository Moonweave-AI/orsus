/** Anonymous HTTP failures and page limits through the public record search operation. */
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import { expect, it, vi } from 'vitest'
import { aiApps } from '../src/apps/ai-services.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const zenodo = aiApps.find(app => app.id === 'zenodo')!

it.each([26, { value: 26 }])('limits anonymous pages and reports additional matches from total %j', async (total) => {
  const hits = Array.from({ length: 25 }, (_, id) => ({ id: id + 1, metadata: { title: 'Document' } }))
  const server = await appServer(() => ({ json: { hits: { total, hits } } }))
  const outcome = await run(zenodo, 'records.search', { query: 'science' }, appContext(zenodo, { baseUrl: server.url, maxItems: 100 }))
  expect(outcome.data).toHaveLength(25)
  expect(outcome.more).toBe(true)
  expect(server.received[0]!.query.get('size')).toBe('25')
  expect(server.received[0]!.headers['user-agent']).toMatch(/^Orsus\//)
})

async function checkFailure(baseUrl: string): Promise<IntegrationError> {
  try {
    await zenodo.check(appContext(zenodo, { baseUrl }))
  } catch (error) {
    if (error instanceof IntegrationError) return error
    throw error
  }
  throw new Error('Expected the Zenodo connection check to fail')
}

it.each([401, 403])('reports HTTP %i as anonymous refusal without invalidating a sign-in', async (status) => {
  const server = await appServer(() => ({ status, body: 'private response text' }))
  const error = await checkFailure(server.url)
  expect(error).toMatchObject({ problem: 'forbidden', status })
  expect(error.message).not.toContain('private response text')
  expect(error.local?.en).toContain('Zenodo denied anonymous')
  expect(error.local?.zh).toContain('匿名接口访问')
  expect(server.received).toHaveLength(1)
})

it.each([[429, 'rate-limited'], [503, 'server-error']] as const)('keeps the server failure and retry guidance for HTTP %i', async (status, problem) => {
  const server = await appServer(() => ({ status, headers: { 'retry-after': '60' } }))
  const error = await checkFailure(server.url)
  expect(error).toMatchObject({ status, problem })
  if (status === 429) expect(error.retryAfterMs).toBe(60000)
  expect(error.local?.en).toContain('Wait')
  expect(error.local?.zh).toContain('稍后重试')
})

it('reports a connection failure without exposing the underlying error', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('private network detail')))
  try {
    const error = await checkFailure('https://example.invalid')
    expect(error.problem).toBe('unreachable')
    expect(error.message).not.toContain('private network detail')
    expect(error.local?.en).toContain('network')
    expect(error.local?.zh).toContain('网络')
  } finally {
    vi.unstubAllGlobals()
  }
})
