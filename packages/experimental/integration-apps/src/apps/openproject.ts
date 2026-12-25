/** OpenProject: projects, work packages, statuses, and activities through API v3 (HAL+JSON). */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import type { AppContext, AppEvent, AuthMethod, LocalText, OperationDefinition, PageStyle } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { pollSinceIsoCursor } from './shared.ts'

/** OpenProject API v3 uses 1-based page numbers under the query parameter `offset`. */
const PAGES: PageStyle = { kind: 'page', page: 'offset', size: 'pageSize', first: 1, perPage: 50 }

const Link = z.object({ href: z.string().nullish(), title: z.string().nullish() })
const Formattable = z.object({ format: z.string().nullish(), raw: z.string().nullish(), html: z.string().nullish() })

const Root = z.object({ coreVersion: z.string().nullish(), instanceName: z.string().nullish() })
const User = z.object({ id: z.number(), login: z.string().nullish(), name: z.string(), email: z.string().nullish() })

const Project = z.object({
  id: z.number(),
  identifier: z.string(),
  name: z.string(),
  active: z.boolean().default(true),
  description: Formattable.nullish(),
  updatedAt: z.string().nullish(),
})

const Status = z.object({
  id: z.number(),
  name: z.string(),
  isClosed: z.boolean().default(false),
  isDefault: z.boolean().default(false),
})

const WorkPackage = z.object({
  id: z.number(),
  lockVersion: z.number().default(0),
  subject: z.string(),
  description: Formattable.nullish(),
  startDate: z.string().nullish(),
  dueDate: z.string().nullish(),
  createdAt: z.string().nullish(),
  updatedAt: z.string().nullish(),
  _links: z.object({
    project: Link.nullish(),
    type: Link.nullish(),
    status: Link.nullish(),
    priority: Link.nullish(),
    assignee: Link.nullish(),
    author: Link.nullish(),
  }).default({}),
})

const Activity = z.object({
  id: z.number(),
  comment: Formattable.nullish(),
  createdAt: z.string().nullish(),
  _links: z.object({ user: Link.nullish() }).default({}),
})

const collectionOf = <T extends z.ZodType>(item: T) => z.object({
  _embedded: z.object({ elements: z.array(item) }),
})

const positiveId = z.number().int().positive()
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).describe('Date in YYYY-MM-DD format')

function workPackageUrl(baseUrl: string, id: number): string {
  return `${baseUrl}/work_packages/${id}`
}

function parseProjectId(href: string | null | undefined): number | undefined {
  const match = /\/projects\/(\d+)(?:\/|$)/u.exec(href ?? '')
  return match?.[1] === undefined ? undefined : Number(match[1])
}

function workPackageRow(baseUrl: string, wp: z.infer<typeof WorkPackage>) {
  const projectId = parseProjectId(wp._links.project?.href)
  return {
    id: wp.id,
    lockVersion: wp.lockVersion,
    subject: wp.subject,
    project: wp._links.project?.title ?? '',
    ...projectId === undefined ? {} : { projectId },
    type: wp._links.type?.title ?? '',
    status: wp._links.status?.title ?? '',
    priority: wp._links.priority?.title ?? '',
    assignee: wp._links.assignee?.title ?? '',
    author: wp._links.author?.title ?? '',
    startDate: wp.startDate ?? '',
    dueDate: wp.dueDate ?? '',
    updated: wp.updatedAt ?? '',
    url: workPackageUrl(baseUrl, wp.id),
  }
}

