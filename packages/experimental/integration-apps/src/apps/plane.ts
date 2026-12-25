/** Plane: projects, workflow states, work items, comments, and webhook deliveries. */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, hmacMatches, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppEvent, AuthMethod, LocalText, OperationDefinition, PageStyle, WebhookDelivery } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { parseWebhookJson } from './shared.ts'

const User = z.object({
  id: z.string(),
  email: z.string().nullish(),
  display_name: z.string().nullish(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
})

const Project = z.object({
  id: z.string(),
  name: z.string(),
  identifier: z.string().nullish(),
  description: z.string().nullish(),
  updated_at: z.string().nullish(),
})

const State = z.object({
  id: z.string(),
  name: z.string(),
  group: z.string().nullish(),
  color: z.string().nullish(),
})

const WorkItem = z.object({
  id: z.string(),
  name: z.string(),
  sequence_id: z.number().nullish(),
  project: z.string().nullish(),
  project_id: z.string().nullish(),
  state: z.string().nullish(),
  state_id: z.string().nullish(),
  priority: z.string().nullish(),
  description_stripped: z.string().nullish(),
  description_html: z.string().nullish(),
  start_date: z.string().nullish(),
  target_date: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
})

const WorkItemComment = z.object({
  id: z.string(),
  comment_stripped: z.string().nullish(),
  comment_html: z.string().nullish(),
  actor: z.string().nullish(),
  created_at: z.string().nullish(),
})

const CursorMeta = z.object({
  next_cursor: z.string().nullish(),
  next_page_results: z.boolean().nullish(),
})

const resultsOf = <T extends z.ZodType>(item: T) => z.object({ results: z.array(item) })

const CURSOR_PAGES: PageStyle = {
  kind: 'cursor',
  parameter: 'cursor',
  read: (body) => {
    const meta = CursorMeta.parse(body)
    return meta.next_page_results === true && meta.next_cursor != null && meta.next_cursor !== '' ? meta.next_cursor : undefined
  },
}

const WORKSPACE_SLUG = /^[a-z0-9-]+$/iu
const workspace = z.string().regex(WORKSPACE_SLUG).optional().describe('Plane workspace URL slug; defaults to the connected workspace')
const uuid = z.string().regex(/^[\w-]+$/u).describe('Plane resource id')
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).describe('Date in YYYY-MM-DD format')
const priority = z.enum(['urgent', 'high', 'medium', 'low', 'none'])

function resolveWorkspace(context: AppContext, given: string | undefined): string {
  const slug = (given ?? context.secret('workspace') ?? '').trim()
  if (!WORKSPACE_SLUG.test(slug)) {
    throw new IntegrationError('A valid Plane workspace URL slug is required', 'INTEGRATION_INVALID_INPUT')
  }
  return slug
}

function previewWorkspace(given: string | undefined): string {
  return given === undefined ? '' : ` in ${given}`
}

function toHtmlParagraphs(text: string): string {
  const escaped = text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
  return escaped.split('\n').map(line => `<p>${line}</p>`).join('')
}

function workItemRow(item: z.infer<typeof WorkItem>, fallbackProjectId = '') {
  const projectId = item.project ?? item.project_id ?? fallbackProjectId
  return {
    id: item.id,
    sequenceId: item.sequence_id ?? 0,
    name: item.name,
    ...projectId === '' ? {} : { projectId },
    priority: item.priority ?? 'none',
    state: item.state ?? item.state_id ?? '',
    startDate: item.start_date ?? '',
    targetDate: item.target_date ?? '',
    updated: item.updated_at ?? '',
  }
}

