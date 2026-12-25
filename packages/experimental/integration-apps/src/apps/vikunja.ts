/** Vikunja: projects, tasks, labels, and webhook events through API v2. */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, hmacMatches, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import type { AppContext, AppEvent, LocalText, OperationDefinition, WebhookDelivery } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { parseWebhookJson, perPageStyle, pollSinceIsoCursor } from './shared.ts'

const PAGES = perPageStyle(50)

const Person = z.object({ id: z.number(), username: z.string(), name: z.string().nullish() })
const Info = z.object({ version: z.string().nullish() })
const Label = z.object({ id: z.number(), title: z.string(), description: z.string().nullish(), hex_color: z.string().nullish() })
const Project = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string().nullish(),
  identifier: z.string().nullish(),
  parent_project_id: z.number().nullish(),
  is_archived: z.boolean().default(false),
  updated: z.string().nullish(),
})
const TaskComment = z.object({
  id: z.number(),
  comment: z.string(),
  author: Person.nullish(),
  created: z.string().nullish(),
})
const Task = z.object({
  id: z.number(),
  project_id: z.number(),
  title: z.string(),
  description: z.string().nullish(),
  done: z.boolean().default(false),
  done_at: z.string().nullish(),
  due_date: z.string().nullish(),
  priority: z.number().default(0),
  percent_done: z.number().nullish(),
  labels: z.array(Label).nullish(),
  assignees: z.array(Person).nullish(),
  created_by: Person.nullish(),
  created: z.string().nullish(),
  updated: z.string().nullish(),
  comments: z.array(TaskComment).nullish(),
})

const pageEnvelope = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item) })

const positiveId = z.number().int().positive()
const isoDate = z.iso.datetime({ offset: true }).describe('ISO 8601 date and time string, such as 2026-12-31T17:00:00Z')

function taskRow(task: z.infer<typeof Task>) {
  return {
    id: task.id,
    projectId: task.project_id,
    title: task.title,
    done: task.done,
    priority: task.priority,
    dueDate: task.due_date ?? '',
    labels: (task.labels ?? []).map(label => label.title),
    assignees: (task.assignees ?? []).map(person => person.username),
    updated: task.updated ?? '',
  }
}

