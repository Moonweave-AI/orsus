/** Metadata checks and reviewed text generation against member-hosted inference servers. */
import { clip, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppDefinition, AppHttp, LocalText, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const label = (en: string, zh: string): LocalText => ({ en, zh })
const identifier = z.string().min(1).max(512).regex(/^[^\p{Cc}]+$/u)
const request = z.strictObject({
  model: identifier, prompt: z.string().min(1).max(4000), maxTokens: z.number().int().min(1).max(512).default(128),
})
const text = z.string().min(1)
const reply = z.object({ text })
type Model = { model: string; generation: boolean | null } & Record<string, string | number | boolean | null>
interface Engine {
  id: string
  name: string
  port: number
  accent: string
  summary: LocalText
  inspect(http: AppHttp): Promise<Model[]>
  complete(http: AppHttp, input: z.output<typeof request>): Promise<string>
  stats?: OperationDefinition
}

function serving(engine: Engine): AppDefinition {
  const { id, name, port, summary, accent, stats } = engine
  const url = 'http://127.0.0.1:' + String(port)
  const models = operation({
    id: 'models.list', title: label('Server and models', '服务与模型'), effect: 'read',
    description: 'Read ' + name + ' metadata and model identifiers. No prompt is submitted.',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const rows = await engine.inspect(http)
      return { data: rows.slice(0, maxItems), more: rows.length > maxItems }
    },
  })
  const generate = operation({
    id: 'text.generate', title: label('Generate text', '生成文本'), effect: 'send',
    description: 'Submit one plain text prompt to a generation model from models.list. Requires a served text model.',
    input: request,
    preview: input => `${name} · ${input.model} · ≤ ${input.maxTokens} tokens\n${input.prompt}`,
    async run({ http }, input) {
      const rows = await engine.inspect(http)
      if (!rows.some(row => row.model === input.model && row.generation !== false)) {
        const local = label('Refresh the list and choose a served text model.', '刷新列表并选择可用的文本生成模型。')
        throw new IntegrationError(local.en, 'INTEGRATION_INVALID_INPUT', { local })
      }
      const output = await engine.complete(http, input)
      return { data: [{ model: input.model, text: clip(output) }] }
    },
  })
  return defineApp({
    id, name, family: 'ai', cost: 'free', summary, tested: 'Local HTTP fixtures',
    server: { kind: 'self-hosted', placeholder: url, defaultUrl: url },
    auth: [noAuth(), tokenAuth({ help: label('Enter your server or proxy bearer token.', '输入服务器或代理的访问令牌。') })],
    operations: stats ? [models, stats, generate] : [models, generate],
    examples: [
      label(`Show models served by ${name}`, `查看 ${name} 提供的模型`),
      label(`Ask a text model on ${name} to describe fog`, `请 ${name} 上的文本模型描述雾`),
    ],
    presentation: {
      accent,
      views: [{ id: 'overview', operation: models.id, input: {}, title: models.title, empty: label('No models', '暂无模型') }],
      results: { [models.id]: { kind: 'table' }, [generate.id]: { kind: 'table' }, ...stats ? { [stats.id]: { kind: 'table' as const } } : {} },
      drafts: { [generate.id]: { kind: 'message', to: ['model'], text: 'prompt' } },
    },
    async check({ http, connection }) {
      await engine.inspect(http)
      return { account: new URL(connection.baseUrl).host }
    },
  })
}

const shortName = identifier.transform(value => value.split(/[\\/]/u).at(-1) ?? '').pipe(identifier)
const llama = serving({
  id: 'llama-cpp', name: 'llama.cpp', port: 8080, accent: '#447354',
  summary: label('Inspect llama-server slots and complete text with its loaded model.', '查看 llama-server 并行槽位并用已加载模型续写。'),
  async inspect(http) {
    await http.json(z.object({ status: z.literal('ok') }), { path: 'health' })
    const props = await http.json(z.object({
      model_path: shortName, total_slots: z.number().int().positive(),
      default_generation_settings: z.object({ n_ctx: z.number().optional() }).optional(),
    }), { path: 'props' })
    return [{
      model: props.model_path, generation: true, slots: props.total_slots, context: props.default_generation_settings?.n_ctx ?? null,
    }]
  },
  async complete(http, { prompt, maxTokens }) {
    const result = await http.json(z.object({ content: text }), {
      method: 'POST', path: 'completion', json: { prompt, n_predict: maxTokens, stream: false },
    })
    return result.content
  },
})

