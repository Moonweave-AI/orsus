/**
 * GitHub, through its REST interface; resolving a thread uses its GraphQL interface, which only github.com serves below
 * the connected address.
 * @module
 */

import type { PageStyle } from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { CodeReviewError, headMoved } from './errors.ts'
import type { ForgeProduct, ForgeRow, ForgeScope } from './forge-types.ts'
import { parseHunks, reviewFile } from './patch.ts'
import {
  assertSameForgeHead, forgeActivity, ForgeComment, ForgeCommit, forgeMergeMethods, forgeParams, ForgePerson,
  ForgePullBase, ForgePullLabel, forgePullRow, ForgeReviewBase, forgeReviewDetail, forgeReviewState,
  ForgeStatusContext, forgeVerdictAbility, mergeConflictError, postForgeIssueComment, readForgePull,
  setForgeReviewers, splitMergeMessage, submitForgeReview,
} from './rest-forge.ts'
import { able, DRAFT, FINISHED, off, optional, time, when } from './shared.ts'
import type { ReviewRef } from './types.ts'
import type { ReviewCheck, ReviewThread, Verdict } from './views.ts'

const API_PREFIX = 'repos'
const LINKS: PageStyle = { kind: 'link' }

const Found = z.object({
  number: z.number(),
  title: z.string(),
  state: z.string(),
  draft: z.boolean().nullish(),
  html_url: z.string(),
  user: ForgePerson.nullish(),
  comments: z.number().default(0),
  updated_at: z.string(),
  repository_url: z.string(),
  pull_request: z.object({ merged_at: z.string().nullish() }).nullish(),
})
const Pull = ForgePullBase.extend({
  merged_at: z.string().nullish(),
  mergeable_state: z.string().nullish(),
  review_comments: z.number().nullish(),
})
const Repo = z.object({
  full_name: z.string(),
  permissions: z.object({
    admin: z.boolean().default(false),
    push: z.boolean().default(false),
    triage: z.boolean().default(false),
  }).nullish(),
  allow_merge_commit: z.boolean().nullish(),
  allow_squash_merge: z.boolean().nullish(),
  allow_rebase_merge: z.boolean().nullish(),
})
const LineComment = ForgeComment.extend({
  in_reply_to_id: z.number().nullish(),
  path: z.string(),
  line: z.number().nullish(),
  original_line: z.number().nullish(),
  start_line: z.number().nullish(),
  side: z.string().nullish(),
})
const CheckRuns = z.object({
  check_runs: z.array(z.object({
    name: z.string(),
    status: z.string(),
    conclusion: z.string().nullish(),
    html_url: z.string().nullish(),
    started_at: z.string().nullish(),
    completed_at: z.string().nullish(),
    output: z.object({ title: z.string().nullish() }).nullish(),
  })),
})
const Status = z.object({
  statuses: z.array(ForgeStatusContext.extend({ state: z.string() })),
})
const Change = z.object({
  filename: z.string(),
  previous_filename: z.string().nullish(),
  status: z.string(),
  additions: z.number(),
  deletions: z.number(),
  changes: z.number(),
  patch: z.string().nullish(),
})
const Threads = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        reviewThreads: z.object({
          nodes: z.array(z.object({
            id: z.string(),
            isResolved: z.boolean(),
            comments: z.object({ nodes: z.array(z.object({ databaseId: z.number().nullable() })) }),
          })),
        }),
      }),
    }),
  }),
})

const EVENTS: Readonly<Record<Verdict, string>> = {
  'approve': 'APPROVE',
  'request-changes': 'REQUEST_CHANGES',
  'comment': 'COMMENT',
}

const verdictOf = (value: string): Verdict | undefined =>
  value === 'APPROVED' ? 'approve' : value === 'CHANGES_REQUESTED' ? 'request-changes' : value === 'COMMENTED' ? 'comment' : undefined

function runState(status: string, conclusion: string | null | undefined): ReviewCheck['state'] {
  if (status !== 'completed') return 'running'
  if (conclusion === 'success') return 'passed'
  return conclusion === 'skipped' || conclusion === 'neutral' || conclusion === 'cancelled' ? 'skipped' : 'failed'
}