function taskWriteJson(input: {
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly done?: boolean | undefined
  readonly dueDate?: string | undefined
  readonly priority?: number | undefined
}) {
  return {
    ...input.title === undefined ? {} : { title: input.title },
    ...input.description === undefined ? {} : { description: input.description },
    ...input.done === undefined ? {} : { done: input.done },
    ...input.dueDate === undefined ? {} : { due_date: input.dueDate },
    ...input.priority === undefined ? {} : { priority: input.priority },
  }
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'projects.list',
    title: { en: 'List projects', zh: '列出项目' },
    description: 'List Vikunja projects the account can see, optionally filtered by words in the title. Returns project ids, titles, and archive state.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().optional().describe('Words to filter project titles'),
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(
        body => pageEnvelope(Project).parse(body).items,
        { path: 'api/v2/projects', query: { q: input.query } },
        PAGES,
        maxItems,
      )
      return {
        more,
        data: items.map(project => ({
          id: project.id,
          title: project.title,
          identifier: project.identifier ?? '',
          description: clip(project.description, 200),
          archived: project.is_archived,
          parentProjectId: project.parent_project_id ?? null,
        })),
      }
    },
  }),
  operation({
    id: 'tasks.list',
    title: { en: 'List tasks', zh: '列出任务' },
    description: 'List tasks across all projects or inside one project, optionally filtered by search text or a Vikunja filter expression.',
    effect: 'read',
    input: z.strictObject({
      projectId: positiveId.optional().describe('Limit results to this project id; omit to list across all projects'),
      query: z.string().optional().describe('Words to search in task titles and descriptions'),
      filter: z.string().optional().describe('Vikunja filter expression combining conditions with && and || (not and/or), such as done = false && due_date < now+7d'),
    }),
    async run({ http, maxItems }, input) {
      const request = input.projectId === undefined
        ? { path: 'api/v2/tasks', query: { q: input.query, filter: input.filter } }
        : { path: 'api/v2/projects/{projectId}/tasks', params: { projectId: input.projectId }, query: { q: input.query, filter: input.filter } }
      const { items, more } = await http.list(body => pageEnvelope(Task).parse(body).items, request, PAGES, maxItems)
      return { more, data: items.map(taskRow) }
    },
  }),
  operation({
    id: 'tasks.read',
    title: { en: 'Read a task', zh: '读取任务' },
    description: 'Read one task with its full description, labels, assignees, due date, and comments.',
    effect: 'read',
    input: z.strictObject({
      taskId: positiveId.describe('Task id'),
    }),
    async run({ http, maxItems }, input) {
      const task = await http.json(Task, {
        path: 'api/v2/tasks/{taskId}',
        params: { taskId: input.taskId },
        query: { expand: 'comments' },
      })
      const comments = task.comments ?? []
      return {
        more: comments.length > maxItems,
        data: {
          ...taskRow(task),
          description: clip(task.description, 20_000),
          created: task.created ?? '',
          comments: comments.slice(-maxItems).map(item => ({
            id: item.id,
            author: item.author?.username ?? '',
            at: item.created ?? '',
            body: clip(item.comment),
          })),
        },
      }
    },
  }),
  operation({
    id: 'labels.list',
    title: { en: 'List labels', zh: '列出标签' },
    description: 'List task labels available to the account, optionally filtered by search text.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().optional().describe('Words to filter label titles'),
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(
        body => pageEnvelope(Label).parse(body).items,
        { path: 'api/v2/labels', query: { q: input.query } },
        PAGES,
        maxItems,
      )
      return {
        more,
        data: items.map(label => ({
          id: label.id,
          title: label.title,
          description: clip(label.description, 200),
          color: label.hex_color ?? '',
        })),
      }
    },
  }),
  operation({
    id: 'projects.create',
    title: { en: 'Create a project', zh: '创建项目' },
    description: 'Create a new Vikunja project with a title and optional description or parent project.',
    effect: 'write',
    input: z.strictObject({
      title: z.string().min(1).max(250).describe('Project title'),
      description: z.string().default('').describe('Project description'),
      parentProjectId: positiveId.optional().describe('Optional parent project id'),
    }),
    preview: input => [
      `Create Vikunja project "${input.title}"`,
      ...input.parentProjectId === undefined ? [] : [`Parent project: #${input.parentProjectId}`],
      ...input.description === '' ? [] : ['', input.description],
    ].join('\n'),
    async run({ http }, input) {
      const project = await http.json(Project, {
        method: 'POST',
        path: 'api/v2/projects',
        json: {
          title: input.title,
          description: input.description,
          ...input.parentProjectId === undefined ? {} : { parent_project_id: input.parentProjectId },
        },
      })
      return { data: { id: project.id, title: project.title } }
    },
  }),
  operation({
    id: 'tasks.create',
    title: { en: 'Create a task', zh: '创建任务' },
    description: 'Create a new task inside a Vikunja project with optional description, due date, and priority.',
    effect: 'write',
    input: z.strictObject({
      projectId: positiveId.describe('Project id to create the task in'),
      title: z.string().min(1).max(500).describe('Task title'),
      description: z.string().default('').describe('Task description'),
      dueDate: isoDate.optional(),
      priority: z.number().int().min(0).max(5).optional().describe('Priority from 0 (unset) to 5 (urgent)'),
    }),
    preview: input => [
      `Create task in project #${input.projectId}`,
      `Title: ${input.title}`,
      ...input.dueDate === undefined ? [] : [`Due: ${input.dueDate}`],
      ...input.priority === undefined ? [] : [`Priority: ${input.priority}`],
      ...input.description === '' ? [] : ['', input.description],
    ].join('\n'),
    async run({ http }, input) {
      const task = await http.json(Task, {
        method: 'POST',
        path: 'api/v2/projects/{projectId}/tasks',
        params: { projectId: input.projectId },
        json: taskWriteJson(input),
      })
      return { data: taskRow(task) }
    },
  }),
  operation({
    id: 'tasks.update',
    title: { en: 'Update a task', zh: '更新任务' },
    description: 'Update one or more fields of an existing Vikunja task such as title, description, done status, due date, or priority.',
    effect: 'write',
    input: z.strictObject({
      taskId: positiveId.describe('Task id'),
      title: z.string().min(1).max(500).optional(),
      description: z.string().optional(),
      done: z.boolean().optional().describe('Mark the task done or not done'),
      dueDate: isoDate.optional(),
      priority: z.number().int().min(0).max(5).optional().describe('Priority from 0 (unset) to 5 (urgent)'),
    }),
    preview: input => [
      `Update task #${input.taskId}`,
      ...input.title === undefined ? [] : [`Title: ${input.title}`],
      ...input.done === undefined ? [] : [`Done: ${input.done ? 'yes' : 'no'}`],
      ...input.dueDate === undefined ? [] : [`Due: ${input.dueDate}`],
      ...input.priority === undefined ? [] : [`Priority: ${input.priority}`],
      ...input.description === undefined ? [] : ['', input.description],
    ].join('\n'),
    async run({ http }, input) {
      const task = await http.json(Task, {
        method: 'PATCH',
        path: 'api/v2/tasks/{taskId}',
        params: { taskId: input.taskId },
        json: taskWriteJson(input),
      })
      return { data: taskRow(task) }
    },
  }),
  operation({
    id: 'tasks.comment',
    title: { en: 'Comment on a task', zh: '评论任务' },
    description: 'Add a comment to a Vikunja task. Returns the created comment id, author, timestamp, and text.',
    effect: 'send',
    input: z.strictObject({
      taskId: positiveId.describe('Task id'),
      comment: z.string().min(1).describe('Comment text'),
    }),
    preview: input => `Comment on Vikunja task #${input.taskId}\n\n${input.comment}`,
    async run({ http }, input) {
      const created = await http.json(TaskComment, {
        method: 'POST',
        path: 'api/v2/tasks/{taskId}/comments',
        params: { taskId: input.taskId },
        json: { comment: input.comment },
      })
      return {
        data: {
          id: created.id,
          taskId: input.taskId,
          author: created.author?.username ?? '',
          at: created.created ?? '',
          comment: clip(created.comment),
        },
      }
    },
  }),
  operation({
    id: 'tasks.delete',
    title: { en: 'Move task to trash', zh: '将任务移入回收站' },
    description: 'Move a Vikunja task to the trash by id; trashed tasks can be restored for 30 days before permanent deletion.',
    effect: 'write',
    input: z.strictObject({ taskId: positiveId.describe('Task id') }),
    preview: input => `Move Vikunja task #${input.taskId} to the trash (kept for 30 days)`,
    async run({ http }, input) {
      await http.send({ method: 'DELETE', path: 'api/v2/tasks/{taskId}', params: { taskId: input.taskId } })
      return { data: { id: input.taskId, deleted: true } }
    },
  }),
]

