/** Use the shipped small-context profile without contacting its configured endpoint. */

import { ModelGateway, resolveModelProfile, sha256Hex } from '@moonweaveai/orsus-experimental-memory-models'
import { expect, it } from 'vitest'
import { createModelGatewayAdapter } from '../src/adapters/model-gateway.ts'
import { DEFAULT_PIPELINE_CONFIG } from '../src/config.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import { modelFixtureCredentials } from './model-fixture-credentials.ts'

const task = {
  role: 'writer_llm',
  task_type: 'reflect_mental_model',
  prompt_version: 'resource-fixture',
  schema_version: 'resource-fixture',
  system: 'Summarize the inventory.',
  user: 'Two thermometers were calibrated.',
  input_source_ids: ['observation-fixture'],
} satisfies Parameters<MemoryModelPort['generateJson']>[0]

const answer = { title: 'Inventory', content: 'The thermometers were calibrated.', cited_fact_ids: [] }

function fixture() {
  const profile = resolveModelProfile('llamacpp_cross_platform')
  const writer = profile.roles.writer_llm
  if (writer === undefined) throw new Error('The shipped profile must have a writer')
  const bodies: string[] = []
  const gateway = new ModelGateway({
    profile,
    credentials: modelFixtureCredentials,
    transport: {
      fetchImpl: async (_url, init) => {
        if (typeof init?.body !== 'string') throw new Error('Expected the serialized chat request')
        bodies.push(init.body)
        return new Response(JSON.stringify({
          model: writer.modelId,
          choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 9, completion_tokens: 7 },
        }))
      },
    },
  })
  return { gateway, adapter: createModelGatewayAdapter({ gateway }), writer, bodies }
}

it('negotiates pipeline ceilings against the actual mandatory input and preserves fitting explicit reserves', async () => {
  const { gateway, adapter, writer, bodies } = fixture()
  const configured = DEFAULT_PIPELINE_CONFIG.runtime.retain_max_output_tokens
  const defaulted = await adapter.generateJson({ ...task, max_output_tokens: configured })
  expect(defaulted.model_run.max_output_tokens).toBe(writer.maxOutputTokens)

  const fitting = writer.maxOutputTokens + 1024
  const kept = await adapter.generateJson({ ...task, max_output_tokens: fitting })
  expect(kept.model_run.max_output_tokens).toBe(fitting)

  const mandatory = 'A'.repeat(6000)
  const bounded = await adapter.generateJson({ ...task, user: mandatory, max_output_tokens: writer.contextLimitTokens - 1000 })
  expect(bounded.model_run.max_output_tokens).toBe(writer.maxOutputTokens)

  const wire = bodies.map((body): unknown => JSON.parse(body))
  expect(wire).toMatchObject([
    { max_tokens: writer.maxOutputTokens },
    { max_tokens: fitting },
    { max_tokens: writer.maxOutputTokens, messages: [{ role: 'system' }, { role: 'user', content: mandatory }] },
  ])

  await expect(adapter.generateJson({ ...task, user: 'B'.repeat(25_000), max_output_tokens: configured }))
    .rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
  await expect(gateway.generateStructured({
    tenantId: 'fixture', taskType: 'explicit-resource-fixture', role: 'writer_llm', promptVersion: 'fixture',
    systemPrompt: task.system, userContent: task.user, maxOutputTokens: configured,
    schema: { name: 'fixture', version: 'v1', schema: { type: 'object' } },
  })).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
  expect(bodies).toHaveLength(3)
})

it('dispatches and caches the same post-trim prompt and hashes the retained logical input', async () => {
  const { gateway, bodies } = fixture()
  const schema = {
    name: 'summary', version: 'v1',
    schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        content: { type: 'string' },
        cited_fact_ids: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'content', 'cited_fact_ids'],
      additionalProperties: false,
    },
  } as const
  const exact = {
    tenantId: 'fixture', taskType: 'prior-resource-fixture', role: 'writer_llm', promptVersion: 'fixture',
    systemPrompt: task.system, userContent: task.user, maxOutputTokens: 64, schema,
  } as const
  const short = 'Earlier calibration was logged.'
  const first = await gateway.generateStructured({ ...exact, priorContext: [short, 'X'.repeat(30_000)] })
  const again = await gateway.generateStructured({ ...exact, priorContext: [short, 'Y'.repeat(30_000)] })
  const userContent = [task.user, '', '[PRIOR_CONTEXT]', short].join('\n')
  expect(bodies.map((body): unknown => JSON.parse(body))).toMatchObject([{
    max_tokens: 64,
    messages: [{ role: 'system', content: task.system }, { role: 'user', content: userContent }],
  }])
  expect(first.inputHash).toBe(sha256Hex({ systemPrompt: task.system, userContent, schema }))
  expect(again.inputHash).toBe(first.inputHash)
  expect(again.cacheKey).toBe(first.cacheKey)
  expect(again.cacheHit).toBe(true)
})

it('does not inject or double-count strict JSON Schema tokens for llama.cpp and plans user budget headroom', async () => {
  const { adapter, writer, bodies } = fixture()
  const plan = await adapter.planStructuredRequest?.({
    role: 'writer_llm',
    task_type: 'retain_window',
    prompt_version: 'v15',
    schema_version: 'v15',
    system: task.system,
    user: task.user,
    max_output_tokens: DEFAULT_PIPELINE_CONFIG.runtime.retain_max_output_tokens,
  })
  expect(plan).toBeDefined()
  expect(plan?.within_budget).toBe(true)
  expect(plan?.schema_tokens).toBe(0)
  expect(plan?.reserve_output_tokens).toBe(writer.maxOutputTokens)
  expect(plan?.serve_limit_tokens).toBe(writer.contextLimitTokens)
  expect((plan?.available_user_tokens ?? 0) > 5_000).toBe(true)
  expect(bodies).toHaveLength(0)
})

it('asks the profile embedder and reranker, also without a deadline or a fixed space', async () => {
  const addresses: string[] = []
  const gateway = new ModelGateway({
    profile: 'vllm_cluster',
    credentials: modelFixtureCredentials,
    enableCaching: false,
    transport: {
      fetchImpl: async (url) => {
        addresses.push(url)
        const data = url.endsWith('/embeddings') ? { embedding: new Array<number>(1024).fill(1) } : { score: 2 }
        return new Response(JSON.stringify({ data: [{ index: 0, ...data }] }))
      },
    },
  })
  const adapter = createModelGatewayAdapter({ gateway })
  const ranked = await adapter.rerank({ query: 'thermometer', candidates: [{ id: 'a', text: 'calibrated' }] })
  expect(ranked.scores).toEqual([expect.objectContaining({ id: 'a', raw_logit: 2 })])
  expect(addresses).toHaveLength(1)
  const embedded = await adapter.embed({ role: 'query', texts: ['thermometer'], embedding_space_id: '' })
  expect(embedded.vectors).toHaveLength(1)
})
