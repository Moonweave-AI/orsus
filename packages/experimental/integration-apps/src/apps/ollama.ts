/**
 * Ollama app definition: inspect installed and running models, chat, generate embeddings, and pull or delete models
 * through the documented Ollama HTTP API.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import type { AppContext, AppDefinition, CheckResult, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { chatMessageSchema, EMBEDDING_RESULT_COLUMNS } from './local-ai.ts'

const ModelDetails = z.object({
  format: z.string().nullish(),
  family: z.string().nullish(),
  families: z.array(z.string()).nullish(),
  parameter_size: z.string().nullish(),
  quantization_level: z.string().nullish(),
})

const TagModel = z.object({
  name: z.string(),
  model: z.string().nullish(),
  modified_at: z.string().nullish(),
  size: z.number().nullish(),
  digest: z.string().nullish(),
  details: ModelDetails.nullish(),
})

const TagsResponse = z.object({
  models: z.array(TagModel).default([]),
})

const RunningModel = z.object({
  name: z.string(),
  model: z.string().nullish(),
  size: z.number().nullish(),
  size_vram: z.number().nullish(),
  digest: z.string().nullish(),
  expires_at: z.string().nullish(),
  context_length: z.number().nullish(),
  details: ModelDetails.nullish(),
})

const RunningResponse = z.object({
  models: z.array(RunningModel).default([]),
})

const ShowResponse = z.object({
  license: z.string().nullish(),
  parameters: z.string().nullish(),
  template: z.string().nullish(),
  capabilities: z.array(z.string()).nullish(),
  modified_at: z.string().nullish(),
  details: ModelDetails.nullish(),
})

const ChatResponse = z.object({
  model: z.string(),
  created_at: z.string().nullish(),
  message: z.object({
    role: z.string(),
    content: z.string(),
  }),
  done: z.boolean().nullish(),
  done_reason: z.string().nullish(),
  prompt_eval_count: z.number().nullish(),
  eval_count: z.number().nullish(),
  total_duration: z.number().nullish(),
})

const EmbedResponse = z.object({
  model: z.string(),
  embeddings: z.array(z.array(z.number())),
  prompt_eval_count: z.number().nullish(),
})

const PullResponse = z.object({
  status: z.string(),
})

const VersionResponse = z.object({
  version: z.string().min(1),
})

const modelName = z.string().min(1).max(256).describe('Model name with optional tag, such as llama3.2:latest')

function formatDetails(details: z.infer<typeof ModelDetails> | null | undefined) {
  return {
    format: details?.format ?? '',
    family: details?.family ?? '',
    parameterSize: details?.parameter_size ?? '',
    quantization: details?.quantization_level ?? '',
  }
}

const ollamaOperations: readonly OperationDefinition[] = [
  operation({
    id: 'models.list',
    title: { en: 'List models', zh: '列出模型' },
    description: 'List models installed on the Ollama server, optionally filtered by name. Returns model names, sizes, modified dates, and family details.',
    effect: 'read',
    input: z.object({
      query: z.string().min(1).max(128).optional().describe('Case-insensitive substring to filter model names'),
    }).strict(),
    async run({ http, maxItems }, input) {
      const { models } = await http.json(TagsResponse, { path: 'api/tags' })
      const needle = input.query?.toLowerCase()
      const filtered = needle === undefined
        ? models
        : models.filter(item => item.name.toLowerCase().includes(needle))
      return {
        more: filtered.length > maxItems,
        data: filtered.slice(0, maxItems).map(item => ({
          name: item.name,
          sizeBytes: item.size ?? null,
          modifiedAt: item.modified_at ?? null,
          digest: clip(item.digest, 16),
          ...formatDetails(item.details),
        })),
      }
    },
  }),
  operation({
    id: 'models.running',
    title: { en: 'List running models', zh: '列出运行中的模型' },
    description: 'List models currently loaded in memory on the Ollama server with VRAM usage, context length, and unload time.',
    effect: 'read',
    input: z.object({}).strict(),
    async run({ http, maxItems }) {
      const { models } = await http.json(RunningResponse, { path: 'api/ps' })
      return {
        more: models.length > maxItems,
        data: models.slice(0, maxItems).map(item => ({
          name: item.name,
          sizeBytes: item.size ?? null,
          vramBytes: item.size_vram ?? null,
          contextLength: item.context_length ?? null,
          expiresAt: item.expires_at ?? null,
          ...formatDetails(item.details),
        })),
      }
    },
  }),
  operation({
    id: 'models.show',
    title: { en: 'Show a model', zh: '查看模型信息' },
    description: 'Inspect one installed Ollama model to read its family, parameter size, capabilities, parameters, and template.',
    effect: 'read',
    input: z.object({
      model: modelName,
      verbose: z.boolean().default(false).describe('Return extra model metadata when supported by the server'),
    }).strict(),
    async run({ http }, input) {
      const info = await http.json(ShowResponse, {
        method: 'POST',
        path: 'api/show',
        json: { model: input.model, ...input.verbose ? { verbose: true } : {} },
      })
      return {
        data: {
          model: input.model,
          modifiedAt: info.modified_at ?? null,
          capabilities: info.capabilities ?? [],
          ...formatDetails(info.details),
          parameters: clip(info.parameters, 2_000),
          template: clip(info.template, 2_000),
          license: clip(info.license, 1_000),
        },
      }
    },
  }),
  operation({
    id: 'models.chat',
    title: { en: 'Ask a model', zh: '向模型提问' },
    description: 'Send a non-streaming chat conversation to an Ollama model and return the assistant reply and token counts.',
    effect: 'read',
    input: z.object({
      model: modelName,
      messages: z.array(chatMessageSchema).min(1).max(64).describe('Conversation messages in chronological order'),
      temperature: z.number().min(0).max(2).optional().describe('Sampling temperature'),
      maxTokens: z.number().int().positive().max(32_768).optional().describe('Maximum tokens to predict'),
    }).strict(),
    async run({ http }, input) {
      const options: Record<string, number> = {}
      if (input.temperature !== undefined) options['temperature'] = input.temperature
      if (input.maxTokens !== undefined) options['num_predict'] = input.maxTokens
      const reply = await http.json(ChatResponse, {
        method: 'POST',
        path: 'api/chat',
        json: {
          model: input.model,
          messages: input.messages,
          stream: false,
          ...Object.keys(options).length === 0 ? {} : { options },
        },
      })
      return {
        data: {
          model: reply.model,
          role: reply.message.role,
          content: clip(reply.message.content, 20_000),
          doneReason: reply.done_reason ?? null,
          promptTokens: reply.prompt_eval_count ?? null,
          completionTokens: reply.eval_count ?? null,
          createdAt: reply.created_at ?? null,
        },
      }
    },
  }),
  operation({
    id: 'models.embed',
    title: { en: 'Generate embeddings', zh: '生成文本向量' },
    description: 'Compute vector embeddings for one text or a batch of texts using an Ollama embedding model.',
    effect: 'read',
    input: z.object({
      model: modelName,
      input: z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(64)]).describe('Text or list of texts to embed'),
      truncate: z.boolean().default(true).describe('Truncate text that exceeds the model context length'),
      dimensions: z.number().int().positive().max(16_384).optional().describe('Optional output vector length'),
    }).strict(),
    async run({ http }, input) {
      const result = await http.json(EmbedResponse, {
        method: 'POST',
        path: 'api/embed',
        json: {
          model: input.model,
          input: input.input,
          truncate: input.truncate,
          ...input.dimensions === undefined ? {} : { dimensions: input.dimensions },
        },
      })
      return {
        data: {
          model: result.model,
          count: result.embeddings.length,
          dimensions: result.embeddings[0]?.length ?? 0,
          embeddings: result.embeddings,
          promptTokens: result.prompt_eval_count ?? null,
        },
      }
    },
  }),
  operation({
    id: 'models.pull',
    title: { en: 'Pull a model', zh: '拉取模型' },
    description: 'Download a model from the Ollama library onto the server without streaming progress.',
    effect: 'write',
    input: z.object({ model: modelName }).strict(),
    preview: input => `Pull Ollama model ${input.model}`,
    async run({ http }, input) {
      const result = await http.json(PullResponse, {
        method: 'POST',
        path: 'api/pull',
        json: { model: input.model, stream: false },
      })
      return { data: { model: input.model, status: result.status } }
    },
  }),
  operation({
    id: 'models.delete',
    title: { en: 'Delete a model', zh: '删除模型' },
    description: 'Permanently delete an installed model from the Ollama server.',
    effect: 'delete',
    input: z.object({ model: modelName }).strict(),
    preview: input => `Delete Ollama model ${input.model}`,
    async run({ http }, input) {
      await http.send({ method: 'DELETE', path: 'api/delete', json: { model: input.model } })
      return { data: { model: input.model, deleted: true } }
    },
  }),
]

async function checkOllama({ http }: AppContext): Promise<CheckResult> {
  const { version } = await http.json(VersionResponse, { path: 'api/version' })
  const { models } = await http.json(TagsResponse, { path: 'api/tags' })
  return {
    account: `Ollama ${version}`,
    version,
    detail: { en: `${models.length} models installed`, zh: `已安装 ${models.length} 个模型` },
  }
}

const presentation: AppPresentation = {
  accent: '#000000',
  views: [
    {
      id: 'models',
      title: { en: 'Installed models', zh: '已安装模型' },
      operation: 'models.list',
      input: {},
      empty: { en: 'No models installed', zh: '未安装任何模型' },
    },
    {
      id: 'running',
      title: { en: 'Running', zh: '运行中' },
      operation: 'models.running',
      input: {},
      empty: { en: 'No models loaded in memory', zh: '当前内存中没有加载模型' },
    },
  ],
  results: {
    'models.list': { kind: 'items', title: 'name', details: ['parameterSize', 'quantization', 'family'], at: 'modifiedAt' },
    'models.running': { kind: 'items', title: 'name', details: ['parameterSize', 'vramBytes', 'contextLength'], at: 'expiresAt' },
    'models.show': {
      kind: 'table',
      columns: [
        { field: 'model', label: { en: 'Model', zh: '模型' } },
        { field: 'family', label: { en: 'Family', zh: '模型族' } },
        { field: 'parameterSize', label: { en: 'Parameters', zh: '参数量' } },
        { field: 'quantization', label: { en: 'Quantization', zh: '量化' } },
        { field: 'capabilities', label: { en: 'Capabilities', zh: '能力' } },
      ],
    },
    'models.chat': { kind: 'document', title: 'model', text: 'content', format: 'markdown' },
    'models.embed': {
      kind: 'table',
      columns: [
        ...EMBEDDING_RESULT_COLUMNS,
        { field: 'promptTokens', label: { en: 'Prompt tokens', zh: '输入词元' } },
      ],
    },
  },
  drafts: {
    'models.pull': { kind: 'entry', title: 'model' },
  },
}

/** The Ollama app. */
export const ollama: AppDefinition = defineApp({
  id: 'ollama',
  name: 'Ollama',
  summary: { en: 'Run and manage local AI language and embedding models', zh: '在本地运行和管理 AI 语言与向量模型' },
  family: 'ai',
  cost: 'free',
  mark: 'ollama',
  server: { kind: 'self-hosted', placeholder: 'http://localhost:11434', defaultUrl: 'http://localhost:11434' },
  auth: [
    noAuth(),
    tokenAuth({
      help: {
        en: 'Enter a Bearer token when connecting through a protected proxy or Ollama Cloud.',
        zh: '通过受保护的代理或 Ollama Cloud 连接时填写访问令牌。',
      },
    }),
  ],
  operations: ollamaOperations,
  presentation,
  examples: [
    { en: 'List my local Ollama models and show which ones are loaded', zh: '列出本地 Ollama 模型并查看当前加载了哪些' },
    { en: 'Ask llama3.2 to summarize these meeting notes', zh: '让 llama3.2 总结这份会议纪要' },
    { en: 'Generate embeddings for these three paragraphs with nomic-embed-text', zh: '用 nomic-embed-text 为这三段文字生成向量' },
  ],
  tested: 'Ollama HTTP API (docs.ollama.com, December 2026)',
  check: checkOllama,
})
