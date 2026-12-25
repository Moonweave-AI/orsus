/**
 * GitLab: projects, issues, merge requests, and repository files through REST API v4.
 * @module
 */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation, secretMatches, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppEvent, EventSource, LocalText, OperationDefinition, WebhookDelivery,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { commentAddedEvent, parseWebhookJson, perPageStyle } from './shared.ts'

const PAGES = perPageStyle(50)

const Person = z.object({ username: z.string() })
const References = z.object({ full: z.string() })
const Project = z.object({
  path_with_namespace: z.string(),
  description: z.string().nullish(),
  visibility: z.string().nullish(),
  default_branch: z.string().nullish(),
  open_issues_count: z.number().nullish(),
  web_url: z.string(),
})
const MemberProject = Project.pick({ path_with_namespace: true }).extend({ last_activity_at: z.string().nullish() })
const Issue = z.object({
  iid: z.number(),
  title: z.string(),
  description: z.string().nullish(),
  state: z.string(),
  web_url: z.string(),
  author: Person.nullish(),
  labels: z.array(z.string()).nullish(),
  assignees: z.array(Person).nullish(),
  user_notes_count: z.number().default(0),
  created_at: z.string(),
  updated_at: z.string(),
  references: References.nullish(),
})
const Note = z.object({
  id: z.number(),
  body: z.string(),
  author: Person.nullish(),
  created_at: z.string(),
  system: z.boolean().default(false),
})
const MergeRequest = Issue.extend({
  draft: z.boolean().default(false),
  source_branch: z.string(),
  target_branch: z.string(),
  sha: z.string().nullish(),
})
const MergeDiff = z.object({
  old_path: z.string(),
  new_path: z.string(),
  diff: z.string(),
})
const RepoFile = z.object({
  file_path: z.string(),
  size: z.number(),
  encoding: z.string().nullish(),
  content: z.string().nullish(),
})

const project = z.string()
  .regex(/^[\w.-]+(?:\/[\w.-]+)+$/u)
  .refine(value => !value.split('/').some(part => part === '.' || part === '..'), 'Project path cannot contain dot segments')
  .describe('Project path as group/name or group/subgroup/name')
const iid = z.number().int().positive().describe('Project-scoped issue or merge request number')

function projectFromReference(full: string | undefined, separator: '#' | '!'): string | undefined {
  if (full === undefined) return undefined
  const index = full.lastIndexOf(separator)
  return index > 0 ? full.slice(0, index) : undefined
}

const issueRow = (item: z.infer<typeof Issue>, fallbackProject?: string) => ({
  iid: item.iid,
  project: projectFromReference(item.references?.full, '#') ?? fallbackProject ?? '',
  title: item.title,
  state: item.state,
  author: item.author?.username ?? '',
  labels: item.labels ?? [],
  assignees: (item.assignees ?? []).map(person => person.username),
  comments: item.user_notes_count,
  updated: item.updated_at,
  url: item.web_url,
})

const mergeRequestRow = (item: z.infer<typeof MergeRequest>, fallbackProject?: string) => ({
  ...issueRow(item, fallbackProject),
  project: projectFromReference(item.references?.full, '!') ?? fallbackProject ?? '',
  draft: item.draft,
  from: item.source_branch,
  into: item.target_branch,
  head: item.sha ?? '',
})

function parseTimestamp(value: string): number {
  const normalized = value.includes('T') ? value : value.replace(' ', 'T').replace(/ UTC$/u, 'Z')
  return Date.parse(normalized)
}