const planeAuth: AuthMethod = {
  id: 'token',
  label: { en: 'Access token', zh: '访问令牌' },
  kind: 'fields',
  fields: [
    { key: 'workspace', label: { en: 'Workspace slug', zh: '工作区标识' }, kind: 'text', placeholder: 'acme' },
    { key: 'token', label: { en: 'Access token', zh: '访问令牌' }, kind: 'secret' },
  ],
  help: {
    en: 'Open Workspace Settings › API Tokens in Plane, enter your workspace URL slug (such as acme in app.plane.so/acme), create a personal API token, and paste it here.',
    zh: '在 Plane 中打开「工作区设置 › API 令牌」，填写工作区标识（如 app.plane.so/acme 中的 acme），创建个人 API 令牌并粘贴到这里。',
  },
  authorize: (request, values) => ({
    ...request,
    headers: { ...request.headers, 'x-api-key': values['token'] ?? '' },
  }),
}

/** The project of a work item, read below the named project so that the server rejects a foreign one. */
async function locateWorkItem(
  context: AppContext, input: { readonly workspace?: string | undefined; readonly projectId: string; readonly workItemId: string },
): Promise<readonly string[]> {
  const item = await context.http.json(WorkItem, {
    path: 'api/v1/workspaces/{workspace}/projects/{projectId}/work-items/{workItemId}/',
    params: { workspace: resolveWorkspace(context, input.workspace), projectId: input.projectId, workItemId: input.workItemId },
  })
  return [item.project ?? item.project_id ?? input.projectId]
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'projects.list',
    title: { en: 'List projects', zh: '列出项目' },
    description: 'List projects in a Plane workspace. Returns project ids, names, identifiers, and descriptions.',
    effect: 'read',
    input: z.strictObject({ workspace }),
    async run(context, input) {
      const ws = resolveWorkspace(context, input.workspace)
      const { items, more } = await context.http.list(
        body => resultsOf(Project).parse(body).results,
        { path: 'api/v1/workspaces/{workspace}/projects/', params: { workspace: ws }, query: { per_page: Math.min(context.maxItems, 100) } },
        CURSOR_PAGES,
        context.maxItems,
      )
      return {
        more,
        data: items.map(project => ({
          id: project.id,
          name: project.name,
          identifier: project.identifier ?? '',
          description: clip(project.description, 200),
          updated: project.updated_at ?? '',
        })),
      }
    },
  }),
  operation({
    id: 'states.list',
    title: { en: 'List project states', zh: '列出项目状态' },
    description: 'List workflow states of a Plane project. Returns state ids, names, and workflow groups.',
    effect: 'read',
    input: z.strictObject({ workspace, projectId: uuid.describe('Project id') }),
    async run(context, input) {
      const ws = resolveWorkspace(context, input.workspace)
      const { items, more } = await context.http.list(
        body => resultsOf(State).parse(body).results,
        {
          path: 'api/v1/workspaces/{workspace}/projects/{projectId}/states/',
          params: { workspace: ws, projectId: input.projectId },
          query: { per_page: Math.min(context.maxItems, 100) },
        },
        CURSOR_PAGES,
        context.maxItems,
      )
      return {
        more,
        data: items.map(state => ({ id: state.id, name: state.name, group: state.group ?? '' })),
      }
    },
  }),
  operation({
    id: 'work-items.list',
    title: { en: 'List work items', zh: '列出工作项' },
    description: 'List work items in one Plane project or across recent workspace projects, optionally filtered by priority.',
    effect: 'read',
    input: z.strictObject({
      workspace,
      projectId: uuid.optional().describe('Project id; omit to list recent work items across visible projects'),
      priority: priority.optional().describe('Optional priority filter: urgent, high, medium, low, or none'),
    }),
    async run(context, input) {
      const ws = resolveWorkspace(context, input.workspace)
      if (input.projectId !== undefined) {
        const projectId = input.projectId
        const { items, more } = await context.http.list(
          body => resultsOf(WorkItem).parse(body).results,
          {
            path: 'api/v1/workspaces/{workspace}/projects/{projectId}/work-items/',
            params: { workspace: ws, projectId },
            query: { per_page: Math.min(context.maxItems, 100) },
          },
          CURSOR_PAGES,
          context.maxItems,
        )
        const filtered = input.priority === undefined ? items : items.filter(item => (item.priority ?? 'none') === input.priority)
        return { more, data: filtered.map(item => workItemRow(item, projectId)) }
      }
      const projectsPage = await context.http.json(resultsOf(Project), {
        path: 'api/v1/workspaces/{workspace}/projects/',
        params: { workspace: ws },
        query: { per_page: 5 },
      })
      const collected: Array<ReturnType<typeof workItemRow> & { readonly project: string }> = []
      for (const project of projectsPage.results.slice(0, 5)) {
        const page = await context.http.json(resultsOf(WorkItem), {
          path: 'api/v1/workspaces/{workspace}/projects/{projectId}/work-items/',
          params: { workspace: ws, projectId: project.id },
          query: { per_page: Math.min(context.maxItems, 20) },
        })
        for (const item of page.results) {
          if (input.priority !== undefined && (item.priority ?? 'none') !== input.priority) continue
          collected.push({ ...workItemRow(item, project.id), project: project.name })
        }
      }
      collected.sort((left, right) => right.updated.localeCompare(left.updated))
      return {
        more: collected.length > context.maxItems,
        data: collected.slice(0, context.maxItems),
      }
    },
  }),
  operation({
    id: 'work-items.search',
    title: { en: 'Search work items', zh: '搜索工作项' },
    description: 'Search work items across a Plane workspace by keyword or sequence identifier, optionally narrowed to one project.',
    effect: 'read',
    input: z.strictObject({
      workspace,
      projectId: uuid.optional().describe('Optional project id to narrow search'),
      query: z.string().min(1).describe('Search text or issue identifier'),
    }),
    async run(context, input) {
      const ws = resolveWorkspace(context, input.workspace)
      const SearchEnvelope = z.object({ issues: z.array(WorkItem).optional(), results: z.array(WorkItem).optional() })
      const body = await context.http.json(SearchEnvelope, {
        path: 'api/v1/workspaces/{workspace}/work-items/search/',
        params: { workspace: ws },
        query: { search: input.query, ...input.projectId === undefined ? {} : { project_id: input.projectId } },
      })
      const all = body.results ?? body.issues ?? []
      const items = input.projectId === undefined
        ? all
        : all.filter(item => (item.project ?? item.project_id ?? '') === input.projectId)
      return {
        more: items.length > context.maxItems,
        data: items.slice(0, context.maxItems).map(item => ({ ...workItemRow(item), projectId: item.project ?? item.project_id ?? '' })),
      }
    },
  }),
  operation({
    id: 'work-items.read',
    title: { en: 'Read a work item', zh: '读取工作项' },
    description: 'Read one Plane work item with its description and comments.',
    effect: 'read',
    input: z.strictObject({
      workspace,
      projectId: uuid.describe('Project id'),
      workItemId: uuid.describe('Work item id'),
    }),
    async run(context, input) {
      const ws = resolveWorkspace(context, input.workspace)
      const params = { workspace: ws, projectId: input.projectId, workItemId: input.workItemId }
      const item = await context.http.json(WorkItem, { path: 'api/v1/workspaces/{workspace}/projects/{projectId}/work-items/{workItemId}/', params })
      const { items: comments, more } = await context.http.list(
        body => resultsOf(WorkItemComment).parse(body).results,
        {
          path: 'api/v1/workspaces/{workspace}/projects/{projectId}/work-items/{workItemId}/comments/',
          params,
          query: { per_page: Math.min(context.maxItems, 100) },
        },
        CURSOR_PAGES,
        context.maxItems,
      )
      return {
        more,
        data: {
          ...workItemRow(item, input.projectId),
          description: clip(item.description_stripped ?? item.description_html, 20_000),
          comments: comments.map(comment => ({
            id: comment.id,
            actor: comment.actor ?? '',
            at: comment.created_at ?? '',
            body: clip(comment.comment_stripped ?? comment.comment_html),
          })),
        },
      }
    },
  }),
  operation({
    id: 'work-items.create',
    title: { en: 'Create a work item', zh: '创建工作项' },
    description: 'Create a new work item in a Plane project with optional description, priority, state, and dates.',
    effect: 'write',
    input: z.strictObject({
      workspace,
      projectId: uuid.describe('Project id'),
      name: z.string().min(1).max(255).describe('Work item title'),
      description: z.string().default('').describe('Plain text description'),
      priority: priority.optional().describe('Priority: urgent, high, medium, low, or none'),
      stateId: uuid.optional().describe('Workflow state id'),
      startDate: isoDay.optional(),
      targetDate: isoDay.optional(),
    }),
    preview: input => [
      `Create work item${previewWorkspace(input.workspace)} project ${input.projectId}`,
      `Title: ${input.name}`,
      ...input.priority === undefined ? [] : [`Priority: ${input.priority}`],
      ...input.stateId === undefined ? [] : [`State: ${input.stateId}`],
      ...input.startDate === undefined ? [] : [`Start date: ${input.startDate}`],
      ...input.targetDate === undefined ? [] : [`Target date: ${input.targetDate}`],
      ...input.description === '' ? [] : ['', input.description],
    ].join('\n'),
    async run(context, input) {
      const ws = resolveWorkspace(context, input.workspace)
      const created = await context.http.json(WorkItem, {
        method: 'POST',
        path: 'api/v1/workspaces/{workspace}/projects/{projectId}/work-items/',
        params: { workspace: ws, projectId: input.projectId },
        json: {
          name: input.name,
          ...input.description === '' ? {} : { description_html: toHtmlParagraphs(input.description) },
          ...input.priority === undefined ? {} : { priority: input.priority },
          ...input.stateId === undefined ? {} : { state: input.stateId },
          ...input.startDate === undefined ? {} : { start_date: input.startDate },
          ...input.targetDate === undefined ? {} : { target_date: input.targetDate },
        },
      })
      return { data: workItemRow(created, input.projectId) }
    },
  }),
  operation({
    id: 'work-items.update',
    title: { en: 'Update a work item', zh: '更新工作项' },
    description: 'Update a Plane work item title, description, priority, state, or target date.',
    effect: 'write',
    input: z.strictObject({
      workspace,
      projectId: uuid.describe('Project id'),
      workItemId: uuid.describe('Work item id'),
      name: z.string().min(1).max(255).optional(),
      description: z.string().optional(),
      priority: priority.optional(),
      stateId: uuid.optional().describe('Workflow state id'),
      targetDate: isoDay.optional(),
    }),
    preview: input => [
      `Update work item ${input.workItemId}${previewWorkspace(input.workspace)}`,
      ...input.name === undefined ? [] : [`Title: ${input.name}`],
      ...input.priority === undefined ? [] : [`Priority: ${input.priority}`],
      ...input.stateId === undefined ? [] : [`State: ${input.stateId}`],
      ...input.targetDate === undefined ? [] : [`Target date: ${input.targetDate}`],
      ...input.description === undefined ? [] : ['', input.description],
    ].join('\n'),
    locate: (context, input) => locateWorkItem(context, input),
    async run(context, input) {
      const ws = resolveWorkspace(context, input.workspace)
      const updated = await context.http.json(WorkItem, {
        method: 'PATCH',
        path: 'api/v1/workspaces/{workspace}/projects/{projectId}/work-items/{workItemId}/',
        params: { workspace: ws, projectId: input.projectId, workItemId: input.workItemId },
        json: {
          ...input.name === undefined ? {} : { name: input.name },
          ...input.description === undefined ? {} : { description_html: toHtmlParagraphs(input.description) },
          ...input.priority === undefined ? {} : { priority: input.priority },
          ...input.stateId === undefined ? {} : { state: input.stateId },
          ...input.targetDate === undefined ? {} : { target_date: input.targetDate },
        },
      })
      return { data: workItemRow(updated, input.projectId) }
    },
  }),
  operation({
    id: 'work-items.comment',
    title: { en: 'Comment on a work item', zh: '评论工作项' },
    description: 'Add a comment to a Plane work item. Returns the new comment id.',
    effect: 'send',
    input: z.strictObject({
      workspace,
      projectId: uuid.describe('Project id'),
      workItemId: uuid.describe('Work item id'),
      body: z.string().min(1).describe('Comment text'),
    }),
    preview: input => `Comment on work item ${input.workItemId}${previewWorkspace(input.workspace)}\n\n${input.body}`,
    locate: (context, input) => locateWorkItem(context, input),
    async run(context, input) {
      const ws = resolveWorkspace(context, input.workspace)
      const comment = await context.http.json(WorkItemComment, {
        method: 'POST',
        path: 'api/v1/workspaces/{workspace}/projects/{projectId}/work-items/{workItemId}/comments/',
        params: { workspace: ws, projectId: input.projectId, workItemId: input.workItemId },
        json: { comment_html: toHtmlParagraphs(input.body) },
      })
      return { data: { id: comment.id, at: comment.created_at ?? '' } }
    },
  }),
  operation({
    id: 'work-items.delete',
    title: { en: 'Delete a work item', zh: '删除工作项' },
    description: 'Permanently delete a Plane work item.',
    effect: 'delete',
    input: z.strictObject({
      workspace,
      projectId: uuid.describe('Project id'),
      workItemId: uuid.describe('Work item id'),
    }),
    preview: input => `Delete Plane work item ${input.workItemId}${previewWorkspace(input.workspace)}`,
    locate: (context, input) => locateWorkItem(context, input),
    async run(context, input) {
      const ws = resolveWorkspace(context, input.workspace)
      await context.http.send({
        method: 'DELETE',
        path: 'api/v1/workspaces/{workspace}/projects/{projectId}/work-items/{workItemId}/',
        params: { workspace: ws, projectId: input.projectId, workItemId: input.workItemId },
      })
      return { data: { id: input.workItemId, deleted: true } }
    },
  }),
]

