/** Read scalar histories and server status without returning event descriptions, agent configuration or thread state. */
import { basicAuth, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, AuthMethod } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { createAssistant } from './workflow-actions.ts'

const name = z.string().min(1)
const offset = z.number().int().nonnegative().default(0)
const table = { kind: 'table' } as const
const empty = { en: 'No entries returned', zh: '没有返回记录' }

function protectedAuth(method: AuthMethod): AuthMethod {
  return {
    ...method,
    authorize(request, values) {
      const url = new URL(request.url)
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
        const local = {
          en: 'Use HTTPS for credentials unless the server runs on the local loopback address.',
          zh: '使用凭据时请填写 HTTPS 地址，本机回环地址除外。',
        }
        throw new IntegrationError(local.en, 'INTEGRATION_INVALID_INPUT', { local })
      }
      return method.authorize(request, values)
    },
  }
}

function page<T>(rows: T[], start: number, limit: number) {
  return { data: rows.slice(start, start + limit), more: rows.length > start + limit }
}

const tagsSchema = z.record(z.string(), z.record(z.string(), z.object({})))
const pointSchema = z.tuple([z.number(), z.number().int(), z.union([z.number(), z.enum(['NaN', 'Infinity', '-Infinity'])])])

function tags({ http }: AppContext) {
  return http.json(tagsSchema, { path: 'data/plugin/scalars/tags' })
}

const runsTitle = { en: 'Scalar runs', zh: '标量运行记录' }
const tensorboard = defineApp({
  id: 'tensorboard', name: 'TensorBoard', family: 'research', cost: 'free',
  summary: {
    en: 'Read run names, scalar tags and time series from TensorBoard.',
    zh: '读取 TensorBoard 运行名称、标量标签和历史值。',
  },
  server: { kind: 'self-hosted', placeholder: 'http://127.0.0.1:6006' },
  auth: [
    noAuth(),
    protectedAuth(tokenAuth({ help: {
      en: 'Use a read-only bearer token accepted by the TensorBoard proxy.',
      zh: '填写 TensorBoard 代理接受的只读 Bearer 令牌。',
    } })),
    protectedAuth(basicAuth({ help: {
      en: 'Use a read-only account on the TensorBoard proxy.',
      zh: '填写 TensorBoard 代理的只读账户。',
    } })),
  ],
  operations: [
    operation({
      id: 'runs.list', title: runsTitle, effect: 'read', input: z.strictObject({ offset }),
      description: 'List runs with scalar data and count their tags. Offset is zero-based.',
      async run(context, input) {
        const rows = Object.entries(await tags(context)).map(([run, values]) => ({ run, tagCount: Object.keys(values).length }))
        return page(rows, input.offset, context.maxItems)
      },
    }),
    operation({
      id: 'tags.list', title: { en: 'Scalar tags', zh: '标量标签' }, effect: 'read',
      description: 'List scalar tag names for one exact TensorBoard run without tag descriptions.',
      input: z.strictObject({ run: name, offset }),
      async run(context, input) {
        const index = await tags(context)
        const selected = Object.hasOwn(index, input.run) ? index[input.run] : undefined
        if (!selected) {
          throw new IntegrationError('This run has no scalar tags. Refresh the run list.', 'INTEGRATION_FAILED', { problem: 'not-found' })
        }
        return page(Object.keys(selected).map(tag => ({ run: input.run, tag })), input.offset, context.maxItems)
      },
    }),
    operation({
      id: 'scalars.history', title: { en: 'Scalar history', zh: '标量历史' }, effect: 'read',
      description: 'Read the last page of scalar points in server order. Offset skips points from the end after inclusive step filtering.',
      input: z.strictObject({
        run: name, tag: name, fromStep: z.number().int().optional(), throughStep: z.number().int().optional(), offset,
      }),
      async run({ http, maxItems }, { run, tag, fromStep, throughStep, offset: skip }) {
        if (fromStep !== undefined && throughStep !== undefined && fromStep > throughStep) {
          const local = { en: 'Enter the lower step first.', zh: '起始步数不能大于结束步数。' }
          throw new IntegrationError(local.en, 'INTEGRATION_INVALID_INPUT', { local })
        }
        const rows = await http.json(z.array(pointSchema), { path: 'data/plugin/scalars/scalars', query: { run, tag } })
        const filtered = rows.filter(([, step]) =>
          (fromStep === undefined || step >= fromStep) && (throughStep === undefined || step <= throughStep))
        const end = Math.max(0, filtered.length - skip)
        const start = Math.max(0, end - maxItems)
        return {
          data: filtered.slice(start, end).map(([wallTimeSeconds, step, value]) => ({ run, tag, wallTimeSeconds, step, value })),
          more: start > 0,
        }
      },
    }),
  ],
  presentation: {
    accent: '#E66B16',
    views: [{ id: 'runs', title: runsTitle, operation: 'runs.list', input: {}, empty }],
    scope: { title: runsTitle, operation: 'runs.list', input: {}, parameter: 'run', value: 'run' },
    results: { 'runs.list': table, 'tags.list': table, 'scalars.history': table },
  },
  examples: [
    { en: 'Which TensorBoard runs have scalar tags?', zh: '哪些 TensorBoard 运行包含标量标签？' },
    { en: 'Read the recent loss curve for the train run', zh: '查询 train 运行最近的损失曲线' },
  ],
  tested: 'TensorBoard scalar plugin HTTP API',
  async check(context) {
    await tags(context)
    return { account: new URL(context.connection.baseUrl).host }
  },
})

