/**
 * GitLab, through its REST interface version 4. It has no verdict that requests changes.
 * @module
 */

import type { PageStyle } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { CodeReviewError, headMoved } from './errors.ts'
import type { ForgeProduct, ForgeRow, ForgeScope } from './forge-types.ts'
import { parseHunks, reviewFile } from './patch.ts'
import { able, DRAFT, FINISHED, linkedIssues, off, optional, reviewers, summarize, time, when } from './shared.ts'
import type { ReviewRef } from './types.ts'
import type { MergeMethod, ReviewActivity, ReviewCheck, ReviewFile, ReviewState, ReviewThread } from './views.ts'

const PAGES: PageStyle = { kind: 'page', page: 'page', size: 'per_page', perPage: 100 }

const Person = z.object({ id: z.number().optional(), username: z.string() })
const Request = z.object({
  iid: z.number(), title: z.string(), description: z.string().nullish(), state: z.string(), draft: z.boolean().nullish(),
  source_branch: z.string(), target_branch: z.string(), sha: z.string().nullish(), updated_at: z.string(), web_url: z.string(),
  user_notes_count: z.number().nullish(), author: Person.nullish(), reviewers: z.array(Person).nullish(),
  labels: z.array(z.string()).nullish(),
  references: z.object({ full: z.string() }), has_conflicts: z.boolean().nullish(), detailed_merge_status: z.string().nullish(),
  diff_refs: z.object({ base_sha: z.string(), start_sha: z.string(), head_sha: z.string() }).nullish(),
  user: z.object({ can_merge: z.boolean() }).nullish(), merge_commit_sha: z.string().nullish(), squash_commit_sha: z.string().nullish(),
  changes_count: z.string().nullish(),
})
const Project = z.object({
  id: z.number(), path_with_namespace: z.string(), merge_method: z.string().nullish(), squash_option: z.string().nullish(),
  permissions: z.object({
    project_access: z.object({ access_level: z.number() }).nullish(), group_access: z.object({ access_level: z.number() }).nullish(),
  }).nullish(),
})
const Approvals = z.object({
  approved_by: z.array(z.object({ user: Person })).default([]), user_can_approve: z.boolean().nullish(),
  user_has_approved: z.boolean().nullish(),
})
const Position = z.object({
  new_path: z.string().nullish(), old_path: z.string().nullish(), new_line: z.number().nullish(), old_line: z.number().nullish(),
  head_sha: z.string().nullish(),
})
const Note = z.object({
  id: z.number(), type: z.string().nullish(), body: z.string(), system: z.boolean().default(false), author: Person.nullish(),
  created_at: z.string(), resolved: z.boolean().nullish(), position: Position.nullish(),
})
const Discussion = z.object({ id: z.string(), notes: z.array(Note) })
const Commit = z.object({ id: z.string(), title: z.string(), author_name: z.string(), created_at: z.string(),
  web_url: z.string().nullish() })
const Status = z.object({
  name: z.string(), status: z.string(), description: z.string().nullish(), target_url: z.string().nullish(),
  started_at: z.string().nullish(), finished_at: z.string().nullish(),
})
const Label = z.object({ name: z.string(), color: z.string().nullish() })
const Diff = z.object({
  old_path: z.string(), new_path: z.string(), diff: z.string().nullish(), new_file: z.boolean().default(false),
  renamed_file: z.boolean().default(false), deleted_file: z.boolean().default(false), too_large: z.boolean().nullish(),
  collapsed: z.boolean().nullish(), generated_file: z.boolean().nullish(),
})

const at = (ref: ReviewRef): { project: string; number: string } => ({ project: ref.repository, number: ref.number })

const state = (request: z.infer<typeof Request>): ReviewState =>
  request.state === 'merged' ? 'merged' : request.state === 'closed' || request.state === 'locked' ? 'closed' : request.draft === true ? 'draft' : 'open'

const CHECK_STATES: Readonly<Record<string, ReviewCheck['state']>> = {
  success: 'passed', failed: 'failed', canceled: 'skipped', skipped: 'skipped', manual: 'skipped',
}

const NO_REQUEST_CHANGES = off('GitLab has no way to request changes from outside its pages. Comment, or withhold your approval.', 'GitLab 未提供请求修改的接口。请发表评论，或暂不批准。')
const ONE_LINE = off('Orsus comments on one line at a time on GitLab.', '在 GitLab 上，Orsus 一次只能评论一行。')