const WORK_ITEM_FIELDS = {
  workItemId: { en: 'Work item id', zh: '工作项编号' },
  projectId: { en: 'Project id', zh: '项目编号' },
  name: { en: 'Title', zh: '标题' },
  priority: { en: 'Priority', zh: '优先级' },
  state: { en: 'State', zh: '状态' },
} as const satisfies Record<string, LocalText>

const WebhookActor = z.union([
  z.string(),
  z.object({ id: z.string().nullish(), display_name: z.string().nullish(), email: z.string().nullish() }),
])

/** A related resource: its id, or the object of Plane's expanded serializer. */
const WebhookRef = z.union([z.string(), z.object({ id: z.string(), name: z.string().nullish() })])

function refId(ref: z.infer<typeof WebhookRef> | null | undefined): string | undefined {
  return typeof ref === 'string' ? ref : ref?.id
}

function refName(ref: z.infer<typeof WebhookRef> | null | undefined): string | undefined {
  return typeof ref === 'string' ? ref : ref?.name ?? ref?.id
}

const WebhookPayload = z.object({
  event: z.string(),
  action: z.string().nullish(),
  delivery_id: z.string().nullish(),
  project_id: z.string().nullish(),
  actor: WebhookActor.nullish(),
  created_at: z.string().nullish(),
  activity: z.object({ actor: WebhookActor.nullish() }).nullish(),
  data: z.object({
    id: z.string(),
    name: z.string().nullish(),
    project: WebhookRef.nullish(),
    project_id: z.string().nullish(),
    priority: z.string().nullish(),
    state: WebhookRef.nullish(),
    state_id: z.string().nullish(),
    issue: WebhookRef.nullish(),
    comment_stripped: z.string().nullish(),
    comment_html: z.string().nullish(),
    updated_at: z.string().nullish(),
    created_at: z.string().nullish(),
  }).nullish(),
})

