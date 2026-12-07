/** Model discovery requires the API-key route's own credential. */
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Context } from '@moonweaveai/cordis'
import LlmRuntime from '@moonweaveai/cantilune-llm'
import { expect, it, vi } from 'vitest'
import * as ApiKey from '../src/index.ts'


it.each([undefined, ''])('hides models without an API key: %j', async (key) => {
  vi.stubEnv('CANTILUNE_API_KEY', key)
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(ApiKey, {})
    expect(await ctx.llm.listModels('cantilune-official')).toEqual([])
  } finally {
    await ctx.fiber.dispose()
    vi.unstubAllEnvs()
  }
})

it('lists its credential reference as a dependent of the stored key', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(ApiKey, { apiKeyEnv: 'DEEPSEEK_KEY' })
    const entry = ctx.llm.listConfigurableProviders().find(item => item.provider === 'cantilune-official')
    expect(entry?.displayName).toBe('Cantilune Gateway')
    expect(entry?.credentialRefs).toEqual(['DEEPSEEK_KEY'])
  } finally {
    await ctx.fiber.dispose()
  }
})

it('advertises configured models with an API key', async () => {
  vi.stubEnv('CANTILUNE_API_KEY', 'fixture-api-key')
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(ApiKey, {})
    expect(await ctx.llm.listModels('cantilune-official')).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'cantilune-official', id: 'deepseek-flash' }),
    ]))
  } finally {
    await ctx.fiber.dispose()
    vi.unstubAllEnvs()
  }
})

it('reports malformed credentials during discovery', async () => {
  vi.stubEnv('CANTILUNE_API_KEY', 'invalid\nheader')
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(ApiKey, {})
    await expect(ctx.llm.listModels('cantilune-official')).rejects.toMatchObject({ code: 'INVALID_CREDENTIAL' })
  } finally {
    await ctx.fiber.dispose()
    vi.unstubAllEnvs()
  }
})

it('checks a draft key against DeepSeek’s model listing using the configured endpoint origin', async () => {
  const ctx = new Context()
  const requests: string[] = []
  const endpoint = createServer((request, response) => {
    requests.push(request.url ?? '')
    if (request.headers.authorization !== 'Bearer fixture-key') {
      response.writeHead(401).end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      data: [{ id: 'deepseek-flash' }, { id: 'outside-profile' }],
    }))
  })
  endpoint.listen(0, '127.0.0.1')
  await once(endpoint, 'listening')
  try {
    const address = endpoint.address()
    if (address === null || typeof address === 'string') throw new Error('Missing loopback address')
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(ApiKey, { baseURL: `http://127.0.0.1:${String(address.port)}/anthropic` })
    const input = { provider: 'cantilune-official', networkOnly: true }
    await expect(ctx.llm.discoverModels(ApiKey.name, { ...input, apiKey: 'wrong-key' }))
      .rejects.toMatchObject({ code: 'HTTP_401' })
    await expect(ctx.llm.discoverModels(ApiKey.name, { ...input, apiKey: 'fixture-key' }))
      .resolves.toEqual([expect.objectContaining({ id: 'deepseek-flash' })])
    expect(requests).toEqual(['/models', '/models'])
  } finally {
    await ctx.fiber.dispose()
    const closed = once(endpoint, 'close')
    endpoint.close()
    endpoint.closeAllConnections()
    await closed
  }
})

async function withApiKeyRoute<T>(run: (ctx: Context) => Promise<T>, route: { readonly baseURL?: string } = {}): Promise<T> {
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(ApiKey, route.baseURL === undefined ? {} : { baseURL: route.baseURL })
    return await run(ctx)
  } finally {
    await ctx.fiber.dispose()
    vi.unstubAllEnvs()
  }
}

it('lists the configured models without a network check and refuses another provider', async () => {
  await withApiKeyRoute(async (ctx) => {
    expect(await ctx.llm.discoverModels(ApiKey.name, { provider: 'cantilune-official' }))
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: 'deepseek-flash' })]))
    await expect(ctx.llm.discoverModels(ApiKey.name, { provider: 'other', networkOnly: true }))
      .rejects.toMatchObject({ code: 'INVALID_DISCOVERY' })
  })
})

it.each([
  'not a url',
  'ftp://example.test/anthropic',
  'https://user@example.test/anthropic',
  'https://:secret@example.test/anthropic',
  'https://example.test/anthropic?token=1',
  'https://example.test/anthropic#fragment',
])('refuses the network check against %s', async (baseURL) => {
  await withApiKeyRoute(async (ctx) => {
    await expect(ctx.llm.discoverModels(ApiKey.name, { provider: 'cantilune-official', networkOnly: true, baseURL, apiKey: 'fixture-key' }))
      .rejects.toMatchObject({ code: 'INVALID_DISCOVERY' })
  })
})

it('needs a draft key to test another endpoint origin', async () => {
  await withApiKeyRoute(async (ctx) => {
    await expect(ctx.llm.discoverModels(ApiKey.name, { provider: 'cantilune-official', networkOnly: true, baseURL: 'https://example.test/anthropic' }))
      .rejects.toMatchObject({ code: 'MISSING_CREDENTIAL' })
  })
})

it('checks the stored key against the model listing, honouring the caller signal', async () => {
  vi.stubEnv('CANTILUNE_API_KEY', 'stored-key')
  const endpoint = createServer((request, response) => {
    response.writeHead(request.headers.authorization === 'Bearer stored-key' ? 200 : 401, { 'content-type': 'application/json' })
      .end(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }))
  })
  endpoint.listen(0, '127.0.0.1')
  await once(endpoint, 'listening')
  try {
    const address = endpoint.address()
    if (address === null || typeof address === 'string') throw new Error('Missing loopback address')
    await withApiKeyRoute(async (ctx) => {
      await expect(ctx.llm.discoverModels(ApiKey.name, { provider: 'cantilune-official', networkOnly: true }, new AbortController().signal))
        .resolves.toEqual([expect.objectContaining({ id: 'deepseek-flash' })])
    }, { baseURL: `http://127.0.0.1:${String(address.port)}/anthropic` })
  } finally {
    const closed = once(endpoint, 'close')
    endpoint.close()
    endpoint.closeAllConnections()
    await closed
  }
})
