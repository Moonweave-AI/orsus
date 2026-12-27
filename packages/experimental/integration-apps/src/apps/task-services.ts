/** Project, deadline and knowledge lookups on vendor-hosted APIs. */
import { basicAuth, clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import type {
  AppContext, AppDefinition, AuthMethod, LocalText, OperationDefinition,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u)
const named = z.object({ id, name: z.string() })
const token = { en: 'API token', zh: 'API 令牌' }
const atlassian = basicAuth({
  user: { key: 'email', kind: 'text', label: { en: 'Atlassian email', zh: 'Atlassian 邮箱' } },
  password: { key: 'token', kind: 'secret', label: token },
  help: {
    en: 'Create a scoped API token under Atlassian account security. Enter the site cloudId from /_edge/tenant_info.',
    zh: '在 Atlassian 账号安全设置中创建限定权限的 API 令牌。站点 cloudId 可从 /_edge/tenant_info 获取。',
  },
})
const cloudAuth: AuthMethod = {
  ...atlassian, label: token,
  fields: [...atlassian.fields, { key: 'cloudId', kind: 'text', label: { en: 'Cloud ID', zh: '站点 Cloud ID' } }],
}
const cloud = (context: AppContext) => ({ cloudId: id.parse(context.secret('cloudId')) })
const jiraBase = 'ex/jira/{cloudId}/rest/api/3/'
const wikiBase = 'ex/confluence/{cloudId}/wiki/'
const projects = { en: 'Projects', zh: '项目' }
const tasks = { en: 'Tasks and due dates', zh: '任务及截止日期' }
const pages = { en: 'Pages', zh: '页面' }
const empty = z.strictObject({})

interface Catalogue {
  id: string
  name: string
  origin: string
  accent: string
  auth: AuthMethod
  parameter: string
  check(context: AppContext): Promise<string>
  operations: [OperationDefinition, ...OperationDefinition[]]
  summary: LocalText
  example: LocalText
}

function app(spec: Catalogue): AppDefinition {
  const [first] = spec.operations
  return defineApp({
    id: spec.id, name: spec.name, family: spec.id === 'confluence' ? 'pages' : 'tasks', cost: 'own-account',
    summary: spec.summary, server: { kind: 'fixed', url: spec.origin }, auth: [spec.auth],
    operations: spec.operations,
    async check(context) { return { account: await spec.check(context) } },
    presentation: {
      accent: spec.accent,
      scope: { title: first.title, operation: first.id, input: {}, value: 'id', label: 'title', parameter: spec.parameter },
      views: [{ id: 'overview', title: first.title, operation: first.id, input: {}, empty: { en: 'No results', zh: '暂无结果' } }],
      results: Object.fromEntries(spec.operations.map(op => [op.id, op.id === 'pages.read'
        ? { kind: 'document' as const, title: 'title', text: 'text', format: 'code' as const }
        : { kind: 'items' as const, title: 'title', details: ['id', 'status', 'due'] }])),
    },
    examples: [{ en: 'List my ' + spec.name + ' ' + first.title.en.toLowerCase(), zh: '列出我的 ' + spec.name + ' ' + first.title.zh }, spec.example],
    tested: 'Local HTTP fixtures',
  })
}

const trello = app({
  id: 'trello', parameter: 'board', name: 'Trello', origin: 'https://api.trello.com', accent: '#0079bf',
  summary: { en: 'Boards, open cards and deadlines', zh: '看板、开放卡片和截止日期' },
  example: { en: 'Which cards are due this week?', zh: '哪些卡片本周到期？' },
  auth: {
    id: 'token', kind: 'fields', label: token,
    fields: [{ key: 'key', kind: 'secret', label: { en: 'Power-Up API key', zh: 'Power-Up API 密钥' } }, { key: 'token', kind: 'secret', label: token }],
    help: { en: 'Use your Trello Power-Up API key and a member token with read access.', zh: '使用 Trello Power-Up API 密钥和有读取权限的成员令牌。' },
    authorize(request, values) {
      const value = z.string().regex(/^[a-zA-Z0-9._~+=/-]+$/u)
      const authorization = 'OAuth oauth_consumer_key="' + value.parse(values['key']) + '", oauth_token="' + value.parse(values['token']) + '"'
      return { ...request, headers: { ...request.headers, authorization } }
    },
  },
  async check({ http }) { return (await http.json(z.object({ username: z.string().min(1) }), { path: '1/members/me' })).username },
  operations: [
    operation({
      id: 'boards.list', title: { en: 'Boards', zh: '看板' }, effect: 'read', input: empty,
      description: 'List open Trello boards and their identifiers.',
      async run({ http, maxItems }) {
        const rows = await http.json(z.array(named), { path: '1/members/me/boards', query: { filter: 'open', fields: 'name' } })
        return { more: rows.length > maxItems, data: rows.slice(0, maxItems).map(row => ({ id: row.id, title: row.name })) }
      },
    }),
    operation({
      id: 'cards.list', title: { en: 'Open cards', zh: '开放卡片' }, effect: 'read', input: z.strictObject({ board: id }),
      description: 'Read open Trello cards with list, due date and completion state for a board ID.',
      async run({ http, maxItems }, { board }) {
        const rows = await http.json(z.array(named.extend({ idList: id, due: z.string().nullable(), dueComplete: z.boolean() })), {
          path: '1/boards/{board}/cards/open', params: { board }, query: { fields: 'name,idList,due,dueComplete' },
        })
        return { more: rows.length > maxItems, data: rows.slice(0, maxItems).map(row => ({
          id: row.id, title: row.name, list: row.idList, due: row.due, status: row.dueComplete ? 'done' : 'open',
        })) }
      },
    }),
  ],
})

const jira = app({
  id: 'jira', parameter: 'project', name: 'Jira', origin: 'https://api.atlassian.com', accent: '#0052cc', auth: cloudAuth,
  summary: { en: 'Cloud projects, issues, status and deadlines', zh: '云端项目、工单、状态和截止日期' },
  example: { en: 'Find unresolved issues by project ID', zh: '按项目 ID 查找未解决的工单' },
  async check(context) { return (await context.http.json(z.object({ accountId: z.string().min(1) }), { path: jiraBase + 'myself', params: cloud(context) })).accountId },
  operations: [
    operation({
      id: 'projects.list', title: projects, effect: 'read', input: z.strictObject({ startAt: z.number().int().nonnegative().optional() }),
      description: 'List visible Jira Cloud projects with keys for issue search.',
      async run(context, { startAt }) {
        const page = await context.http.json(z.object({ values: z.array(named.extend({ key: id })), isLast: z.boolean() }), {
          path: jiraBase + 'project/search', params: cloud(context), query: { startAt, maxResults: Math.min(context.maxItems, 50) },
        })
        const data = page.values.slice(0, context.maxItems).map(row => ({ id: row.id, key: row.key, title: row.name }))
        return { more: !page.isLast, data }
      },
    }),
    operation({
      id: 'issues.search', title: tasks, effect: 'read',
      description: 'Find Jira issues by project ID, optionally limited to unresolved issues, sorted by due date.',
      input: z.strictObject({
        project: z.string().regex(/^\d+$/u), unresolved: z.boolean().optional(), nextPageToken: z.string().optional(),
      }),
      async run(context, { project, unresolved, nextPageToken }) {
        const jql = 'project = ' + project + (unresolved ? ' AND resolution = Unresolved' : '') + ' ORDER BY due ASC'
        const page = await context.http.json(z.object({
          issues: z.array(z.object({ key: id, fields: z.object({
            summary: z.string(), status: z.object({ name: z.string() }), duedate: z.string().nullish(),
          }) })), nextPageToken: z.string().optional(),
        }), { path: jiraBase + 'search/jql', params: cloud(context), query: { jql, nextPageToken, fields: 'summary,status,duedate', maxResults: Math.min(context.maxItems, 100) } })
        return { more: Boolean(page.nextPageToken), data: page.issues.slice(0, context.maxItems).map(row => ({
          id: row.key, title: row.fields.summary, status: row.fields.status.name,
          due: row.fields.duedate ?? null, nextPageToken: page.nextPageToken ?? null,
        })) }
      },
    }),
  ],
})

const wikiPage = z.object({ id, title: z.string(), status: z.string(), spaceId: id })
const confluence = app({
  id: 'confluence', parameter: 'page', name: 'Confluence', origin: 'https://api.atlassian.com', accent: '#1868db', auth: cloudAuth,
  summary: { en: 'Team knowledge and Cloud page content', zh: '团队知识与云端页面内容' },
  example: { en: 'Read the team handbook by page ID', zh: '按页面 ID 读取团队手册' },
  async check(context) { return (await context.http.json(z.object({ accountId: z.string().min(1) }), { path: wikiBase + 'rest/api/user/current', params: cloud(context) })).accountId },
  operations: [
    operation({
      id: 'pages.list', title: pages, effect: 'read', description: 'List Confluence pages by optional title or space ID.',
      input: z.strictObject({ title: z.string().min(1).optional(), space: id.optional() }),
      async run(context, { title, space }) {
        const page = await context.http.json(z.object({
          results: z.array(wikiPage), _links: z.object({ next: z.string().optional() }).optional(),
        }), {
          path: wikiBase + 'api/v2/pages', params: cloud(context), query: { title, 'space-id': space, limit: Math.min(context.maxItems, 100) },
        })
        return { data: page.results.slice(0, context.maxItems), more: Boolean(page._links?.next) }
      },
    }),
    operation({
      id: 'pages.read', title: { en: 'Read page', zh: '读取页面' }, effect: 'read', description: 'Read a Confluence page by ID in storage markup.',
      input: z.strictObject({ page: id }),
      async run(context, { page }) {
        const row = await context.http.json(wikiPage.extend({ body: z.object({ storage: z.object({ value: z.string() }) }) }), {
          path: wikiBase + 'api/v2/pages/{page}', params: { ...cloud(context), page }, query: { 'body-format': 'storage' },
        })
        return { data: { id: row.id, page: row.id, title: row.title, text: clip(row.body.storage.value, 20_000) } }
      },
    }),
  ],
})

const todoist = app({
  id: 'todoist', parameter: 'project', name: 'Todoist', origin: 'https://api.todoist.com', accent: '#db4035',
  summary: { en: 'Personal projects, active tasks and deadlines', zh: '个人项目、活跃任务和截止日期' },
  example: { en: 'Summarize upcoming Todoist deadlines', zh: '汇总 Todoist 近期截止日期' },
  auth: tokenAuth({ help: { en: 'Copy the personal API token in Todoist Settings → Integrations → Developer.', zh: '从 Todoist 设置 → 集成 → 开发者复制个人 API 令牌。' } }),
  async check({ http }) { return (await http.json(z.object({ id }), { path: 'api/v1/user' })).id },
  operations: [
    operation({
      id: 'projects.list', title: projects, effect: 'read', input: z.strictObject({ cursor: z.string().optional() }),
      description: 'List Todoist projects with project identifiers.',
      async run({ http, maxItems }, { cursor }) {
        const page = await http.json(z.object({ results: z.array(named), next_cursor: z.string().nullish() }), {
          path: 'api/v1/projects', query: { cursor, limit: Math.min(maxItems, 200) },
        })
        const data = page.results.slice(0, maxItems).map(row => ({
          id: row.id, title: row.name, cursor: page.next_cursor ?? null,
        }))
        return { more: Boolean(page.next_cursor), data }
      },
    }),
    operation({
      id: 'tasks.list', title: tasks, effect: 'read', input: z.strictObject({ project: id.optional(), cursor: z.string().optional() }),
      description: 'List active Todoist tasks and their due dates and hard deadlines, optionally for one project.',
      async run({ http, maxItems }, { project, cursor }) {
        const date = z.object({ date: z.string() }).nullish()
        const page = await http.json(z.object({ results: z.array(z.object({
          id, content: z.string(), project_id: id, due: date, deadline: date,
        })), next_cursor: z.string().nullish() }), { path: 'api/v1/tasks', query: { project_id: project, cursor, limit: Math.min(maxItems, 200) } })
        return { more: Boolean(page.next_cursor), data: page.results.slice(0, maxItems).map(row => ({
          id: row.id, title: row.content, project: row.project_id,
          due: row.due?.date ?? null, deadline: row.deadline?.date ?? null, cursor: page.next_cursor ?? null,
        })) }
      },
    }),
  ],
})

const clickup = app({
  id: 'clickup', parameter: 'workspace', name: 'ClickUp', origin: 'https://api.clickup.com', accent: '#7b68ee',
  summary: { en: 'Workspaces, task status and deadlines', zh: '工作区、任务状态和截止日期' },
  example: { en: 'Check upcoming ClickUp tasks by workspace', zh: '按工作区查看近期 ClickUp 任务' },
  auth: tokenAuth({ prefix: '', help: { en: 'Create a personal token in ClickUp Settings → Apps.', zh: '在 ClickUp 设置 → 应用中创建个人令牌。' } }),
  async check({ http }) { return String((await http.json(z.object({ user: z.object({ id: z.number().int() }) }), { path: 'api/v2/user' })).user.id) },
  operations: [
    operation({
      id: 'workspaces.list', title: { en: 'Workspaces', zh: '工作区' }, effect: 'read', input: empty,
      description: 'List ClickUp workspaces available to the account.',
      async run({ http, maxItems }) {
        const page = await http.json(z.object({ teams: z.array(named) }), { path: 'api/v2/team' })
        return { more: page.teams.length > maxItems, data: page.teams.slice(0, maxItems).map(row => ({ id: row.id, title: row.name })) }
      },
    }),
    operation({
      id: 'tasks.list', title: tasks, effect: 'read', input: z.strictObject({ workspace: id, page: z.number().int().nonnegative().optional() }),
      description: 'List open tasks for a ClickUp workspace ID, sorted by due date. Pages start at zero.',
      async run({ http, maxItems }, { workspace, page }) {
        const result = await http.json(z.object({ tasks: z.array(z.object({
          id, name: z.string(), status: z.object({ status: z.string() }), due_date: z.coerce.number().int().min(0).max(8.64e15).nullish(),
        })), last_page: z.boolean().optional() }), { path: 'api/v2/team/{workspace}/task', params: { workspace }, query: { page, order_by: 'due_date' } })
        const more = result.tasks.length > maxItems || !(result.last_page ?? result.tasks.length < 100)
        return { more, data: result.tasks.slice(0, maxItems).map(row => ({
          id: row.id, title: row.name, status: row.status.status, due: row.due_date == null ? null : new Date(row.due_date).toISOString(),
        })) }
      },
    }),
  ],
})

/** Read-only project and team knowledge connections. */
export const taskApps: AppDefinition[] = [trello, jira, confluence, todoist, clickup]
