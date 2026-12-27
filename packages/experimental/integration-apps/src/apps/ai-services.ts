/** Public research catalogues and status views for member-operated creative tools. */
import { defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import type { AppContext, AppDefinition, LocalText, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { publicRead } from './public-read.ts'

const search = z.object({ query: z.string().trim().min(1).max(256).optional() }).strict()
const empty = z.object({}).strict()
const slug = z.string().regex(/^[\w-][\w.-]{0,127}$/u)
const identifier = z.union([z.string().min(1), z.number().int()])
const text = (en: string, zh: string): LocalText => ({ en, zh })

type Row = { title: string; detail: string; url?: string }
function bounded(rows: Row[], maxItems: number, more = false) {
  return { data: rows.slice(0, maxItems), more: more || rows.length > maxItems }
}

function service(
  id: string, name: string, url: string, accent: string, summary: LocalText,
  first: OperationDefinition, others: OperationDefinition[], examples: LocalText[],
  initial: Record<string, string> = {},
): AppDefinition {
  const local = url.startsWith('http://localhost:')
  const operations = [first, ...others]
  return defineApp({
    id, name, family: 'ai', cost: local ? 'free' : 'own-account', mark: id, summary,
    server: local ? { kind: 'self-hosted', placeholder: url, defaultUrl: url } : { kind: 'fixed', url },
    auth: local ? [noAuth(), tokenAuth({ help: text('Use a bearer token accepted by your server or proxy.', '填写服务器或代理接受的访问令牌。') })] : [noAuth()],
    operations, examples,
    tested: `${name} HTTP API · local response fixtures`,
    presentation: {
      accent,
      views: [{ id: 'overview', operation: first.id, title: first.title, input: initial, empty: text('No entries', '暂无记录') }],
      results: Object.fromEntries(operations.filter(op => op.effect === 'read').map(op => [op.id,
        { kind: 'items' as const, title: 'title', details: ['detail'], url: 'url' }])),
    },
    async check(context) {
      await first.run({ ...context, maxItems: 1 }, first.input.parse(initial))
      return { account: new URL(context.connection.baseUrl).host }
    },
  })
}

const repository = z.object({ id: z.string(), downloads: z.number().nullish(), likes: z.number().nullish(), sdk: z.string().nullish() })
function hub(kind: 'models' | 'datasets' | 'spaces', title: LocalText) {
  return operation({
    id: `${kind}.search`, title, description: `Find public Hugging Face ${kind} by repository name. Returns links and available usage counts.`,
    effect: 'read', input: search,
    async run({ http, maxItems }, { query }) {
      const rows = await http.json(z.array(repository), { path: `api/${kind}`, query: { search: query, limit: maxItems + 1 } })
      return bounded(rows.map(item => ({
        title: item.id, detail: [item.sdk, item.downloads == null ? null : `↓ ${item.downloads}`, item.likes == null ? null : `♥ ${item.likes}`].filter(Boolean).join(' · '),
        url: `https://huggingface.co/${kind === 'models' ? '' : kind + '/'}${item.id}`,
      })), maxItems)
    },
  })
}

const kaggle = operation({
  id: 'datasets.search', title: text('Search datasets', '搜索数据集'), effect: 'read',
  description: 'Browse public Kaggle datasets by keyword and page with dataset references and licenses.',
  input: search.extend({ page: z.number().int().positive().default(1) }),
  async run({ http, maxItems }, { query, page }) {
    const rows = await http.json(z.array(z.object({ ref: z.string(), title: z.string(), licenseName: z.string().nullish() })),
      { path: 'v1/datasets/list', query: { search: query, page } })
    return bounded(rows.map(item => ({ title: item.title, detail: [item.ref, item.licenseName].filter(Boolean).join(' · '),
      url: `https://www.kaggle.com/datasets/${item.ref}` })), maxItems, rows.length === 20)
  },
})

const model = operation({
  id: 'models.get', title: text('Inspect a model', '查看模型'), effect: 'read',
  description: 'Look up a public ModelScope model by owner and repository. Returns license and download metadata.',
  input: z.object({ owner: slug, repository: slug }).strict(),
  async run({ http }, { owner, repository }) {
    const { Data } = await http.json(z.object({ Code: z.literal(200), Data: z.object({
      Path: z.string(), Name: z.string(), License: z.string().nullish(), Downloads: z.number().nullish(),
    }) }), { path: 'api/v1/models/{owner}/{repository}', params: { owner, repository } })
    return { data: [{ title: `${Data.Path}/${Data.Name}`, detail: [Data.License, Data.Downloads == null ? null : `↓ ${Data.Downloads}`].filter(Boolean).join(' · '),
      url: `https://www.modelscope.cn/models/${owner}/${repository}` }] }
  },
})

const openml = operation({
  id: 'datasets.list', title: text('Browse datasets', '浏览数据集'), effect: 'read',
  description: 'List OpenML datasets, optionally by exact dataset name. Returns version and file format.',
  input: z.object({ name: slug.optional(), offset: z.number().int().nonnegative().default(0) }).strict(),
  async run({ http, maxItems }, { name, offset }) {
    const { data } = await http.json(z.object({ data: z.object({ dataset: z.array(z.object({
      did: identifier, name: z.string(), version: identifier, format: z.string().nullish(),
    })) }) }), {
      path: name === undefined ? 'api/v1/json/data/list/limit/{limit}/offset/{offset}' : 'api/v1/json/data/list/data_name/{name}/limit/{limit}/offset/{offset}',
      params: { ...name === undefined ? {} : { name }, limit: maxItems + 1, offset },
    })
    return bounded(data.dataset.map(row => ({ title: row.name, detail: `v${row.version} · ${row.format ?? ''}`,
      url: `https://www.openml.org/d/${row.did}` })), maxItems)
  },
})

const zenodo = operation({
  id: 'records.search', title: text('Search research records', '搜索研究记录'), effect: 'read',
  description: 'Search Zenodo public records by query, returning titles, DOI and links to the records.',
  input: search,
  async run({ http, maxItems }, { query }) {
    const result = await publicRead(http, 'Zenodo', z.object({ hits: z.object({
      total: z.union([z.number(), z.object({ value: z.number() })]).optional(),
      hits: z.array(z.object({
        id: identifier, doi: z.string().nullish(), metadata: z.object({ title: z.string() }),
      })),
    }) }), { path: 'api/records', query: { q: query, size: Math.min(25, maxItems + 1) } })
    const total = typeof result.hits.total === 'number' ? result.hits.total : result.hits.total?.value
    return bounded(result.hits.hits.map(row => ({ title: row.metadata.title, detail: row.doi ?? '',
      url: `https://zenodo.org/records/${row.id}` })), maxItems, total !== undefined && total > result.hits.hits.length)
  },
})

const figshare = operation({
  id: 'articles.search', title: text('Find published items', '搜索公开成果'), effect: 'read',
  description: 'Browse or search public Figshare articles, datasets and figures. Returns titles, DOI and links.',
  input: search,
  async run({ http, maxItems }, { query }) {
    const rows = await http.json(z.array(z.object({ id: identifier, title: z.string(), doi: z.string().nullish() })),
      query === undefined ? { path: 'v2/articles', query: { page_size: maxItems + 1 } }
        : { path: 'v2/articles/search', method: 'POST', json: { search_for: query, page_size: maxItems + 1 } })
    return bounded(rows.map(row => ({ title: row.title, detail: row.doi ?? '', url: `https://figshare.com/articles/${row.id}` })), maxItems)
  },
})

function status(id: string, title: LocalText, description: string, load: (ctx: AppContext) => Promise<Row[]>) {
  return operation({ id, title, description, effect: 'read', input: empty,
    async run(ctx) { return bounded(await load(ctx), ctx.maxItems) } })
}

const devices = status('devices.list', text('Compute devices', '计算设备'), 'List ComfyUI device names and free VRAM in bytes.', async ({ http }) => {
  const info = await http.json(z.object({ devices: z.array(z.object({ name: z.string(), vram_free: z.number() })) }), { path: 'system_stats' })
  return info.devices.map(device => ({ title: device.name, detail: `${device.vram_free} B` }))
})

const queue = status('queue.list', text('Queue', '生成队列'), 'Read running and pending ComfyUI prompt IDs without retrieving graph content in the result.', async ({ http }) => {
  const entries = z.array(z.tuple([z.number(), z.string()]).rest(z.unknown()))
  const value = await http.json(z.object({ queue_pending: entries, queue_running: entries }), { path: 'queue' })
  return [...value.queue_running.map(([, title]) => ({ title, detail: 'running' })), ...value.queue_pending.map(([, title]) => ({ title, detail: 'pending' }))]
})

const cancel = operation({
  id: 'queue.cancel', title: text('Remove one pending job', '移除一个排队任务'), effect: 'delete',
  description: 'Request removal of one pending ComfyUI prompt ID. Does not interrupt a running job or confirm removal.',
  input: z.object({ promptId: slug }).strict(),
  preview: ({ promptId }) => `Remove pending ComfyUI job ${promptId}`,
  async run({ http }, { promptId }) {
    await http.send({ method: 'POST', path: 'queue', json: { delete: [promptId] } })
    return { data: { promptId, requested: true } }
  },
})

const endpoints = status('endpoints.list', text('Named endpoints', '已命名接口'), 'List Gradio named endpoints and their input and output counts without invoking them.', async ({ http }) => {
  const result = await http.json(z.object({ named_endpoints: z.record(z.string(), z.object({
    parameters: z.array(z.unknown()), returns: z.array(z.unknown()),
  })) }), { path: 'gradio_api/info' })
  return Object.entries(result.named_endpoints).map(([title, item]) => ({ title, detail: `${item.parameters.length} → ${item.returns.length}` }))
})

const version = status('app.version', text('Installed version', '已安装版本'), 'Read the running InvokeAI application version.', async ({ http }) => {
  const result = await http.json(z.object({ version: z.string() }), { path: 'api/v1/app/version' })
  return [{ title: 'InvokeAI', detail: result.version }]
})

const boards = status('boards.list', text('Image boards', '图像画板'), 'List the names and image counts of visible InvokeAI boards.', async ({ http, maxItems }) => {
  const result = await http.json(z.object({ items: z.array(z.object({ board_name: z.string(), image_count: z.number() })) }),
    { path: 'api/v1/boards/', query: { offset: 0, limit: maxItems + 1 } })
  return result.items.map(item => ({ title: item.board_name, detail: String(item.image_count) }))
})

/** Research catalogue connections and private creative servers. */
export const aiApps: AppDefinition[] = [
  service('huggingface', 'Hugging Face', 'https://huggingface.co', '#ffb624', text('Find models, datasets and Spaces', '搜索模型、数据集与空间'),
    hub('models', text('Search models', '搜索模型')), [hub('datasets', text('Search datasets', '搜索数据集')), hub('spaces', text('Search Spaces', '搜索空间'))],
    [text('Find multilingual embedding models', '查找多语言向量模型'), text('Find speech recognition Spaces', '查找语音识别空间')]),
  service('kaggle', 'Kaggle', 'https://api.kaggle.com', '#20beff', text('Find public datasets and their licenses', '搜索公开数据集和许可'),
    kaggle, [], [text('Find Iris datasets', '查找鸢尾花数据集'), text('List traffic datasets and licenses', '列出交通数据集及许可')]),
  service('modelscope', 'ModelScope', 'https://www.modelscope.cn', '#624aff', text('Inspect public model repositories', '查看公开模型仓库'),
    model, [], [text('Check Qwen/Qwen3-0.6B licensing', '查询 Qwen/Qwen3-0.6B 许可'), text('Look up Qwen/Qwen3-8B downloads', '查看 Qwen/Qwen3-8B 下载量')],
    { owner: 'Qwen', repository: 'Qwen3-0.6B' }),
  service('openml', 'OpenML', 'https://www.openml.org', '#245a92', text('Browse versioned datasets', '按版本浏览数据集'),
    openml, [], [text('Find all versions of iris', '查找 iris 的各版本'), text('List dataset formats', '列出数据集格式')]),
  service('zenodo', 'Zenodo', 'https://zenodo.org', '#1682ad', text('Find research records and DOIs', '查找研究成果与 DOI'),
    zenodo, [], [text('Find ocean research data', '查找海洋研究数据'), text('List astronomy records and DOIs', '列出天文学记录与 DOI')]),
  service('figshare', 'Figshare', 'https://api.figshare.com', '#ab2e36', text('Search published figures and articles', '搜索已发布的图表和文章'),
    figshare, [], [text('Find microscopy figures', '搜索显微图像'), text('List recent publications', '列出近期成果')]),
  service('comfyui', 'ComfyUI', 'http://localhost:8188', '#2563eb', text('Inspect devices and manage queued jobs', '查看设备并管理排队任务'),
    devices, [queue, cancel], [text('Check free VRAM', '查看可用显存'), text('List pending jobs', '列出排队任务')]),
  service('gradio', 'Gradio', 'http://localhost:7860', '#f97316', text('Inspect named app endpoints', '查看应用的已命名接口'),
    endpoints, [], [text('List named endpoints', '列出已命名接口'), text('Compare endpoint input counts', '比较接口的输入数量')]),
  service('invokeai', 'InvokeAI', 'http://localhost:9090', '#783bb3', text('Inspect version and image boards', '查看版本和图像画板'),
    version, [boards], [text('Check my InvokeAI version', '检查 InvokeAI 版本'), text('List boards with image counts', '列出画板及图像数量')]),
]