function row(request: z.infer<typeof Request>, account: string): ForgeRow {
  const [repository = '', number = String(request.iid)] = request.references.full.split('!')
  const changed = Number.parseInt(request.changes_count ?? '', 10)
  return {
    number, repository, title: request.title, author: request.author?.username ?? '', state: state(request),
    from: request.source_branch, into: request.target_branch, head: request.sha ?? '', updatedAt: time(request.updated_at), url: request.web_url,
    counts: {
      ...request.user_notes_count == null ? {} : { comments: request.user_notes_count },
      ...Number.isNaN(changed) ? {} : { files: changed },
    },
    asked: (request.reviewers ?? []).some(person => person.username === account),
  }
}

const readRequest = (scope: ForgeScope, ref: ReviewRef): Promise<z.infer<typeof Request>> =>
  scope.http.json(Request, { path: 'api/v4/projects/{project}/merge_requests/{number}', params: at(ref) })

async function sameHead(scope: ForgeScope, ref: ReviewRef, head: string): Promise<z.infer<typeof Request>> {
  const request = await readRequest(scope, ref)
  if (request.sha !== head) throw headMoved()
  return request
}

const readDiffs = (scope: ForgeScope, ref: ReviewRef) => scope.http.list(
  body => z.array(Diff).parse(body), { path: 'api/v4/projects/{project}/merge_requests/{number}/diffs', params: at(ref) }, PAGES, scope.maxFiles,
)

function fileOf(diff: z.infer<typeof Diff>, maxLines: number): ReviewFile {
  const text = diff.diff ?? ''
  const binary = /^(Binary files |GIT binary patch)/mu.test(text)
  return reviewFile({
    path: diff.new_path,
    ...diff.renamed_file ? { previousPath: diff.old_path } : {},
    status: diff.new_file ? 'added' : diff.deleted_file ? 'deleted' : diff.renamed_file ? 'renamed' : 'modified',
    binary,
    oversized: diff.too_large === true || (diff.collapsed === true && text === ''),
    hunks: parseHunks(text),
  }, maxLines)
}

/** Both line numbers of one line of a diff; an unchanged line needs both, a changed line has one. */
function lineNumbers(file: ReviewFile | undefined, side: 'old' | 'new', line: number): { old_line?: number; new_line?: number } {
  if (file?.diff.kind === 'text') {
    for (const hunk of file.diff.hunks) {
      let before = hunk.oldStart
      let after = hunk.newStart
      for (const text of hunk.lines) {
        const mark = text[0]
        const hit = side === 'old' ? mark !== '+' && before === line : mark !== '-' && after === line
        if (hit) return mark === '+' ? { new_line: after } : mark === '-' ? { old_line: before } : { old_line: before, new_line: after }
        if (mark !== '+') before++
        if (mark !== '-') after++
      }
    }
  }
  return side === 'old' ? { old_line: line } : { new_line: line }
}

const member = (scope: ForgeScope, ref: ReviewRef) => optional(
  scope.http.list(body => z.array(Person).parse(body), { path: 'api/v4/projects/{project}/members/all', params: at(ref) }, PAGES, 200),
  { items: [], more: false },
)

