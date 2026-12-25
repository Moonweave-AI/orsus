import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localProvider } from '../src/local.ts'
import type { ReviewActor, ReviewSource } from '../src/types.ts'
import { git, repository } from './git-repo.ts'
import { memoryStore } from './memory-store.ts'

const signal = new AbortController().signal
const ada: ReviewActor = { kind: 'human', id: 'ada', spaceId: 's' }
const ref = { repository: 'w1', number: 'feature' }
const key = { provider: 'local', ...ref }

let repo: Awaited<ReturnType<typeof repository>>
let source: ReviewSource
let head: string
let base: string
let workspaces: { id: string; name: string; path: string }[]

beforeEach(async () => {
  repo = await repository()
  await repo.commit('a.txt', 'one\ntwo\nthree\n', 'Start')
  await repo.run('switch', '--quiet', '-c', 'feature')
  head = await repo.commit('a.txt', 'one\n2\nthree\n', 'Change two')
  await repo.run('switch', '--quiet', 'main')
  base = await repo.run('rev-parse', 'main')
  workspaces = [{ id: 'w1', name: 'web', path: repo.path }]
  const local = localProvider({
    repositories: () => workspaces,
    members: () => [{ id: 'ada', name: 'Ada' }, { id: 'ren', name: 'Ren' }],
    git,
    store: memoryStore(),
    now: () => 5_000_000_000_000,
  }, { baseBranches: ['main'], maxBranches: 10, maxDiffLines: 100, maxFiles: 10 })
  const found = local.provider.sources(ada)[0]
  if (found === undefined) throw new Error('no source')
  source = found
})

afterEach(async () => { await repo.dispose() })

describe('local branches', () => {
  it('lists a branch against its base with its author and size', async () => {
    const page = await source.list({ state: 'open', limit: 10 }, signal)
    expect(page.items).toMatchObject([{
      key, title: 'Change two', author: 'Ada', state: 'open', from: 'feature', into: 'main', head, mine: true, needsMe: false,
      counts: { files: 1, additions: 1, deletions: 1 },
    }])
  })

  it('lists a repository once when a folder inside it and a folder outside Git are workspaces too', async () => {
    await mkdir(join(repo.path, 'inner'))
    workspaces = [
      { id: 'inner', name: 'inner', path: join(repo.path, 'inner') },
      ...workspaces,
      { id: 'plain', name: 'plain', path: join(repo.path, '..') },
    ]
    const page = await source.list({ state: 'open', limit: 10 }, signal)
    expect(page.items.map(item => item.key)).toEqual([key])
  })

  it('serves differences and keeps a line thread until the line changes', async () => {
    await source.comment({ key, body: 'Why a digit?', path: 'a.txt', line: 2, side: 'new', head }, signal)
    const files = await source.files(ref, signal)
    expect(files.files[0]).toMatchObject({ path: 'a.txt', additions: 1, deletions: 1, diff: { kind: 'text' } })
    expect(files.threads).toMatchObject([{ path: 'a.txt', line: 2, outdated: false, resolved: false }])
    const thread = files.threads[0]?.id ?? ''
    await source.reply({ key, thread, body: 'Shorter.' }, signal)
    await source.resolve({ key, thread, resolved: true }, signal)
    await repo.run('switch', '--quiet', 'feature')
    await repo.commit('a.txt', 'one\nTWO\nthree\n', 'Spell it')
    await repo.run('switch', '--quiet', 'main')
    expect((await source.files(ref, signal)).threads).toMatchObject([{ outdated: true, resolved: true, comments: [{}, {}] }])
  })

  it('refuses a comment on a line outside the changes and a verdict on a moved branch', async () => {
    await expect(source.comment({ key, body: 'x', path: 'a.txt', line: 90, head }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_INVALID' })
    await expect(source.submit({ key, verdict: 'approve', head: base }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_HEAD_MOVED' })
    await expect(source.detail({ repository: 'w1', number: '--all' }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_UNKNOWN' })
  })

  it('records reviewers and verdicts', async () => {
    await source.setReviewers(ref, ['Ren'], signal)
    await source.setLabels(ref, ['bug', 'bug'], signal)
    await source.submit({ key, verdict: 'approve', head }, signal)
    const detail = await source.detail(ref, signal)
    expect(detail.reviewers).toEqual([
      { name: 'Ada', verdict: 'approved', at: expect.any(Number) as number }, { name: 'Ren', verdict: 'requested', asked: true },
    ])
    expect(detail.labels).toEqual([{ name: 'bug' }])
    expect(detail.abilities.merge).toEqual({ able: true })
    await expect(source.setReviewers(ref, ['Nobody'], signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_INVALID' })
  })

  it('squashes into a base that is checked out and clean, and updates the checkout', async () => {
    const { commit } = await source.merge({ key, method: 'squash', head }, signal)
    expect(await repo.run('rev-parse', 'main')).toBe(commit)
    expect(await repo.run('rev-list', '--count', 'main')).toBe('2')
    expect(await readFile(join(repo.path, 'a.txt'), 'utf8')).toBe('one\n2\nthree\n')
    expect(await repo.run('status', '--porcelain')).toBe('')
    expect((await source.list({ state: 'merged', limit: 10 }, signal)).items).toMatchObject([{ state: 'merged', title: 'Change two' }])
    expect((await source.list({ state: 'open', limit: 10 }, signal)).items).toEqual([])
    const detail = await source.detail(ref, signal)
    expect(detail.item.state).toBe('merged')
    expect(detail.abilities.merge.able).toBe(false)
    await expect(source.merge({ key, method: 'squash', head }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_UNAVAILABLE' })
    expect(await repo.run('rev-list', '--count', 'main')).toBe('2')
  })

  it('opens a squashed branch again when its merge was taken out of the base', async () => {
    await source.merge({ key, method: 'squash', head }, signal)
    await repo.run('reset', '--quiet', '--hard', base)
    expect((await source.list({ state: 'open', limit: 10 }, signal)).items).toMatchObject([{ state: 'open', title: 'Change two' }])
    expect((await source.detail(ref, signal)).abilities.merge).toEqual({ able: true })
  })

  it('merges into a base that is not checked out without touching the checkout', async () => {
    await repo.run('switch', '--quiet', '-c', 'other')
    await writeFile(join(repo.path, 'a.txt'), 'unsaved\n')
    const { commit } = await source.merge({ key, method: 'merge', head }, signal)
    expect(await repo.run('rev-parse', 'main')).toBe(commit)
    expect(await repo.run('rev-list', '--parents', '-n', '1', 'main')).toBe(`${commit} ${base} ${head}`)
    expect(await readFile(join(repo.path, 'a.txt'), 'utf8')).toBe('unsaved\n')
  })

  it('leaves a checkout with changes as it is', async () => {
    await writeFile(join(repo.path, 'a.txt'), 'unsaved\n')
    await expect(source.merge({ key, method: 'merge', head }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_DIRTY' })
    expect(await repo.run('rev-parse', 'main')).toBe(base)
    expect(await readFile(join(repo.path, 'a.txt'), 'utf8')).toBe('unsaved\n')
  })

  it('reports the files of a conflict and changes nothing', async () => {
    const moved = await repo.commit('a.txt', 'one\nzwei\nthree\n', 'German')
    await expect(source.merge({ key, method: 'merge', head }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_CONFLICT', files: ['a.txt'] })
    expect(await repo.run('rev-parse', 'main')).toBe(moved)
    expect((await source.detail(ref, signal)).abilities.merge.able).toBe(false)
  })
})
