/**
 * GitHub: repositories, issues, pull requests, files, and code search through the GitHub REST API.
 * @module
 */

import { defineApp, hmacMatches, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppEvent, EventSource, OperationDefinition, PageStyle,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import {
  FORGE_ISSUE_STATE, ForgeComment, ForgeIssue, forgeCommentOperation, forgeEventTriggers, forgeIssueBaseRow,
  forgeIssueNumber, forgeIssueReadResult, forgeIssueState, forgeMergeBaseFields, forgeOpenedEvent, ForgePerson,
  forgePlace, forgePresentation, ForgePull, forgePullRow, forgeReadFileOperation, forgeReadPull, ForgeRepository,
  forgeRepositoryRow, forgeSetIssueStateOperation, readForgeDelivery,
} from './forge-rest.ts'
import { pollSinceIsoCursor } from './shared.ts'

const API_HEADERS: Readonly<Record<string, string>> = {
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
}
const LINK: PageStyle = { kind: 'link' }

const CodeMatch = z.object({
  name: z.string(),
  path: z.string(),
  sha: z.string(),
  html_url: z.string(),
  repository: z.object({ full_name: z.string() }),
})

const repository = z.string()
  .regex(/^[\w.-]+\/[\w.-]+$/u)
  .refine(value => !value.split('/').some(part => part === '.' || part === '..'), 'Repository cannot contain dot segments')
  .describe('Repository as owner/name')

function repoFromIssue(issue: z.infer<typeof ForgeIssue>): string | undefined {
  if (issue.repository != null) return issue.repository.full_name
  const match = /\/repos\/([^/]+\/[^/]+)$/u.exec(issue.repository_url ?? '')
  return match?.[1]
}

const issueRow = (issue: z.infer<typeof ForgeIssue>, fallbackRepo?: string) => ({
  ...forgeIssueBaseRow(issue),
  repository: repoFromIssue(issue) ?? fallbackRepo ?? '',
  ...issue.pull_request == null ? {} : { pullRequest: true },
})

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'repositories.search',
    title: { en: 'Search repositories', zh: '搜索仓库' },
    description: 'List accessible GitHub repositories or search by query syntax. '
      + 'Returns name, description, visibility, default branch, and open issues.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().default('').describe('GitHub repository search query, such as org:acme web; empty lists accessible repositories'),
      sort: z.enum(['stars', 'forks', 'updated']).optional(),
    }),
    async run({ http, maxItems }, input) {
      const trimmed = input.query.trim()
      const { items, more } = trimmed === ''
        ? await http.list(body => z.array(ForgeRepository).parse(body), {
          path: 'user/repos',
          headers: API_HEADERS,
          query: { sort: input.sort === 'updated' || input.sort === undefined ? 'updated' : undefined, per_page: 50 },
        }, LINK, maxItems)
        : await http.list(body => z.object({ items: z.array(ForgeRepository) }).parse(body).items, {
          path: 'search/repositories',
          headers: API_HEADERS,
          query: { q: trimmed, sort: input.sort, per_page: 50 },
        }, LINK, maxItems)
      return { more, data: items.map(forgeRepositoryRow) }
    },
  }),
  operation({
    id: 'code.search',
    title: { en: 'Search code', zh: '搜索代码' },
    description: 'Search file paths and code across GitHub repositories using GitHub search qualifiers. '
      + 'Returns matching repository, path, sha, and link.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().min(1).describe('GitHub code search query, such as repo:owner/name createServer'),
    }),
    async run({ http, maxItems }, input) {
      const read = (body: unknown) => z.object({ items: z.array(CodeMatch) }).parse(body).items
      const { items, more } = await http.list(read, {
        path: 'search/code',
        headers: API_HEADERS,
        query: { q: input.query, per_page: 50 },
      }, LINK, maxItems)
      return {
        more,
        data: items.map(item => ({
          repository: item.repository.full_name,
          path: item.path,
          name: item.name,
          sha: item.sha,
          url: item.html_url,
        })),
      }
    },
  }),
  operation({
    id: 'issues.list',
    title: { en: 'List issues', zh: '列出议题' },
    description: 'List issues or pull requests of one GitHub repository or across accessible repositories, filtered by state and labels.',
    effect: 'read',
    input: z.strictObject({
      repository: repository.optional().describe('Repository as owner/name; omit to list across accessible repositories'),
      type: z.enum(['all', 'issues', 'pulls']).default('all').describe('Filter between issues, pull requests, or both'),
      state: forgeIssueState,
      labels: z.array(z.string()).optional().describe('Label names that must all match'),
    }),
    async run({ http, maxItems }, input) {
      const request = input.repository === undefined
        ? {
          path: 'issues',
          headers: API_HEADERS,
          query: { filter: 'all', state: input.state, labels: input.labels?.join(','), sort: 'updated', direction: 'desc', per_page: 50 },
        }
        : {
          path: 'repos/{owner}/{repo}/issues',
          params: forgePlace({ repository: input.repository }),
          headers: API_HEADERS,
          query: { state: input.state, labels: input.labels?.join(','), per_page: 50 },
        }
      const { items, more } = await http.list(
        body => z.array(ForgeIssue).parse(body),
        request,
        LINK,
        input.type === 'all' ? maxItems : maxItems * 2,
      )
      const filtered = input.type === 'pulls'
        ? items.filter(item => item.pull_request != null)
        : input.type === 'issues'
          ? items.filter(item => item.pull_request == null)
          : items
      return {
        more: more || filtered.length > maxItems,
        data: filtered.slice(0, maxItems).map(item => issueRow(item, input.repository)),
      }
    },
  }),
  operation({
    id: 'issues.read',
    title: { en: 'Read an issue', zh: '阅读议题' },
    description: 'Read one GitHub issue with its body and comments.',
    effect: 'read',
    input: z.strictObject({ repository, number: forgeIssueNumber }),
    async run({ http, maxItems }, input) {
      const params = { ...forgePlace(input), number: input.number }
      const issue = await http.json(ForgeIssue, { path: 'repos/{owner}/{repo}/issues/{number}', params, headers: API_HEADERS })
      const { items: comments, more } = await http.list(body => z.array(ForgeComment).parse(body), {
        path: 'repos/{owner}/{repo}/issues/{number}/comments',
        params,
        headers: API_HEADERS,
        query: { per_page: 50 },
      }, LINK, maxItems)
      return forgeIssueReadResult(issue, issueRow(issue, input.repository), comments, more)
    },
  }),
  operation({
    id: 'issues.create',
    title: { en: 'Open an issue', zh: '新建议题' },
    description: 'Open a new issue in a GitHub repository with title, optional body, and optional labels.',
    effect: 'send',
    input: z.strictObject({
      repository,
      title: z.string().min(1).max(256),
      body: z.string().default(''),
      labels: z.array(z.string().min(1)).optional(),
    }),
    preview(input) {
      const lines = [`Open an issue in ${input.repository}`, `Title: ${input.title}`]
      if (input.labels !== undefined && input.labels.length > 0) lines.push(`Labels: ${input.labels.join(', ')}`)
      if (input.body !== '') lines.push('', input.body)
      return lines.join('\n')
    },
    async run({ http }, input) {
      const issue = await http.json(ForgeIssue, {
        method: 'POST',
        path: 'repos/{owner}/{repo}/issues',
        params: forgePlace(input),
        headers: API_HEADERS,
        json: {
          title: input.title,
          body: input.body,
          ...input.labels === undefined ? {} : { labels: input.labels },
        },
      })
      return { url: issue.html_url, data: { number: issue.number, url: issue.html_url } }
    },
  }),
  forgeCommentOperation(
    z.strictObject({ repository, number: forgeIssueNumber, body: z.string().min(1) }),
    'Add a comment to a GitHub issue or pull request.',
    'repos',
    API_HEADERS,
  ),
  forgeSetIssueStateOperation(
    z.strictObject({ repository, number: forgeIssueNumber, state: z.enum(['open', 'closed']) }),
    'Close or reopen a GitHub issue.',
    'repos',
    API_HEADERS,
  ),
  operation({
    id: 'pull-requests.list',
    title: { en: 'List pull requests', zh: '列出拉取请求' },
    description: 'List pull requests of one GitHub repository with branches, author, draft status, and state.',
    effect: 'read',
    input: z.strictObject({ repository, state: forgeIssueState }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(body => z.array(ForgePull).parse(body), {
        path: 'repos/{owner}/{repo}/pulls',
        params: forgePlace(input),
        headers: API_HEADERS,
        query: { state: input.state, sort: 'updated', direction: 'desc', per_page: 50 },
      }, LINK, maxItems)
      return { more, data: items.map(forgePullRow) }
    },
  }),
  operation({
    id: 'pull-requests.read',
    title: { en: 'Read a pull request', zh: '阅读拉取请求' },
    description: 'Read one GitHub pull request with its description and unified diff.',
    effect: 'read',
    input: z.strictObject({ repository, number: forgeIssueNumber }),
    run({ http }, input) {
      const params = { ...forgePlace(input), number: input.number }
      return forgeReadPull(
        http,
        { path: 'repos/{owner}/{repo}/pulls/{number}', params, headers: API_HEADERS },
        {
          path: 'repos/{owner}/{repo}/pulls/{number}',
          params,
          headers: { accept: 'application/vnd.github.diff', 'x-github-api-version': '2022-11-28' },
        },
      )
    },
  }),
  operation({
    id: 'pull-requests.merge',
    title: { en: 'Merge a pull request', zh: '合并拉取请求' },
    description: 'Merge an open GitHub pull request at an expected head commit SHA using merge, squash, or rebase.',
    effect: 'write',
    input: z.strictObject({
      ...forgeMergeBaseFields(repository),
      commitTitle: z.string().optional().describe('Optional merge commit title'),
      commitMessage: z.string().optional().describe('Optional merge commit message body'),
    }),
    preview(input) {
      const lines = [`Merge ${input.repository}#${input.number} (${input.method}) at ${input.sha}`]
      if (input.commitTitle !== undefined && input.commitTitle !== '') lines.push(`Title: ${input.commitTitle}`)
      if (input.commitMessage !== undefined && input.commitMessage !== '') lines.push('', input.commitMessage)
      return lines.join('\n')
    },
    async run({ http }, input) {
      const merged = await http.json(z.object({
        sha: z.string(),
        merged: z.boolean(),
        message: z.string().optional(),
      }), {
        method: 'PUT',
        path: 'repos/{owner}/{repo}/pulls/{number}/merge',
        params: { ...forgePlace(input), number: input.number },
        headers: API_HEADERS,
        json: {
          sha: input.sha,
          merge_method: input.method,
          ...input.commitTitle === undefined ? {} : { commit_title: input.commitTitle },
          ...input.commitMessage === undefined ? {} : { commit_message: input.commitMessage },
        },
      })
      return {
        data: {
          number: input.number,
          merged: merged.merged,
          sha: merged.sha,
          ...merged.message === undefined ? {} : { message: merged.message },
        },
      }
    },
  }),
  forgeReadFileOperation(
    z.strictObject({
      repository,
      path: z.string().min(1).describe('File path inside the repository'),
      ref: z.string().optional().describe('Branch, tag, or commit; defaults to the default branch'),
    }),
    'Read one text file from a GitHub repository at a branch, tag, or commit.',
    'repos',
    API_HEADERS,
  ),
]