const openprojectAuth: AuthMethod = {
  id: 'token',
  label: { en: 'API token', zh: 'API 令牌' },
  kind: 'fields',
  fields: [{ key: 'token', label: { en: 'API token', zh: 'API 令牌' }, kind: 'secret' }],
  helpPath: 'my/access_token',
  help: {
    en: 'Open My account › Access tokens in OpenProject, generate an API token, and paste it here.',
    zh: '在 OpenProject 中打开「我的账户 › 访问令牌」，生成 API 令牌并粘贴到这里。',
  },
  authorize: (request, values) => ({
    ...request,
    headers: {
      ...request.headers,
      authorization: `Basic ${Buffer.from(`apikey:${values['token'] ?? ''}`).toString('base64')}`,
    },
  }),
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'projects.list',
    title: { en: 'List projects', zh: '列出项目' },
    description: 'List OpenProject projects visible to the account. Returns project ids, identifiers, names, and active status.',
    effect: 'read',
    input: z.strictObject({
      activeOnly: z.boolean().default(true).describe('Return only active projects when true'),
    }),
    async run({ http, maxItems }, input) {
      const filters = input.activeOnly ? JSON.stringify([{ active: { operator: '=', values: ['t'] } }]) : undefined
      const { items, more } = await http.list(
        body => collectionOf(Project).parse(body)._embedded.elements,
        { path: 'api/v3/projects', query: { filters } },
        PAGES,
        maxItems,
      )
      return {
        more,
        data: items.map(project => ({
          id: project.id,
          identifier: project.identifier,
          name: project.name,
          active: project.active,
          description: clip(project.description?.raw, 200),
          updated: project.updatedAt ?? '',
        })),
      }
    },
  }),
  operation({
    id: 'statuses.list',
    title: { en: 'List statuses', zh: '列出状态' },
    description: 'List available work package statuses in OpenProject. Returns status ids, names, and whether each status is closed.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const body = await http.json(collectionOf(Status), { path: 'api/v3/statuses' })
      const elements = body._embedded.elements
      return {
        more: elements.length > maxItems,
        data: elements.slice(0, maxItems).map(status => ({
          id: status.id,
          name: status.name,
          closed: status.isClosed,
          isDefault: status.isDefault,
        })),
      }
    },
  }),
  operation({
    id: 'work-packages.list',
    title: { en: 'List work packages', zh: '列出工作包' },
    description: 'List OpenProject work packages globally or inside one project, optionally filtered by status or subject words.',
    effect: 'read',
    input: z.strictObject({
      projectId: positiveId.optional().describe('Project id to scope the list; omit for all accessible projects'),
      status: z.enum(['open', 'closed', 'all']).default('open').describe('Filter by open, closed, or all statuses'),
      query: z.string().min(1).optional().describe('Words or id to match against work package subject or id'),
    }),
    async run({ connection, http, maxItems }, input) {
      const filterList: Record<string, { readonly operator: string; readonly values: readonly string[] }>[] = []
      if (input.status === 'open') filterList.push({ status: { operator: 'o', values: [] } })
      else if (input.status === 'closed') filterList.push({ status: { operator: 'c', values: [] } })
      if (input.query !== undefined) filterList.push({ subjectOrId: { operator: '**', values: [input.query] } })
      // Without `filters` the API applies its own default filter, open work packages only; `[]` turns it off.
      const filters = JSON.stringify(filterList)
      const request = input.projectId === undefined
        ? { path: 'api/v3/work_packages', query: { filters } }
        : { path: 'api/v3/projects/{projectId}/work_packages', params: { projectId: input.projectId }, query: { filters } }
      const { items, more } = await http.list(
        body => collectionOf(WorkPackage).parse(body)._embedded.elements,
        request,
        PAGES,
        maxItems,
      )
      return { more, data: items.map(wp => workPackageRow(connection.baseUrl, wp)) }
    },
  }),
  operation({
    id: 'work-packages.read',
    title: { en: 'Read a work package', zh: '读取工作包' },
    description: 'Read one OpenProject work package with its description, lock version, links, and comments.',
    effect: 'read',
    input: z.strictObject({ id: positiveId.describe('Work package id') }),
    async run({ connection, http, maxItems }, input) {
      const params = { id: input.id }
      const wp = await http.json(WorkPackage, { path: 'api/v3/work_packages/{id}', params })
      const activities = await http.json(collectionOf(Activity), { path: 'api/v3/work_packages/{id}/activities', params })
      const comments = activities._embedded.elements.filter(item => (item.comment?.raw ?? '').trim() !== '')
      return {
        url: workPackageUrl(connection.baseUrl, wp.id),
        more: comments.length > maxItems,
        data: {
          ...workPackageRow(connection.baseUrl, wp),
          description: clip(wp.description?.raw, 20_000),
          comments: comments.slice(-maxItems).map(item => ({
            id: item.id,
            author: item._links.user?.title ?? '',
            at: item.createdAt ?? '',
            body: clip(item.comment?.raw),
          })),
        },
      }
    },
  }),
  operation({
    id: 'work-packages.create',
    title: { en: 'Create a work package', zh: '创建工作包' },
    description: 'Create a new work package in an OpenProject project with optional description, type, status, and dates.',
    effect: 'write',
    input: z.strictObject({
      projectId: positiveId.describe('Target project id'),
      subject: z.string().min(1).max(255).describe('Work package subject'),
      description: z.string().default('').describe('Markdown description'),
      typeId: positiveId.optional().describe('Work package type id'),
      statusId: positiveId.optional().describe('Initial status id'),
      startDate: isoDay.optional(),
      dueDate: isoDay.optional(),
    }),
    preview: input => [
      `Create work package in project #${input.projectId}`,
      `Subject: ${input.subject}`,
      ...input.typeId === undefined ? [] : [`Type: #${input.typeId}`],
      ...input.statusId === undefined ? [] : [`Status: #${input.statusId}`],
      ...input.startDate === undefined ? [] : [`Start date: ${input.startDate}`],
      ...input.dueDate === undefined ? [] : [`Due date: ${input.dueDate}`],
      ...input.description === '' ? [] : ['', input.description],
    ].join('\n'),
    async run({ connection, http }, input) {
      const links: Record<string, { readonly href: string }> = {
        project: { href: `/api/v3/projects/${input.projectId}` },
        ...input.typeId === undefined ? {} : { type: { href: `/api/v3/types/${input.typeId}` } },
        ...input.statusId === undefined ? {} : { status: { href: `/api/v3/statuses/${input.statusId}` } },
      }
      const created = await http.json(WorkPackage, {
        method: 'POST',
        path: 'api/v3/work_packages',
        json: {
          subject: input.subject,
          ...input.description === '' ? {} : { description: { format: 'markdown', raw: input.description } },
          ...input.startDate === undefined ? {} : { startDate: input.startDate },
          ...input.dueDate === undefined ? {} : { dueDate: input.dueDate },
          _links: links,
        },
      })
      return { url: workPackageUrl(connection.baseUrl, created.id), data: workPackageRow(connection.baseUrl, created) }
    },
  }),
  operation({
    id: 'work-packages.update',
    title: { en: 'Update a work package', zh: '更新工作包' },
    description: 'Update an OpenProject work package subject, description, status, or due date using optimistic locking.',
    effect: 'write',
    input: z.strictObject({
      id: positiveId.describe('Work package id'),
      lockVersion: z.number().int().nonnegative().optional().describe('Current lockVersion; read automatically when omitted'),
      subject: z.string().min(1).max(255).optional(),
      description: z.string().optional(),
      statusId: positiveId.optional().describe('New status id'),
      dueDate: isoDay.optional(),
    }),
    preview: input => [
      `Update work package #${input.id}`,
      ...input.subject === undefined ? [] : [`Subject: ${input.subject}`],
      ...input.statusId === undefined ? [] : [`Status: #${input.statusId}`],
      ...input.dueDate === undefined ? [] : [`Due date: ${input.dueDate}`],
      ...input.description === undefined ? [] : ['', input.description],
    ].join('\n'),
    async run({ connection, http }, input) {
      const lockVersion = input.lockVersion ?? (await http.json(WorkPackage, {
        path: 'api/v3/work_packages/{id}', params: { id: input.id },
      })).lockVersion
      const updated = await http.json(WorkPackage, {
        method: 'PATCH',
        path: 'api/v3/work_packages/{id}',
        params: { id: input.id },
        json: {
          lockVersion,
          ...input.subject === undefined ? {} : { subject: input.subject },
          ...input.description === undefined ? {} : { description: { format: 'markdown', raw: input.description } },
          ...input.dueDate === undefined ? {} : { dueDate: input.dueDate },
          ...input.statusId === undefined ? {} : { _links: { status: { href: `/api/v3/statuses/${input.statusId}` } } },
        },
      })
      return { url: workPackageUrl(connection.baseUrl, updated.id), data: workPackageRow(connection.baseUrl, updated) }
    },
  }),
  operation({
    id: 'work-packages.comment',
    title: { en: 'Comment on a work package', zh: '评论工作包' },
    description: 'Add a comment to an OpenProject work package activity stream. Returns the new activity id.',
    effect: 'send',
    input: z.strictObject({
      id: positiveId.describe('Work package id'),
      body: z.string().min(1).describe('Comment text'),
    }),
    preview: input => `Comment on OpenProject work package #${input.id}\n\n${input.body}`,
    async run({ connection, http }, input) {
      const activity = await http.json(Activity, {
        method: 'POST',
        path: 'api/v3/work_packages/{id}/activities',
        params: { id: input.id },
        json: { comment: { raw: input.body } },
      })
      return {
        url: `${workPackageUrl(connection.baseUrl, input.id)}#activity-${activity.id}`,
        data: { id: activity.id, workPackageId: input.id, at: activity.createdAt ?? '' },
      }
    },
  }),
  operation({
    id: 'work-packages.delete',
    title: { en: 'Delete a work package', zh: '删除工作包' },
    description: 'Permanently delete an OpenProject work package.',
    effect: 'delete',
    input: z.strictObject({ id: positiveId.describe('Work package id') }),
    preview: input => `Delete OpenProject work package #${input.id}`,
    async run({ http }, input) {
      await http.send({ method: 'DELETE', path: 'api/v3/work_packages/{id}', params: { id: input.id } })
      return { data: { id: input.id, deleted: true } }
    },
  }),
]

