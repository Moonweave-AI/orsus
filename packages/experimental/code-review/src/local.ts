/**
 * Reviews of local branches: every branch of a mounted workspace against its base branch. Nothing is checked out. A
 * merge is computed with `git merge-tree` and published with a fast-forward or a compare-and-swap of the branch, so a
 * checkout with changes is never touched and no repository hook runs.
 * @module
 */

import { randomUUID } from 'node:crypto'
import { brandString } from '@moonweaveai/orsus-brand'
import type { ClaimRecord } from '@moonweaveai/orsus-experimental-evidence'
import { CodeReviewError, headMoved } from './errors.ts'
import type { GitResult, GitRunner } from './git.ts'
import { parsePatch, reviewFile } from './patch.ts'
import { able, FINISHED, linkedIssues, off, reviewers, summarize, when } from './shared.ts'
import type { BranchRecord, ReviewStore } from './store.ts'
import type { ReviewActor, ReviewProvider, ReviewRef, ReviewSource, SourceItem } from './types.ts'
import type { ReviewActivity, ReviewCheck, ReviewDetail, ReviewFile, ReviewThread } from './views.ts'

/** Provider id of local branches. */
export const LOCAL = 'local'

/** One workspace that holds a Git repository. */
export interface LocalRepository {
  /** Workspace id. */
  readonly id: string
  /** Workspace name. */
  readonly name: string
  /** Absolute directory. */
  readonly path: string
}

/** What the local provider needs from the Host. */
export interface LocalPorts {
  /** @returns the workspaces whose files the actor may read. */
  repositories(actor: ReviewActor): readonly LocalRepository[]
  /** @returns people who can be asked to review. */
  members(actor: ReviewActor): readonly { readonly id: string; readonly name: string }[]
  /** Git. */
  readonly git: GitRunner
  /** Stored comments, verdicts, and merges. */
  readonly store: ReviewStore
  /** @returns verifier results recorded in a Session; absent without an evidence ledger. */
  claims?(sessionId: string): readonly ClaimRecord[]
  /** @returns Unix milliseconds. */
  now(): number
}

/** Bounds of the local provider. */
export interface LocalLimits {
  /** Branch names tried as base when the remote names none. */
  readonly baseBranches: readonly string[]
  /** Most branches listed for one repository, newest first. */
  readonly maxBranches: number
  /** Most lines of one file difference. */
  readonly maxDiffLines: number
  /** Most files of one review. */
  readonly maxFiles: number
}

/** The local provider and its Session link. */
export interface LocalProvider {
  /** The provider. */
  readonly provider: ReviewProvider
  /** Remember that a Session works on a branch, so its verifier results show as checks. */
  link(ref: ReviewRef, sessionId: string): Promise<void>
  /** @returns directory and branch of a review the actor may read. */
  locate(actor: ReviewActor, ref: ReviewRef, signal: AbortSignal): Promise<{ readonly path: string; readonly branch: string }>
}

interface Commit {
  readonly sha: string
  readonly author: string
  readonly email: string
  readonly at: number
  readonly subject: string
}

interface Branch {
  readonly repository: LocalRepository
  readonly name: string
  readonly base: string
  readonly head: string
  readonly commits: readonly Commit[]
  readonly record: BranchRecord
  /** The merge that brought the current state of the branch into its base. */
  readonly merged?: BranchRecord['merged']
}

const unknown = (): CodeReviewError => new CodeReviewError('CODE_REVIEW_UNKNOWN', {
  en: 'This branch no longer exists, or you may not read its workspace.', zh: '该分支已不存在，或你无权读取其工作区。',
})

const lines = (text: string): string[] => text.split('\n').filter(line => line !== '')

/**
 * Build the provider of local branches.
 * @param ports - Host services.
 * @param limits - bounds.
 * @returns the provider.
 */