function actorName(actor: z.infer<typeof WebhookActor> | null | undefined): string {
  if (actor == null) return ''
  if (typeof actor === 'string') return actor
  return actor.display_name ?? actor.email ?? actor.id ?? ''
}

function workItemEvent(
  trigger: 'work-item.created' | 'work-item.updated',
  eventId: string,
  projectId: string,
  meta: {
    readonly data: NonNullable<z.infer<typeof WebhookPayload>['data']>
    readonly actor: string
    readonly at: number
  },
): AppEvent {
  const name = meta.data.name ?? meta.data.id
  return {
    id: eventId,
    trigger,
    title: name,
    subject: meta.data.id,
    at: meta.at,
    ...meta.actor === '' ? {} : { actor: meta.actor },
    data: {
      workItemId: meta.data.id,
      projectId,
      name,
      priority: meta.data.priority ?? 'none',
      state: refName(meta.data.state) ?? meta.data.state_id ?? '',
    },
  }
}

function readWebhook(delivery: WebhookDelivery): readonly AppEvent[] {
  const payload = parseWebhookJson(WebhookPayload, delivery)
  const data = payload.data
  if (data == null) return []
  const projectId = payload.project_id ?? data.project_id ?? refId(data.project) ?? ''
  const actor = actorName(payload.actor ?? payload.activity?.actor)
  const rawTime = payload.created_at ?? data.updated_at ?? data.created_at
  const parsedTime = rawTime == null ? Date.now() : Date.parse(rawTime)
  const at = Number.isNaN(parsedTime) ? Date.now() : parsedTime
  const event = payload.event
  const action = payload.action ?? ''

  if (event === 'workitem.created' || (event === 'issue' && (action === 'create' || action === 'created'))) {
    return [workItemEvent('work-item.created', `work-item.created/${data.id}`, projectId, { data, actor, at })]
  }
  if (event === 'workitem.updated' || (event === 'issue' && (action === 'update' || action === 'updated'))) {
    return [workItemEvent('work-item.updated', `work-item.updated/${data.id}/${payload.delivery_id ?? at}`, projectId, { data, actor, at })]
  }
  if (event === 'workitem.comment.created' || (event === 'issue_comment' && (action === 'create' || action === 'created'))) {
    const body = clip(data.comment_stripped ?? data.comment_html)
    const workItemId = refId(data.issue) ?? ''
    return [{
      id: `comment.created/${data.id}`,
      trigger: 'comment.created',
      title: clip(body, 120) || workItemId || data.id,
      subject: workItemId || data.id,
      at,
      ...actor === '' ? {} : { actor },
      data: { commentId: data.id, workItemId, projectId, body },
    }]
  }
  return []
}