function openedEvent(
  kind: 'issue' | 'merge-request',
  projectPath: string,
  number: number,
  title: string,
  url: string,
  createdAt: string,
  author: string,
): AppEvent {
  const separator = kind === 'issue' ? '#' : '!'
  const subject = `${projectPath}${separator}${number}`
  return {
    id: `${kind}.opened/${subject}`,
    trigger: `${kind}.opened`,
    title,
    subject,
    url,
    at: parseTimestamp(createdAt),
    ...author === '' ? {} : { actor: author },
    data: { project: projectPath, iid: number, title, author, url },
  }
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'projects.search',
    title: { en: 'Find projects', zh: '查找项目' },
    description: 'Search GitLab projects visible to the account by name or path. Returns path, description, visibility, default branch, and open issue count.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().default('').describe('Words in the project name or path; empty lists accessible projects'),
      membership: z.boolean().default(true).describe('Limit to projects the account is a member of'),
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(body => z.array(Project).parse(body), {
        path: 'api/v4/projects',
        query: {
          search: input.query === '' ? undefined : input.query,
          membership: input.membership ? true : undefined,
          order_by: 'last_activity_at',
          sort: 'desc',
        },
      }, PAGES, maxItems)
      return {
        more,
        data: items.map(item => ({
          project: item.path_with_namespace,
          description: clip(item.description, 200),
          visibility: item.visibility ?? '',
          defaultBranch: item.default_branch ?? '',
          openIssues: item.open_issues_count ?? 0,
          url: item.web_url,
        })),
      }
    },
  }),
  operation({
    id: 'issues.list',
    title: { en: 'List issues', zh: '列出议题' },
    description: 'List issues of one GitLab project or across the account, optionally filtered by state, scope, search words, and labels.',
    effect: 'read',
    input: z.strictObject({
      project: project.optional().describe('Project path as group/name; omit to list issues across the account'),
      state: z.enum(['opened', 'closed', 'all']).default('opened').describe('Issue state filter'),
      scope: z.enum(['assigned_to_me', 'created_by_me', 'all']).optional().describe('Relationship filter; defaults to assigned_to_me when project is omitted'),
      query: z.string().optional().describe('Words in title or description'),
      labels: z.array(z.string()).optional().describe('Label names that must all match'),
    }),
    async run({ http, maxItems }, input) {
      const request = input.project === undefined
        ? {
          path: 'api/v4/issues',
          query: { scope: input.scope ?? 'assigned_to_me', state: input.state, search: input.query, labels: input.labels?.join(',') },
        }
        : {
          path: 'api/v4/projects/{project}/issues',
          params: { project: input.project },
          query: { state: input.state, scope: input.scope, search: input.query, labels: input.labels?.join(',') },
        }
      const { items, more } = await http.list(body => z.array(Issue).parse(body), request, PAGES, maxItems)
      return { more, data: items.map(item => issueRow(item, input.project)) }
    },
  }),
  operation({
    id: 'issues.read',
    title: { en: 'Read an issue', zh: '阅读议题' },
    description: 'Read one GitLab issue with its description and discussion comments.',
    effect: 'read',
    input: z.strictObject({ project, iid }),
    async run({ http, maxItems }, input) {
      const params = { project: input.project, iid: input.iid }
      const issue = await http.json(Issue, { path: 'api/v4/projects/{project}/issues/{iid}', params })
      const { items: notes, more } = await http.list(body => z.array(Note).parse(body), {
        path: 'api/v4/projects/{project}/issues/{iid}/notes',
        params,
        query: { sort: 'asc' },
      }, PAGES, maxItems)
      return {
        url: issue.web_url,
        more,
        data: {
          ...issueRow(issue, input.project),
          description: clip(issue.description, 20_000),
          discussion: notes.filter(note => !note.system).map(note => ({
            author: note.author?.username ?? '',
            at: note.created_at,
            body: clip(note.body),
          })),
        },
      }
    },
  }),
  operation({
    id: 'issues.create',
    title: { en: 'Open an issue', zh: '新建议题' },
    description: 'Create a new issue in a GitLab project with title, optional description, and optional labels.',
    effect: 'send',
    input: z.strictObject({
      project,
      title: z.string().min(1).max(255),
      description: z.string().default(''),
      labels: z.array(z.string().min(1)).optional().describe('Labels to apply'),
    }),
    preview(input) {
      const lines = [`Open an issue in ${input.project}`, `Title: ${input.title}`]
      if (input.labels !== undefined && input.labels.length > 0) lines.push(`Labels: ${input.labels.join(', ')}`)
      if (input.description !== '') lines.push('', input.description)
      return lines.join('\n')
    },
    async run({ http }, input) {
      const issue = await http.json(Issue, {
        method: 'POST',
        path: 'api/v4/projects/{project}/issues',
        params: { project: input.project },
        json: {
          title: input.title,
          description: input.description,
          ...input.labels === undefined ? {} : { labels: input.labels.join(',') },
        },
      })
      return { url: issue.web_url, data: { iid: issue.iid, url: issue.web_url } }
    },
  }),
  operation({
    id: 'issues.comment',
    title: { en: 'Comment on an issue', zh: '评论议题' },
    description: 'Post a comment note on a GitLab issue.',
    effect: 'send',
    input: z.strictObject({ project, iid, body: z.string().min(1) }),
    preview: input => `Comment on ${input.project}#${input.iid}\n\n${input.body}`,
    async run({ http }, input) {
      const note = await http.json(Note, {
        method: 'POST',
        path: 'api/v4/projects/{project}/issues/{iid}/notes',
        params: { project: input.project, iid: input.iid },
        json: { body: input.body },
      })
      return { data: { note: note.id, at: note.created_at } }
    },
  }),
  operation({
    id: 'issues.set-state',
    title: { en: 'Close or reopen an issue', zh: '关闭或重开议题' },
    description: 'Close or reopen a GitLab issue.',
    effect: 'write',
    input: z.strictObject({ project, iid, state: z.enum(['opened', 'closed']) }),
    preview: input => `${input.state === 'closed' ? 'Close' : 'Reopen'} ${input.project}#${input.iid}`,
    async run({ http }, input) {
      const issue = await http.json(Issue, {
        method: 'PUT',
        path: 'api/v4/projects/{project}/issues/{iid}',
        params: { project: input.project, iid: input.iid },
        json: { state_event: input.state === 'closed' ? 'close' : 'reopen' },
      })
      return { url: issue.web_url, data: { iid: issue.iid, state: issue.state } }
    },
  }),
  operation({
    id: 'merge-requests.list',
    title: { en: 'List merge requests', zh: '列出合并请求' },
    description: 'List merge requests of one GitLab project or across the account with source and target branches, author, and state.',
    effect: 'read',
    input: z.strictObject({
      project: project.optional().describe('Project path as group/name; omit to list merge requests across the account'),
      state: z.enum(['opened', 'closed', 'merged', 'all']).default('opened').describe('Merge request state filter'),
      scope: z.enum(['assigned_to_me', 'created_by_me', 'reviews_for_me', 'all']).optional()
        .describe('Relationship filter; defaults to all when project is omitted'),
    }),
    async run({ http, maxItems }, input) {
      const request = input.project === undefined
        ? {
          path: 'api/v4/merge_requests',
          query: { scope: input.scope ?? 'all', state: input.state, order_by: 'updated_at', sort: 'desc' },
        }
        : {
          path: 'api/v4/projects/{project}/merge_requests',
          params: { project: input.project },
          query: { state: input.state, scope: input.scope, order_by: 'updated_at', sort: 'desc' },
        }
      const { items, more } = await http.list(body => z.array(MergeRequest).parse(body), request, PAGES, maxItems)
      return { more, data: items.map(item => mergeRequestRow(item, input.project)) }
    },
  }),
  operation({
    id: 'merge-requests.read',
    title: { en: 'Read a merge request', zh: '阅读合并请求' },
    description: 'Read one GitLab merge request with its description and unified file diffs.',
    effect: 'read',
    input: z.strictObject({ project, iid }),
    async run({ http }, input) {
      const params = { project: input.project, iid: input.iid }
      const mr = await http.json(MergeRequest, { path: 'api/v4/projects/{project}/merge_requests/{iid}', params })
      const { items: diffs, more } = await http.list(body => z.array(MergeDiff).parse(body), {
        path: 'api/v4/projects/{project}/merge_requests/{iid}/diffs',
        params,
        query: { unidiff: true },
      }, PAGES, 100)
      const patch = diffs.map(item => `--- ${item.old_path}\n+++ ${item.new_path}\n${item.diff}`).join('\n')
      return {
        url: mr.web_url,
        more,
        data: { ...mergeRequestRow(mr, input.project), description: clip(mr.description, 20_000), patch: clip(patch, 60_000) },
      }
    },
  }),
  operation({
    id: 'merge-requests.comment',
    title: { en: 'Comment on a merge request', zh: '评论合并请求' },
    description: 'Post a comment note on a GitLab merge request.',
    effect: 'send',
    input: z.strictObject({ project, iid, body: z.string().min(1) }),
    preview: input => `Comment on ${input.project}!${input.iid}\n\n${input.body}`,
    async run({ http }, input) {
      const note = await http.json(Note, {
        method: 'POST',
        path: 'api/v4/projects/{project}/merge_requests/{iid}/notes',
        params: { project: input.project, iid: input.iid },
        json: { body: input.body },
      })
      return { data: { note: note.id, at: note.created_at } }
    },
  }),
  operation({
    id: 'merge-requests.merge',
    title: { en: 'Merge a merge request', zh: '合并合并请求' },
    description: 'Merge an open GitLab merge request at an expected head commit SHA, optionally squashing commits.',
    effect: 'write',
    input: z.strictObject({
      project,
      iid,
      sha: z.string().min(1).describe('Expected head commit SHA'),
      squash: z.boolean().default(false).describe('Squash commits into a single commit'),
      message: z.string().optional().describe('Optional merge or squash commit message'),
    }),
    preview(input) {
      const mode = input.squash ? 'squash' : 'merge'
      const lines = [`Merge ${input.project}!${input.iid} (${mode}) at ${input.sha}`]
      if (input.message !== undefined && input.message !== '') lines.push('', input.message)
      return lines.join('\n')
    },
    async run({ http }, input) {
      const merged = await http.json(MergeRequest.extend({
        merge_commit_sha: z.string().nullish(),
        squash_commit_sha: z.string().nullish(),
      }), {
        method: 'PUT',
        path: 'api/v4/projects/{project}/merge_requests/{iid}/merge',
        params: { project: input.project, iid: input.iid },
        json: {
          sha: input.sha,
          squash: input.squash,
          ...input.message === undefined
            ? {}
            : input.squash
              ? { squash_commit_message: input.message }
              : { merge_commit_message: input.message },
        },
      })
      return {
        url: merged.web_url,
        data: {
          iid: merged.iid,
          state: merged.state,
          sha: merged.merge_commit_sha ?? merged.squash_commit_sha ?? '',
        },
      }
    },
  }),
  operation({
    id: 'files.read',
    title: { en: 'Read a file', zh: '读取文件' },
    description: 'Read one text file from a GitLab project repository at a branch, tag, or commit.',
    effect: 'read',
    input: z.strictObject({
      project,
      path: z.string()
        .min(1)
        .refine(value => !value.split('/').some(part => part === '.' || part === '..'), 'File path cannot contain dot segments')
        .describe('File path inside the repository'),
      ref: z.string().min(1).default('HEAD').describe('Branch, tag, or commit; defaults to HEAD'),
    }),
    async run({ http }, input) {
      const file = await http.json(RepoFile, {
        path: 'api/v4/projects/{project}/repository/files/{filePath}',
        params: { project: input.project, filePath: input.path },
        query: { ref: input.ref },
      })
      if (file.encoding !== 'base64') {
        throw new IntegrationError(`"${input.path}" is not a readable file`, 'INTEGRATION_INVALID_INPUT')
      }
      return {
        data: {
          path: file.file_path,
          size: file.size,
          text: clip(Buffer.from(file.content ?? '', 'base64').toString('utf8'), 60_000),
        },
      }
    },
  }),
]

