import { describe, expect, it } from 'vitest'
import { CodeReviewError } from '../src/errors.ts'
import { createCodeReview } from '../src/service.ts'
import type { ReviewActor, ReviewProvider, ReviewSource, SourceItem } from '../src/types.ts'

const actor: ReviewActor = { kind: 'human', id: 'ada', spaceId: 's' }
const signal = new AbortController().signal

const item = (number: string, over: Partial<SourceItem> = {}): SourceItem => ({
  key: { provider: 'a', repository: 'o/r', number }, kind: 'gitea', source: 'a', repository: 'o/r', reference: `#${number}`,
  title: `Change ${number}`, author: 'ren', state: 'open', from: 'x', into: 'main', head: 'h', updatedAt: Number(number), counts: {},
  mine: false, needsMe: false, ...over,
})

function setup(list: ReviewSource['list']) {
  let reads = 0
  const source = (id: string, read: ReviewSource['list']): ReviewSource => {
    const double: Pick<ReviewSource, 'id' | 'kind' | 'source' | 'account' | 'list' | 'comment' | 'parseLink'> = {
      id, kind: 'gitea', source: id, account: 'ada',
      list: (query, stop) => { reads++; return read(query, stop) },
      comment: () => Promise.resolve(),
      parseLink: url => url.host === `${id}.example` ? { repository: 'o/r', number: '1' } : undefined,
    }
    return double as ReviewSource
  }
  const service = createCodeReview({ cacheMs: 1_000, pageSize: 2, listLimit: 50, maxBodyChars: 10 }, () => 0)
  const provider: ReviewProvider = { id: 'p' as ReviewProvider['id'], sources: () => [source('a', list), source('b', () => Promise.reject(new Error('down')))] }
  service.registerProvider(provider)
  return { service, reads: () => reads, provider }
}

describe('list', () => {
  it('groups, pages, and keeps the rows when a source fails', async () => {
    const { service } = setup(() => Promise.resolve({ items: [item('3'), item('1', { mine: true }), item('2', { needsMe: true })], more: false }))
    const first = await service.list(actor, {}, signal)
    expect(first.items.map(row => [row.key.number, row.group])).toEqual([['2', 'needs-you'], ['1', 'yours']])
    expect(first.totals).toEqual({ 'needs-you': 1, 'yours': 1, 'team': 1 })
    expect(first.notices).toMatchObject([{ provider: 'b', problem: 'failed' }])
    expect(first.notices[0]?.message.zh).toContain('b')
    expect((await service.list(actor, { cursor: first.cursor ?? '' }, signal)).items.map(row => row.key.number)).toEqual(['3'])
    expect((await service.list(actor, { query: 'change 3' }, signal)).items).toHaveLength(1)
  })

  it('returns partial results and retries the account without waiting for cache expiry', async () => {
    const notice = { provider: 'a', source: 'a', problem: 'forbidden', message: { en: 'Permission denied.', zh: '权限不足。' } }
    const { service, reads } = setup(() => Promise.resolve({ items: [item('2')], more: false, notice }))
    expect(await service.list(actor, { provider: 'a' }, signal)).toMatchObject({ items: [item('2')], notices: [notice] })
    await service.list(actor, { provider: 'a' }, signal)
    expect(reads()).toBe(2)
    expect(service.resolveLink(actor, 'https://b.example/x', 'a')).toBeUndefined()
    expect(service.resolveLink(actor, 'https://b.example/x', 'b')).toMatchObject({ provider: 'b' })
  })

  it('clears a partial warning after recovery without discarding another source cache', async () => {
    let blocked = true
    const notice = { provider: 'a', source: 'a', problem: 'forbidden', message: { en: 'Denied.', zh: '拒绝。' } }
    const { service, reads } = setup(() => Promise.resolve({ items: [item('2')], more: false, ...blocked ? { notice } : {} }))
    expect((await service.list(actor, { provider: 'a' }, signal)).notices).toHaveLength(1)
    blocked = false
    expect((await service.list(actor, { provider: 'a', refresh: true }, signal)).notices).toEqual([])
    await service.list(actor, { provider: 'b', refresh: true }, signal)
    expect((await service.list(actor, { provider: 'a' }, signal)).notices).toEqual([])
    expect(reads()).toBe(3)
  })

  it('reuses an answer until something changes', async () => {
    const { service, reads } = setup(() => Promise.resolve({ items: [], more: false }))
    await service.list(actor, { provider: 'a' }, signal)
    await service.list(actor, { provider: 'a' }, signal)
    expect(reads()).toBe(1)
    await service.comment(actor, { key: { provider: 'a', repository: 'o/r', number: '1' }, body: 'x' }, signal)
    await service.list(actor, { provider: 'a' }, signal)
    expect(reads()).toBe(2)
    service.invalidate()
    await service.list(actor, { provider: 'a' }, signal)
    expect(reads()).toBe(3)
  })

  it('refuses invalid changes and unknown sources, and resolves pasted addresses', async () => {
    const { service, provider } = setup(() => Promise.resolve({ items: [], more: false }))
    const key = { provider: 'a', repository: 'o/r', number: '1' }
    await expect(service.comment(actor, { key, body: ' ' }, signal)).rejects.toBeInstanceOf(CodeReviewError)
    await expect(service.comment(actor, { key, body: 'x'.repeat(11) }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_INVALID' })
    await expect(service.submit(actor, { key, verdict: 'comment', head: 'h' }, signal)).rejects.toMatchObject({ code: 'CODE_REVIEW_INVALID' })
    expect(() => service.source(actor, 'zz')).toThrow(CodeReviewError)
    expect(service.resolveLink(actor, ' https://b.example/x ')).toEqual({ provider: 'b', repository: 'o/r', number: '1' })
    expect(service.resolveLink(actor, 'not a link')).toBeUndefined()
    expect(() => service.registerProvider(provider)).toThrow(CodeReviewError)
  })
})