/** True for github.com, where the GraphQL interface is below the connected address. */
const graphql = (scope: ForgeScope): boolean => new URL(scope.baseUrl).pathname === '/'

const RESOLVE_OFF = off(
  'On GitHub Enterprise, resolve threads on the server.',
  'GitHub Enterprise 上请在服务器网页上解决讨论串。',
)

const readPull = (scope: ForgeScope, ref: ReviewRef): Promise<z.infer<typeof Pull>> =>
  readForgePull(scope, Pull, API_PREFIX, ref)

async function query<T>(
  scope: ForgeScope,
  schema: z.ZodType<T>,
  text: string,
  variables: Readonly<Record<string, JsonValue>>,
): Promise<T> {
  return scope.http.json(schema, { method: 'POST', path: 'graphql', json: { query: text, variables: { ...variables } } })
}

const THREADS_QUERY = 'query($owner:String!,$repo:String!,$number:Int!){'
  + 'repository(owner:$owner,name:$repo){pullRequest(number:$number){'
  + 'reviewThreads(first:100){nodes{id isResolved comments(first:1){nodes{databaseId}}}}}}}'

/** Thread nodes by the id of their first comment. */
async function threadStates(scope: ForgeScope, ref: ReviewRef): Promise<ReadonlyMap<number, { id: string; resolved: boolean }>> {
  if (!graphql(scope)) return new Map()
  const { owner, repo, number } = forgeParams(ref)
  const answer = await optional(query(scope, Threads, THREADS_QUERY, { owner, repo, number: Number(number) }), undefined)
  return new Map((answer?.data.repository.pullRequest.reviewThreads.nodes ?? []).flatMap((node) => {
    const first = node.comments.nodes[0]?.databaseId
    return first == null ? [] : [[first, { id: node.id, resolved: node.isResolved }] as const]
  }))
}

