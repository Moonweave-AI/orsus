/**
 * Common REST schemas, row formatters, operations, webhook readers, and presentation helpers shared by GitHub,
 * Forgejo, and Gitea.
 * @module
 */

import type { AppPresentation, ResultView, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { clip, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppEvent, AppHttp, AppRequest, EventSource, LocalText, OperationDefinition, OperationResult, WebhookDelivery,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { commentAddedEvent, parseWebhookJson } from './shared.ts'

/** Forge user account summary. */
export const ForgePerson = z.object({ login: z.string() })

/** Forge repository summary returned by repository list and search endpoints. */
export const ForgeRepository = z.object({
  full_name: z.string(),
  description: z.string().nullish(),
  private: z.boolean().default(false),
  html_url: z.string(),
  default_branch: z.string().default('main'),
  updated_at: z.string().nullish(),
  open_issues_count: z.number().default(0),
})

/** Forge issue or pull-request summary returned by issue endpoints. */
export const ForgeIssue = z.object({
  id: z.number(),
  number: z.number(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  html_url: z.string(),
  user: ForgePerson.nullish(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])).nullish(),
  assignees: z.array(ForgePerson).nullish(),
  comments: z.number().default(0),
  created_at: z.string(),
  updated_at: z.string(),
  pull_request: z.object({}).nullish(),
  repository: z.object({ full_name: z.string() }).nullish(),
  repository_url: z.string().nullish(),
})

/** Forge issue or pull-request comment object. */
export const ForgeComment = z.object({
  id: z.number(),
  body: z.string(),
  html_url: z.string(),
  user: ForgePerson.nullish(),
  created_at: z.string(),
})

/** Forge pull-request object returned by pull endpoints. */
export const ForgePull = ForgeIssue.omit({ pull_request: true, repository: true, repository_url: true }).extend({
  draft: z.boolean().default(false),
  merged: z.boolean().nullish(),
  merged_at: z.string().nullish(),
  head: z.object({ ref: z.string(), sha: z.string() }),
  base: z.object({ ref: z.string() }),
})

/** Forge repository contents entry returned by the contents endpoint. */
export const ForgeContent = z.object({
  path: z.string(),
  type: z.string(),
  size: z.number(),
  encoding: z.string().nullish(),
  content: z.string().nullish(),
  html_url: z.string().nullish(),
})

/** Positive integer issue or pull request number input schema. */
export const forgeIssueNumber = z.number().int().positive().describe('Issue or pull request number')

/** Open, closed, or all state filter input schema. */
export const forgeIssueState = z.enum(['open', 'closed', 'all']).default('open')

/**
 * Split an `owner/name` repository string into `{ owner, repo }` path parameters.
 * @param input - object carrying `repository` as `owner/name`.
 * @returns separated owner and repository names.
 */
export function forgePlace(input: { readonly repository: string }): { readonly owner: string; readonly repo: string } {
  const [owner = '', repo = ''] = input.repository.split('/')
  return { owner, repo }
}

/**
 * Normalize string or object labels on a forge issue or pull request into label names.
 * @param labels - raw label entries from the REST response.
 * @returns plain label name list.
 */
export function forgeLabelNames(labels: z.infer<typeof ForgeIssue>['labels']): string[] {
  return (labels ?? []).map(label => typeof label === 'string' ? label : label.name)
}

/** Compact repository summary row returned by `repositories.search`. */
export type ForgeRepositoryRow = {
  readonly repository: string
  readonly description: string
  readonly private: boolean
  readonly defaultBranch: string
  readonly openIssues: number
  readonly url: string
}

/**
 * Format a forge repository REST object into the standard repository result row.
 * @param item - parsed repository object.
 * @returns compact repository summary row.
 */
export function forgeRepositoryRow(item: z.infer<typeof ForgeRepository>): ForgeRepositoryRow {
  return {
    repository: item.full_name,
    description: clip(item.description, 200),
    private: item.private,
    defaultBranch: item.default_branch,
    openIssues: item.open_issues_count,
    url: item.html_url,
  }
}

/** Compact common fields of a forge issue summary row. */
export type ForgeIssueBaseRow = {
  readonly number: number
  readonly title: string
  readonly state: string
  readonly author: string
  readonly labels: string[]
  readonly assignees: string[]
  readonly comments: number
  readonly updated: string
  readonly url: string
}

/**
 * Format the common fields of a forge issue REST object.
 * @param issue - parsed issue object.
 * @returns compact issue summary fields without product-specific repository or pull-request flags.
 */
export function forgeIssueBaseRow(issue: z.infer<typeof ForgeIssue>): ForgeIssueBaseRow {
  return {
    number: issue.number,
    title: issue.title,
    state: issue.state,
    author: issue.user?.login ?? '',
    labels: forgeLabelNames(issue.labels),
    assignees: (issue.assignees ?? []).map(person => person.login),
    comments: issue.comments,
    updated: issue.updated_at,
    url: issue.html_url,
  }
}

/**
 * Format the `issues.read` operation result from a fetched issue, its summary row, and its discussion comments.
 * @param issue - parsed issue object.
 * @param row - formatted summary row for the issue.
 * @param comments - discussion comments to include in order.
 * @param more - whether additional comments exist beyond `maxItems`.
 * @returns operation result for `issues.read`.
 */
export function forgeIssueReadResult(
  issue: z.infer<typeof ForgeIssue>,
  row: Readonly<Record<string, string | number | boolean | readonly string[]>>,
  comments: readonly z.infer<typeof ForgeComment>[],
  more: boolean,
): OperationResult {
  return {
    url: issue.html_url,
    more,
    data: {
      ...row,
      body: clip(issue.body, 20_000),
      discussion: comments.map(comment => ({
        author: comment.user?.login ?? '',
        at: comment.created_at,
        body: clip(comment.body),
      })),
    },
  }
}

const forgeMergeSha = z.string().min(1).describe('Expected head commit SHA')
const forgeMergeMethod = z.enum(['merge', 'squash', 'rebase']).default('merge').describe('Merge strategy')

/** Common Zod input fields for `pull-requests.merge`. */
export type ForgeMergeBaseFields<R extends z.ZodType<string>> = {
  readonly repository: R
  readonly number: typeof forgeIssueNumber
  readonly sha: typeof forgeMergeSha
  readonly method: typeof forgeMergeMethod
}

/**
 * Build the common input fields for `pull-requests.merge` (`repository`, `number`, `sha`, `method`).
 * @param repository - repository identifier schema.
 * @returns base Zod field map for pull-request merge operations.
 */
export function forgeMergeBaseFields<R extends z.ZodType<string>>(repository: R): ForgeMergeBaseFields<R> {
  return {
    repository,
    number: forgeIssueNumber,
    sha: forgeMergeSha,
    method: forgeMergeMethod,
  }
}

/** Compact pull-request summary row returned by `pull-requests.list` and `pull-requests.read`. */
export type ForgePullRow = ForgeIssueBaseRow & {
  readonly draft: boolean
  readonly merged: boolean
  readonly from: string
  readonly into: string
  readonly head: string
}

/**
 * Format a forge pull-request REST object into the standard pull-request result row.
 * @param pull - parsed pull-request object.
 * @returns compact pull-request summary row.
 */
export function forgePullRow(pull: z.infer<typeof ForgePull>): ForgePullRow {
  return {
    ...forgeIssueBaseRow(pull),
    draft: pull.draft,
    merged: pull.merged ?? pull.merged_at != null,
    from: pull.head.ref,
    into: pull.base.ref,
    head: pull.head.sha,
  }
}

/**
 * Read one pull request and its unified diff text and combine them into the standard `pull-requests.read` output.
 * @param http - connection HTTP client.
 * @param pullRequest - request loading the pull-request JSON metadata.
 * @param diffRequest - request loading the plain unified diff.
 * @returns pull-request summary, clipped body, and clipped diff patch.
 */
export async function forgeReadPull(http: AppHttp, pullRequest: AppRequest, diffRequest: AppRequest): Promise<OperationResult> {
  const pull = await http.json(ForgePull, pullRequest)
  const diff = await http.send(diffRequest)
  return {
    url: pull.html_url,
    data: { ...forgePullRow(pull), body: clip(pull.body, 20_000), patch: clip(diff.text(), 60_000) },
  }
}

/**
 * Build the `issues.comment` operation for a GitHub- or Gitea-style REST prefix.
 * @param inputSchema - validated `{ repository, number, body }` schema.
 * @param description - operation description text.
 * @param apiPrefix - repository path prefix (`repos` or `api/v1/repos`).
 * @param headers - optional default API headers.
 * @returns `issues.comment` operation definition.
 */
export function forgeCommentOperation(
  inputSchema: z.ZodType<{ readonly repository: string; readonly number: number; readonly body: string }>,
  description: string,
  apiPrefix: string,
  headers?: Readonly<Record<string, string>>,
): OperationDefinition {
  return operation({
    id: 'issues.comment',
    title: { en: 'Comment', zh: '发表评论' },
    description,
    effect: 'send',
    input: inputSchema,
    preview: input => `Comment on ${input.repository}#${input.number}\n\n${input.body}`,
    async run({ http }, input) {
      const comment = await http.json(ForgeComment, {
        method: 'POST',
        path: `${apiPrefix}/{owner}/{repo}/issues/{number}/comments`,
        params: { ...forgePlace(input), number: input.number },
        ...headers === undefined ? {} : { headers },
        json: { body: input.body },
      })
      return { url: comment.html_url, data: { comment: comment.id, url: comment.html_url } }
    },
  })
}

/**
 * Build the `issues.set-state` operation for a GitHub- or Gitea-style REST prefix.
 * @param inputSchema - validated `{ repository, number, state }` schema.
 * @param description - operation description text.
 * @param apiPrefix - repository path prefix (`repos` or `api/v1/repos`).
 * @param headers - optional default API headers.
 * @returns `issues.set-state` operation definition.
 */
export function forgeSetIssueStateOperation(
  inputSchema: z.ZodType<{ readonly repository: string; readonly number: number; readonly state: 'open' | 'closed' }>,
  description: string,
  apiPrefix: string,
  headers?: Readonly<Record<string, string>>,
): OperationDefinition {
  return operation({
    id: 'issues.set-state',
    title: { en: 'Close or reopen', zh: '关闭或重新打开' },
    description,
    effect: 'write',
    input: inputSchema,
    preview: input => `${input.state === 'closed' ? 'Close' : 'Reopen'} ${input.repository}#${input.number}`,
    async run({ http }, input) {
      const issue = await http.json(ForgeIssue, {
        method: 'PATCH',
        path: `${apiPrefix}/{owner}/{repo}/issues/{number}`,
        params: { ...forgePlace(input), number: input.number },
        ...headers === undefined ? {} : { headers },
        json: { state: input.state },
      })
      return { url: issue.html_url, data: { number: issue.number, state: issue.state } }
    },
  })
}

/**
 * Build the `files.read` operation for a GitHub- or Gitea-style contents endpoint.
 * @param inputSchema - validated `{ repository, path, ref? }` schema.
 * @param description - operation description text.
 * @param apiPrefix - repository path prefix (`repos` or `api/v1/repos`).
 * @param headers - optional default API headers.
 * @returns `files.read` operation definition.
 */
export function forgeReadFileOperation(
  inputSchema: z.ZodType<{ readonly repository: string; readonly path: string; readonly ref?: string | undefined }>,
  description: string,
  apiPrefix: string,
  headers?: Readonly<Record<string, string>>,
): OperationDefinition {
  return operation({
    id: 'files.read',
    title: { en: 'Read a file', zh: '读取文件' },
    description,
    effect: 'read',
    input: inputSchema,
    async run({ http }, input) {
      const file = await http.json(z.union([ForgeContent, z.array(ForgeContent)]), {
        path: `${apiPrefix}/{owner}/{repo}/contents/{+path}`,
        params: { ...forgePlace(input), path: input.path },
        ...headers === undefined ? {} : { headers },
        query: { ref: input.ref },
      })
      if (Array.isArray(file) || file.type !== 'file' || file.encoding !== 'base64') {
        throw new IntegrationError(`"${input.path}" is not a readable file`, 'INTEGRATION_INVALID_INPUT')
      }
      const raw = (file.content ?? '').replace(/\s+/gu, '')
      return {
        ...file.html_url == null ? {} : { url: file.html_url },
        data: { path: file.path, size: file.size, text: clip(Buffer.from(raw, 'base64').toString('utf8'), 60_000) },
      }
    },
  })
}

/** Localized event payload field labels shared across GitHub, Forgejo, and Gitea triggers. */
export const FORGE_EVENT_FIELDS = {
  repository: { en: 'Repository', zh: '仓库' },
  number: { en: 'Number', zh: '编号' },
  title: { en: 'Title', zh: '标题' },
  author: { en: 'Author', zh: '作者' },
  url: { en: 'Address', zh: '地址' },
} as const satisfies Record<string, LocalText>

/**
 * Build the standard issue, pull-request, and comment triggers for a forge app.
 * @param pullOpenedZh - Chinese title for `pull-request.opened`.
 * @returns event trigger definitions.
 */
export function forgeEventTriggers(pullOpenedZh: string): EventSource['triggers'] {
  return [
    { id: 'issue.opened', title: { en: 'An issue is opened', zh: '有新议题' }, fields: FORGE_EVENT_FIELDS },
    { id: 'pull-request.opened', title: { en: 'A pull request is opened', zh: pullOpenedZh }, fields: FORGE_EVENT_FIELDS },
    {
      id: 'comment.added',
      title: { en: 'A comment is added', zh: '有新评论' },
      fields: { ...FORGE_EVENT_FIELDS, text: { en: 'Text', zh: '内容' } },
      deliveryOnly: true,
    },
  ]
}

/**
 * Construct an `issue.opened` or `pull-request.opened` event from a forge issue or pull-request object.
 * @param issue - parsed issue or pull-request payload.
 * @param repo - `owner/name` repository path.
 * @param isPull - `true` for a pull request, `false` for an issue.
 * @returns normalized opened event.
 */
export function forgeOpenedEvent(
  issue: Pick<z.infer<typeof ForgeIssue>, 'number' | 'title' | 'html_url' | 'created_at' | 'user'>,
  repo: string,
  isPull: boolean,
): AppEvent {
  const author = issue.user?.login ?? ''
  return {
    id: `${isPull ? 'pull-request' : 'issue'}.opened/${repo}#${issue.number}`,
    trigger: isPull ? 'pull-request.opened' : 'issue.opened',
    title: issue.title,
    subject: `${repo}#${issue.number}`,
    url: issue.html_url,
    at: Date.parse(issue.created_at),
    ...author === '' ? {} : { actor: author },
    data: { repository: repo, number: issue.number, title: issue.title, author, url: issue.html_url },
  }
}

const ForgeDelivery = z.object({
  action: z.string().optional(),
  repository: z.object({ full_name: z.string() }).optional(),
  issue: ForgeIssue.optional(),
  pull_request: ForgeIssue.omit({ pull_request: true }).optional(),
  comment: ForgeComment.optional(),
})

/**
 * Parse a GitHub, Forgejo, or Gitea webhook delivery into zero or more integration events.
 * @param delivery - incoming webhook delivery.
 * @param kind - event kind from the provider's event header (`issues`, `pull_request`, or `issue_comment`).
 * @returns normalized integration events.
 */
export function readForgeDelivery(delivery: WebhookDelivery, kind: string | undefined): readonly AppEvent[] {
  const body = parseWebhookJson(ForgeDelivery, delivery)
  const repo = body.repository?.full_name
  if (repo === undefined) return []
  if (kind === 'issues' && body.action === 'opened' && body.issue !== undefined) return [forgeOpenedEvent(body.issue, repo, false)]
  if (kind === 'pull_request' && body.action === 'opened' && body.pull_request !== undefined) {
    return [forgeOpenedEvent(body.pull_request, repo, true)]
  }
  if (kind === 'issue_comment' && body.action === 'created' && body.comment !== undefined && body.issue !== undefined) {
    const { comment, issue } = body
    const author = comment.user?.login ?? ''
    return [commentAddedEvent(
      comment.id,
      { title: issue.title, subject: `${repo}#${issue.number}`, url: comment.html_url },
      {
        author,
        at: Date.parse(comment.created_at),
        data: { repository: repo, number: issue.number, title: issue.title, author, url: comment.html_url, text: clip(comment.body) },
      },
    )]
  }
  return []
}

/** Shared open/closed state badge presentation for GitHub, Forgejo, and Gitea items. */
export const FORGE_ISSUE_STATE: StateField = {
  field: 'state',
  values: {
    open: { label: { en: 'Open', zh: '打开' }, tone: 'good' },
    closed: { label: { en: 'Closed', zh: '已关闭' }, tone: 'neutral' },
  },
}

/**
 * Build the shared presentation metadata for a GitHub, Forgejo, or Gitea app.
 * @param accent - brand accent hex color.
 * @param views - product-specific default views.
 * @param extraResults - product-specific result views merged into the common result views.
 * @returns complete app presentation definition.
 */
export function forgePresentation(
  accent: string,
  views: AppPresentation['views'],
  extraResults: Readonly<Record<string, ResultView>>,
): AppPresentation {
  return {
    accent,
    views,
    results: {
      'repositories.search': { kind: 'items', title: 'repository', details: ['description', 'defaultBranch'], url: 'url' },
      ...extraResults,
      'issues.read': { kind: 'document', title: 'title', text: 'body', format: 'markdown', url: 'url' },
      'pull-requests.list': {
        kind: 'items',
        title: 'title',
        details: ['number', 'from', 'into'],
        state: FORGE_ISSUE_STATE,
        person: 'author',
        at: 'updated',
        tags: 'labels',
        url: 'url',
      },
      'pull-requests.read': { kind: 'document', title: 'title', text: 'patch', format: 'code', url: 'url' },
      'files.read': { kind: 'document', title: 'path', text: 'text', format: 'code' },
    },
    drafts: {
      'issues.create': { kind: 'entry', place: 'repository', title: 'title', text: 'body' },
      'issues.comment': { kind: 'message', to: ['repository', 'number'], text: 'body' },
    },
    scope: {
      title: { en: 'Repositories', zh: '仓库' },
      operation: 'repositories.search',
      input: {},
      value: 'repository',
      parameter: 'repository',
    },
  }
}
