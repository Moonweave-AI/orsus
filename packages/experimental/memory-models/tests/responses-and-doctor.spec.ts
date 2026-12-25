/** How model server responses are read, and what the doctor reports for the hosted APIs a profile uses. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  invokeLlamaCppRerank,
  invokeVllmEmbeddings,
  invokeVllmScore,
  ModelGateway,
  rerankPortScores,
  runDoctor,
  type NamedProfileId,
  type RuntimeCredentials,
} from '../src/index.ts'
import { loadRuntimeCredentials } from '../src/model_registry.ts'

afterEach(() => { vi.unstubAllGlobals() })

const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const server = (body: unknown) => ({ fetchImpl: async () => reply(body) })
const candidates = [{ id: 'a', text: 'first' }, { id: 'b', text: 'second' }]

describe('embedding responses', () => {
  const embed = (body: unknown) => invokeVllmEmbeddings({
    baseUrl: 'http://models.test/v1', model: 'embed', texts: ['one', 'two'], expectedDim: 2, transport: server(body),
  })

  it('returns vectors in the order of their index, taking a missing index as the first', async () => {
    const result = await embed({ data: [{ index: 1, embedding: [0, 1] }, { embedding: [1, 0] }] })
    expect(result.vectors).toEqual([[1, 0], [0, 1]])
    const reversed = await embed({ data: [{ embedding: [1, 0] }, { index: 1, embedding: [0, 1] }] })
    expect(reversed.vectors).toEqual([[1, 0], [0, 1]])
  })

  it('refuses a response without vectors or with a value that is not a number', async () => {
    await expect(embed({ data: 'none' })).rejects.toMatchObject({ code: 'EMBEDDING_INVARIANT_FAILED' })
    await expect(embed({ data: [{ index: 0 }, 'x'] })).rejects.toMatchObject({ code: 'EMBEDDING_INVARIANT_FAILED' })
    await expect(embed({ data: [{ embedding: ['1', 0] }, { embedding: [0, 1] }] }))
      .rejects.toMatchObject({ code: 'EMBEDDING_INVARIANT_FAILED' })
  })
})

describe('rerank responses', () => {
  const request = { baseUrl: 'http://models.test/v1', model: 'rerank', query: 'q', candidates }

  it('scores a candidate by its position when the server omits the index', async () => {
    const vllm = await invokeVllmScore({ ...request, transport: server({ data: [{ score: 1 }, { score: 2 }] }) })
    expect(vllm.items.map(item => item.id)).toEqual(['b', 'a'])
    const llama = await invokeLlamaCppRerank({
      ...request, transport: server({ results: [{ relevance_score: 1 }, { relevance_score: 2 }] }),
    })
    expect(llama.items.map(item => item.id)).toEqual(['b', 'a'])
  })

  it('names an index outside the candidates by its number', async () => {
    const result = await invokeLlamaCppRerank({ ...request, transport: server({ results: [{ index: 7, relevance_score: 1 }] }) })
    expect(result.items.map(item => item.id)).toEqual(['7'])
  })

  it('derives the normalized score of an item that carries none', () => {
    const [score] = rerankPortScores([{ id: 'a', rawScore: 0, sigmoidScore: null, yesLogit: null, noLogit: null,
      truncated: false, pairTokens: 0 }])
    expect(score).toEqual({ id: 'a', raw_logit: 0, normalized_score: 0.5 })
  })

  it.each([
    ['vllm_cluster', 'vllm-score', { data: [{ index: 1, score: 2 }, { index: 0, score: 1 }] }],
    ['orsus_desktop_embedded_default', 'llamacpp-rerank', { results: [{ index: 1, relevance_score: 2 }, { index: 0, relevance_score: 1 }] }],
  ] as const)('reranks through the server of the %s profile', async (profile, templateHash, body) => {
    const gateway = new ModelGateway({ profile, credentials: loadRuntimeCredentials({ envFilePaths: [] }),
      transport: server(body), enableCaching: false })
    const result = await gateway.rerank({ tenantId: 'tenant', query: 'q', candidates })
    expect(result).toMatchObject({ templateHash, degraded: false })
    expect(result.items.map(item => item.id)).toEqual(['b', 'a'])
  })
})

describe('doctor checks of hosted APIs', () => {
  const keys = (over: Partial<RuntimeCredentials>): RuntimeCredentials => ({
    ...loadRuntimeCredentials({ envFilePaths: [] }),
    geminiApiKey: undefined, deepseekApiKey: undefined, openaiApiKey: undefined, ...over,
  })
  const answer = (request: string): unknown => {
    if (request.includes('router_intent') || request.includes('Classify the query intent')) return { intent: 'fact_lookup' }
    if (request.includes('Judge whether')) return { supported: true }
    const episode = request.includes('ep-doctor-gemini-001') ? 'ep-doctor-gemini-001' : 'ep-doctor-001'
    return { episode_id: episode, snapshot_version: 3, actions: [] }
  }
  /** Hosted APIs that answer every probe; every other address, the local worker included, is unreachable. */
  const hostedApis = () => {
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      const address = String(url)
      const request = typeof init?.body === 'string' ? init.body : ''
      const text = JSON.stringify(answer(request))
      if (address.includes('generativelanguage')) {
        return reply({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], modelVersion: 'fixture' })
      }
      if (address.includes('deepseek')) {
        return reply({ model: 'fixture', choices: [{ message: { content: text }, finish_reason: 'stop' }] })
      }
      throw new TypeError('unreachable')
    })
  }
  const check = async (profile: NamedProfileId, id: string, credentials: RuntimeCredentials) =>
    (await runDoctor({ profile, credentials, includeOpenAiProbe: false })).checks.find(item => item.id === id)

  it.each([
    ['api_gemini_balanced_local_light', 'gemini-api-live', 'GEMINI_API_KEY is not configured'],
    ['api_deepseek_local_06b', 'deepseek-api-live', 'DEEPSEEK_API_KEY is not configured'],
  ] as const)('reports a missing key of the %s profile', async (profile, id, summary) => {
    hostedApis()
    expect(await check(profile, id, keys({}))).toMatchObject({ status: 'not_configured', requiredForActiveProfile: true, summary })
  })

  it.each([
    ['api_gemini_balanced_local_light', 'gemini-api-live', { geminiApiKey: 'test-key' }],
    ['api_deepseek_local_06b', 'deepseek-api-live', { deepseekApiKey: 'test-key' }],
  ] as const)('passes the hosted API of the %s profile when its probes answer', async (profile, id, key) => {
    hostedApis()
    expect(await check(profile, id, keys(key))).toMatchObject({ status: 'pass' })
  })
})