const events: EventSource = {
  triggers: forgeEventTriggers('有新的拉取请求'),
  poll: (context: AppContext, cursor) => pollSinceIsoCursor(cursor, async (sinceIso, sinceMs) => {
    const { items } = await context.http.list(body => z.array(ForgeIssue).parse(body), {
      path: 'issues',
      headers: API_HEADERS,
      query: { filter: 'all', state: 'all', since: sinceIso, sort: 'created', direction: 'asc', per_page: 50 },
    }, LINK, 500)
    const found: AppEvent[] = []
    for (const item of items) {
      const repo = repoFromIssue(item)
      if (repo === undefined || Date.parse(item.created_at) <= sinceMs) continue
      found.push(forgeOpenedEvent(item, repo, item.pull_request != null))
    }
    return found
  }),
  webhook: {
    setup: {
      en: 'Open Settings › Webhooks on GitHub, paste the URL and secret, choose JSON, '
        + 'and select Issues, Pull requests, and Issue comments.',
      zh: '在 GitHub 中打开仓库或组织的「Settings › Webhooks」，填入地址和密钥，选择 application/json，并勾选 Issues、Pull requests 和 Issue comments。',
    },
    verify: (delivery, secret) => hmacMatches(delivery.body, secret, delivery.headers['x-hub-signature-256']),
    read: delivery => readForgeDelivery(delivery, delivery.headers['x-github-event']),
  },
}

