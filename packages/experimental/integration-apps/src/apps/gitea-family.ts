/**
 * Operations, checks, and changes that Forgejo and Gitea share. Both serve the same `/api/v1` interface.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { hmacMatches, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import type {
  AppContext, AppDefinition, EventSource, OperationDefinition, PageStyle,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import * as forge from './forge-rest.ts'
import { pollSinceIsoCursor } from './shared.ts'

/** Facts that differ between the two products. */
export interface GiteaFamilyProduct {
  /** Signature header of a delivery, lower-case. */
  readonly signatureHeader: string
  /** Header with the kind of a delivery, lower-case. */
  readonly eventHeader: string
}

const PAGES: PageStyle = { kind: 'page', page: 'page', size: 'limit', perPage: 50 }

/** `owner/name`, checked before it becomes part of an address. */
const repository = z.string().regex(/^[\w.-]+\/[\w.-]+$/u).describe('Repository as owner/name')

const issueRow = (issue: z.infer<typeof forge.ForgeIssue>) => ({
  ...forge.forgeIssueBaseRow(issue),
  ...issue.repository == null ? {} : { repository: issue.repository.full_name },
})

/** Operations of both products. */
export const giteaOperations: readonly OperationDefinition[] = [
  operation({
    id: 'repositories.search',
    title: { en: 'Find repositories', zh: '查找仓库' },
    description: 'Find repositories the account can see by name or description. '
      + 'Returns name, description, default branch, and open issue count.',
    effect: 'read',
    input: z.object({ query: z.string().default('').describe('Words in the name or description; empty lists all') }),
    async run({ http, maxItems }, { query }) {
      const read = (body: unknown) => z.object({ data: z.array(forge.ForgeRepository) }).parse(body).data
      const { items, more } = await http.list(
        read,
        { path: 'api/v1/repos/search', query: { q: query, includeDesc: true } },
        PAGES,
        maxItems,
      )
      return { more, data: items.map(forge.forgeRepositoryRow) }
    },
  }),
  operation({
    id: 'issues.search',
    title: { en: 'Search issues and pull requests', zh: '搜索议题与合并请求' },
    description: 'Search issues or pull requests across visible repositories. '
      + 'Returns repository, number, title, state, author, labels, and link.',
    effect: 'read',
    input: z.strictObject({
      type: z.enum(['issues', 'pulls']).default('issues').describe('Whether to return issues or pull requests'),
      state: forge.forgeIssueState,
      query: z.string().optional().describe('Words in title or body'),
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(body => z.array(forge.ForgeIssue).parse(body), {
        path: 'api/v1/repos/issues/search',
        query: { type: input.type, state: input.state, q: input.query },
      }, PAGES, maxItems)
      return {
        more,
        data: items.map(item => ({ ...issueRow(item), repository: item.repository?.full_name ?? '' })),
      }
    },
  }),
  operation({
    id: 'issues.list',
    title: { en: 'List issues', zh: '列出议题' },
    description: 'List issues of one repository, newest first, optionally filtered by state, words, and labels.',
    effect: 'read',
    input: z.object({
      repository,
      state: forge.forgeIssueState,
      query: z.string().optional(),
      labels: z.array(z.string()).optional(),
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(body => z.array(forge.ForgeIssue).parse(body), {
        path: 'api/v1/repos/{owner}/{repo}/issues',
        params: forge.forgePlace(input),
        query: {
          type: 'issues',
          state: input.state,
          q: input.query,
          labels: input.labels !== undefined && input.labels.length > 0 ? input.labels.join(',') : undefined,
        },
      }, PAGES, maxItems)
      return { more, data: items.map(issueRow) }
    },
  }),
  operation({
    id: 'issues.read',
    title: { en: 'Read an issue', zh: '阅读议题' },
    description: 'Read one issue with its text and comments.',
    effect: 'read',
    input: z.object({ repository, number: forge.forgeIssueNumber }),
    async run({ http, maxItems }, input) {
      const params = { ...forge.forgePlace(input), number: input.number }
      const issue = await http.json(forge.ForgeIssue, { path: 'api/v1/repos/{owner}/{repo}/issues/{number}', params })
      const comments = await http.json(z.array(forge.ForgeComment), {
        path: 'api/v1/repos/{owner}/{repo}/issues/{number}/comments',
        params,
      })
      return forge.forgeIssueReadResult(issue, issueRow(issue), comments.slice(-maxItems), comments.length > maxItems)
    },
  }),
  operation({
    id: 'issues.create',
    title: { en: 'Open an issue', zh: '新建议题' },
    description: 'Open an issue in one repository.',
    effect: 'send',
    input: z.object({ repository, title: z.string().min(1).max(255), body: z.string().default('') }),
    preview: input => `Open an issue in ${input.repository}\nTitle: ${input.title}\n\n${input.body}`,
    async run({ http }, input) {
      const issue = await http.json(forge.ForgeIssue, {
        method: 'POST',
        path: 'api/v1/repos/{owner}/{repo}/issues',
        params: forge.forgePlace(input),
        json: { title: input.title, body: input.body },
      })
      return { url: issue.html_url, data: { number: issue.number, url: issue.html_url } }
    },
  }),
  forge.forgeCommentOperation(
    z.object({ repository, number: forge.forgeIssueNumber, body: z.string().min(1) }),
    'Add a comment to an issue or a pull request.',
    'api/v1/repos',
  ),
  forge.forgeSetIssueStateOperation(
    z.object({ repository, number: forge.forgeIssueNumber, state: z.enum(['open', 'closed']) }),
    'Close or reopen an issue.',
    'api/v1/repos',
  ),
  operation({
    id: 'pull-requests.list',
    title: { en: 'List pull requests', zh: '列出合并请求' },
    description: 'List pull requests of one repository with branches, author, and state.',
    effect: 'read',
    input: z.object({ repository, state: forge.forgeIssueState }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(body => z.array(forge.ForgePull).parse(body), {
        path: 'api/v1/repos/{owner}/{repo}/pulls',
        params: forge.forgePlace(input),
        query: { state: input.state, sort: 'recentupdate' },
      }, PAGES, maxItems)
      return { more, data: items.map(forge.forgePullRow) }
    },
  }),
  operation({
    id: 'pull-requests.read',
    title: { en: 'Read a pull request', zh: '阅读合并请求' },
    description: 'Read one pull request with its text and its difference as a patch.',
    effect: 'read',
    input: z.object({ repository, number: forge.forgeIssueNumber }),
    run({ http }, input) {
      const params = { ...forge.forgePlace(input), number: input.number }
      return forge.forgeReadPull(
        http,
        { path: 'api/v1/repos/{owner}/{repo}/pulls/{number}', params },
        { path: 'api/v1/repos/{owner}/{repo}/pulls/{number}.diff', params, headers: { accept: 'text/plain' } },
      )
    },
  }),
  operation({
    id: 'pull-requests.merge',
    title: { en: 'Merge a pull request', zh: '合并合并请求' },
    description: 'Merge an open pull request at an expected head commit SHA using merge, squash, or rebase.',
    effect: 'write',
    input: z.strictObject({
      ...forge.forgeMergeBaseFields(repository),
      message: z.string().optional().describe('Optional merge commit message'),
    }),
    preview(input) {
      const lines = [`Merge ${input.repository}#${input.number} (${input.method}) at ${input.sha}`]
      if (input.message !== undefined && input.message !== '') lines.push('', input.message)
      return lines.join('\n')
    },
    async run({ http }, input) {
      await http.send({
        method: 'POST',
        path: 'api/v1/repos/{owner}/{repo}/pulls/{number}/merge',
        params: { ...forge.forgePlace(input), number: input.number },
        json: {
          Do: input.method,
          head_commit_id: input.sha,
          ...input.message === undefined ? {} : {
            MergeTitleField: input.message.split('\n')[0] ?? '',
            MergeMessageField: input.message.split('\n').slice(1).join('\n').trim(),
          },
        },
      })
      return { data: { number: input.number, merged: true, method: input.method, sha: input.sha } }
    },
  }),
  forge.forgeReadFileOperation(
    z.object({
      repository,
      path: z.string().min(1),
      ref: z.string().optional().describe('Branch, tag, or commit; the default branch when absent'),
    }),
    'Read one text file of a repository at a branch, tag, or commit.',
    'api/v1/repos',
  ),
]

/**
 * Changes of both products.
 * @param product - header names.
 * @returns the event source.
 */
export function giteaEvents(product: GiteaFamilyProduct): EventSource {
  return {
    triggers: forge.forgeEventTriggers('有新的合并请求'),
    poll: (context: AppContext, cursor) => pollSinceIsoCursor(cursor, async (sinceIso, sinceMs) => {
      const { items } = await context.http.list(body => z.array(forge.ForgeIssue).parse(body), {
        path: 'api/v1/repos/issues/search',
        query: { state: 'all', since: sinceIso },
      }, PAGES, 500)
      return items
        .filter(item => Date.parse(item.created_at) > sinceMs && item.repository != null)
        .map(item => forge.forgeOpenedEvent(item, item.repository?.full_name ?? '', item.pull_request != null))
    }),
    webhook: {
      setup: {
        en: 'On the server open Settings › Webhooks of the repository, organization, or account. '
          + 'Add the address and the secret, choose JSON, and tick issues, pull requests, and issue comments.',
        zh: '在服务器上打开仓库、组织或账户的「设置 › Web 钩子」，填入地址和密钥，选择 JSON，并勾选议题、合并请求和议题评论。',
      },
      verify: (delivery, secret) => hmacMatches(delivery.body, secret, delivery.headers[product.signatureHeader]),
      read: delivery => forge.readForgeDelivery(delivery, delivery.headers[product.eventHeader]),
    },
  }
}

/** Sign-in of both products. */
export const giteaAuth: AppDefinition['auth'] = [tokenAuth({
  prefix: 'token ',
  helpPath: 'user/settings/applications',
  scopes: ['read:user', 'write:issue', 'write:repository'],
  help: {
    en: 'On the server open Settings › Applications, create a token with the permissions below, and paste it here. '
      + 'Read permissions are enough when agents only read.',
    zh: '在服务器上打开「设置 › 应用」，按下列权限创建令牌并粘贴到这里。如果智能体只需要读取，只给读取权限即可。',
  },
})]

/**
 * Check the sign-in of both products.
 * @param context - connection and requests.
 * @returns the account and the server version.
 */
export async function giteaCheck(context: AppContext): Promise<{ readonly account: string; readonly version: string }> {
  const { http } = context
  const { version } = await http.json(z.object({ version: z.string() }), { path: 'api/v1/version' })
  const { login } = await http.json(forge.ForgePerson, { path: 'api/v1/user' })
  return { account: login, version }
}

/**
 * Shared views, result forms, draft forms, and repository scope of Forgejo and Gitea.
 * @param accent - product colour as `#rrggbb`.
 * @returns the presentation definition.
 */
export function giteaPresentation(accent: string): AppPresentation {
  return forge.forgePresentation(
    accent,
    [
      {
        id: 'pull-requests',
        title: { en: 'Pull requests', zh: '合并请求' },
        operation: 'issues.search',
        input: { type: 'pulls', state: 'open' },
        empty: { en: 'No open pull requests', zh: '没有打开的合并请求' },
      },
      {
        id: 'issues',
        title: { en: 'Issues', zh: '议题' },
        operation: 'issues.search',
        input: { type: 'issues', state: 'open' },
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
      'issues.search': {
        kind: 'items',
        title: 'title',
        details: ['repository', 'number'],
        state: forge.FORGE_ISSUE_STATE,
        person: 'author',
        at: 'updated',
        tags: 'labels',
        url: 'url',
      },
      'issues.list': {
        kind: 'items',
        title: 'title',
        details: ['number'],
        state: forge.FORGE_ISSUE_STATE,
        person: 'author',
        at: 'updated',
        tags: 'labels',
        url: 'url',
      },
    },
  )
}