const TASK_FIELDS = {
  taskId: { en: 'Task id', zh: '任务编号' },
  projectId: { en: 'Project id', zh: '项目编号' },
  title: { en: 'Title', zh: '标题' },
  done: { en: 'Done', zh: '已完成' },
  dueDate: { en: 'Due date', zh: '截止时间' },
  actor: { en: 'Actor', zh: '操作者' },
} as const satisfies Record<string, LocalText>

const WebhookPayload = z.object({
  event_name: z.string(),
  time: z.string().nullish(),
  data: z.object({
    task: Task.nullish(),
    comment: TaskComment.nullish(),
    doer: Person.nullish(),
  }).nullish(),
})

function taskCreatedEvent(task: z.infer<typeof Task>, actor: string, at: number): AppEvent {
  return {
    id: `task.created/${task.id}`,
    trigger: 'task.created',
    title: task.title,
    subject: `#${task.id}`,
    at,
    ...actor === '' ? {} : { actor },
    data: {
      taskId: task.id,
      projectId: task.project_id,
      title: task.title,
      done: task.done,
      dueDate: task.due_date ?? '',
      actor,
    },
  }
}

function readWebhook(delivery: WebhookDelivery): readonly AppEvent[] {
  const payload = parseWebhookJson(WebhookPayload, delivery)
  const task = payload.data?.task
  const actor = payload.data?.doer?.username ?? task?.created_by?.username ?? ''
  const at = payload.time == null ? Date.now() : Date.parse(payload.time)
  const timestamp = Number.isNaN(at) ? Date.now() : at
  if (payload.event_name === 'task.created' && task != null) return [taskCreatedEvent(task, actor, timestamp)]
  if (payload.event_name === 'task.updated' && task != null) {
    return [{
      id: `task.updated/${task.id}/${payload.time ?? timestamp}`,
      trigger: 'task.updated',
      title: task.title,
      subject: `#${task.id}`,
      at: timestamp,
      ...actor === '' ? {} : { actor },
      data: {
        taskId: task.id,
        projectId: task.project_id,
        title: task.title,
        done: task.done,
        dueDate: task.due_date ?? '',
        actor,
      },
    }]
  }
  const comment = payload.data?.comment
  if (payload.event_name === 'task.comment.created' && task != null && comment != null) {
    const commentActor = payload.data?.doer?.username ?? comment.author?.username ?? ''
    return [{
      id: `task.comment.created/${comment.id}`,
      trigger: 'task.comment.created',
      title: task.title,
      subject: `#${task.id}`,
      at: timestamp,
      ...commentActor === '' ? {} : { actor: commentActor },
      data: {
        taskId: task.id,
        projectId: task.project_id,
        title: task.title,
        done: task.done,
        dueDate: task.due_date ?? '',
        actor: commentActor,
        commentId: comment.id,
        comment: clip(comment.comment),
      },
    }]
  }
  return []
}