const presentation = forgePresentation(
  '#181717',
  [
    {
      id: 'pull-requests',
      title: { en: 'Pull requests', zh: '拉取请求' },
      operation: 'issues.list',
      input: { type: 'pulls' },
      empty: { en: 'No open pull requests', zh: '没有打开的拉取请求' },
    },
    {
      id: 'issues',
      title: { en: 'Issues', zh: '议题' },
      operation: 'issues.list',
      input: { type: 'issues' },
      empty: { en: 'No open issues', zh: '没有打开的议题' },
    },
    {
      id: 'repositories',
      title: { en: 'Repositories', zh: '仓库' },
      operation: 'repositories.search',
      input: {},
      empty: { en: 'No repositories', zh: '暂无仓库' },
    },
  ],
  {
    'code.search': { kind: 'files', name: 'path', folder: 'repository', url: 'url' },
    'issues.list': {
      kind: 'items',
      title: 'title',
      details: ['repository', 'number'],
      state: FORGE_ISSUE_STATE,
      person: 'author',
      at: 'updated',
      tags: 'labels',
      url: 'url',
    },
  },
)

/** The GitHub app. */
export const github = defineApp({
  id: 'github',
  name: 'GitHub',
  summary: {
    en: 'Repositories, issues, pull requests, files, and code search on GitHub',
    zh: 'GitHub 上的仓库、议题、拉取请求、文件与代码搜索',
  },
  family: 'code',
  cost: 'own-account',
  mark: 'github',
  server: { kind: 'fixed', url: 'https://api.github.com', editable: true },
  auth: [tokenAuth({
    help: {
      en: 'Create a personal access token in GitHub Developer settings and paste it here. For GitHub Enterprise, enter its API address.',
      zh: '在 GitHub 中打开「Settings › Developer settings › Personal access tokens」，按任务需要创建令牌并粘贴到这里。使用 GitHub Enterprise 时请将服务器地址改为其 API 地址。',
    },
  })],
  operations,
  events,
  presentation,
  examples: [
    {
      en: 'Review the open pull requests in acme/web and highlight breaking changes',
      zh: '审查 acme/web 中打开的拉取请求，标出破坏性改动',
    },
    {
      en: 'Search our repositories for where rate limits are handled and explain the flow',
      zh: '在仓库代码中搜索限流处理逻辑并说明流程',
    },
    {
      en: 'Read acme/web#42 and draft a clear answer to the reporter',
      zh: '阅读 acme/web#42 并为反馈者起草清晰的回复',
    },
  ],
  tested: 'REST API 2022-11-28 (documentation of December 2026)',
  async check({ http }) {
    const response = await http.send({ path: 'user', headers: API_HEADERS })
    let parsed: z.infer<typeof ForgePerson>
    try {
      parsed = ForgePerson.parse(JSON.parse(response.text()))
    } catch (error: unknown) {
      throw new IntegrationError(
        'The server answered in an unknown format',
        'INTEGRATION_BAD_ANSWER',
        { cause: error, problem: 'bad-answer', status: response.status },
      )
    }
    const version = response.headers['x-github-api-version']
    return { account: parsed.login, ...version === undefined ? {} : { version } }
  },
})