const PRIORITY_STATE: StateField = {
  field: 'priority',
  values: {
    urgent: { label: { en: 'Urgent', zh: '紧急' }, tone: 'bad' },
    high: { label: { en: 'High', zh: '高' }, tone: 'warning' },
    medium: { label: { en: 'Medium', zh: '中' }, tone: 'active' },
    low: { label: { en: 'Low', zh: '低' }, tone: 'neutral' },
    none: { label: { en: 'None', zh: '无' }, tone: 'neutral' },
  },
}

const presentation: AppPresentation = {
  accent: '#121212',
  views: [
    {
      id: 'work-items',
      title: { en: 'Work items', zh: '工作项' },
      operation: 'work-items.list',
      input: {},
      empty: { en: 'No work items', zh: '暂无工作项' },
    },
    {
      id: 'urgent',
      title: { en: 'Urgent', zh: '紧急项' },
      operation: 'work-items.list',
      input: { priority: 'urgent' },
      empty: { en: 'No urgent work items', zh: '没有紧急工作项' },
    },
    {
      id: 'projects',
      title: { en: 'Projects', zh: '项目' },
      operation: 'projects.list',
      input: {},
      empty: { en: 'No projects', zh: '暂无项目' },
    },
  ],
  results: {
    'projects.list': { kind: 'items', title: 'name', details: ['identifier', 'description'], at: 'updated' },
    'states.list': { kind: 'items', title: 'name', details: ['group'] },
    'work-items.list': {
      kind: 'items',
      title: 'name',
      details: ['sequenceId', 'targetDate'],
      state: PRIORITY_STATE,
      at: 'updated',
    },
    'work-items.search': {
      kind: 'items',
      title: 'name',
      details: ['projectId', 'targetDate'],
      state: PRIORITY_STATE,
      at: 'updated',
    },
    'work-items.read': { kind: 'document', title: 'name', text: 'description', format: 'plain' },
  },
  drafts: {
    'work-items.create': { kind: 'entry', place: 'projectId', title: 'name', text: 'description', details: ['priority', 'targetDate'] },
    'work-items.comment': { kind: 'message', to: ['projectId', 'workItemId'], text: 'body' },
  },
  scope: {
    title: { en: 'Projects', zh: '项目' },
    operation: 'projects.list',
    input: {},
    value: 'id',
    label: 'name',
    parameter: 'projectId',
  },
}