export function localProvider(ports: LocalPorts, limits: LocalLimits): LocalProvider {
  const run = async (cwd: string, args: readonly string[], signal: AbortSignal, accept: readonly number[] = [0]): Promise<GitResult> => {
    const result = await ports.git(cwd, args, signal)
    if (!accept.includes(result.code)) {
      throw new CodeReviewError('CODE_REVIEW_FAILED', {
        en: `Git could not ${args[0] ?? 'run'} in this workspace: ${lines(result.stderr)[0] ?? `exit code ${result.code}`}`,
        zh: `Git 无法在此工作区执行 ${args[0] ?? '命令'}：${lines(result.stderr)[0] ?? `退出码 ${result.code}`}`,
      })
    }
    return result
  }
  const one = async (cwd: string, args: readonly string[], signal: AbortSignal): Promise<string> =>
    (await run(cwd, args, signal)).stdout.trim()
  /**
   * Keep one workspace per Git repository. A folder inside a repository and a second checkout of it hold the same
   * branches; the workspace at the top of the repository stands for all of them, otherwise the first one listed.
   */
  const distinct = async (repositories: readonly LocalRepository[], signal: AbortSignal): Promise<readonly LocalRepository[]> => {
    const kept = new Map<string, { readonly repository: LocalRepository; readonly top: boolean }>()
    for (const repository of repositories) {
      const found = await ports.git(repository.path, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-prefix'], signal)
      // A workspace that is not a repository has no branches to review.
      if (found.code !== 0) continue
      const [store = '', prefix = ''] = found.stdout.split('\n')
      const held = kept.get(store)
      const top = prefix === ''
      if (held === undefined || (top && !held.top)) kept.set(store, { repository, top })
    }
    return [...kept.values()].map(({ repository }) => repository)
  }
  const resolve = async (cwd: string, ref: string, signal: AbortSignal): Promise<string | undefined> => {
    const result = await ports.git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], signal)
    return result.code === 0 ? result.stdout.trim() : undefined
  }

  const baseBranch = async (cwd: string, signal: AbortSignal): Promise<string | undefined> => {
    const remote = await ports.git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], signal)
    const named = remote.code === 0 ? [remote.stdout.trim().replace(/^origin\//u, '')] : []
    for (const name of [...named, ...limits.baseBranches]) {
      if (await resolve(cwd, `refs/heads/${name}`, signal) !== undefined) return name
    }
    const current = await ports.git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'], signal)
    return current.code === 0 ? current.stdout.trim() : undefined
  }

  const commitsAhead = async (cwd: string, base: string, head: string, signal: AbortSignal): Promise<Commit[]> => {
    const log = await run(cwd, ['log', '--reverse', '--max-count=200', '--format=%H%x00%an%x00%ae%x00%ct%x00%s', `refs/heads/${base}..${head}`, '--'], signal)
    return lines(log.stdout).map((line) => {
      const [sha = '', author = '', email = '', seconds = '0', subject = ''] = line.split('\0')
      return { sha, author, email, at: Number(seconds) * 1000, subject }
    })
  }

  /** Local branch names, newest first. */
  const names = async (cwd: string, signal: AbortSignal): Promise<readonly (readonly [string, string])[]> => {
    const refs = await ports.git(cwd, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(objectname)', 'refs/heads'], signal)
    // A workspace that is not a repository has no branches to review.
    return refs.code !== 0 ? [] : lines(refs.stdout).map((line) => {
      const [ref = '', sha = ''] = line.split('\0')
      return [ref.slice('refs/heads/'.length), sha] as const
    })
  }

  const myEmail = async (cwd: string, signal: AbortSignal): Promise<string> => {
    const result = await ports.git(cwd, ['config', '--get', 'user.email'], signal)
    return result.code === 0 ? result.stdout.trim().toLowerCase() : ''
  }

  /** Name under which the actor's words appear; an agent working for a member is named as one. */
  const memberName = (actor: ReviewActor): string => {
    const name = ports.members(actor).find(member => member.id === actor.id)?.name ?? actor.id
    return actor.directory === undefined || actor.kind === 'agent' ? name : `${name} (agent)`
  }

  const readBranch = async (
    repository: LocalRepository, name: string, base: string, head: string, record: BranchRecord, signal: AbortSignal,
  ): Promise<Branch> => {
    const commits = await commitsAhead(repository.path, base, head, signal)
    const { merged } = record
    // A squash keeps the branch's own commits ahead of the base, so the merge commit is looked for there.
    const landed = merged?.head === head && (commits.length === 0
      || (await ports.git(repository.path, ['merge-base', '--is-ancestor', merged.commit, `refs/heads/${base}`], signal)).code === 0)
    return { repository, name, base, head, commits, record, ...landed ? { merged } : {} }
  }

  const find = async (actor: ReviewActor, ref: ReviewRef, signal: AbortSignal): Promise<Branch> => {
    const repository = ports.repositories(actor).find(item => item.id === ref.repository)
    if (repository === undefined) throw unknown()
    const record = ports.store.read(repository.id, ref.number)
    const head = (await names(repository.path, signal)).find(([name]) => name === ref.number)?.[1]
    const base = await baseBranch(repository.path, signal)
    if (head === undefined || base === undefined || base === ref.number) {
      // A merged branch stays readable after it was deleted.
      if (record.merged === undefined) throw unknown()
      const { merged } = record
      return { repository, name: ref.number, base: merged.base, head: merged.head, commits: [], record, merged }
    }
    return readBranch(repository, ref.number, base, head, record, signal)
  }

  const item = async (actor: ReviewActor, branch: Branch, signal: AbortSignal): Promise<SourceItem> => {
    const { repository, record, merged } = branch
    const first = branch.commits[0]
    const last = branch.commits.at(-1)
    const author = last?.author ?? merged?.author ?? ''
    const mine = actor.kind === 'human' && last !== undefined && last.email.toLowerCase() === await myEmail(repository.path, signal)
    const me = memberName(actor)
    let counts = {}
    if (merged === undefined) {
      const stat = (await run(repository.path, ['diff', '--no-ext-diff', '--no-textconv', '--shortstat', `refs/heads/${branch.base}...${branch.head}`, '--'], signal)).stdout
      const read = (pattern: RegExp): number => Number(pattern.exec(stat)?.[1] ?? 0)
      counts = {
        files: read(/(\d+) files? changed/u), additions: read(/(\d+) insertions?/u), deletions: read(/(\d+) deletions?/u),
        comments: record.threads.reduce((sum, thread) => sum + thread.comments.length, record.activity.filter(entry => entry.kind === 'comment').length),
      }
    }
    return {
      key: { provider: LOCAL, repository: repository.id, number: branch.name },
      kind: 'local',
      source: repository.name,
      repository: repository.name,
      reference: branch.name,
      title: first?.subject ?? merged?.title ?? branch.name,
      author,
      state: merged === undefined ? 'open' : 'merged',
      from: branch.name,
      into: branch.base,
      head: branch.head,
      updatedAt: Math.max(last?.at ?? 0, merged?.at ?? 0, ...record.activity.map(entry => entry.at)),
      counts,
      mine,
      needsMe: merged === undefined && record.reviewers.includes(me)
        && !record.activity.some(entry => entry.kind === 'review' && entry.author === me && entry.commit === branch.head),
    }
  }

  const conflicts = async (branch: Branch, signal: AbortSignal): Promise<{ readonly tree: string; readonly files: readonly string[] }> => {
    const cwd = branch.repository.path
    const configured = await ports.git(cwd, ['config', '--name-only', '--get-regexp', '^merge\\..*\\.driver$'], signal)
    // A merge driver is a program of the repository; `false` makes its files conflict instead of running it.
    const guards = lines(configured.stdout).flatMap(key => ['-c', `${key}=false`])
    const result = await run(cwd, [...guards, 'merge-tree', '--write-tree', '--name-only', '--no-messages', `refs/heads/${branch.base}`, branch.head], signal, [0, 1])
    const [tree = '', ...files] = lines(result.stdout)
    return { tree, files: result.code === 0 ? [] : [...new Set(files)] }
  }

  /** Changed files of a branch, from where it left its base. */
  const differences = async (branch: Branch, signal: AbortSignal): Promise<{ files: ReviewFile[]; more: boolean }> => {
    const cwd = branch.repository.path
    const { merged } = branch
    const range = merged === undefined ? `refs/heads/${branch.base}...${branch.head}` : `${merged.commit}^1...${branch.head}`
    const fixed = ['--no-color', '--no-ext-diff', '--no-textconv', '-M']
    const [stat, patch] = await Promise.all([
      run(cwd, ['diff', ...fixed, '--numstat', '-z', range, '--'], signal),
      run(cwd, ['diff', ...fixed, '--src-prefix=a/', '--dst-prefix=b/', range, '--'], signal),
    ])
    const parsed = new Map(parsePatch(patch.stdout).map(file => [file.path, file]))
    const fields = stat.stdout.split('\0')
    const files: ReviewFile[] = []
    let total = 0
    for (let index = 0; index < fields.length; index++) {
      const [added = '', removed = '', path = ''] = (fields[index] ?? '').split('\t')
      if (added === '') continue
      // A rename has an empty path field followed by the old and the new path.
      const previous = path === '' ? fields[++index] : undefined
      const name = path === '' ? fields[++index] ?? '' : path
      total++
      if (files.length >= limits.maxFiles) continue
      const found = parsed.get(name)
      files.push(reviewFile({
        path: name,
        ...previous === undefined ? {} : { previousPath: previous },
        status: found?.status ?? (previous === undefined ? 'modified' : 'renamed'),
        hunks: found?.hunks ?? [],
        binary: added === '-',
        // A patch cut at the output limit lacks its first files.
        oversized: found === undefined && patch.truncated,
        additions: Number(added) || 0,
        deletions: Number(removed) || 0,
      }, limits.maxDiffLines))
    }
    return { files: files.sort((left, right) => left.path.localeCompare(right.path)), more: total > files.length }
  }

  const lineText = (files: readonly ReviewFile[], path: string, side: 'old' | 'new', line: number): string | undefined => {
    const diff = files.find(file => file.path === path)?.diff
    if (diff?.kind !== 'text') return undefined
    for (const hunk of diff.hunks) {
      let before = hunk.oldStart
      let after = hunk.newStart
      for (const text of hunk.lines) {
        const mark = text[0]
        if (side === 'old' ? mark !== '+' && before === line : mark !== '-' && after === line) return text.slice(1)
        if (mark !== '+') before++
        if (mark !== '-') after++
      }
    }
    return undefined
  }

  const checksOf = (record: BranchRecord): ReviewCheck[] => {
    const latest = new Map<string, ReviewCheck>()
    for (const session of record.sessions) {
      const claims = [...ports.claims?.(session) ?? []].sort((left, right) => left.createdAt - right.createdAt)
      for (const claim of claims) {
        if (claim.verifier === undefined) continue
        latest.set(`${claim.verifier}\0${claim.text}`, {
          name: claim.verifier, detail: claim.text,
          state: claim.status === 'supported' ? 'passed' : claim.status === 'contradicted' ? 'failed' : 'skipped',
        })
      }
    }
    return [...latest.values()]
  }

  const change = (branch: Branch, apply: (record: BranchRecord) => BranchRecord): Promise<void> =>
    ports.store.change(branch.repository.id, branch.name, apply)

  const openBranch = async (actor: ReviewActor, ref: ReviewRef, signal: AbortSignal, head?: string): Promise<Branch> => {
    const branch = await find(actor, ref, signal)
    if (branch.merged !== undefined) throw new CodeReviewError('CODE_REVIEW_UNAVAILABLE', FINISHED.reason ?? { en: '', zh: '' })
    if (head !== undefined && branch.head !== head) throw headMoved()
    return branch
  }

  const merge = async (actor: ReviewActor, branch: Branch, method: 'merge' | 'squash', message: string | undefined, signal: AbortSignal): Promise<string> => {
    const cwd = branch.repository.path
    const base = await resolve(cwd, `refs/heads/${branch.base}`, signal)
    if (base === undefined) throw unknown()
    const merged = await conflicts(branch, signal)
    if (merged.files.length > 0) {
      const files = merged.files.join(', ')
      throw new CodeReviewError('CODE_REVIEW_CONFLICT', {
        en: `The merge conflicts in ${files}. Nothing was changed. Merge ${branch.base} into ${branch.name}, resolve these files, and try again.`,
        zh: `合并在以下文件发生冲突：${files}。未做任何改动。请先把 ${branch.base} 合并到 ${branch.name}，解决这些文件后重试。`,
      }, { files: merged.files })
    }
    const title = branch.commits[0]?.subject ?? branch.name
    const text = message?.trim() || (method === 'squash' ? title : `Merge branch '${branch.name}' into ${branch.base}`)
    const configured = await ports.git(cwd, ['config', '--get', 'user.email'], signal)
    const identity = configured.code === 0 ? [] : ['-c', 'user.name=Orsus', '-c', 'user.email=orsus@localhost']
    const commit = await one(cwd, [...identity, 'commit-tree', merged.tree, '-p', base, ...method === 'merge' ? ['-p', branch.head] : [], '-m', text], signal)

    const checkouts = (await one(cwd, ['worktree', 'list', '--porcelain'], signal)).split('\n\n')
    const holder = checkouts.find(block => block.split('\n').includes(`branch refs/heads/${branch.base}`) && !/^prunable/mu.test(block))
    const directory = holder === undefined ? undefined : /^worktree (.+)$/mu.exec(holder)?.[1]
    const dirty = new CodeReviewError('CODE_REVIEW_DIRTY', {
      en: `${branch.base} is checked out with uncommitted changes in ${directory ?? 'a checkout'}. Commit or stash them, then merge.`,
      zh: `${branch.base} 在 ${directory ?? '某个检出目录'} 中处于检出状态且有未提交的改动。请先提交或暂存，再合并。`,
    })
    if (directory === undefined) {
      // The old value makes the update fail when the branch moved in the meantime.
      await run(cwd, ['update-ref', '-m', `orsus: ${method} ${branch.name}`, `refs/heads/${branch.base}`, commit, base], signal)
    } else {
      if ((await one(directory, ['status', '--porcelain', '--untracked-files=no'], signal)) !== '') throw dirty
      // A fast-forward refuses to overwrite untracked files and fails when the branch moved in the meantime.
      const forward = await ports.git(directory, ['merge', '--ff-only', '--no-stat', commit], signal)
      if (forward.code !== 0) throw dirty
    }
    await change(branch, record => ({
      ...record,
      merged: { commit, head: branch.head, base: branch.base, at: ports.now(), by: memberName(actor), title, author: branch.commits.at(-1)?.author ?? '' },
    }))
    return commit
  }

  const source = (actor: ReviewActor): ReviewSource => ({
    id: LOCAL,
    kind: 'local',
    source: 'Local branches',
    account: '',

    async list(query, signal) {
      if (query.state === 'closed') return { items: [], more: false }
      const items: SourceItem[] = []
      let more = false
      for (const repository of await distinct(ports.repositories(actor), signal)) {
        const found = await names(repository.path, signal)
        if (found.length === 0) continue
        const base = await baseBranch(repository.path, signal)
        if (base === undefined) continue
        if (query.state === 'merged') {
          for (const [name, record] of ports.store.branches(repository.id)) {
            if (record.merged === undefined) continue
            items.push(await item(actor,
              { repository, name, base: record.merged.base, head: record.merged.head, commits: [], record, merged: record.merged }, signal))
          }
          continue
        }
        const branches = found.filter(([name]) => name !== base)
        more ||= branches.length > limits.maxBranches
        for (const [name, head] of branches.slice(0, limits.maxBranches)) {
          const branch = await readBranch(repository, name, base, head, ports.store.read(repository.id, name), signal)
          if (branch.commits.length > 0 && branch.merged === undefined) items.push(await item(actor, branch, signal))
        }
      }
      items.sort((left, right) => right.updatedAt - left.updatedAt)
      return { items: items.slice(0, query.limit), more: more || items.length > query.limit }
    },

    async detail(ref, signal) {
      const branch = await find(actor, ref, signal)
      const { record, merged } = branch
      const row = await item(actor, branch, signal)
      const checks = checksOf(record)
      const [blocking, version] = merged !== undefined
        ? [[], true] as const
        : await conflicts(branch, signal).then(
          result => [result.files, true] as const,
          () => [[], false] as const,
        )
      const activity: ReviewActivity[] = [
        ...branch.commits.map((commit): ReviewActivity => ({
          id: `commit-${commit.sha}`, kind: 'commit', author: commit.author, body: commit.subject, at: commit.at, commit: commit.sha,
        })),
        ...record.activity.map(({ verdict, commit, ...entry }): ReviewActivity => ({
          ...entry, ...verdict === undefined ? {} : { verdict }, ...commit === undefined ? {} : { commit },
        })),
        ...merged === undefined ? [] : [{ id: 'merged', kind: 'state' as const, author: merged.by, body: 'merged', at: merged.at, commit: merged.commit }],
      ].sort((left, right) => left.at - right.at)
      const description = branch.commits.map(commit => `- ${commit.subject}`).join('\n')
      const open = merged === undefined
      const known = [...new Set(ports.store.branches(branch.repository.id).flatMap(([, held]) => held.labels))].sort()
      const detail: ReviewDetail = {
        item: { ...row, checks: summarize(checks), group: 'team' },
        description,
        reviewers: reviewers(
          record.activity.flatMap(entry => entry.kind === 'review' && entry.verdict !== undefined
            ? [{ name: entry.author, verdict: entry.verdict, at: entry.at, ...entry.commit !== branch.head ? { stale: true } : {} }]
            : []),
          record.reviewers.filter(name => !record.activity.some(entry => entry.kind === 'review' && entry.author === name && entry.commit === branch.head)),
          record.reviewers,
        ),
        labels: record.labels.map(name => ({ name })),
        labelChoices: known.map(name => ({ name })),
        reviewerChoices: ports.members(actor).map(member => member.name),
        checks,
        linked: [...linkedIssues(description), ...record.sessions.map(id => ({ kind: 'session' as const, id, label: id }))],
        activity,
        conflicts: blocking,
        abilities: {
          comment: able,
          lineComment: when(open, FINISHED),
          rangeComment: when(open, FINISHED),
          reply: able,
          resolve: able,
          approve: when(open, FINISHED),
          requestChanges: when(open, FINISHED),
          merge: !open ? FINISHED
            : !version ? off('Merging needs Git 2.38 or newer on this computer.', '合并需要本机安装 Git 2.38 或更高版本。')
              : blocking.length > 0 ? off(`This branch conflicts with ${branch.base}. Resolve the conflicts first.`, `该分支与 ${branch.base} 冲突。请先解决冲突。`) : able,
          labels: able,
          reviewers: when(open, FINISHED),
          askAgent: able,
          methods: ['merge', 'squash'],
        },
      }
      return detail
    },

    async files(ref, signal) {
      const branch = await find(actor, ref, signal)
      const { files, more } = await differences(branch, signal)
      const threads = branch.record.threads.map((thread): ReviewThread => ({
        id: thread.id, path: thread.path, side: thread.side, line: thread.line,
        ...thread.startLine === undefined ? {} : { startLine: thread.startLine },
        resolved: thread.resolved, outdated: lineText(files, thread.path, thread.side, thread.line) !== thread.text,
        comments: thread.comments,
      }))
      return { head: branch.head, files, more, threads }
    },

    async comment(input, signal) {
      const entry = { id: randomUUID(), author: memberName(actor), body: input.body, at: ports.now() }
      const { path, line } = input
      if (path === undefined) {
        const branch = await find(actor, input.key, signal)
        await change(branch, record => ({ ...record, activity: [...record.activity, { ...entry, kind: 'comment' }] }))
        return
      }
      const branch = await openBranch(actor, input.key, signal, input.head)
      const side = input.side ?? 'new'
      const text = line === undefined ? undefined : lineText((await differences(branch, signal)).files, path, side, line)
      if (line === undefined || text === undefined) {
        throw new CodeReviewError('CODE_REVIEW_INVALID', {
          en: 'That line is not part of the changes. Choose a line shown in the difference.', zh: '该行不在改动范围内。请选择差异中显示的行。',
        })
      }
      await change(branch, record => ({
        ...record,
        threads: [...record.threads, {
          id: entry.id, path, side, line, text, resolved: false, comments: [entry],
          ...input.startLine === undefined || input.startLine === line ? {} : { startLine: input.startLine },
        }],
      }))
    },

    async reply(input, signal) {
      const branch = await find(actor, input.key, signal)
      requireThread(branch, input.thread)
      const entry = { id: randomUUID(), author: memberName(actor), body: input.body, at: ports.now() }
      await change(branch, record => ({
        ...record,
        threads: record.threads.map(thread => thread.id === input.thread ? { ...thread, comments: [...thread.comments, entry] } : thread),
      }))
    },

    async resolve(input, signal) {
      const branch = await find(actor, input.key, signal)
      requireThread(branch, input.thread)
      await change(branch, record => ({
        ...record,
        threads: record.threads.map(thread => thread.id === input.thread ? { ...thread, resolved: input.resolved } : thread),
      }))
    },

    async submit(input, signal) {
      const branch = await openBranch(actor, input.key, signal, input.head)
      await change(branch, record => ({
        ...record,
        activity: [...record.activity, {
          id: randomUUID(), kind: 'review', author: memberName(actor), body: input.body ?? '', at: ports.now(),
          verdict: input.verdict, commit: branch.head,
        }],
      }))
    },

    async merge(input, signal) {
      const branch = await openBranch(actor, input.key, signal, input.head)
      if (input.method === 'rebase') {
        throw new CodeReviewError('CODE_REVIEW_UNAVAILABLE', { en: 'Local branches merge with a merge commit or a squash.', zh: '本地分支仅支持合并提交或压缩合并。' })
      }
      if (branch.commits.length === 0) {
        throw new CodeReviewError('CODE_REVIEW_INVALID', { en: `${branch.name} has nothing that ${branch.base} lacks.`, zh: `${branch.name} 没有 ${branch.base} 缺少的内容。` })
      }
      return { commit: await merge(actor, branch, input.method, input.message, signal) }
    },

    async setLabels(ref, labels, signal) {
      const branch = await find(actor, ref, signal)
      await change(branch, record => ({ ...record, labels: [...new Set(labels)] }))
    },

    async setReviewers(ref, chosen, signal) {
      const branch = await openBranch(actor, ref, signal)
      const members = ports.members(actor).map(member => member.name)
      const stranger = chosen.find(name => !members.includes(name) && !branch.record.reviewers.includes(name))
      if (stranger !== undefined) {
        throw new CodeReviewError('CODE_REVIEW_INVALID', { en: `"${stranger}" is not a member of this Space.`, zh: `“${stranger}”不是此空间的成员。` })
      }
      await change(branch, record => ({ ...record, reviewers: [...new Set(chosen)] }))
    },

    parseLink: () => undefined,
    operation: () => undefined,
  })

  function requireThread(branch: Branch, id: string): void {
    if (!branch.record.threads.some(thread => thread.id === id)) {
      throw new CodeReviewError('CODE_REVIEW_UNKNOWN', { en: 'This thread no longer exists. Open the review again.', zh: '该讨论串已不存在。请重新打开评审。' })
    }
  }

  return {
    provider: {
      id: brandString<ReviewProvider['id']>(LOCAL),
      sources: actor => ports.repositories(actor).length === 0 ? [] : [source(actor)],
    },
    async link(ref, sessionId) {
      await ports.store.change(ref.repository, ref.number, record => ({ ...record,
        sessions: [...new Set([...record.sessions, sessionId])] }))
    },
    async locate(actor, ref, signal) {
      const branch = await find(actor, ref, signal)
      return { path: branch.repository.path, branch: branch.name }
    },
  }
}