const FIELDS = {
  project: { en: 'Project', zh: '项目' },
  iid: { en: 'Number', zh: '编号' },
  title: { en: 'Title', zh: '标题' },
  author: { en: 'Author', zh: '作者' },
  url: { en: 'Address', zh: '地址' },
} as const satisfies Record<string, LocalText>

const WebhookBody = z.object({
  object_kind: z.string(),
  user: Person.nullish(),
  project: z.object({ path_with_namespace: z.string() }).nullish(),
  object_attributes: z.object({
    id: z.number().nullish(),
    iid: z.number().nullish(),
    title: z.string().nullish(),
    url: z.string().nullish(),
    created_at: z.string().nullish(),
    action: z.string().nullish(),
    note: z.string().nullish(),
    noteable_type: z.string().nullish(),
  }).nullish(),
  issue: z.object({ iid: z.number(), title: z.string() }).nullish(),
  merge_request: z.object({ iid: z.number(), title: z.string() }).nullish(),
})

function readDelivery(delivery: WebhookDelivery): readonly AppEvent[] {
  const body = parseWebhookJson(WebhookBody, delivery)
  const projectPath = body.project?.path_with_namespace
  const attributes = body.object_attributes
  if (projectPath === undefined || attributes == null) return []
  const author = body.user?.username ?? ''

  if (body.object_kind === 'issue' && attributes.action === 'open' && attributes.iid != null && attributes.title != null && attributes.created_at != null) {
    return [openedEvent('issue', projectPath, attributes.iid, attributes.title, attributes.url ?? '', attributes.created_at, author)]
  }
  if (
    body.object_kind === 'merge_request'
    && attributes.action === 'open'
    && attributes.iid != null
    && attributes.title != null
    && attributes.created_at != null
  ) {
    return [openedEvent('merge-request', projectPath, attributes.iid, attributes.title, attributes.url ?? '', attributes.created_at, author)]
  }
  if (body.object_kind === 'note' && attributes.id != null && attributes.note != null && attributes.created_at != null) {
    const target = attributes.noteable_type === 'Issue' && body.issue != null
      ? { iid: body.issue.iid, title: body.issue.title, subject: `${projectPath}#${body.issue.iid}` }
      : attributes.noteable_type === 'MergeRequest' && body.merge_request != null
        ? { iid: body.merge_request.iid, title: body.merge_request.title, subject: `${projectPath}!${body.merge_request.iid}` }
        : undefined
    if (target === undefined) return []
    const url = attributes.url ?? ''
    return [commentAddedEvent(
      attributes.id,
      { title: target.title, subject: target.subject, ...url === '' ? {} : { url } },
      {
        author,
        at: parseTimestamp(attributes.created_at),
        data: { project: projectPath, iid: target.iid, title: target.title, author, url, text: clip(attributes.note) },
      },
    )]
  }
  return []
}