const WP_FIELDS = {
  id: { en: 'Work package id', zh: '工作包编号' },
  subject: { en: 'Subject', zh: '主题' },
  project: { en: 'Project', zh: '项目' },
  status: { en: 'Status', zh: '状态' },
  author: { en: 'Author', zh: '作者' },
  url: { en: 'Address', zh: '地址' },
} as const satisfies Record<string, LocalText>

async function pollOpenProject(
  context: AppContext, cursor: string | undefined,
): Promise<{ readonly events: readonly AppEvent[]; readonly cursor: string }> {
  return pollSinceIsoCursor(cursor, async (_sinceIso, sinceMs) => {
    const { items } = await context.http.list(
      body => collectionOf(WorkPackage).parse(body)._embedded.elements,
      { path: 'api/v3/work_packages', query: { filters: '[]', sortBy: JSON.stringify([['updatedAt', 'desc']]) } },
      PAGES,
      200,
    )
    const events: AppEvent[] = []
    for (const wp of items) {
      const updatedMs = wp.updatedAt == null ? Number.NaN : Date.parse(wp.updatedAt)
      const createdMs = wp.createdAt == null ? Number.NaN : Date.parse(wp.createdAt)
      if (Number.isNaN(updatedMs) || updatedMs <= sinceMs) continue
      const isCreated = !Number.isNaN(createdMs) && createdMs > sinceMs
      const author = wp._links.author?.title ?? ''
      const projectId = parseProjectId(wp._links.project?.href)
      const url = workPackageUrl(context.connection.baseUrl, wp.id)
      events.push({
        id: isCreated ? `work-package.created/${wp.id}` : `work-package.updated/${wp.id}/${wp.updatedAt ?? updatedMs}`,
        trigger: isCreated ? 'work-package.created' : 'work-package.updated',
        title: wp.subject,
        subject: `#${wp.id}`,
        url,
        at: isCreated ? createdMs : updatedMs,
        ...author === '' ? {} : { actor: author },
        data: {
          id: wp.id,
          subject: wp.subject,
          project: wp._links.project?.title ?? '',
          ...projectId === undefined ? {} : { projectId },
          status: wp._links.status?.title ?? '',
          author,
          url,
        },
      })
    }
    return events
  })
}

