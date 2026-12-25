import {
  compileOpenAiSchema,
  loadRuntimeCredentials,
  MEMORY_ACTIONS_JSON_SCHEMA,
  ModelGateway,
  resolveModelProfile,
} from '@moonweaveai/orsus-experimental-memory-models'
import { describe, expect, it } from 'vitest'
import { createModelGatewayAdapter } from '../src/adapters/model-gateway.ts'
import {
  EXTRACT_WINDOW_V9_SCHEMA,
  RECONCILE_STATE_V9_SCHEMA,
  resolveV3TaskJsonSchema,
} from '../src/adapters/structured-task.ts'
import { buildExtractWindowPrompt, PROMPT_VERSIONS } from '../src/prompts.ts'
import type { MemoryModelPort } from '../src/ports.ts'

const request = {
  role: 'writer_llm',
  task_type: 'extract_window',
  prompt_version: PROMPT_VERSIONS.extract_window,
  schema_version: PROMPT_VERSIONS.extract_window,
  system: 'Extract episodes and assertions grounded in the supplied discourse units.',
  user: JSON.stringify({
    rolling_summary: '',
    recent_context: [],
    units: [{ index: 0, speaker: 'Mina', role: 'user', event_time: '2026-05-04T00:00:00.000Z', text: 'Mina bought seven beads.' }],
  }),
  input_source_ids: ['synthetic-observation'],
  response_schema: EXTRACT_WINDOW_V9_SCHEMA,
} satisfies Parameters<MemoryModelPort['generateJson']>[0]

const validExtract = {
  episodes: [{
    narrative_text: 'On 2026-05-04, Mina bought seven beads.',
    valid_from: '2026-05-04T00:00:00.000Z',
    valid_to: null,
    unit_indices: [0],
  }],
  assertions: [{
    statement: 'Mina bought seven beads.',
    valid_from: '2026-05-04T00:00:00.000Z',
    valid_to: null,
    relations: [{ source: 'Mina', relation: 'bought', target: 'seven beads' }],
    unit_indices: [0],
    change_unit_index: null,
  }],
}

type Reply = { readonly content?: unknown; readonly refusal?: string }

function mockGateway(replies: readonly Reply[], strict = true) {
  const profile = resolveModelProfile('api_gpt_deepseek_local_06b')
  const writer = profile.roles.writer_llm
  if (writer === undefined || writer.backend !== 'openai') throw new Error('Expected an OpenAI writer fixture')
  const resolver = profile.roles.resolver_llm
  if (resolver === undefined) throw new Error('Expected a resolver fixture')
  const requests: unknown[] = []
  const gateway = new ModelGateway({
    profile: {
      ...profile,
      roles: {
        ...profile.roles,
        writer_llm: { ...writer, baseUrl: 'http://127.0.0.1:1', supportsStrictJsonSchema: strict },
        resolver_llm: {
          ...resolver,
          backend: 'openai',
          baseUrl: 'http://127.0.0.1:1',
          supportsStrictJsonSchema: strict,
        },
      },
    },
    credentials: loadRuntimeCredentials({ envFilePaths: [], env: { OPENAI_API_KEY: 'fixture-only' } }),
    transport: {
      fetchImpl: async (url, init) => {
        if (new URL(url).hostname !== '127.0.0.1') throw new Error('Unexpected non-loopback URL')
        const reply = replies[requests.length]
        if (reply === undefined || typeof init?.body !== 'string') throw new Error('Unexpected request')
        const body: unknown = JSON.parse(init.body)
        requests.push(body)
        return Response.json({
          choices: [{
            finish_reason: 'stop',
            message: {
              content: reply.content === undefined ? null : JSON.stringify(reply.content),
              refusal: reply.refusal,
            },
          }],
          usage: { prompt_tokens: 50, completion_tokens: 25 },
        })
      },
    },
  })
  return { adapter: createModelGatewayAdapter({ gateway }), gateway, requests }
}