/** Projects asked for new issues and merge requests in one poll; the others wait for the next one. */
const POLLED_PROJECTS = 20
const MEMBER_PROJECTS = 200
/** GitLab raises a project's `last_activity_at` at most once an hour. */
const ACTIVITY_LAG_MS = 2 * 3_600_000

const PollState = z.object({
  /** Items created before this belong to no project not yet listed under `projects`. */
  floor: z.string(),
  projects: z.record(z.string(), z.object({ issues: z.string(), mergeRequests: z.string(), checked: z.string() })),
})

/** Read the stored cursor; a bare timestamp is the floor of every project. */
function pollState(cursor: string): z.infer<typeof PollState> {
  if (!cursor.startsWith('{')) return { floor: cursor, projects: {} }
  return PollState.parse(JSON.parse(cursor))
}

/** Items of one project list created after the mark, oldest first, and the mark to continue from. */
async function createdAfter<T extends z.infer<typeof Issue>>(
  context: AppContext,
  schema: z.ZodType<T>,
  resource: 'issues' | 'merge_requests',
  project: string,
  mark: string,
): Promise<{ readonly items: readonly T[]; readonly mark: string; readonly more: boolean }> {
  let listed: { readonly items: readonly T[]; readonly more: boolean }
  try {
    listed = await context.http.list(body => z.array(schema).parse(body), {
      path: `api/v4/projects/{project}/${resource}`,
      params: { project },
      query: { scope: 'all', created_after: mark, order_by: 'created_at', sort: 'asc' },
    }, PAGES, 100)
  } catch (error: unknown) {
    // A project can switch issues or merge requests off, or hide them from this member.
    if (!(error instanceof IntegrationError) || (error.problem !== 'forbidden' && error.problem !== 'not-found')) throw error
    return { items: [], mark, more: false }
  }
  const items = listed.items.filter(item => Date.parse(item.created_at) > Date.parse(mark))
  return { items, mark: items.at(-1)?.created_at ?? mark, more: listed.more }
}