const WORK_PACKAGE_STATE: StateField = {
  field: 'status',
  values: {
    New: { label: { en: 'New', zh: '新建' }, tone: 'active' },
    'In progress': { label: { en: 'In progress', zh: '进行中' }, tone: 'active' },
    'In Progress': { label: { en: 'In progress', zh: '进行中' }, tone: 'active' },
    Resolved: { label: { en: 'Resolved', zh: '已解决' }, tone: 'good' },
    Closed: { label: { en: 'Closed', zh: '已关闭' }, tone: 'neutral' },
    'On hold': { label: { en: 'On hold', zh: '暂停' }, tone: 'warning' },
    Rejected: { label: { en: 'Rejected', zh: '已拒绝' }, tone: 'bad' },
  },
}

const presentation: AppPresentation = {
  accent: '#0770b8',
  views: [
    {
      id: 'work-packages',
      title: { en: 'Open work packages', zh: '未关闭工作包' },
      operation: 'work-packages.list',
      input: { status: 'open' },
      empty: { en: 'No open work packages', zh: '没有未关闭的工作包' },
    },
    {
      id: 'closed',
      title: { en: 'Closed', zh: '已关闭' },
      operation: 'work-packages.list',
      input: { status: 'closed' },
      empty: { en: 'No closed work packages', zh: '没有已关闭的工作包' },
    },
    {
      id: 'projects',
      title: { en: 'Projects', zh: '项目' },
      operation: 'projects.list',
      input: { activeOnly: true },
      empty: { en: 'No active projects', zh: '没有启用中的项目' },
    },
  ],
  results: {
    'projects.list': { kind: 'items', title: 'name', details: ['identifier', 'description'], at: 'updated' },
    'statuses.list': { kind: 'items', title: 'name', details: ['id'] },
    'work-packages.list': {
      kind: 'items',
      title: 'subject',
      details: ['type', 'priority', 'dueDate'],
      state: WORK_PACKAGE_STATE,
      person: 'assignee',
      at: 'updated',
      group: 'project',
      url: 'url',
    },
    'work-packages.read': { kind: 'document', title: 'subject', text: 'description', format: 'markdown', url: 'url' },
  },
  drafts: {
    'work-packages.create': { kind: 'entry', place: 'projectId', title: 'subject', text: 'description', details: ['dueDate'] },
    'work-packages.comment': { kind: 'message', to: ['id'], text: 'body' },
  },
  scope: {
    title: { en: 'Projects', zh: '项目' },
    operation: 'projects.list',
    input: { activeOnly: true },
    value: 'id',
    label: 'name',
    parameter: 'projectId',
  },
}