describe('OpenAI structured memory transport', () => {
  it('dispatches strict V9 extract_window payloads through the OpenAI transport', async () => {
    const { adapter, requests } = mockGateway([{ content: validExtract }])
    const prompt = buildExtractWindowPrompt(request.user)
    const result = await adapter.generateJson({
      ...request,
      system: prompt.system,
      user: prompt.user,
      schema_version: PROMPT_VERSIONS.extract_window,
      prompt_version: PROMPT_VERSIONS.extract_window,
      response_schema: EXTRACT_WINDOW_V9_SCHEMA,
    })
    expect(result.data).toEqual(validExtract)
    expect(JSON.stringify(requests[0])).toContain('"episodes"')
    expect(JSON.stringify(requests[0])).toContain('"assertions"')
  })

  it.each([
    ['missing assertions array', { episodes: [] }],
    ['non-integer unit index', { episodes: [], assertions: [{ ...validExtract.assertions[0], unit_indices: [0.5] }] }],
    ['wrong relation field type', {
      episodes: [],
      assertions: [{ ...validExtract.assertions[0], relations: [{ source: 7, relation: 'bought', target: 'beads' }] }],
    }],
    ['unexpected extra property', { ...validExtract, extra: true }],
  ])('rejects a malformed V9 extract_window response (%s)', async (_name, content) => {
    const { adapter, requests } = mockGateway([{ content }])
    await expect(adapter.generateJson(request)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(requests).toHaveLength(1)
  })

  it('compiles each shipped V9 structured task schema for the OpenAI transport', () => {
    const taskNames = [
      'extract_window',
      'reconcile_state',
      'synthesize_community',
      'resolve_query_time',
      'assess_evidence_gap',
      'answer_citations',
    ]
    for (const name of taskNames) {
      const projected = compileOpenAiSchema({ name, version: 'synthetic-v1', schema: resolveV3TaskJsonSchema(name) })
      expect(projected.schema.schema.additionalProperties).toBe(false)
    }
    expect(compileOpenAiSchema(MEMORY_ACTIONS_JSON_SCHEMA).schema.schema.additionalProperties).toBe(false)
  })

  it('sends recursive strict required fields and preserves explicit open-ended valid_to', async () => {
    const { adapter, gateway, requests } = mockGateway([{ content: validExtract }])
    const result = await adapter.generateJson(request)
    expect(result.data).toEqual(validExtract)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'extract_window',
          strict: true,
          schema: { required: ['episodes', 'assertions'], additionalProperties: false },
        },
      },
    })
    expect(JSON.stringify(requests[0])).toContain('"valid_to":{"type":["string","null"]}')
    expect(gateway.ledger.list()[0]).toMatchObject({
      schemaProjection: 'openai-strict.v1',
      structuredAttempts: [{ finishReason: 'stop', failedLayer: null, issueCount: 0 }],
    })
  })

  it('uses JSON-object mode and records the Writer schema failure after one attempt', async () => {
    const output = { episodes: [], assertions: [{ ...validExtract.assertions[0], statement: 7 }] }
    const { adapter, gateway, requests } = mockGateway([{ content: output }], false)
    await expect(adapter.generateJson(request)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ response_format: { type: 'json_object' } })
    expect(gateway.ledger.list()[0]).toMatchObject({
      structuredAttempts: [{
        finishReason: 'stop',
        failedLayer: 'schema',
        issueCount: 1,
        issues: [{ code: 'TYPE_MISMATCH', path: '$/assertions/*/statement' }],
      }],
    })
  })

  it('rejects unsupported open schemas before dispatch', async () => {
    const { adapter, requests } = mockGateway([])
    const { response_schema: _writerSchema, ...base } = request
    await expect(adapter.generateJson({
      ...base,
      task_type: 'custom',
    })).rejects.toMatchObject({ code: 'CONFIGURATION_ERROR' })
    expect(requests).toHaveLength(0)
  })

  it('reports a provider refusal without recording its text or attempting repair', async () => {
    const { adapter, gateway, requests } = mockGateway([{ refusal: 'synthetic refusal detail' }])
    await expect(adapter.generateJson(request)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' })
    expect(requests).toHaveLength(1)
    const run = gateway.ledger.list()[0]
    expect(run).toMatchObject({
      errorCode: 'OUTPUT_INCOMPLETE',
      structuredAttempts: [{
        finishReason: 'refusal',
        issues: [{ code: 'MODEL_REFUSAL', path: '$' }],
      }],
    })
    expect(JSON.stringify(run)).not.toContain('synthetic refusal detail')
  })

  it('validates strict V9 reconcile_state decisions and rejects invalid operations', async () => {
    const valid = {
      decisions: [{
        assertion_index: 0,
        op: 'UPDATE',
        target_fact_ids: ['fact_prior_1'],
        refined_statement: 'Mina now holds glass beads.',
        effective_at: '2026-05-04T00:00:00.000Z',
      }],
    }
    const invalid = {
      decisions: [{
        assertion_index: 0,
        op: 'MERGE_UNSUPPORTED',
        target_fact_ids: ['fact_prior_1'],
        refined_statement: null,
        effective_at: null,
      }],
    }
    const { adapter, gateway } = mockGateway([{ content: invalid }, { content: invalid }, { content: valid }])
    const input = {
      ...request,
      role: 'resolver_llm',
      task_type: 'reconcile_state',
      prompt_version: PROMPT_VERSIONS.reconcile_state,
      schema_version: PROMPT_VERSIONS.reconcile_state,
      response_schema: RECONCILE_STATE_V9_SCHEMA,
    } as const
    await expect(adapter.generateJson(input)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(gateway.ledger.list()[0]?.structuredAttempts?.[0]?.issues).toContainEqual({
      code: 'ENUM_MISMATCH',
      path: '$/decisions/*/op',
    })
    await expect(adapter.generateJson(input)).resolves.toMatchObject({ data: valid })
  })
})