/**
 * Report issues and merge requests opened in the member projects. Each project keeps its own marks, so a project
 * left for a later poll loses nothing and no item is reported twice.
 */
async function pollOpened(
  context: AppContext, cursor: string | undefined,
): Promise<{ readonly events: readonly AppEvent[]; readonly cursor: string }> {
  const now = new Date().toISOString()
  if (cursor === undefined) return { events: [], cursor: JSON.stringify({ floor: now, projects: {} }) }
  const state = pollState(cursor)
  const { items: projects } = await context.http.list(body => z.array(MemberProject).parse(body), {
    path: 'api/v4/projects',
    query: { membership: true, order_by: 'last_activity_at', sort: 'desc' },
  }, PAGES, MEMBER_PROJECTS)
  const checkedAt = (path: string): number => Date.parse(state.projects[path]?.checked ?? state.floor)
  const due = projects
    .filter(item => item.last_activity_at == null
      || Date.parse(item.last_activity_at) > checkedAt(item.path_with_namespace) - ACTIVITY_LAG_MS)
    .map(item => item.path_with_namespace)
    .sort((left, right) => checkedAt(left) - checkedAt(right))

  const events: AppEvent[] = []
  const next = { floor: state.floor, projects: { ...state.projects } }
  for (const path of due.slice(0, POLLED_PROJECTS)) {
    const prior = state.projects[path] ?? { issues: state.floor, mergeRequests: state.floor, checked: state.floor }
    const [issues, mergeRequests] = await Promise.all([
      createdAfter(context, Issue, 'issues', path, prior.issues),
      createdAfter(context, MergeRequest, 'merge_requests', path, prior.mergeRequests),
    ])
    for (const item of issues.items) {
      events.push(openedEvent('issue', path, item.iid, item.title, item.web_url, item.created_at, item.author?.username ?? ''))
    }
    for (const item of mergeRequests.items) {
      events.push(openedEvent('merge-request', path, item.iid, item.title, item.web_url, item.created_at, item.author?.username ?? ''))
    }
    next.projects[path] = {
      issues: issues.mark,
      mergeRequests: mergeRequests.mark,
      // A truncated list keeps the project due.
      checked: issues.more || mergeRequests.more ? prior.checked : now,
    }
  }
  // The floor advances only when no project was left out, and stays behind the activity delay.
  if (due.length <= POLLED_PROJECTS) {
    next.floor = new Date(Math.max(Date.parse(state.floor), Date.parse(now) - ACTIVITY_LAG_MS)).toISOString()
  }
  return { events: events.sort((left, right) => left.at - right.at), cursor: JSON.stringify(next) }
}