/** The OpenProject app. */
export const openproject = defineApp({
  id: 'openproject',
  name: 'OpenProject',
  summary: { en: 'Projects, work packages, statuses, and discussions on your OpenProject server', zh: '自有 OpenProject 服务器上的项目、工作包、状态与讨论' },
  family: 'tasks',
  cost: 'free',
  mark: 'openproject',
  server: { kind: 'self-hosted', placeholder: 'https://projects.example.com' },
  auth: [openprojectAuth],
  operations,
  events: {
    triggers: [
      { id: 'work-package.created', title: { en: 'A work package is created', zh: '创建了新工作包' }, fields: { ...WP_FIELDS, projectId: { en: 'Project id', zh: '项目编号' } } },
      { id: 'work-package.updated', title: { en: 'A work package is updated', zh: '工作包已更新' }, fields: { ...WP_FIELDS, projectId: { en: 'Project id', zh: '项目编号' } } },
    ],
    poll: pollOpenProject,
  },
  presentation,
  examples: [
    { en: 'Show open work packages due this week grouped by assignee', zh: '按负责人归类列出本周到期的未关闭工作包' },
    { en: 'Read work package 42 with its activity comments and summarize progress', zh: '读取工作包 42 及其讨论评论并总结进展' },
    { en: 'Create work packages in the Release project from these milestone notes', zh: '根据这些里程碑记录在 Release 项目中创建工作包' },
  ],
  tested: 'API v3 HAL+JSON (documentation of December 2026)',
  async check({ http }) {
    const root = await http.json(Root, { path: 'api/v3' })
    const me = await http.json(User, { path: 'api/v3/users/me' })
    const account = me.login?.trim() || me.name
    return { account, ...root.coreVersion == null ? {} : { version: root.coreVersion } }
  },
})
