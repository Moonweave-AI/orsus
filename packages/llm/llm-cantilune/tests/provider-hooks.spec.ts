/** Provider-owned connection readiness and model admission on the shared Cantilune adapter. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import LlmRuntime, { LlmError } from '@moonweaveai/cantilune-llm'
import type { AnonymousUserId } from '@moonweaveai/cantilune-anonymous-user-id'
import { CantiluneAdapter, registerCantiluneProvider, resolveAdapterOptions } from '../src/index.ts'
import type { CantiluneAdapterOptions, CantiluneCatalogModel } from '../src/index.ts'
import { options as request, prepareExtensions } from './helpers.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

const endpoint = (models: CantiluneCatalogModel[] = []) => resolveAdapterOptions({ baseURL: 'http://127.0.0.1:1', models })

async function route(hooks: Pick<CantiluneAdapterOptions, 'connect' | 'admit'>) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin({
    name: 'fixture-route',
    inject: ['llm'],
    apply: (child: Context) => {
      registerCantiluneProvider(child, 'fixture-route', {
        options: () => endpoint(), resolveAuth: () => Promise.resolve({ headers: {} }), ...hooks,
      })
    },
  })
  return ctx
}

it('resolves exact models and prepared calls from the asynchronous connection', async () => {
  const signals: Array<AbortSignal | undefined> = []
  const ctx = await route({
    connect: (signal) => {
      signals.push(signal)
      return Promise.resolve(endpoint([{ id: 'remote', contextWindow: 42 }]))
    },
  })
  await expect(ctx.llm.resolveModelInfo('fixture-route', 'remote')).resolves.toMatchObject({ context: { contextWindow: 42 } })
  const controller = new AbortController()
  await expect(ctx.llm.prepareCall({ provider: 'fixture-route', model: 'remote' }, controller.signal))
    .resolves.toMatchObject({ context: { contextWindow: 42 } })
  expect(signals).toContain(controller.signal)
})

it('refuses a model before a prepared call exists', async () => {
  const ctx = await route({
    admit: (_connection, model) => {
      if (model === 'blocked') throw new LlmError('blocked by fixture', 'CLIENT_UPGRADE_REQUIRED')
    },
  })
  await expect(ctx.llm.prepareCall({ provider: 'fixture-route', model: 'blocked' }))
    .rejects.toMatchObject({ code: 'CLIENT_UPGRADE_REQUIRED' })
  await expect(ctx.llm.prepareCall({ provider: 'fixture-route', model: 'open' })).resolves.toBeDefined()
})

it('refuses a model on a direct adapter stream', () => {
  const adapter = new CantiluneAdapter({
    options: () => endpoint(),
    resolveAuth: () => Promise.resolve({ headers: {} }),
    resolveUserId: () => 'fixture-user' as AnonymousUserId,
    prepareExtensions,
    admit: () => { throw new LlmError('blocked by fixture', 'MODEL_UNSUPPORTED') },
  })
  expect(() => adapter.stream(request({ provider: 'fixture-route', model: 'blocked' }))).toThrow(/blocked by fixture/)
})