const events: EventSource = {
  triggers: [
    { id: 'issue.opened', title: { en: 'An issue is opened', zh: '有新议题' }, fields: FIELDS },
    { id: 'merge-request.opened', title: { en: 'A merge request is opened', zh: '有新的合并请求' }, fields: FIELDS },
    { id: 'comment.added', title: { en: 'A comment is added', zh: '有新评论' }, fields: { ...FIELDS, text: { en: 'Text', zh: '内容' } }, deliveryOnly: true },
  ],
  poll: pollOpened,
  webhook: {
    setup: {
      en: 'In GitLab open Settings › Webhooks for the project or group, paste the URL and token, and tick Issues, Merge requests, and Comments.',
      zh: '在 GitLab 中打开项目或群组的「设置 › Webhook」，填入地址和密钥令牌，并勾选议题事件、合并请求事件和评论事件。',
    },
    verify: (delivery, secret) => secretMatches(secret, delivery.headers['x-gitlab-token']),
    read: readDelivery,
  },
}

const GITLAB_STATE: StateField = {
  field: 'state',
  values: {
    opened: { label: { en: 'Open', zh: '打开' }, tone: 'good' },
    merged: { label: { en: 'Merged', zh: '已合并' }, tone: 'active' },
    closed: { label: { en: 'Closed', zh: '已关闭' }, tone: 'neutral' },
  },
}