/** The Plane app. */
export const plane = defineApp({
  id: 'plane',
  name: 'Plane',
  summary: { en: 'Projects, work items, states, and comments on your Plane server', zh: '自有 Plane 服务器上的项目、工作项、状态与评论' },
  family: 'tasks',
  cost: 'free',
  mark: 'plane',
  server: { kind: 'self-hosted', placeholder: 'https://plane.example.com', defaultUrl: 'https://api.plane.so' },
  auth: [planeAuth],
  operations,
  events: {
    triggers: [
      { id: 'work-item.created', title: { en: 'A work item is created', zh: '创建了新工作项' }, fields: WORK_ITEM_FIELDS, deliveryOnly: true },
      { id: 'work-item.updated', title: { en: 'A work item is updated', zh: '工作项已更新' }, fields: WORK_ITEM_FIELDS, deliveryOnly: true },
      {
        id: 'comment.created',
        title: { en: 'A work item comment is added', zh: '工作项有新评论' },
        fields: {
          commentId: { en: 'Comment id', zh: '评论编号' },
          workItemId: { en: 'Work item id', zh: '工作项编号' },
          projectId: { en: 'Project id', zh: '项目编号' },
          body: { en: 'Comment', zh: '评论内容' },
        },
        deliveryOnly: true,
      },
    ],
    webhook: {
      setup: {
        en: 'Open Workspace Settings › Webhooks in Plane, add the target address, copy the generated signing secret into Orsus, and enable work item events.',
        zh: '在 Plane 中打开「工作区设置 › Web 钩子」，填入目标地址，将生成的签名密钥复制到 Orsus，并启用工作项事件。',
      },
      verify: (delivery, secret) => hmacMatches(delivery.body, secret, delivery.headers['x-plane-signature']),
      read: readWebhook,
    },
  },
  presentation,
  examples: [
    { en: 'List high-priority work items in the Mobile project without a target date', zh: '列出 Mobile 项目中未设置目标日期的高优先级工作项' },
    { en: 'Read MOB-42 with its comments and summarize what is blocking it', zh: '读取工作项 MOB-42 及其评论，总结当前的阻碍点' },
    { en: 'Create a bug work item in Mobile from this crash report', zh: '根据这份崩溃报告在 Mobile 项目中创建一条缺陷工作项' },
  ],
  tested: 'REST API v1 (documentation of December 2026)',
  async check({ http }) {
    const user = await http.json(User, { path: 'api/v1/users/me/' })
    const account = user.display_name?.trim() || user.email?.trim() || user.id
    return { account }
  },
})