/** GitLab. */
export const gitlab: ForgeProduct = {
  kind: 'gitlab',
  sign: '!',
  operations: { comment: 'merge-requests.comment', submit: 'merge-requests.comment', merge: 'merge-requests.merge' },

  parseLink(url, baseUrl) {
    const base = new URL(baseUrl)
    const prefix = base.pathname.replace(/\/+$/u, '')
    if (url.host !== base.host || !url.pathname.startsWith(`${prefix}/`)) return undefined
    const match = /^\/(.+?)\/-\/merge_requests\/(\d+)(?:\/.*)?$/u.exec(url.pathname.slice(prefix.length))
    return match?.[1] === undefined || match[2] === undefined ? undefined : { repository: match[1], number: match[2] }
  },

  async list(scope, query, collect) {
    const wanted = query.state === 'open' ? 'opened' : query.state
    const read = (filter: Readonly<Record<string, string>>) => collect(scope.http.list(
      body => z.array(Request).parse(body),
      { path: 'api/v4/merge_requests', query: { state: wanted, order_by: 'updated_at', ...filter } },
      PAGES, query.limit,
    ), { items: [], more: false }, filter['reviewer_username'] ? 'requested' : 'authored')
    const [asked, own] = await Promise.all([
      read({ scope: 'all', reviewer_username: scope.account }),
      read({ scope: 'created_by_me' }),
    ])
    const rows = new Map<string, ForgeRow>()
    const add = (request: z.infer<typeof Request>): void => { rows.set(request.references.full, row(request, scope.account)) }
    asked.items.forEach(add)
    own.items.forEach(add)
    let more = asked.more || own.more
    if (query.state === 'open') {
      // The team group is every open merge request of the member's most recently active projects.
      const projects = await collect(scope.http.list(
        body => z.array(Project).parse(body),
        { path: 'api/v4/projects', query: { membership: true, order_by: 'last_activity_at' } },
        { kind: 'page', page: 'page', size: 'per_page', perPage: Math.min(100, scope.teamRepositories) }, scope.teamRepositories,
      ), { items: [], more: false }, 'repositories')
      more ||= projects.more
      for (const project of projects.items) {
        const found = await collect(scope.http.json(z.array(Request), {
          path: 'api/v4/projects/{project}/merge_requests', params: { project: project.id },
          query: { state: 'opened', order_by: 'updated_at', per_page: 50 },
        }), [], 'pulls')
        found.forEach(add)
      }
    }
    return { items: [...rows.values()], more }
  },

  async detail(scope, ref) {
    const params = at(ref)
    const request = await readRequest(scope, ref)
    const [project, approvals, discussions, commits, statuses, labels, members] = await Promise.all([
      scope.http.json(Project, { path: 'api/v4/projects/{project}', params }),
      optional(scope.http.json(Approvals, { path: 'api/v4/projects/{project}/merge_requests/{number}/approvals', params }), { approved_by: [] }),
      scope.http.list(body => z.array(Discussion).parse(body), { path: 'api/v4/projects/{project}/merge_requests/{number}/discussions', params }, PAGES, 300),
      scope.http.list(body => z.array(Commit).parse(body), { path: 'api/v4/projects/{project}/merge_requests/{number}/commits', params }, PAGES, 100),
      optional(scope.http.json(z.array(Status), {
        path: 'api/v4/projects/{project}/repository/commits/{sha}/statuses', params: { ...params, sha: request.sha ?? '' }, query: { per_page: 100 },
      }), []),
      optional(scope.http.list(body => z.array(Label).parse(body), { path: 'api/v4/projects/{project}/labels', params }, PAGES, 100), { items: [], more: false }),
      member(scope, ref),
    ])
    const item = row(request, scope.account)
    const checks = statuses.map((status): ReviewCheck => ({
      name: status.name, state: CHECK_STATES[status.status] ?? 'running',
      ...status.description ? { detail: status.description } : {},
      ...status.target_url ? { url: status.target_url } : {},
      ...status.started_at && status.finished_at ? { durationMs: Math.max(0, time(status.finished_at) - time(status.started_at)) } : {},
    }))
    const notes = discussions.items.flatMap(discussion => discussion.notes).filter(note => note.type !== 'DiffNote')
    const activity: ReviewActivity[] = [
      ...commits.items.map((commit): ReviewActivity => ({
        id: `commit-${commit.id}`, kind: 'commit', author: commit.author_name, body: commit.title, at: time(commit.created_at), commit: commit.id,
        ...commit.web_url ? { url: commit.web_url } : {},
      })),
      ...notes.map((note): ReviewActivity => ({
        id: `note-${note.id}`, kind: note.system ? 'state' : 'comment', author: note.author?.username ?? '', body: note.body, at: time(note.created_at),
      })),
    ].sort((left, right) => left.at - right.at)
    const open = request.state === 'opened'
    const own = item.author === scope.account
    const level = Math.max(project.permissions?.project_access?.access_level ?? 0, project.permissions?.group_access?.access_level ?? 0)
    const methods: MergeMethod[] = project.squash_option === 'always' ? ['squash'] : project.squash_option === 'never' ? ['merge'] : ['merge', 'squash']
    return {
      item: { ...item, checks: summarize(checks) },
      description: request.description ?? '',
      reviewers: reviewers(
        approvals.approved_by.map(entry => ({ name: entry.user.username, verdict: 'approve' as const, at: time(request.updated_at) })),
        (request.reviewers ?? []).map(person => person.username)
          .filter(name => !approvals.approved_by.some(entry => entry.user.username === name)),
        (request.reviewers ?? []).map(person => person.username),
      ),
      labels: (request.labels ?? []).map((name) => {
        const color = labels.items.find(label => label.name === name)?.color
        return { name, ...color ? { color } : {} }
      }),
      labelChoices: labels.items.map(label => ({ name: label.name, ...label.color ? { color: label.color } : {} })),
      reviewerChoices: members.items.map(person => person.username).filter(name => name !== item.author),
      checks,
      linked: linkedIssues(request.description ?? ''),
      activity,
      conflicts: [],
      abilities: {
        comment: able,
        lineComment: when(open, FINISHED),
        rangeComment: ONE_LINE,
        reply: able,
        resolve: when(level >= 30 || own, off('Only the author and developers can resolve threads.', '只有作者和开发者可以解决讨论串。')),
        approve: !open ? FINISHED
          : approvals.user_has_approved === true ? off('You already approved this merge request.', '你已批准过该合并请求。')
            : approvals.user_can_approve === false ? off('The rules of this project do not let this account approve.', '该项目的规则不允许此账户批准。') : able,
        requestChanges: NO_REQUEST_CHANGES,
        merge: !open ? FINISHED
          : item.state === 'draft' ? DRAFT
            : request.user?.can_merge === false ? off('The account has no permission to merge in this project.', '该账户无权在此项目中合并。')
              : request.has_conflicts === true ? off('This branch conflicts with its target. Update the branch first.', '该分支与目标分支冲突。请先更新分支。')
                : request.detailed_merge_status != null && !['mergeable', 'unchecked', 'checking'].includes(request.detailed_merge_status)
                  ? off(`GitLab blocks the merge: ${request.detailed_merge_status.replaceAll('_', ' ')}.`, `GitLab 阻止合并：${request.detailed_merge_status.replaceAll('_', ' ')}。`)
                  : able,
        labels: when(level >= 20, off('The account needs at least the reporter role to change labels.', '该账户至少需要报告者角色才能修改标签。')),
        reviewers: !open ? FINISHED : when(level >= 30 || own, off('Only the author and developers can change reviewers.', '只有作者和开发者可以修改评审人。')),
        methods,
      },
    }
  },

  async files(scope, ref) {
    const params = at(ref)
    const request = await readRequest(scope, ref)
    const [diffs, discussions] = await Promise.all([
      readDiffs(scope, ref),
      scope.http.list(body => z.array(Discussion).parse(body), { path: 'api/v4/projects/{project}/merge_requests/{number}/discussions', params }, PAGES, 300),
    ])
    const threads = discussions.items.flatMap((discussion): ReviewThread[] => {
      const first = discussion.notes[0]
      const position = first?.position
      if (first === undefined || first.type !== 'DiffNote' || position == null) return []
      const side = position.new_line == null ? 'old' : 'new'
      return [{
        id: discussion.id,
        path: (side === 'old' ? position.old_path : position.new_path) ?? position.new_path ?? '',
        side,
        line: (side === 'old' ? position.old_line : position.new_line) ?? 1,
        resolved: first.resolved === true,
        outdated: position.head_sha != null && position.head_sha !== request.sha,
        comments: discussion.notes.filter(note => !note.system).map(note => ({
          id: String(note.id), author: note.author?.username ?? '', body: note.body, at: time(note.created_at),
        })),
      }]
    })
    return { head: request.sha ?? '', files: diffs.items.map(diff => fileOf(diff, scope.maxDiffLines)), more: diffs.more, threads }
  },

  async comment(scope, input) {
    const params = at(input.key)
    if (input.path === undefined) {
      await scope.http.send({ method: 'POST', path: 'api/v4/projects/{project}/merge_requests/{number}/notes', params, json: { body: input.body } })
      return
    }
    if (input.startLine !== undefined && input.startLine !== input.line) {
      throw new CodeReviewError('CODE_REVIEW_UNAVAILABLE', ONE_LINE.reason ?? { en: '', zh: '' })
    }
    const request = await sameHead(scope, input.key, input.head ?? '')
    const refs = request.diff_refs
    if (refs == null) {
      throw new CodeReviewError('CODE_REVIEW_FAILED', { en: 'GitLab has not prepared the difference yet. Try again in a moment.', zh: 'GitLab 尚未生成差异。请稍后再试。' })
    }
    const diffs = await readDiffs(scope, input.key)
    const diff = diffs.items.find(item => item.new_path === input.path || item.old_path === input.path)
    const side = input.side ?? 'new'
    await scope.http.send({
      method: 'POST', path: 'api/v4/projects/{project}/merge_requests/{number}/discussions', params,
      json: {
        body: input.body,
        position: {
          position_type: 'text', base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha,
          old_path: diff?.old_path ?? input.path, new_path: diff?.new_path ?? input.path,
          ...lineNumbers(diff === undefined ? undefined : fileOf(diff, Number.MAX_SAFE_INTEGER), side, input.line ?? 1),
        },
      },
    })
  },

  async reply(scope, input) {
    await scope.http.send({
      method: 'POST', path: 'api/v4/projects/{project}/merge_requests/{number}/discussions/{thread}/notes',
      params: { ...at(input.key), thread: input.thread }, json: { body: input.body },
    })
  },

  async resolve(scope, input) {
    await scope.http.send({
      method: 'PUT', path: 'api/v4/projects/{project}/merge_requests/{number}/discussions/{thread}',
      params: { ...at(input.key), thread: input.thread }, query: { resolved: input.resolved },
    })
  },

  async submit(scope, input) {
    if (input.verdict === 'request-changes') {
      throw new CodeReviewError('CODE_REVIEW_UNAVAILABLE', NO_REQUEST_CHANGES.reason ?? { en: '', zh: '' })
    }
    await sameHead(scope, input.key, input.head)
    const params = at(input.key)
    if (input.verdict === 'approve') {
      const answer = await scope.http.send({
        method: 'POST', path: 'api/v4/projects/{project}/merge_requests/{number}/approve', params, accept: [409], json: { sha: input.head },
      })
      if (answer.status === 409) throw headMoved()
    }
    if (input.body) {
      await scope.http.send({ method: 'POST', path: 'api/v4/projects/{project}/merge_requests/{number}/notes', params, json: { body: input.body } })
    }
  },

  async merge(scope, input) {
    await sameHead(scope, input.key, input.head)
    const squash = input.method === 'squash'
    const answer = await scope.http.send({
      method: 'PUT', path: 'api/v4/projects/{project}/merge_requests/{number}/merge', params: at(input.key), accept: [405, 406, 409, 422],
      json: {
        sha: input.head, squash,
        ...input.message === undefined ? {} : squash ? { squash_commit_message: input.message } : { merge_commit_message: input.message },
      },
    })
    if (answer.status === 409) throw headMoved()
    if (answer.status !== 200) {
      throw new CodeReviewError('CODE_REVIEW_CONFLICT', {
        en: 'GitLab cannot merge this branch: it conflicts with its target, or a rule of the project is not met. Open it on GitLab to see which.',
        zh: 'GitLab 无法合并该分支：与目标分支冲突，或未满足项目规则。请在 GitLab 上查看原因。',
      })
    }
    const merged = z.object({ merge_commit_sha: z.string().nullish(), squash_commit_sha: z.string().nullish() })
      .parse(JSON.parse(answer.text()))
    return { commit: merged.merge_commit_sha ?? merged.squash_commit_sha ?? '' }
  },

  async setLabels(scope, ref, names) {
    await scope.http.send({ method: 'PUT', path: 'api/v4/projects/{project}/merge_requests/{number}', params: at(ref), json: { labels: names.join(',') } })
  },

  async setReviewers(scope, ref, names) {
    const [members, current] = await Promise.all([
      member(scope, ref),
      scope.http.json(Request, { path: 'api/v4/projects/{project}/merge_requests/{number}', params: at(ref) }),
    ])
    const people = [...current.reviewers ?? [], ...members.items]
    const ids = names.map((name) => {
      const found = people.find(person => person.username === name && person.id !== undefined)
      if (found?.id === undefined) {
        throw new CodeReviewError('CODE_REVIEW_INVALID', { en: `"${name}" is not a member of this project.`, zh: `“${name}”不是该项目的成员。` })
      }
      return found.id
    })
    await scope.http.send({ method: 'PUT', path: 'api/v4/projects/{project}/merge_requests/{number}', params: at(ref), json: { reviewer_ids: ids } })
  },
}
