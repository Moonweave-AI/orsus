/**
 * OpenAI-compatible local server app definition (such as llama.cpp or vLLM): list models, inspect model metadata,
 * generate chat or text completions, and compute embeddings against a member-supplied server address.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, CheckResult, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { chatMessageSchema, EMBEDDING_RESULT_COLUMNS } from './local-ai.ts'

const ModelItem = z.object({
  id: z.string().min(1),
  object: z.string().nullish(),
  created: z.number().nullish(),
  owned_by: z.string().nullish(),
  root: z.string().nullish(),
  parent: z.string().nullish(),
})

const ModelsResponse = z.object({
  data: z.array(ModelItem),
})

const UsageSchema = z.object({
  prompt_tokens: z.number().nullish(),
  completion_tokens: z.number().nullish(),
  total_tokens: z.number().nullish(),
})

function completionEnvelope<T extends z.ZodType>(choiceSchema: T) {
  return z.object({
    id: z.string().nullish(),
    model: z.string(),
    created: z.number().nullish(),
    choices: z.array(choiceSchema).min(1),
    usage: UsageSchema.nullish(),
  })
}

const ChatCompletionResponse = completionEnvelope(z.object({
  index: z.number().nullish(),
  message: z.object({
    role: z.string(),
    content: z.string().nullish(),
  }),
  finish_reason: z.string().nullish(),
}))

const CompletionResponse = completionEnvelope(z.object({
  index: z.number().nullish(),
  text: z.string(),
  finish_reason: z.string().nullish(),
}))

const EmbeddingsResponse = z.object({
  model: z.string().nullish(),
  data: z.array(z.object({
    index: z.number().nullish(),
    embedding: z.array(z.number()),
  })),
  usage: UsageSchema.nullish(),
})

const modelId = z.string().min(1).max(256).describe('Model identifier returned by models.list')

function v1Path(baseUrl: string, suffix: string): string {
  return /\/v1$/iu.test(baseUrl) ? suffix : `v1/${suffix}`
}

function unixSecondsToIso(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value)) return null
  const date = new Date(value * 1000)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function formatModel(item: z.infer<typeof ModelItem>) {
  return {
    id: item.id,
    ownedBy: item.owned_by ?? '',
    createdAt: unixSecondsToIso(item.created),
    ...item.root == null ? {} : { root: item.root },
  }
}

function formatUsage(usage: z.infer<typeof UsageSchema> | null | undefined) {
  if (usage == null) return null
  return {
    promptTokens: usage.prompt_tokens ?? null,
    completionTokens: usage.completion_tokens ?? null,
    totalTokens: usage.total_tokens ?? null,
  }
}

function firstChoice<T>(choices: readonly T[]): T {
  const first = choices[0]
  if (first === undefined) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
  }
  return first
}

function completionMeta(
  result: {
    readonly id?: string | null | undefined
    readonly model: string
    readonly created?: number | null | undefined
    readonly usage?: z.infer<typeof UsageSchema> | null | undefined
  },
  finishReason: string | null | undefined,
) {
  return {
    id: result.id ?? '',
    model: result.model,
    finishReason: finishReason ?? null,
    createdAt: unixSecondsToIso(result.created),
    usage: formatUsage(result.usage),
  }
}

const openaiCompatibleOperations: readonly OperationDefinition[] = [
  operation({
    id: 'models.list',
    title: { en: 'List models', zh: '列出模型' },
    description: 'List models currently served by the OpenAI-compatible server, optionally filtered by model id or owner.',
    effect: 'read',
    input: z.object({
      query: z.string().min(1).max(128).optional().describe('Case-insensitive substring to filter model ids or owners'),
    }).strict(),
    async run({ connection, http, maxItems }, input) {
      const { data } = await http.json(ModelsResponse, { path: v1Path(connection.baseUrl, 'models') })
      const needle = input.query?.toLowerCase()
      const filtered = needle === undefined
        ? data
        : data.filter(item => item.id.toLowerCase().includes(needle) || (item.owned_by ?? '').toLowerCase().includes(needle))
      return {
        more: filtered.length > maxItems,
        data: filtered.slice(0, maxItems).map(formatModel),
      }
    },
  }),
  operation({
    id: 'models.get',
    title: { en: 'Read a model', zh: '查看模型详情' },
    description: 'Look up metadata for one model id served by the OpenAI-compatible server.',
    effect: 'read',
    input: z.object({ model: modelId }).strict(),
    async run({ connection, http }, input) {
      const { data } = await http.json(ModelsResponse, { path: v1Path(connection.baseUrl, 'models') })
      const found = data.find(item => item.id === input.model)
      if (found === undefined) {
        throw new IntegrationError(`Model "${input.model}" was not found`, 'INTEGRATION_FAILED', { problem: 'not-found', status: 404 })
      }
      return { data: formatModel(found) }
    },
  }),
  operation({
    id: 'chat.complete',
    title: { en: 'Ask a model', zh: '向模型提问' },
    description: 'Send a non-streaming chat completion request to a model on the server and return the assistant reply and token usage.',
    effect: 'read',
    input: z.object({
      model: modelId,
      messages: z.array(chatMessageSchema).min(1).max(64).describe('Conversation messages in chronological order'),
      temperature: z.number().min(0).max(2).optional().describe('Sampling temperature'),
      maxTokens: z.number().int().positive().max(32_768).optional().describe('Maximum tokens to generate'),
      topP: z.number().min(0).max(1).optional().describe('Nucleus sampling probability mass'),
      stop: z.array(z.string().min(1)).max(4).optional().describe('Stop sequences'),
    }).strict(),
    async run({ connection, http }, input) {
      const result = await http.json(ChatCompletionResponse, {
        method: 'POST',
        path: v1Path(connection.baseUrl, 'chat/completions'),
        json: {
          model: input.model,
          messages: input.messages,
          stream: false,
          ...input.temperature === undefined ? {} : { temperature: input.temperature },
          ...input.maxTokens === undefined ? {} : { max_tokens: input.maxTokens },
          ...input.topP === undefined ? {} : { top_p: input.topP },
          ...input.stop === undefined ? {} : { stop: input.stop },
        },
      })
      const first = firstChoice(result.choices)
      return {
        data: {
          ...completionMeta(result, first.finish_reason),
          role: first.message.role,
          content: clip(first.message.content, 20_000),
        },
      }
    },
  }),
  operation({
    id: 'completions.create',
    title: { en: 'Complete text', zh: '补全文本' },
    description: 'Send a non-streaming raw text completion prompt to a base or code model and return the generated continuation.',
    effect: 'read',
    input: z.object({
      model: modelId,
      prompt: z.string().min(1).describe('Raw prompt text to continue'),
      temperature: z.number().min(0).max(2).optional().describe('Sampling temperature'),
      maxTokens: z.number().int().positive().max(32_768).optional().describe('Maximum tokens to generate'),
      stop: z.array(z.string().min(1)).max(4).optional().describe('Stop sequences'),
    }).strict(),
    async run({ connection, http }, input) {
      const result = await http.json(CompletionResponse, {
        method: 'POST',
        path: v1Path(connection.baseUrl, 'completions'),
        json: {
          model: input.model,
          prompt: input.prompt,
          stream: false,
          ...input.temperature === undefined ? {} : { temperature: input.temperature },
          ...input.maxTokens === undefined ? {} : { max_tokens: input.maxTokens },
          ...input.stop === undefined ? {} : { stop: input.stop },
        },
      })
      const first = firstChoice(result.choices)
      return {
        data: {
          ...completionMeta(result, first.finish_reason),
          text: clip(first.text, 20_000),
        },
      }
    },
  }),
  operation({
    id: 'embeddings.create',
    title: { en: 'Generate embeddings', zh: '生成文本向量' },
    description: 'Compute vector embeddings for one text or a list of texts using an embedding model served by the endpoint.',
    effect: 'read',
    input: z.object({
      model: modelId,
      input: z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(64)]).describe('Text or list of texts to embed'),
      dimensions: z.number().int().positive().max(16_384).optional().describe('Optional output vector length'),
    }).strict(),
    async run({ connection, http }, input) {
      const result = await http.json(EmbeddingsResponse, {
        method: 'POST',
        path: v1Path(connection.baseUrl, 'embeddings'),
        json: {
          model: input.model,
          input: input.input,
          ...input.dimensions === undefined ? {} : { dimensions: input.dimensions },
        },
      })
      const ordered = [...result.data].sort((left, right) => (left.index ?? 0) - (right.index ?? 0))
      const embeddings = ordered.map(item => item.embedding)
      return {
        data: {
          model: result.model ?? input.model,
          count: embeddings.length,
          dimensions: embeddings[0]?.length ?? 0,
          embeddings,
          usage: formatUsage(result.usage),
        },
      }
    },
  }),
]

async function checkOpenaiCompatible({ connection, http }: AppContext): Promise<CheckResult> {
  const { data } = await http.json(ModelsResponse, { path: v1Path(connection.baseUrl, 'models') })
  const owner = data.map(item => (item.owned_by ?? '').trim()).find(item => item !== '')
  const host = new URL(connection.baseUrl).host
  return {
    account: owner ?? host,
    detail: { en: `${data.length} models available`, zh: `可用模型 ${data.length} 个` },
  }
}

const presentation: AppPresentation = {
  accent: '#30a2ff',
  views: [
    {
      id: 'models',
      title: { en: 'Models', zh: '可用模型' },
      operation: 'models.list',
      input: {},
      empty: { en: 'No models served', zh: '当前未提供任何模型' },
    },
  ],
  results: {
    'models.list': { kind: 'items', title: 'id', details: ['ownedBy'], at: 'createdAt' },
    'models.get': {
      kind: 'table',
      columns: [
        { field: 'id', label: { en: 'Model', zh: '模型' } },
        { field: 'ownedBy', label: { en: 'Owner', zh: '所属方' } },
        { field: 'createdAt', label: { en: 'Created', zh: '创建时间' } },
      ],
    },
    'chat.complete': { kind: 'document', title: 'model', text: 'content', format: 'markdown' },
    'completions.create': { kind: 'document', title: 'model', text: 'text', format: 'plain' },
    'embeddings.create': {
      kind: 'table',
      columns: [...EMBEDDING_RESULT_COLUMNS],
    },
  },
}

/** The OpenAI-compatible local server app. */
export const openaiCompatible: AppDefinition = defineApp({
  id: 'openai-compatible',
  name: 'OpenAI-compatible server',
  mark: 'generic:model',
  summary: {
    en: 'List and query models on a local llama.cpp, vLLM, or OpenAI-compatible server',
    zh: '在本地 llama.cpp、vLLM 或 OpenAI 兼容服务器上列出并调用模型',
  },
  family: 'ai',
  cost: 'free',
  server: { kind: 'self-hosted', placeholder: 'http://localhost:8080' },
  auth: [
    noAuth(),
    tokenAuth({
      help: {
        en: 'Enter the API key configured on your server, such as the value passed to --api-key in llama.cpp or vLLM.',
        zh: '填写服务器上配置的 API 密钥，例如 llama.cpp 或 vLLM 的 --api-key 参数值。',
      },
    }),
  ],
  operations: openaiCompatibleOperations,
  presentation,
  examples: [
    { en: 'List the models served by my local vLLM instance', zh: '列出本地 vLLM 实例正在提供的模型' },
    { en: 'Ask my local model to draft a short release summary', zh: '让本地模型起草一份简短的发布摘要' },
    { en: 'Compute embeddings for these two document snippets', zh: '为这两段文档片段计算文本向量' },
  ],
  tested: 'OpenAI-compatible v1 API (llama.cpp / vLLM documentation of December 2026)',
  check: checkOpenaiCompatible,
})
