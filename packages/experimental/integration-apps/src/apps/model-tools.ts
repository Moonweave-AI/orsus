/** Dataset and experiment metadata, metered text services, and member-hosted MLX and ONNX inference. */
import { clip, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import type {
  AppContext, AppDefinition, LocalText, OperationDefinition,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const label = (en: string, zh: string): LocalText => ({ en, zh })
const empty = z.strictObject({})
const ident = z.string().trim().min(1).max(256)
const slug = z.string().regex(/^[\w-][\w.-]{0,127}$/u)
const proxy = tokenAuth({ help: label(
  'Enter the bearer token required by your proxy.', '填写本机服务代理需要的访问令牌。',
) })

function app(spec: Pick<AppDefinition, 'name' | 'family' | 'summary' | 'server' | 'auth' | 'cost' | 'examples'> & {
  id: string
  accent: string
  overview: OperationDefinition
  input?: Record<string, string>
  extra?: OperationDefinition
  drafts?: NonNullable<AppPresentation['drafts']>
}): AppDefinition {
  const { accent, overview, input = {}, extra, drafts, ...definition } = spec
  const operations = extra ? [overview, extra] : [overview]
  return defineApp({
    ...definition, operations, tested: 'HTTP contract fixtures',
    presentation: {
      accent, views: [{
        id: 'overview', operation: overview.id, input, title: overview.title,
        empty: label('No matching entries', '暂无匹配项'),
      }],
      results: Object.fromEntries(operations.map(op => [op.id, { kind: 'table' as const }])),
      ...drafts ? { drafts } : {},
    },
    async check(context) {
      await overview.run({ ...context, maxItems: 1 }, overview.input.parse(input))
      return { account: new URL(context.connection.baseUrl).host }
    },
  })
}

const openDataLab = app({
  id: 'opendatalab', name: 'OpenDataLab', family: 'data', cost: 'free', accent: '#1166ad',
  server: { kind: 'fixed', url: 'https://opendatalab.com' }, auth: [noAuth()],
  summary: label('Inspect a public dataset repository by owner and name.', '按所有者和名称查询公开数据集元信息。'),
  examples: [
    label('Describe OpenDataLab/SearchQA', '介绍 OpenDataLab/SearchQA 数据集'),
    label('How many files are in OpenDataLab/SearchQA?', 'OpenDataLab/SearchQA 包含多少文件？'),
  ],
  input: { owner: 'OpenDataLab', dataset: 'SearchQA' },
  overview: operation({
    id: 'datasets.get', title: label('Dataset metadata', '数据集元信息'), effect: 'read',
    description: 'Look up a public OpenDataLab dataset by owner and dataset name. Returns metadata only.',
    input: z.strictObject({ owner: slug, dataset: slug }),
    async run({ http }, { owner, dataset }) {
      const { data } = await http.json(z.object({ data: z.object({
        id: z.number().int().positive(), name: ident,
        introduction: z.object({ en: z.string().nullish(), zh: z.string().nullish() }).nullish(),
        fileNum: z.number().int().nonnegative().nullish(), fileSize: z.number().nonnegative().nullish(),
        sampleCount: z.number().nonnegative().nullish(),
      }) }), { path: 'datasets/api/v2/datasets/{repo}', params: { repo: `${owner},${dataset}` } })
      return { data: [{
        id: data.id, name: data.name, description: clip(data.introduction?.en || data.introduction?.zh, 500),
        files: data.fileNum ?? null, bytes: data.fileSize ?? null, samples: data.sampleCount ?? null,
      }] }
    },
  }),
})

const aim = app({
  id: 'aim', name: 'Aim', family: 'ai', cost: 'free', accent: '#7859ba',
  server: { kind: 'self-hosted', placeholder: 'http://localhost:43800', defaultUrl: 'http://localhost:43800' },
  auth: [noAuth(), proxy],
  summary: label('Browse experiments and runs on the Aim UI server.', '查看 Aim 界面服务中的实验和运行记录。'),
  examples: [
    label('Which Aim experiments have the most runs?', '哪些 Aim 实验的运行次数最多？'),
    label('List recent runs of my first Aim experiment', '列出首个 Aim 实验最近的运行记录'),
  ],
  overview: operation({
    id: 'experiments.list', title: label('Experiments', '实验'), effect: 'read',
    description: 'List Aim experiments with their IDs, archived state and run counts. Filter by optional name substring.',
    input: z.strictObject({ query: ident.optional() }),
    async run({ http, maxItems }, { query }) {
      const rows = await http.json(z.array(z.object({
        id: z.uuid(), name: z.string(), run_count: z.number().int().nonnegative(), archived: z.boolean(),
      })), { path: 'api/experiments/' })
      const matches = rows.filter(row => !query || row.name.toLowerCase().includes(query.toLowerCase()))
      return { data: matches.slice(0, maxItems).map(row => ({ ...row, name: clip(row.name, 256) })), more: matches.length > maxItems }
    },
  }),
  extra: operation({
    id: 'runs.list', title: label('Experiment runs', '实验运行记录'), effect: 'read',
    description: 'List runs by Aim experiment UUID. Supply the last returned run ID as offset for the next page.',
    input: z.strictObject({ experiment: z.uuid(), offset: ident.optional() }),
    async run({ http, maxItems }, { experiment, offset }) {
      const result = await http.json(z.object({ id: z.literal(experiment), runs: z.array(z.object({
        run_id: ident, name: z.string(), creation_time: z.number(), end_time: z.number().nullable(), archived: z.boolean(),
      })) }), { path: 'api/experiments/{experiment}/runs/', params: { experiment }, query: { offset, limit: maxItems + 1 } })
      const data = result.runs.slice(0, maxItems).map(row => ({ ...row, name: clip(row.name, 256) }))
      return { data, more: result.runs.length > maxItems }
    },
  }),
})

const models = label('Available models', '可用模型')
const textReply = z.string().min(1)
const completion = z.object({ choices: z.array(z.object({ message: z.object({ content: textReply }) })).min(1) })

function conversation(provider: 'cohere' | 'lmarena' | 'mlx'): AppDefinition {
  const local = provider === 'mlx'
  const cohere = provider === 'cohere'
  const name = local ? 'MLX LM' : cohere ? 'Cohere' : 'LMArena (Arena API)'
  const address = local ? 'http://localhost:8080' : cohere ? 'https://api.cohere.com' : 'https://api.arena.ai'
  const model = local ? z.literal('default_model').default('default_model') : ident
  return app({
    id: provider, name, family: 'ai', cost: local ? 'free' : 'metered',
    accent: local ? '#394557' : cohere ? '#1a7974' : '#90543a',
    summary: local ? label('Chat with the configured MLX LM server model.', '与 MLX LM 服务启动时指定的模型对话。')
      : label(`List models and send a metered prompt to ${name}.`, `列出模型并向 ${name} 发送计费请求。`),
    server: local ? { kind: 'self-hosted', placeholder: address, defaultUrl: address } : { kind: 'fixed', url: address },
    auth: local ? [noAuth(), proxy] : [tokenAuth({ help: label(
      `Enter a ${name} API key. Sending a prompt may incur charges.`, `输入 ${name} API 密钥。发送提示可能产生费用。`,
    ) })],
    examples: [
      label(`List models on ${name}`, `列出 ${name} 可用的模型`),
      label(`Ask ${name} to explain a solar eclipse`, `让 ${name} 解释日食原理`),
    ],
    overview: operation({
      id: 'models.list', effect: 'read', title: models,
      description: local ? 'List MLX LM model IDs reported by the local cache. Chat uses the server default only.'
        : 'List available chat model IDs without sending a prompt or starting generation.',
      input: cohere ? z.strictObject({ cursor: ident.optional() }) : empty,
      async run({ http, maxItems }, input) {
        if (cohere) {
          const result = await http.json(z.object({
            models: z.array(z.object({ name: ident, context_length: z.number().nullish() })),
            next_page_token: z.string().nullish(),
          }), {
            path: 'v1/models', query: {
              endpoint: 'chat', page_size: Math.min(1000, maxItems),
              page_token: 'cursor' in input && typeof input.cursor === 'string' ? input.cursor : undefined,
            },
          })
          return {
            data: result.models.slice(0, maxItems).map(row => ({
              id: row.name, contextLength: row.context_length ?? null, nextCursor: result.next_page_token ?? null,
            })),
            more: Boolean(result.next_page_token) || result.models.length > maxItems,
          }
        }
        const result = await http.json(z.object({ data: z.array(z.object({ id: ident })) }), { path: 'v1/models' })
        return { data: result.data.slice(0, maxItems), more: result.data.length > maxItems }
      },
    }),
    extra: operation({
      id: 'chat.send', effect: 'send', title: label('Send prompt', '发送提示'),
      description: local ? 'Send a single text prompt to the configured default_model only. Never request another model or adapter.'
        : 'Send one potentially billable prompt to a model ID from models.list. No tools or streaming.',
      input: z.strictObject({ model, prompt: z.string().min(1).max(4000), maxTokens: z.number().int().min(1).max(1024).default(256) }),
      preview: input => `${name} · ${input.model} · ≤ ${input.maxTokens} tokens\n${input.prompt}`,
      async run({ http }, input) {
        const request = {
          model: input.model, messages: [{ role: 'user', content: input.prompt }], max_tokens: input.maxTokens, stream: false,
        }
        if (cohere) {
          const result = await http.json(z.object({ message: z.object({
            content: z.array(z.object({ type: z.literal('text'), text: textReply })).min(1),
          }) }), { method: 'POST', path: 'v2/chat', json: request })
          return { data: [{ model: input.model, text: clip(result.message.content.map(part => part.text).join('\n')) }] }
        }
        const result = await http.json(completion, { method: 'POST', path: 'v1/chat/completions', json: request })
        return { data: result.choices.slice(0, 1).map(choice => ({ model: input.model, text: clip(choice.message.content) })) }
      },
    }),
    drafts: { 'chat.send': { kind: 'message', to: ['model'], text: 'prompt' } },
  })
}

const modelHelp = label(
  'Enter the exact name of a loaded ONNX Runtime model on your Triton server.',
  '输入 Triton 服务器中已加载的 ONNX Runtime 模型名称。',
)
const ioTensor = z.object({
  name: ident, data_type: ident, dims: z.array(z.union([z.number().int(), z.string().regex(/^-?\d+$/u)])).max(16),
})

async function onnxConfig(context: AppContext) {
  const selected = slug.safeParse(context.secret('model'))
  if (!selected.success) throw new IntegrationError(modelHelp.en, 'INTEGRATION_INVALID_INPUT', { local: modelHelp })
  const model = selected.data
  const config = await context.http.json(z.object({
    name: z.literal(model), backend: z.string().optional(), platform: z.string().optional(),
    max_batch_size: z.number().int().nonnegative().optional(),
    input: z.array(ioTensor).min(1), output: z.array(ioTensor).min(1),
  }), { path: 'v2/models/{model}/config', params: { model } })
  if (config.backend ? config.backend !== 'onnxruntime' : config.platform !== 'onnxruntime_onnx') {
    throw new IntegrationError('Choose an ONNX Runtime backend.', 'INTEGRATION_BAD_ANSWER', { local: modelHelp })
  }
  return config
}

const scalar = z.number().min(-3.4028234e38).max(3.4028234e38)
const dimensions = z.array(z.number().int().min(1).max(1024)).min(1).max(8)
const tensorInput = z.strictObject({ shape: dimensions, values: z.array(scalar).min(1).max(1024) })
  .refine(item => item.shape.reduce((n, size) => n * size, 1) === item.values.length)

const onnx = app({
  id: 'onnx-runtime', name: 'ONNX Runtime', family: 'ai', cost: 'free', accent: '#364769',
  summary: label('Inspect and run a Triton ONNX model.', '通过 Triton 查看 ONNX 模型并执行小型 FP32 张量推理。'),
  server: { kind: 'self-hosted', placeholder: 'http://localhost:8000', defaultUrl: 'http://localhost:8000' },
  auth: [{
    ...noAuth(), id: 'model', kind: 'fields', help: modelHelp, label: label('Triton model', 'Triton 模型'),
    fields: [{ key: 'model', kind: 'text', label: label('Model name', '模型名称') }],
  }],
  examples: [
    label('Show the input and output shapes of my ONNX model', '查看我的 ONNX 模型的输入和输出形状'),
    label('Does this model accept four FP32 values?', '检查我的 ONNX 模型能否接受一批四个 FP32 数值'),
  ],
  overview: operation({
    id: 'model.inspect', title: label('Model tensors', '模型张量'), effect: 'read',
    description: 'Read tensor names, datatypes, dimensions and maximum batch size of the configured Triton ONNX model.',
    input: empty,
    async run(context) {
      const config = await onnxConfig(context)
      const rows = (['input', 'output'] as const).flatMap(direction => config[direction].map(tensor => ({
        model: config.name, direction, name: tensor.name, datatype: tensor.data_type,
        dimensions: tensor.dims.map(Number), maxBatch: config.max_batch_size ?? 0,
      })))
      return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
    },
  }),
  extra: operation({
    id: 'tensor.infer', title: label('Run FP32 inference', '执行 FP32 推理'), effect: 'send',
    description: 'Send one flat FP32 tensor to the connected single-input, single-output model. Include a batch dimension only if enabled.',
    input: tensorInput,
    preview: input => `ONNX Runtime · FP32 [${input.shape.join(', ')}]\n${JSON.stringify(input.values)}`,
    async run(context, { shape, values }) {
      const config = await onnxConfig(context)
      const [input] = config.input
      const [output] = config.output
      const maxBatch = config.max_batch_size ?? 0
      const dims = maxBatch ? shape.slice(1) : shape
      if (input?.data_type !== 'TYPE_FP32' || output?.data_type !== 'TYPE_FP32'
        || config.input.length !== 1 || config.output.length !== 1 || (maxBatch && (shape[0] ?? 0) > maxBatch)
        || dims.length !== input.dims.length || input.dims.some((size, i) => Number(size) !== -1 && Number(size) !== dims[i])) {
        throw new IntegrationError('Unsupported tensor.', 'INTEGRATION_INVALID_INPUT', { local: label(
          'Check the model dimensions. Use a single FP32 input and output.',
          '请检查模型维度，并使用单输入、单输出的 FP32 模型。',
        ) })
      }
      const result = await context.http.json(z.object({
        model_name: z.literal(config.name),
        outputs: z.tuple([z.object({
          name: z.literal(output.name), datatype: z.literal('FP32'), shape: dimensions, data: z.array(scalar).min(1).max(1024),
        }).refine(row => row.shape.reduce((n, size) => n * size, 1) === row.data.length)]),
      }), {
        method: 'POST', path: 'v2/models/{model}/infer', params: { model: config.name },
        json: { inputs: [{ name: input.name, shape, datatype: 'FP32', data: values }], outputs: [{ name: output.name }] },
      })
      return { data: result.outputs }
    },
  }),
  drafts: { 'tensor.infer': { kind: 'entry', title: 'shape', details: ['values'] } },
})

/** Dataset metadata, model APIs and experiment tracking offered by the integrated Apps directory. */
export const modelToolsApps: AppDefinition[] = [
  openDataLab, conversation('cohere'), conversation('mlx'), onnx, conversation('lmarena'), aim,
]