async function pollVikunja(
  context: AppContext, cursor: string | undefined,
): Promise<{ readonly events: readonly AppEvent[]; readonly cursor: string }> {
  return pollSinceIsoCursor(cursor, async (_sinceIso, sinceMs) => {
    const { items } = await context.http.list(
      body => pageEnvelope(Task).parse(body).items,
      { path: 'api/v2/tasks', query: { sort_by: 'created', order_by: 'desc' } },
      PAGES,
      200,
    )
    const events: AppEvent[] = []
    for (const task of items) {
      const createdAt = task.created == null ? Number.NaN : Date.parse(task.created)
      if (Number.isNaN(createdAt) || createdAt <= sinceMs) continue
      events.push(taskCreatedEvent(task, task.created_by?.username ?? '', createdAt))
    }
    return events
  })
}

const TASK_DONE_STATE: StateField = {
  field: 'done',
  values: {
    false: { label: { en: 'Open', zh: '未完成' }, tone: 'active' },
    true: { label: { en: 'Done', zh: '已完成' }, tone: 'good' },
  },
}

const COMPLETE_TASK_ACTION = {
  operation: 'tasks.update',
  label: { en: 'Complete', zh: '完成' },
  input: { taskId: '{{id}}', done: true },
} as const

const presentation: AppPresentation = {
  accent: '#196aff',
  views: [
    {
      id: 'open',
      title: { en: 'Open tasks', zh: '未完成任务' },
      operation: 'tasks.list',
      input: { filter: 'done = false' },
      empty: { en: 'No open tasks', zh: '没有未完成的任务' },
      action: COMPLETE_TASK_ACTION,
    },
    {
      id: 'upcoming',
      title: { en: 'Upcoming', zh: '即将到期' },
      operation: 'tasks.list',
      input: { filter: 'done = false && due_date < now+7d' },
      empty: { en: 'Nothing due in the next 7 days', zh: '未来 7 天没有到期任务' },
      action: COMPLETE_TASK_ACTION,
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
    'projects.list': { kind: 'items', title: 'title', details: ['identifier', 'description'] },
    'tasks.list': {
      kind: 'items',
      title: 'title',
      details: ['dueDate'],
      state: TASK_DONE_STATE,
      person: 'assignees',
      at: 'updated',
      tags: 'labels',
    },
    'tasks.read': { kind: 'document', title: 'title', text: 'description', format: 'markdown' },
    'labels.list': { kind: 'items', title: 'title', details: ['color', 'description'] },
  },
  drafts: {
    'projects.create': { kind: 'entry', title: 'title', text: 'description' },
    'tasks.create': { kind: 'entry', place: 'projectId', title: 'title', text: 'description', details: ['dueDate', 'priority'] },
    'tasks.comment': { kind: 'message', to: ['taskId'], text: 'comment' },
  },
  scope: {
    title: { en: 'Projects', zh: '项目' },
    operation: 'projects.list',
    input: {},
    value: 'id',
    label: 'title',
    parameter: 'projectId',
  },
}

/** The Vikunja app. */
export const vikunja = defineApp({
  id: 'vikunja',
  name: 'Vikunja',
  summary: { en: 'Tasks, projects, and labels on your own Vikunja server', zh: '自有 Vikunja 服务器上的任务、项目与标签' },
  family: 'tasks',
  cost: 'free',
  mark: 'vikunja',
  server: { kind: 'self-hosted', placeholder: 'https://tasks.example.com' },
  auth: [tokenAuth({
    helpPath: 'settings/api-tokens',
    scopes: ['projects', 'tasks', 'labels', 'tasks_comments', 'other: user'],
    help: {
      en: 'Open Settings › API Tokens on your Vikunja server, create a token with the permissions projects, tasks, labels, tasks_comments, and "other: user" (for the account name), and paste it here.',
      zh: '在 Vikunja 服务器上打开「设置 › API 令牌」，创建包含 projects、tasks、labels、tasks_comments 和 "other: user"（账户名称）权限的令牌并粘贴到这里。',
    },
  })],
  operations,
  events: {
    triggers: [
      { id: 'task.created', title: { en: 'A task is created', zh: '创建了新任务' }, fields: TASK_FIELDS },
      { id: 'task.updated', title: { en: 'A task is updated', zh: '任务已更新' }, fields: TASK_FIELDS, deliveryOnly: true },
      {
        id: 'task.comment.created',
        title: { en: 'A task comment is added', zh: '任务有新评论' },
        fields: { ...TASK_FIELDS, commentId: { en: 'Comment id', zh: '评论编号' }, comment: { en: 'Comment', zh: '评论内容' } },
        deliveryOnly: true,
      },
    ],
    poll: pollVikunja,
    webhook: {
      setup: {
        en: 'Open a project or user webhook settings in Vikunja, add the target address and secret, and choose task events.',
        zh: '在 Vikunja 中打开项目或用户的 Web 钩子设置，填入目标地址和密钥，并勾选任务事件。',
      },
      verify: (delivery, secret) => hmacMatches(delivery.body, secret, delivery.headers['x-vikunja-signature']),
      read: readWebhook,
    },
  },
  presentation,
  examples: [
    { en: 'Plan my week from the tasks that are due soon', zh: '根据即将到期的任务规划我这一周的安排' },
    { en: 'Turn our discussion into tasks with due dates in the Launch project', zh: '把刚才的讨论整理成带截止时间的任务，放进 Launch 项目' },
    { en: 'Find overdue high-priority tasks across my projects and group them by project', zh: '找出各项目里已逾期的高优先级任务，并按项目归类' },
  ],
  tested: 'Vikunja 2.9.1',
  async check({ http }) {
    const user = await http.json(Person, { path: 'api/v2/user' })
    const info = await http.json(Info, { path: 'api/v2/info' })
    return { account: user.username, ...info.version == null ? {} : { version: info.version } }
  },
})
