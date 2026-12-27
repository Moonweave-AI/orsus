/**
 * Forgejo and Gitea, which serve the same `/api/v1` interface.
 * @module
 */

import type { PageStyle } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { CodeReviewError } from './errors.ts'
import type { ForgeProduct, ForgeRow, ForgeScope } from './forge-types.ts'
import { parsePatch, reviewFile } from './patch.ts'
import * as rest from './rest-forge.ts'
import { able, DRAFT, FINISHED, off, optional, time, when } from './shared.ts'
import type { ReviewRef } from './types.ts'
import type { ReviewCheck, ReviewThread, Verdict } from './views.ts'

const API_PREFIX = 'api/v1/repos'
const PAGES: PageStyle = { kind: 'page', page: 'page', size: 'limit', perPage: 50 }

const RepoLabel = rest.ForgePullLabel.extend({ id: z.number() })
const Found = z.object({
  number: z.number(),
  title: z.string(),
  state: z.string(),
  html_url: z.string(),
  user: rest.ForgePerson.nullish(),
  comments: z.number().default(0),
  updated_at: z.string(),
  repository: z.object({ full_name: z.string() }),
  pull_request: z.object({ merged: z.boolean().nullish(), draft: z.boolean().nullish() }).nullish(),
})
const Repo = z.object({
  permissions: z.object({ admin: z.boolean().default(false), push: z.boolean().default(false) }).nullish(),
  allow_merge_commits: z.boolean().nullish(),
  allow_squash_merge: z.boolean().nullish(),
  allow_rebase: z.boolean().nullish(),
  default_merge_style: z.string().nullish(),
})
const Pull = rest.ForgePullBase.extend({
  merge_commit_sha: z.string().nullish(),
})
const Review = rest.ForgeReviewBase.extend({
  stale: z.boolean().nullish(),
  dismissed: z.boolean().nullish(),
  comments_count: z.number().nullish(),
})
const LineComment = rest.ForgeComment.extend({
  path: z.string(),
  position: z.number().nullish(),
  original_position: z.number().nullish(),
  resolver: rest.ForgePerson.nullish(),
})
const Status = z.object({
  statuses: z.array(rest.ForgeStatusContext.extend({ status: z.string() })).nullish(),
})

const CHECK_STATES: Readonly<Record<string, ReviewCheck['state']>> = {
  success: 'passed',
  failure: 'failed',
  error: 'failed',
  warning: 'failed',
  pending: 'running',
  skipped: 'skipped',
}

const verdictOf = (value: string): Verdict | undefined =>
  value === 'APPROVED' ? 'approve' : value === 'REQUEST_CHANGES' ? 'request-changes' : value === 'COMMENT' ? 'comment' : undefined

const EVENTS: Readonly<Record<Verdict, string>> = {
  'approve': 'APPROVED',
  'request-changes': 'REQUEST_CHANGES',
  'comment': 'COMMENT',
}

const readPull = (scope: ForgeScope, ref: ReviewRef): Promise<z.infer<typeof Pull>> =>
  rest.readForgePull(scope, Pull, API_PREFIX, ref)