const presentation: AppPresentation = {
  accent: '#fc6d26',
  views: [
    {
      id: 'merge-requests',
      title: { en: 'Merge requests', zh: '合并请求' },
      operation: 'merge-requests.list',
      input: {},
      empty: { en: 'No open merge requests', zh: '没有打开的合并请求' },
    },
    {
      id: 'issues',
      title: { en: 'Assigned issues', zh: '指派的议题' },
      operation: 'issues.list',
      input: {},
      empty: { en: 'No assigned issues', zh: '没有指派给你的议题' },
    },
    {
      id: 'projects',
      title: { en: 'Projects', zh: '项目' },
      operation: 'projects.search',
      input: {},
      empty: { en: 'No projects', zh: '暂无项目' },
    },
  ],
  results: {
    'projects.search': { kind: 'items', title: 'project', details: ['description', 'defaultBranch'], url: 'url' },
    'issues.list': {
      kind: 'items', title: 'title', details: ['project', 'iid'], state: GITLAB_STATE, person: 'author', at: 'updated', tags: 'labels', url: 'url',
    },
    'issues.read': { kind: 'document', title: 'title', text: 'description', format: 'markdown', url: 'url' },
    'merge-requests.list': {
      kind: 'items', title: 'title', details: ['project', 'from', 'into'], state: GITLAB_STATE, person: 'author', at: 'updated', tags: 'labels', url: 'url',
    },
    'merge-requests.read': { kind: 'document', title: 'title', text: 'patch', format: 'code', url: 'url' },
    'files.read': { kind: 'document', title: 'path', text: 'text', format: 'code' },
  },
  drafts: {
    'issues.create': { kind: 'entry', place: 'project', title: 'title', text: 'description' },
    'issues.comment': { kind: 'message', to: ['project', 'iid'], text: 'body' },
    'merge-requests.comment': { kind: 'message', to: ['project', 'iid'], text: 'body' },
  },
  scope: {
    title: { en: 'Projects', zh: '项目' },
    operation: 'projects.search',
    input: {},
    value: 'project',
    parameter: 'project',
  },
}

/** The GitLab app. */
export const gitlab = defineApp({
  id: 'gitlab',
  name: 'GitLab',
  summary: { en: 'Projects, issues, merge requests, and repository files on GitLab', zh: 'GitLab 上的项目、议题、合并请求与仓库文件' },
  family: 'code',
  cost: 'free',
  mark: 'gitlab',
  server: { kind: 'self-hosted', placeholder: 'https://gitlab.example.com', defaultUrl: 'https://gitlab.com' },
  auth: [tokenAuth({
    header: 'private-token',
    helpPath: '-/user_settings/personal_access_tokens',
    scopes: ['read_user', 'api'],
    help: {
      en: 'Open User Settings › Access tokens on GitLab, create a personal access token with api scope (or read_api for read-only access), and paste it here.',
      zh: '在 GitLab 中打开「用户设置 › 访问令牌」，创建具备 api 权限（只读时选 read_api）的个人访问令牌并粘贴到这里。',
    },
  })],
  operations,
  events,
  presentation,
  examples: [
    { en: 'Review the open merge requests in acme/web and flag risky diffs', zh: '审查 acme/web 中打开的合并请求，标出有风险的改动' },
    { en: 'Summarize the discussion on acme/web#12 and propose next steps', zh: '总结 acme/web#12 的讨论内容并建议下一步' },
    { en: 'List unassigned bug issues in acme/web by recent activity', zh: '按最近动态列出 acme/web 中未指派负责人的缺陷议题' },
  ],
  tested: 'API v4 (documentation of December 2026)',
  async check({ http }) {
    const { version } = await http.json(z.object({ version: z.string() }), { path: 'api/v4/version' })
    const { username } = await http.json(Person, { path: 'api/v4/user' })
    return { account: username, version }
  },
})