/** GitHub. */
export const github: ForgeProduct = {
  kind: 'github',
  sign: '#',
  operations: { comment: 'issues.comment', submit: 'issues.comment', merge: 'pull-requests.merge' },

  parseLink(url, baseUrl) {
    const host = new URL(baseUrl).host
    // The interface of github.com is served by api.github.com; its pages by github.com.
    if (url.host !== host.replace(/^api\./u, '')) return undefined
    const match = /^\/([^/]+\/[^/]+)\/pull\/(\d+)(?:\/.*)?$/u.exec(url.pathname)
    return match?.[1] === undefined || match[2] === undefined ? undefined : { repository: match[1], number: match[2] }
  },

  async list(scope, request) {
    const open = request.state === 'open'
    const filter = open ? 'is:open' : request.state === 'merged' ? 'is:merged' : 'is:closed is:unmerged'
    const search = (who: string) => scope.http.list(
      body => z.object({ items: z.array(Found) }).parse(body).items,
      { path: 'search/issues', query: { q: `is:pr ${filter} ${who}`, sort: 'updated', per_page: Math.min(request.limit, 100) } },
      LINKS,
      request.limit,
    )
    const [asked, own, others] = await Promise.all([
      open ? search('review-requested:@me') : Promise.resolve({ items: [], more: false }),
      search('author:@me'),
      open ? Promise.resolve({ items: [], more: false }) : search('involves:@me'),
    ])
    const rows = new Map<string, ForgeRow>()
    const waiting = new Set(asked.items.map(item => item.html_url))
    for (const found of [...asked.items, ...own.items, ...others.items]) {
      const repository = /\/repos\/([^/]+\/[^/]+)$/u.exec(found.repository_url)?.[1]
      if (repository === undefined) continue
      rows.set(`${repository}#${found.number}`, {
        number: String(found.number),
        repository,
        title: found.title,
        author: found.user?.login ?? '',
        state: forgeReviewState(found.state, found.pull_request?.merged_at != null, found.draft),
        from: '',
        into: '',
        head: '',
        updatedAt: time(found.updated_at),
        url: found.html_url,
        counts: { comments: found.comments },
        asked: waiting.has(found.html_url),
      })
    }
    let more = asked.more || own.more || others.more
    if (open) {
      // The team group is every open pull request of the repositories the account changed most recently.
      const repositories = await scope.http.list(
        body => z.array(Repo).parse(body),
        { path: 'user/repos', query: { sort: 'pushed', per_page: scope.teamRepositories } },
        LINKS,
        scope.teamRepositories,
      )
      more ||= repositories.more
      for (const repo of repositories.items) {
        const [owner = '', name = ''] = repo.full_name.split('/')
        const pulls = await optional(scope.http.json(z.array(Pull), {
          path: 'repos/{owner}/{repo}/pulls',
          params: { owner, repo: name },
          query: { state: 'open', sort: 'updated', direction: 'desc', per_page: 50 },
        }), [])
        for (const pull of pulls) {
          const id = `${repo.full_name}#${pull.number}`
          const held = rows.get(id)
          const row = forgePullRow(pull, repo.full_name, scope.account)
          rows.set(id, held === undefined ? row : { ...row, counts: held.counts, asked: held.asked || row.asked })
        }
      }
    }
    return { items: [...rows.values()], more }
  },

  async detail(scope, ref) {
    const params = forgeParams(ref)
    const pull = await readPull(scope, ref)
    const commit = { ...params, sha: pull.head.sha }
    const [repo, reviews, comments, commits, runs, status, labels, assignees] = await Promise.all([
      scope.http.json(Repo, { path: 'repos/{owner}/{repo}', params }),
      scope.http.list(
        body => z.array(ForgeReviewBase).parse(body),
        { path: 'repos/{owner}/{repo}/pulls/{number}/reviews', params, query: { per_page: 100 } },
        LINKS,
        200,
      ),
      scope.http.list(
        body => z.array(ForgeComment).parse(body),
        { path: 'repos/{owner}/{repo}/issues/{number}/comments', params, query: { per_page: 100 } },
        LINKS,
        200,
      ),
      scope.http.list(
        body => z.array(ForgeCommit).parse(body),
        { path: 'repos/{owner}/{repo}/pulls/{number}/commits', params, query: { per_page: 100 } },
        LINKS,
        100,
      ),
      optional(
        scope.http.json(CheckRuns, { path: 'repos/{owner}/{repo}/commits/{sha}/check-runs', params: commit, query: { per_page: 100 } }),
        { check_runs: [] },
      ),
      optional(scope.http.json(Status, { path: 'repos/{owner}/{repo}/commits/{sha}/status', params: commit }), { statuses: [] }),
      optional(
        scope.http.list(
          body => z.array(ForgePullLabel).parse(body),
          { path: 'repos/{owner}/{repo}/labels', params, query: { per_page: 100 } },
          LINKS,
          100,
        ),
        { items: [], more: false },
      ),
      optional(scope.http.json(z.array(ForgePerson), { path: 'repos/{owner}/{repo}/assignees', params, query: { per_page: 100 } }), []),
    ])
    const row = forgePullRow(pull, ref.repository, scope.account)
    const checks: ReviewCheck[] = [
      ...runs.check_runs.map((run): ReviewCheck => ({
        name: run.name,
        state: runState(run.status, run.conclusion),
        ...run.output?.title ? { detail: run.output.title } : {},
        ...run.html_url ? { url: run.html_url } : {},
        ...run.started_at && run.completed_at ? { durationMs: Math.max(0, time(run.completed_at) - time(run.started_at)) } : {},
      })),
      ...status.statuses.map((check): ReviewCheck => ({
        name: check.context,
        state: check.state === 'success' ? 'passed' : check.state === 'pending' ? 'running' : 'failed',
        ...check.description ? { detail: check.description } : {},
        ...check.target_url ? { url: check.target_url } : {},
      })),
    ]
    const activity = forgeActivity(commits.items, comments.items, reviews.items, verdictOf)
    const open = pull.state === 'open'
    const own = row.author === scope.account
    const push = repo.permissions?.push === true
    const triage = push || repo.permissions?.triage === true
    const methods = forgeMergeMethods(repo.allow_merge_commit, repo.allow_squash_merge, repo.allow_rebase_merge)
    const verdict = forgeVerdictAbility(open, own)
    const given = reviews.items.flatMap((review) => {
      const mapped = verdictOf(review.state)
      return mapped === undefined ? [] : [{
        name: review.user?.login ?? '',
        verdict: mapped,
        at: time(review.submitted_at),
        ...review.commit_id && review.commit_id !== pull.head.sha ? { stale: true } : {},
      }]
    })
    const noTriage = off(
      'The account has no triage permission in this repository.',
      '该账户在此仓库中没有分类整理权限。',
    )
    return forgeReviewDetail(
      pull,
      row,
      { checks, activity, given, labelChoices: labels.items, assignees },
      {
        comment: able,
        lineComment: when(open, FINISHED),
        rangeComment: when(open, FINISHED),
        reply: able,
        resolve: graphql(scope) ? able : RESOLVE_OFF,
        approve: verdict,
        requestChanges: verdict,
        merge: !open ? FINISHED
          : row.state === 'draft' ? DRAFT
            : !push ? off('The account has no permission to merge in this repository.', '该账户无权在此仓库中合并。')
              : pull.mergeable === false ? off(
                'This branch conflicts with its target. Update the branch first.',
                '该分支与目标分支冲突。请先更新分支。',
              )
                : pull.mergeable_state === 'blocked' ? off(
                  'A rule of the target branch is not met yet, such as a required review or check.',
                  '尚未满足目标分支的规则，例如必需的评审或检查。',
                )
                  : methods.length === 0 ? off('The repository allows no merge method.', '该仓库未启用任何合并方式。') : able,
        labels: when(triage, noTriage),
        reviewers: !open ? FINISHED : when(triage || own, noTriage),
        methods,
      },
    )
  },

  async files(scope, ref) {
    const params = forgeParams(ref)
    const pull = await readPull(scope, ref)
    const [changes, comments, states] = await Promise.all([
      scope.http.list(
        body => z.array(Change).parse(body),
        { path: 'repos/{owner}/{repo}/pulls/{number}/files', params, query: { per_page: 100 } },
        LINKS,
        scope.maxFiles,
      ),
      scope.http.list(
        body => z.array(LineComment).parse(body),
        { path: 'repos/{owner}/{repo}/pulls/{number}/comments', params, query: { per_page: 100 } },
        LINKS,
        500,
      ),
      threadStates(scope, ref),
    ])
    const threads = new Map<number, ReviewThread>()
    for (const comment of [...comments.items].sort((a, b) => time(a.created_at) - time(b.created_at))) {
      const root = comment.in_reply_to_id ?? comment.id
      const entry = {
        id: String(comment.id),
        author: comment.user?.login ?? '',
        body: comment.body ?? '',
        at: time(comment.created_at),
        ...comment.html_url ? { url: comment.html_url } : {},
      }
      const held = threads.get(root)
      if (held !== undefined) {
        threads.set(root, { ...held, comments: [...held.comments, entry] })
        continue
      }
      const line = comment.line ?? comment.original_line ?? 1
      threads.set(root, {
        id: String(root),
        path: comment.path,
        side: comment.side === 'LEFT' ? 'old' : 'new',
        line,
        ...comment.start_line != null && comment.start_line !== line ? { startLine: comment.start_line } : {},
        resolved: states.get(root)?.resolved ?? false,
        outdated: comment.line == null,
        comments: [entry],
      })
    }
    return {
      head: pull.head.sha,
      files: changes.items.map((change) => {
        const status = change.status === 'added' || change.status === 'copied' ? 'added'
          : change.status === 'removed' ? 'deleted' : change.status === 'renamed' ? 'renamed' : 'modified'
        const hunks = change.patch == null ? [] : parseHunks(change.patch)
        // Without a patch, a file with changed lines is too large to send; one without is binary.
        const missing = change.patch == null && !(status === 'renamed' && change.changes === 0)
        return reviewFile({
          path: change.filename,
          ...change.previous_filename ? { previousPath: change.previous_filename } : {},
          status,
          binary: missing && change.changes === 0,
          oversized: missing && change.changes > 0,
          hunks,
          additions: change.additions,
          deletions: change.deletions,
        }, scope.maxDiffLines)
      }),
      more: changes.more,
      threads: [...threads.values()],
    }
  },

  async comment(scope, input) {
    if (input.path === undefined) {
      await postForgeIssueComment(scope, API_PREFIX, input.key, input.body)
      return
    }
    await assertSameForgeHead(scope, API_PREFIX, input.key, input.head ?? '')
    const side = input.side === 'old' ? 'LEFT' : 'RIGHT'
    await scope.http.send({
      method: 'POST',
      path: 'repos/{owner}/{repo}/pulls/{number}/comments',
      params: forgeParams(input.key),
      json: {
        body: input.body,
        commit_id: input.head ?? '',
        path: input.path,
        line: input.line ?? 0,
        side,
        ...input.startLine === undefined || input.startLine === input.line ? {} : { start_line: input.startLine, start_side: side },
      },
    })
  },

  async reply(scope, input) {
    await scope.http.send({
      method: 'POST',
      path: 'repos/{owner}/{repo}/pulls/{number}/comments/{thread}/replies',
      params: { ...forgeParams(input.key), thread: input.thread },
      json: { body: input.body },
    })
  },

  async resolve(scope, input) {
    if (!graphql(scope)) throw new CodeReviewError('CODE_REVIEW_UNAVAILABLE', RESOLVE_OFF.reason ?? { en: '', zh: '' })
    const thread = (await threadStates(scope, input.key)).get(Number(input.thread))
    if (thread === undefined) {
      throw new CodeReviewError('CODE_REVIEW_UNKNOWN', {
        en: 'This thread no longer exists. Open the review again.',
        zh: '该讨论串已不存在。请重新打开评审。',
      })
    }
    const action = input.resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
    const answer = await query(
      scope,
      z.object({ errors: z.array(z.unknown()).optional() }),
      `mutation($id:ID!){${action}(input:{threadId:$id}){thread{id}}}`,
      { id: thread.id },
    )
    if (answer.errors !== undefined && answer.errors.length > 0) {
      throw new CodeReviewError('CODE_REVIEW_FAILED', {
        en: 'GitHub refused to change this thread. Check the permissions of the token.',
        zh: 'GitHub 拒绝修改该讨论串。请检查令牌权限。',
      })
    }
  },

  submit: (scope, input) => submitForgeReview(scope, API_PREFIX, EVENTS, input),

  async merge(scope, input) {
    await assertSameForgeHead(scope, API_PREFIX, input.key, input.head)
    const split = input.message === undefined ? undefined : splitMergeMessage(input.message)
    const answer = await scope.http.send({
      method: 'PUT',
      path: 'repos/{owner}/{repo}/pulls/{number}/merge',
      params: forgeParams(input.key),
      accept: [405, 409],
      json: {
        sha: input.head,
        merge_method: input.method,
        ...split === undefined ? {} : { commit_title: split.title, commit_message: split.body },
      },
    })
    if (answer.status === 409) throw headMoved()
    if (answer.status === 405) {
      const en = 'GitHub cannot merge this branch: it conflicts with its target, or a rule of the repository is not met. '
        + 'Open it on GitHub to see which.'
      throw mergeConflictError(en, 'GitHub 无法合并该分支：与目标分支冲突，或未满足仓库规则。请在 GitHub 上查看原因。')
    }
    return { commit: z.object({ sha: z.string() }).parse(JSON.parse(answer.text())).sha }
  },

  async setLabels(scope, ref, names) {
    await scope.http.send({
      method: 'PUT',
      path: 'repos/{owner}/{repo}/issues/{number}/labels',
      params: forgeParams(ref),
      json: { labels: [...names] },
    })
  },

  setReviewers: (scope, ref, names) => setForgeReviewers(scope, API_PREFIX, ref, names),
}