const sglang = serving({
  id: 'sglang', name: 'SGLang', port: 30000, accent: '#3261c1',
  summary: label('Read the SGLang model type and generate text through its native API.', '查看 SGLang 模型类型并通过原生接口生成文本。'),
  async inspect(http) {
    const info = await http.json(z.object({
      model_path: shortName, served_model_name: shortName.nullish(), is_generation: z.boolean(),
      context_length: z.number().nullish(), load_format: z.string().nullish(),
    }), { path: 'model_info' })
    return [{
      model: info.served_model_name ?? info.model_path, generation: info.is_generation,
      context: info.context_length ?? null, format: info.load_format ?? null,
    }]
  },
  async complete(http, { prompt, maxTokens }) {
    const result = await http.json(reply, {
      method: 'POST', path: 'generate', json: { text: prompt, sampling_params: { max_new_tokens: maxTokens }, stream: false },
    })
    return result.text
  },
})

const kobold = serving({
  id: 'koboldcpp', name: 'KoboldCpp', port: 5001, accent: '#98412b',
  summary: label('Inspect the active model and recent token counts, then continue a prompt.', '查看当前模型和最近的词元用量并续写提示。'),
  async inspect(http) {
    const model = await http.json(z.object({ result: identifier }), { path: 'api/v1/model' })
    const perf = await http.json(z.object({
      last_token_count: z.number(), last_eval_speed: z.number().optional(), total_gens: z.number().optional(),
    }), { path: 'api/extra/perf' })
    return [{
      model: model.result, generation: true, tokens: perf.last_token_count,
      tokensPerSecond: perf.last_eval_speed ?? null, runs: perf.total_gens ?? null,
    }]
  },
  async complete(http, { prompt, maxTokens }) {
    const result = await http.json(z.object({ results: z.tuple([reply]) }), {
      method: 'POST', path: 'api/v1/generate', json: { prompt, max_length: maxTokens },
    })
    return result.results[0].text
  },
})

async function compatibleModels(http: AppHttp, health: 'health' | 'readyz'): Promise<Model[]> {
  await http.send({ path: health })
  const { version } = await http.json(z.object({ version: identifier }), { path: 'version' })
  const { data } = await http.json(z.object({
    data: z.array(z.object({ id: identifier, max_model_len: z.number().nullish(), owned_by: z.string().nullish() })),
  }), { path: 'v1/models' })
  return data.map(item => ({
    model: item.id, version, generation: null, context: item.max_model_len ?? null, owner: item.owned_by ?? null,
  }))
}

const vllm = serving({
  id: 'vllm', name: 'vLLM', port: 8000, accent: '#056e9a',
  summary: label('Check engine health, version and model context limits before completion.', '查询引擎健康状态、版本与模型上下文限制，并续写文本。'),
  inspect: http => compatibleModels(http, 'health'),
  async complete(http, { model, prompt, maxTokens }) {
    const result = await http.json(z.object({ choices: z.tuple([reply]) }), {
      method: 'POST', path: 'v1/completions', json: { model, prompt, max_tokens: maxTokens, stream: false },
    })
    return result.choices[0].text
  },
})

const localAI = serving({
  id: 'localai', name: 'LocalAI', port: 8080, accent: '#524095',
  summary: label('Check readiness, list models and send a single chat message.', '检查服务就绪状态、列出模型并发送单条对话消息。'),
  inspect: http => compatibleModels(http, 'readyz'),
  stats: operation({
    id: 'backends.list', title: label('Loaded backends', '已加载的后端'), effect: 'read',
    description: 'Read loaded LocalAI models, backends and token rates. Requires system endpoint access.',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const result = await http.json(z.object({ loaded_models: z.array(z.object({
        id: identifier, backend: z.string().optional(), tokens_per_second: z.number().optional(),
      })) }), { path: 'system' })
      const data = result.loaded_models.slice(0, maxItems).map(row => ({
        id: row.id, backend: row.backend ?? null, tokensPerSecond: row.tokens_per_second ?? null,
      }))
      return { data, more: result.loaded_models.length > maxItems }
    },
  }),
  async complete(http, { model, prompt, maxTokens }) {
    const message = z.object({ message: z.object({ content: text }) })
    const result = await http.json(z.object({ choices: z.tuple([message]) }), {
      method: 'POST', path: 'v1/chat/completions',
      json: { model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens, stream: false },
    })
    return result.choices[0].message.content
  },
})

/** Self-hosted servers with read-only setup and a separate send operation for generation. */
export const localInferenceApps: readonly AppDefinition[] = [llama, vllm, sglang, localAI, kobold]
