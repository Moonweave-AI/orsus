/** Workflow discovery and optional Flowise prediction. */
import { defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, AuthField, AuthMethod, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { predictChatflow } from './workflow-actions.ts'

const text = z.string().min(1)
const named = z.object({ id: text, name: text })
const workflows = { en: 'Workflows', zh: '工作流' }
type Row = { id: string; name: string; status?: string }
type Listing = { rows: Row[]; more?: boolean }

interface WorkflowService {
  id: string
  name: string
  title: LocalText
  accent: string
  help: LocalText
  header?: string
  field?: AuthField
  prediction?: boolean
  read(context: AppContext): Promise<Listing>
}

function authentication(spec: WorkflowService): AuthMethod {
  const method = tokenAuth({ help: spec.help, ...(spec.header === undefined ? {} : { header: spec.header }) })
  return {
    ...method,
    fields: spec.field === undefined ? method.fields : [...method.fields, spec.field],
    authorize(request, values) {
      if (new URL(request.url).protocol !== 'https:' || !values['token']?.trim()) {
        throw new IntegrationError('Use an HTTPS server and a workflow read token.', 'INTEGRATION_INVALID_INPUT')
      }
      if (spec.prediction && request.method === 'POST') {
        const flowKey = values['flowKey']
        if (!flowKey?.trim() || !/\/api\/v1\/prediction\/[a-f0-9-]+$/iu.test(new URL(request.url).pathname)) {
          throw new IntegrationError('Select a chatflow and supply its prediction key.', 'INTEGRATION_NOT_ALLOWED')
        }
        return method.authorize(request, { token: flowKey })
      }
      return method.authorize(request, values)
    },
  }
}

function configured(context: AppContext, key: 'projectId' | 'namespace'): string {
  const value = context.secret(key)
  if (!value || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/u.test(value)) {
    throw new IntegrationError('Enter a valid ' + key + ' in the workflow connection.', 'INTEGRATION_INVALID_INPUT')
  }
  return value
}

function workflowService(spec: WorkflowService): AppDefinition {
  const list = operation({
    id: 'workflows.list', effect: 'read', title: spec.title,
    description: 'List ' + spec.name + ' workflow metadata. Optionally filter the first page by exact workflow ID. No execution.',
    input: z.strictObject({ workflow: text.optional() }),
    async run(context, { workflow }) {
      const { rows, more = false } = await spec.read(context)
      const selected = workflow === undefined ? rows : rows.filter(row => row.id === workflow)
      const data = selected.slice(0, context.maxItems).map(({ id, name, status }) => ({
        id, name, ...(status === undefined ? {} : { status }),
      }))
      const secrets = [context.secret('token'), context.secret('flowKey')]
      if (secrets.some(token => token && data.some(row => [row.id, row.name, row.status].some(field => field?.includes(token))))) {
        throw new IntegrationError('Workflow metadata contains the connection token.', 'INTEGRATION_BAD_ANSWER')
      }
      return { data, more: more || selected.length > context.maxItems }
    },
  })
  return defineApp({
    id: spec.id, name: spec.name, family: 'automation', cost: 'free',
    summary: { en: spec.name + ' · ' + spec.title.en, zh: spec.name + ' · ' + spec.title.zh },
    server: { kind: 'self-hosted', placeholder: 'https://' + spec.id + '.example.org' },
    auth: [authentication(spec)], operations: spec.prediction ? [list, predictChatflow] : [list],
    presentation: {
      accent: spec.accent,
      ...spec.prediction ? { drafts: { [predictChatflow.id]: { kind: 'entry' as const, title: 'name', place: 'workflow', text: 'question' } } } : {},
      scope: { title: workflows, operation: list.id, input: {}, value: 'id', label: 'name', parameter: 'workflow' },
      views: [{ id: 'workflows', title: spec.title, operation: list.id, input: {}, empty: { en: 'No workflows', zh: '暂无工作流' } }],
      results: {
        [list.id]: { kind: 'items', title: 'name', details: ['id', 'status'] },
        ...spec.prediction ? { [predictChatflow.id]: { kind: 'document' as const, text: 'text', format: 'plain' as const } } : {},
      },
    },
    examples: [
      { en: 'List my ' + spec.name + ' workflows', zh: '列出我的 ' + spec.name + ' 工作流' },
      { en: 'Find the ID for the daily report in ' + spec.name, zh: '查找 ' + spec.name + ' 中每日报告的工作流 ID' },
    ],
    tested: 'HTTPS response fixtures',
    async check(context) {
      await spec.read(context)
      return { account: new URL(context.connection.baseUrl).host }
    },
  })
}

const flowise = workflowService({
  id: 'flowise', name: 'Flowise', accent: '#f39c12', title: { en: 'Chatflows', zh: '对话流程' },
  prediction: true,
  field: { key: 'flowKey', kind: 'secret', required: false, label: { en: 'Chatflow prediction key', zh: '对话流程预测密钥' } },
  help: {
    en: 'Use a workspace token with chatflows:view. Add a separate flow key only for approved runs. Tools and models may incur charges.',
    zh: '使用具有 chatflows:view 权限的工作区令牌。按需另填流程密钥以便审批后运行。工具和模型可能产生费用。',
  },
  async read({ http, maxItems }) {
    const rows = z.array(named.extend({ deployed: z.boolean().nullish() }))
    const page = await http.json(z.union([rows, z.object({ data: rows, total: z.number().int().nonnegative() })]), {
      path: 'api/v1/chatflows', query: { page: 1, limit: maxItems },
    })
    const items = Array.isArray(page) ? page : page.data
    return {
      more: !Array.isArray(page) && page.total > items.length,
      rows: items.map(({ id, name, deployed }) => ({
        id, name, ...(deployed == null ? {} : { status: deployed ? 'deployed' : 'undeployed' }),
      })),
    }
  },
})

const langflow = workflowService({
  id: 'langflow', name: 'Langflow', accent: '#7861ff', title: { en: 'Saved flows', zh: '已保存的流程' },
  header: 'x-api-key', help: { en: 'Use a Langflow API key with flow read access.', zh: '使用可读取流程的 Langflow API 密钥。' },
  async read({ http, maxItems }) {
    const rows = z.array(named)
    const page = await http.json(z.union([rows, z.object({ items: rows, total: z.number().int().nonnegative() })]), {
      path: 'api/v1/flows/',
      query: { header_flows: true, remove_example_flows: true, get_all: false, page: 1, size: Math.min(100, maxItems) },
    })
    return Array.isArray(page) ? { rows: page } : { rows: page.items, more: page.total > page.items.length }
  },
})

const activepieces = workflowService({
  id: 'activepieces', name: 'Activepieces', accent: '#635bff', title: { en: 'Project flows', zh: '项目流程' },
  field: { key: 'projectId', label: { en: 'Project ID', zh: '项目 ID' }, kind: 'text' },
  help: {
    en: 'Use an API key allowed to list flows in this project. Requires API access on your installation.',
    zh: '使用可列出该项目流程的 API 密钥。部署版本需开放 API 访问。',
  },
  async read(context) {
    const projectId = configured(context, 'projectId')
    const page = await context.http.json(z.object({
      data: z.array(z.object({
        id: text, projectId: z.literal(projectId), status: z.enum(['ENABLED', 'DISABLED']),
        version: z.object({ displayName: text }),
      })),
      next: z.string().nullish(),
    }), { path: 'api/v1/flows', query: { projectId, limit: Math.min(100, context.maxItems) } })
    return { rows: page.data.map(row => ({ id: row.id, name: row.version.displayName, status: row.status })), more: Boolean(page.next) }
  },
})

const nodeRed = workflowService({
  id: 'node-red', name: 'Node-RED', accent: '#8f0000', title: { en: 'Flow tabs', zh: '流程标签页' },
  help: {
    en: 'Use the admin API root and an access token with flows.read permission.',
    zh: '填写管理 API 根地址和具有 flows.read 权限的访问令牌。',
  },
  async read({ http }) {
    const response = await http.json(z.object({
      flows: z.array(z.object({ id: text, type: text, label: z.string().optional(), disabled: z.boolean().optional() })),
    }), { path: 'flows', headers: { 'node-red-api-version': 'v2' } })
    return { rows: response.flows.filter(node => node.type === 'tab').map(tab => ({
      id: tab.id, name: tab.label || tab.id, status: tab.disabled ? 'disabled' : 'enabled',
    })) }
  },
})

const prefect = workflowService({
  id: 'prefect', name: 'Prefect', accent: '#274ddb', title: { en: 'Registered flows', zh: '已注册流程' },
  help: {
    en: 'Enter the workspace API root and a Prefect Cloud key or a read-only gateway token.',
    zh: '填写工作区 API 根地址和 Prefect Cloud 密钥或只读网关令牌。',
  },
  async read({ http, maxItems }) {
    const limit = Math.min(maxItems + 1, 200)
    const rows = await http.json(z.array(named), { path: 'flows/filter', method: 'POST', json: { limit, offset: 0 } })
    return { rows, more: rows.length === limit }
  },
})

const jobQuery = 'query OrsusJobs { repositoriesOrError { __typename ... on RepositoryConnection {'
  + ' nodes { name location { name } pipelines { name } } } } }'

const dagster = workflowService({
  id: 'dagster', name: 'Dagster', accent: '#4f43dd', title: { en: 'Repository jobs', zh: '代码库作业' },
  header: 'dagster-cloud-api-token',
  help: {
    en: 'Enter the deployment URL and a Dagster+ read token, or use a gateway accepting the same header.',
    zh: '填写部署地址和 Dagster+ 只读令牌，也可使用接受相同请求头的网关。',
  },
  async read({ http }) {
    const job = z.object({ name: text })
    const result = await http.json(z.object({
      errors: z.array(z.unknown()).max(0).optional(),
      data: z.object({ repositoriesOrError: z.object({
        __typename: z.literal('RepositoryConnection'),
        nodes: z.array(z.object({ name: text, location: job, pipelines: z.array(job) })),
      }) }),
    }), { method: 'POST', path: 'graphql', json: { query: jobQuery } })
    return { rows: result.data.repositoriesOrError.nodes.flatMap(repo => repo.pipelines.map(pipeline => ({
      id: [repo.location.name, repo.name, pipeline.name].map(encodeURIComponent).join('/'), name: pipeline.name,
    }))) }
  },
})

const temporal = workflowService({
  id: 'temporal', name: 'Temporal', accent: '#364052', title: { en: 'Workflow executions', zh: '工作流执行记录' },
  field: { key: 'namespace', label: { en: 'Namespace', zh: '命名空间' }, kind: 'text' },
  help: {
    en: 'Use the HTTP API root and a token allowed to list executions in this namespace.',
    zh: '使用 HTTP API 根地址和可列出该命名空间执行记录的令牌。',
  },
  async read(context) {
    const result = await context.http.json(z.object({
      executions: z.array(z.object({
        execution: z.object({ workflowId: text }), type: z.object({ name: text }), status: text,
      })), nextPageToken: z.string().nullish(),
    }), {
      path: 'api/v1/namespaces/{namespace}/workflows', params: { namespace: configured(context, 'namespace') },
      query: { pageSize: context.maxItems },
    })
    return {
      rows: result.executions.map(row => ({ id: row.execution.workflowId, name: row.type.name, status: row.status })),
      more: Boolean(result.nextPageToken),
    }
  },
})

/** Workflow operations limited to the configured server. */
export const workflowApps: AppDefinition[] = [flowise, langflow, activepieces, nodeRed, prefect, dagster, temporal]