function product(kind: 'forgejo' | 'gitea'): ForgeProduct {
  const unsupported = {
    reply: off(
      'This server has no interface to answer a review thread. Comment on the line instead.',
      '该服务器不提供回复评审讨论串的接口。请直接在该行发表评论。',
    ),
    resolve: off(
      'This server has no interface to resolve a thread. Resolve it on the server.',
      '该服务器不提供解决讨论串的接口。请在服务器网页上处理。',
    ),
    range: off('This server comments on one line at a time.', '该服务器一次只能评论一行。'),
  }
  const refuse = (ability: { readonly reason?: { readonly en: string; readonly zh: string } }): never => {
    throw new CodeReviewError('CODE_REVIEW_UNAVAILABLE', ability.reason ?? { en: 'Not available.', zh: '不可用。' })
  }
  const repoLabels = (scope: ForgeScope, ref: ReviewRef) => optional(
    scope.http.list(
      body => z.array(RepoLabel).parse(body),
      { path: 'api/v1/repos/{owner}/{repo}/labels', params: rest.forgeParams(ref) },
      PAGES,
      100,
    ),
    { items: [], more: false },
  )

  return {
    kind,
    sign: '#',
    operations: { comment: 'issues.comment', submit: 'issues.comment', merge: 'pull-requests.merge' },

    parseLink(url, baseUrl) {
      const base = new URL(baseUrl)
      const prefix = base.pathname.replace(/\/+$/u, '')
      if (url.host !== base.host || !url.pathname.startsWith(`${prefix}/`)) return undefined
      const match = /^\/([^/]+\/[^/]+)\/pulls\/(\d+)(?:\/.*)?$/u.exec(url.pathname.slice(prefix.length))
      return match?.[1] === undefined || match[2] === undefined ? undefined : { repository: match[1], number: match[2] }
    },

    async list(scope, query, read) {
      const search = async (filter: Readonly<Record<string, boolean>>) => read(scope.http.list(
        body => z.array(Found).parse(body),
        { path: 'api/v1/repos/issues/search', query: { type: 'pulls', state: query.state === 'open' ? 'open' : 'closed', ...filter } },
        PAGES,
        query.limit,
      ), { items: [], more: false }, filter['review_requested'] ? 'requested' : filter['created'] ? 'authored' : 'pulls')
      const [asked, own, all] = await Promise.all([search({ review_requested: true }), search({ created: true }), search({})])
      const waiting = new Set(asked.items.map(item => `${item.repository.full_name}#${item.number}`))
      const rows = new Map<string, ForgeRow>()
      for (const found of [...asked.items, ...own.items, ...all.items]) {
        const id = `${found.repository.full_name}#${found.number}`
        const current = rest.forgeReviewState(found.state, found.pull_request?.merged === true, found.pull_request?.draft)
        if ((query.state === 'merged' && current !== 'merged') || (query.state === 'closed' && current !== 'closed')) continue
        rows.set(id, {
          number: String(found.number),
          repository: found.repository.full_name,
          title: found.title,
          author: found.user?.login ?? '',
          state: current,
          from: '',
          into: '',
          head: '',
          updatedAt: time(found.updated_at),
          url: found.html_url,
          counts: { comments: found.comments },
          asked: waiting.has(id),
        })
      }
      return { items: [...rows.values()], more: asked.more || own.more || all.more }
    },

    async detail(scope, ref) {
      const params = rest.forgeParams(ref)
      const pull = await readPull(scope, ref)
      const [repo, reviews, comments, commits, status, labels, assignees] = await Promise.all([
        scope.http.json(Repo, { path: 'api/v1/repos/{owner}/{repo}', params }),
        scope.http.list(
          body => z.array(Review).parse(body),
          { path: 'api/v1/repos/{owner}/{repo}/pulls/{number}/reviews', params },
          PAGES,
          200,
        ),
        scope.http.json(z.array(rest.ForgeComment), { path: 'api/v1/repos/{owner}/{repo}/issues/{number}/comments', params }),
        optional(
          scope.http.json(z.array(rest.ForgeCommit), { path: 'api/v1/repos/{owner}/{repo}/pulls/{number}/commits', params, query: { limit: 50 } }),
          [],
        ),
        optional(
          scope.http.json(Status, { path: 'api/v1/repos/{owner}/{repo}/commits/{sha}/status', params: { ...params, sha: pull.head.sha } }),
          {},
        ),
        repoLabels(scope, ref),
        optional(scope.http.json(z.array(rest.ForgePerson), { path: 'api/v1/repos/{owner}/{repo}/assignees', params }), []),
      ])
      const row = rest.forgePullRow(pull, ref.repository, scope.account)
      const checks = (status.statuses ?? []).map((check): ReviewCheck => ({
        name: check.context,
        state: CHECK_STATES[check.status] ?? 'running',
        ...check.description ? { detail: check.description } : {},
        ...check.target_url ? { url: check.target_url } : {},
      }))
      const activity = rest.forgeActivity(commits, comments, reviews.items, verdictOf)
      const open = pull.state === 'open'
      const own = row.author === scope.account
      const push = repo.permissions?.push === true
      const methods = rest.forgeMergeMethods(repo.allow_merge_commits, repo.allow_squash_merge, repo.allow_rebase)
      methods.sort((left, right) => Number(right === repo.default_merge_style) - Number(left === repo.default_merge_style))
      const verdict = rest.forgeVerdictAbility(open, own)
      const given = reviews.items.flatMap((review) => {
        const mapped = verdictOf(review.state)
        return mapped === undefined || review.dismissed === true ? [] : [{
          name: review.user?.login ?? '',
          verdict: mapped,
          at: time(review.submitted_at),
          ...review.stale ? { stale: true } : {},
        }]
      })
      const noWrite = off(
        'The account has no write permission in this repository.',
        '该账户在此仓库中没有写权限。',
      )
      return rest.forgeReviewDetail(
        pull,
        row,
        { checks, activity, given, labelChoices: labels.items, assignees },
        {
          comment: able,
          lineComment: when(open, FINISHED),
          rangeComment: unsupported.range,
          reply: unsupported.reply,
          resolve: unsupported.resolve,
          approve: verdict,
          requestChanges: verdict,
          merge: !open ? FINISHED
            : row.state === 'draft' ? DRAFT
              : !push ? off('The account has no permission to merge in this repository.', '该账户无权在此仓库中合并。')
                : pull.mergeable === false ? off(
                  'The branch conflicts with its target or is still being checked. Update the branch first.',
                  '该分支与目标分支冲突或仍在检查中。请先更新分支。',
                )
                  : methods.length === 0 ? off('The repository allows no merge method.', '该仓库未启用任何合并方式。') : able,
          labels: when(push, noWrite),
          reviewers: !open ? FINISHED : when(push || own, noWrite),
          methods,
        },
      )
    },

    async files(scope, ref) {
      const params = rest.forgeParams(ref)
      const pull = await readPull(scope, ref)
      const [patch, reviews] = await Promise.all([
        scope.http.send({ path: 'api/v1/repos/{owner}/{repo}/pulls/{number}.diff', params, headers: { accept: 'text/plain' } }),
        scope.http.list(
          body => z.array(Review).parse(body),
          { path: 'api/v1/repos/{owner}/{repo}/pulls/{number}/reviews', params },
          PAGES,
          200,
        ),
      ])
      const parsed = parsePatch(patch.text())
      const threads = new Map<string, ReviewThread>()
      for (const review of reviews.items.filter(item => (item.comments_count ?? 0) > 0)) {
        const comments = await scope.http.json(z.array(LineComment), {
          path: 'api/v1/repos/{owner}/{repo}/pulls/{number}/reviews/{review}/comments',
          params: { ...params, review: review.id },
        })
        for (const comment of comments) {
          const side = (comment.position ?? 0) > 0 ? 'new' : 'old'
          const line = (side === 'new' ? comment.position : comment.original_position) ?? 0
          const id = `${comment.path}:${side}:${line}`
          const held = threads.get(id)
          const entry = {
            id: String(comment.id),
            author: comment.user?.login ?? '',
            body: comment.body ?? '',
            at: time(comment.created_at),
            ...comment.html_url ? { url: comment.html_url } : {},
          }
          threads.set(id, held === undefined
            ? {
              id,
              path: comment.path,
              side,
              line: Math.max(line, 1),
              resolved: comment.resolver != null,
              outdated: line === 0 || review.stale === true,
              comments: [entry],
            }
            : {
              ...held,
              resolved: held.resolved || comment.resolver != null,
              comments: [...held.comments, entry].sort((a, b) => a.at - b.at),
            })
        }
      }
      return {
        head: pull.head.sha,
        files: parsed.slice(0, scope.maxFiles).map(file => reviewFile(file, scope.maxDiffLines)),
        more: parsed.length > scope.maxFiles,
        threads: [...threads.values()],
      }
    },

    async comment(scope, input) {
      if (input.path === undefined) {
        await rest.postForgeIssueComment(scope, API_PREFIX, input.key, input.body)
        return
      }
      if (input.startLine !== undefined && input.startLine !== input.line) refuse(unsupported.range)
      await rest.assertSameForgeHead(scope, API_PREFIX, input.key, input.head ?? '')
      const position = input.side === 'old' ? { old_position: input.line ?? 0 } : { new_position: input.line ?? 0 }
      await scope.http.send({
        method: 'POST',
        path: 'api/v1/repos/{owner}/{repo}/pulls/{number}/reviews',
        params: rest.forgeParams(input.key),
        json: {
          event: 'COMMENT',
          commit_id: input.head ?? '',
          body: '',
          comments: [{ path: input.path, body: input.body, ...position }],
        },
      })
    },

    reply: () => Promise.resolve().then(() => refuse(unsupported.reply)),
    resolve: () => Promise.resolve().then(() => refuse(unsupported.resolve)),

    submit: (scope, input) => rest.submitForgeReview(scope, API_PREFIX, EVENTS, input),

    async merge(scope, input) {
      await rest.assertSameForgeHead(scope, API_PREFIX, input.key, input.head)
      const split = input.message === undefined ? undefined : rest.splitMergeMessage(input.message)
      const answer = await scope.http.send({
        method: 'POST',
        path: 'api/v1/repos/{owner}/{repo}/pulls/{number}/merge',
        params: rest.forgeParams(input.key),
        accept: [405, 409],
        json: {
          Do: input.method,
          head_commit_id: input.head,
          ...split === undefined ? {} : { MergeTitleField: split.title, MergeMessageField: split.body },
        },
      })
      if (answer.status === 405 || answer.status === 409) {
        await rest.assertSameForgeHead(scope, API_PREFIX, input.key, input.head)
        const en = 'The server cannot merge this branch: it conflicts with its target, or a rule of the repository is not met. '
          + 'Open the review on the server to see which.'
        throw rest.mergeConflictError(en, '服务器无法合并该分支：与目标分支冲突，或未满足仓库规则。请在服务器网页上查看原因。')
      }
      return { commit: (await readPull(scope, input.key)).merge_commit_sha ?? '' }
    },

    async setLabels(scope, ref, names) {
      const known = await repoLabels(scope, ref)
      const ids = names.map((name) => {
        const label = known.items.find(item => item.name === name)
        if (label === undefined) {
          throw new CodeReviewError('CODE_REVIEW_INVALID', {
            en: `The repository has no label "${name}".`,
            zh: `仓库中没有标签“${name}”。`,
          })
        }
        return label.id
      })
      await scope.http.send({
        method: 'PUT',
        path: 'api/v1/repos/{owner}/{repo}/issues/{number}/labels',
        params: rest.forgeParams(ref),
        json: { labels: ids },
      })
    },

    setReviewers: (scope, ref, names) => rest.setForgeReviewers(scope, API_PREFIX, ref, names),
  }
}

/** Forgejo. */
export const forgejo: ForgeProduct = product('forgejo')

/** Gitea. */
export const gitea: ForgeProduct = product('gitea')
