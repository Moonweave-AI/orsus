import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import LlmRuntime, { LlmAdapter, LlmError } from '@moonweaveai/cantilune-llm'
import type { GenerateOptions, LlmModelInfo, StreamChunk } from '@moonweaveai/cantilune-llm'

class ScriptAdapter extends LlmAdapter {
  constructor(private readonly chunks: StreamChunk[], private readonly models: LlmModelInfo[] = [], private readonly listing?: Error) {
    super()
  }

  override listModels(): Promise<readonly LlmModelInfo[]> {
    return this.listing === undefined ? Promise.resolve(this.models) : Promise.reject(this.listing)
  }

  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield * this.chunks
  }
}

const failure = { message: 'bad key', code: 'AUTH' }
const model = (id: string): LlmModelInfo => ({ provider: 'p', id, name: id })

async function setup(adapter: LlmAdapter, providers = ['p']) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(providers, adapter)
  return ctx
}

const signal = () => new AbortController().signal

describe('removal impact', () => {
  it('collects the consumers of every usage source and names another route as fallback', async () => {
    const ctx = await setup(new ScriptAdapter([]), ['p', 'q'])
    const dispose = ctx.llm.registerRouteUsage(provider => [{ kind: 'agent', id: 'a1', label: `Agent on ${provider}`, model: 'm' }])
    ctx.llm.registerRouteUsage(() => [{ kind: 'default-model', id: 'x', label: 'Default' }])
    expect(ctx.llm.removalImpact('p')).toEqual({
      provider: 'p', fallbackProvider: 'q', credentialRefs: [],
      users: [{ kind: 'agent', id: 'a1', label: 'Agent on p', model: 'm' }, { kind: 'default-model', id: 'x', label: 'Default' }],
    })
    expect(ctx.llm.removalImpact('q').fallbackProvider).toBe('p')
    dispose()
    expect(ctx.llm.removalImpact('p').users).toHaveLength(1)
  })

  it('reports no fallback for the only route', async () => {
    const ctx = await setup(new ScriptAdapter([]))
    expect(ctx.llm.removalImpact('p')).toEqual({ provider: 'p', users: [], fallbackProvider: null, credentialRefs: [] })
  })
})

describe('probes', () => {
  it('probes a route by listing its models and reports a failure as a result', async () => {
    const ctx = await setup(new ScriptAdapter([], [model('a'), model('b')]))
    expect(await ctx.llm.probeProvider('p', signal())).toMatchObject({ ok: true, modelCount: 2 })
    expect(await ctx.llm.probeProvider('absent', signal())).toMatchObject({ ok: false, code: 'NO_ADAPTER' })
    const broken = await setup(new ScriptAdapter([], [], new LlmError('endpoint down', 'NETWORK')))
    expect(await broken.llm.probeProvider('p', signal())).toMatchObject({ ok: false, error: 'endpoint down' })
    const controller = new AbortController()
    controller.abort()
    expect(await ctx.llm.probeProvider('p', controller.signal)).toMatchObject({ ok: false })
  })

  it('probes configurable providers via live network-only discovery and falls back on DISCOVERY_UNSUPPORTED', async () => {
    const ctx = await setup(
      new ScriptAdapter([{ type: 'finish', reason: { kind: 'stop' } }], [{ provider: 'anthropic', id: 'm1', name: 'm1' }]),
      ['openai', 'anthropic'],
    )
    ctx.llm.registerConfigurableProviders([
      { provider: 'openai', displayName: 'OpenAI', settingsNs: 'pi-ai', settingsPath: ['providers', 'openai'] },
      { provider: 'anthropic', displayName: 'Anthropic', settingsNs: 'pi-ai', settingsPath: ['providers', 'anthropic'] },
    ])
    const discover = vi.fn((request: { readonly provider?: string }) => {
      if (request.provider === 'anthropic') {
        return Promise.reject(new LlmError('no model list endpoint', 'DISCOVERY_UNSUPPORTED'))
      }
      return Promise.resolve([{ id: 'gpt-4o-mini' }, { id: 'gpt-4.1' }])
    })
    ctx.llm.registerModelDiscovery('pi-ai', discover)

    const openaiProbe = await ctx.llm.probeProvider('openai', signal())
    expect(openaiProbe).toMatchObject({ ok: true, modelCount: 2 })
    expect(openaiProbe.durationMs).toBeGreaterThanOrEqual(1)
    expect(discover).toHaveBeenCalledWith({ provider: 'openai', networkOnly: true }, expect.anything())

    const anthropicProbe = await ctx.llm.probeProvider('anthropic', signal())
    expect(anthropicProbe).toMatchObject({ ok: true, modelCount: 1 })
    expect(anthropicProbe.durationMs).toBeGreaterThanOrEqual(1)
  })

  it('tests a key through the namespace discovery, requiring a live answer and keeping nothing', async () => {
    const ctx = await setup(new ScriptAdapter([]))
    const discover = vi.fn(() => Promise.resolve([{ id: 'one' }, { id: 'two' }]))
    ctx.llm.registerModelDiscovery('ns', discover)
    expect(await ctx.llm.testKey('ns', { baseURL: 'https://x.example', apiKey: 'sk-test' }, signal()))
      .toMatchObject({ ok: true, modelCount: 2 })
    expect(discover).toHaveBeenCalledWith({ baseURL: 'https://x.example', apiKey: 'sk-test', networkOnly: true }, expect.anything())
    expect(await ctx.llm.testKey('missing', { baseURL: 'https://x.example' }, signal())).toMatchObject({ ok: false, code: 'NO_DISCOVERY' })
  })

  it('runs one test call and reports how it finished', async () => {
    const ok = await setup(new ScriptAdapter([{ type: 'finish', reason: { kind: 'stop' } }]))
    expect(await ok.llm.testModelCall('p', 'm', signal())).toMatchObject({ ok: true, finish: 'stop' })
    const rejected = await setup(new ScriptAdapter([{ type: 'finish', reason: { kind: 'error', failure } }]))
    expect(await rejected.llm.testModelCall('p', 'm', signal())).toMatchObject({ ok: false, error: 'bad key', code: 'AUTH' })
    const silent = await setup(new ScriptAdapter([{ type: 'text-delta', index: 0, text: 'x' }]))
    expect(await silent.llm.testModelCall('p', 'm', signal())).toMatchObject({ ok: false, error: expect.stringContaining('without a finish') as string })
    expect(await ok.llm.testModelCall('absent', 'm', signal())).toMatchObject({ ok: false })
    const throwing = await setup(new ScriptAdapter([]))
    throwing.on('llm/stream', () => { throw new LlmError('listener down', 'NETWORK') })
    expect(await throwing.llm.testModelCall('p', 'm', signal())).toMatchObject({ ok: false, error: 'listener down', code: 'NETWORK' })
  })
})