const status = z.enum(['idle', 'busy', 'interrupted', 'error'])
const assistantSchema = z.object({ assistant_id: z.uuid(), graph_id: name, name: z.string().nullish(), version: z.number().int() })
const threadSchema = z.object({ thread_id: z.uuid(), status, updated_at: z.string() })
const assistantTitle = { en: 'Assistants', zh: '助手' }
const threadTitle = { en: 'Thread status', zh: '线程状态' }
const resourcesTitle = { en: 'Assistants and threads', zh: '助手和线程' }

async function assistants({ http }: AppContext, limit: number, start: number, graph?: string) {
  const rows = await http.json(z.array(assistantSchema), {
    path: 'assistants/search', method: 'POST',
    json: {
      limit, offset: start, select: ['assistant_id', 'graph_id', 'name', 'version'],
      ...graph === undefined ? {} : { graph_id: graph },
    },
  })
  return rows.map(row => ({
    resource: 'assistant:' + row.assistant_id, assistantId: row.assistant_id,
    name: row.name ?? row.graph_id, graphId: row.graph_id, version: row.version,
  }))
}

async function threads({ http }: AppContext, limit: number, start: number, filter?: z.infer<typeof status>, id?: string) {
  const rows = await http.json(z.array(threadSchema), {
    path: 'threads/search', method: 'POST',
    json: {
      limit, offset: start, select: ['thread_id', 'status', 'updated_at'],
      ...filter === undefined ? {} : { status: filter },
      ...id === undefined ? {} : { ids: [id] },
    },
  })
  if (rows.some(row => (id !== undefined && row.thread_id !== id) || (filter !== undefined && row.status !== filter))) {
    throw new IntegrationError('The server returned a different thread or status.', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
  }
  return rows.map(row => ({
    resource: 'thread:' + row.thread_id, threadId: row.thread_id, status: row.status, updatedAt: row.updated_at,
  }))
}

// Agent Server search accepts at most 1,000 rows.
const searchLimit = (context: AppContext) => Math.min(1000, context.maxItems + 1)

function searchPage<T>(rows: T[], context: AppContext) {
  return { data: rows.slice(0, context.maxItems), more: rows.length >= searchLimit(context) }
}

const langgraph = defineApp({
  id: 'langgraph', name: 'LangGraph', family: 'ai', cost: 'own-account',
  summary: { en: 'List and create assistants on deployed graphs and inspect thread status.', zh: '查看和创建已部署图上的助手，查看线程状态。' },
  server: { kind: 'self-hosted', placeholder: 'https://agent.example.com' },
  auth: [
    protectedAuth({ ...tokenAuth({ header: 'x-api-key', help: {
      en: 'Use a LangSmith API key with read access. Creating assistants also requires write access.',
      zh: '使用可读取部署的 LangSmith API 密钥。创建助手还需写入权限。',
    } }), id: 'api-key', label: { en: 'LangSmith API key', zh: 'LangSmith API 密钥' } }),
    protectedAuth(tokenAuth({ help: {
      en: 'Use a bearer token for a deployment with custom authentication.',
      zh: '对采用自定义认证的部署使用 Bearer 令牌。',
    } })),
    noAuth(),
  ],
  operations: [
    createAssistant,
    operation({
      id: 'assistants.search', title: assistantTitle, effect: 'read', input: z.strictObject({ graphId: name.optional(), offset }),
      description: 'List assistant IDs, graph IDs, names and versions, optionally for one exact graph ID.',
      async run(context, input) {
        return searchPage(await assistants(context, searchLimit(context), input.offset, input.graphId), context)
      },
    }),
    operation({
      id: 'threads.search', title: threadTitle, effect: 'read', input: z.strictObject({ status: status.optional(), offset }),
      description: 'List thread IDs, status and update time with an optional status filter. No thread values or messages.',
      async run(context, input) {
        return searchPage(await threads(context, searchLimit(context), input.offset, input.status), context)
      },
    }),
    operation({
      id: 'threads.status', title: { en: 'Check one thread', zh: '检查单个线程' }, effect: 'read',
      description: 'Read one thread status by its resource key from threads.search, formatted as thread:<UUID>.',
      input: z.strictObject({ resource: z.templateLiteral(['thread:', z.uuid()]) }),
      async run(context, input) {
        const data = await threads(context, 1, 0, undefined, input.resource.slice('thread:'.length))
        return { data }
      },
    }),
    operation({
      id: 'resources.list', title: resourcesTitle, effect: 'read', input: z.strictObject({}),
      description: 'List the first page of assistant and thread resource keys for choosing agent access.',
      async run(context) {
        const limit = searchLimit(context)
        const [bots, sessions] = await Promise.all([assistants(context, limit, 0), threads(context, limit, 0)])
        const resources: { resource: string; label: string }[] = []
        for (let i = 0; i < Math.max(bots.length, sessions.length); i++) {
          const bot = bots[i]
          const session = sessions[i]
          if (bot) resources.push({ resource: bot.resource, label: bot.name + ' · ' + bot.assistantId })
          if (session) resources.push({ resource: session.resource, label: session.resource })
        }
        return searchPage(resources, context)
      },
    }),
  ],
  presentation: {
    accent: '#316965',
    drafts: { [createAssistant.id]: { kind: 'entry', title: 'name', place: 'graphId', details: ['resource'] } },
    views: [{ id: 'assistants', title: assistantTitle, operation: 'assistants.search', input: {}, empty }],
    scope: { title: resourcesTitle, operation: 'resources.list', input: {}, parameter: 'resource', value: 'resource', label: 'label' },
    results: { [createAssistant.id]: table, 'assistants.search': table, 'threads.search': table, 'threads.status': table, 'resources.list': table },
  },
  examples: [
    { en: 'List deployed assistants and their graph IDs', zh: '列出已部署的助手及其图 ID' },
    { en: 'Which LangGraph threads are interrupted?', zh: '哪些 LangGraph 线程已中断？' },
  ],
  tested: 'Agent Server search, lookup and creation fixtures',
  async check(context) {
    await assistants(context, 1, 0)
    return { account: new URL(context.connection.baseUrl).host }
  },
})

/** Experiment readers and Agent Server operations. */
export const experimentServiceApps: AppDefinition[] = [tensorboard, langgraph]
