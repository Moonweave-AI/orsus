import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { misskeyRecommendationFeed } from '../../src/feed-sources/wave6/federated-accounts.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function recommendationCommand() {
  const command = misskeyRecommendationFeed.commands.F1
  if (!command || command.driver !== 'local') throw new Error('Missing Misskey recommendation reader')
  return command
}

const recommendation = recommendationCommand()

function poll() {
  return {
    id: 'note123', userId: 'other123', visibility: 'public', text: 'Choose a topic\nFull note body',
    createdAt: '2026-11-07T00:00:00Z', poll: { multiple: false, choices: [
      { text: 'Alpha', votes: 2, isVoted: false }, { text: 'Beta', votes: 1, isVoted: false },
    ] },
  }
}

function fixture(payload: unknown = [poll()]) {
  const dom = new JSDOM('', { url: 'https://misskey.io/explore', runScripts: 'outside-only' })
  dom.window.localStorage.setItem('account', JSON.stringify({ id: 'owner123', token: 'fixturetoken' }))
  const provider = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    return Response.json(url === '/api/i' ? { id: 'owner123' } : payload)
  })
  Reflect.set(dom.window, 'fetch', provider)
  const page = feedPageFixture({
    evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
  })
  return { dom, provider, page, read: () => recommendation.read({ page, args: {}, fetch, actor: 'owner123' }) }
}

describe('Misskey native recommendations', () => {
  it('reads the authenticated native poll page with full note text and stable note identity', async () => {
    const f = fixture()
    try {
      await expect(f.read()).resolves.toEqual([{
        id: 'note123', title: 'Choose a topic', url: 'https://misskey.io/notes/note123',
        publishedAt: '2026-11-07T00:00:00Z', content: 'Choose a topic\nFull note body\nAlpha (2)\nBeta (1)',
      }])
      expect(f.provider.mock.calls.map(([url]) => url)).toEqual(['/api/i', '/api/notes/polls/recommendation', '/api/i'])
      const body = f.provider.mock.calls[1]?.[1]?.body
      if (typeof body !== 'string') throw new Error('Expected a JSON request body')
      expect(JSON.parse(body)).toEqual({
        i: 'fixturetoken', limit: 20, offset: 0, excludeChannels: true,
      })
      expect(misskeyRecommendationFeed.commands.F1?.fields).toMatchObject({ content: 'content', contentFormat: 'text' })
    } finally { f.dom.window.close() }
  })

  it('accepts poll-only notes and deduplicates repeated notes', async () => {
    const f = fixture([{ ...poll(), text: null }, { ...poll(), text: null }])
    try {
      await expect(f.read()).resolves.toMatchObject([{ id: 'note123', title: 'Alpha (2) / Beta (1)', content: 'Alpha (2)\nBeta (1)' }])
    } finally { f.dom.window.close() }
  })

  it('keeps a genuine empty recommendation page empty', async () => {
    const f = fixture([])
    try { await expect(f.read()).resolves.toEqual([]) } finally { f.dom.window.close() }
  })

  it.each([
    { error: { code: 'CREDENTIAL_REQUIRED' } },
    [{ id: 'user123', name: 'A recommended account' }],
    [{ ...poll(), visibility: 'followers' }],
    [{ ...poll(), userId: 'owner123' }],
    [{ ...poll(), poll: { multiple: false, choices: [{ text: 'Alpha', votes: -1, isVoted: false }] } }],
    [{ ...poll(), poll: { multiple: false, choices: [
      { text: 'Alpha', votes: 1, isVoted: true }, { text: 'Beta', votes: 1, isVoted: false },
    ] } }],
  ])('rejects an error, roster, or result outside native poll recommendations: %j', async (payload) => {
    const f = fixture(payload)
    try { await expect(f.read()).rejects.toThrow('Invalid Misskey recommended') } finally { f.dom.window.close() }
  })

  it('requires a provider-verified account and rejects account changes during a read', async () => {
    const f = fixture()
    try {
      f.dom.window.localStorage.removeItem('account')
      await expect(f.read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
      expect(f.provider).not.toHaveBeenCalled()
      f.dom.window.localStorage.setItem('account', JSON.stringify({ id: 'owner123', token: 'fixturetoken' }))
      f.provider.mockResolvedValueOnce(Response.json({ id: 'different123' }))
      await expect(f.read()).rejects.toThrow('Misskey current account does not match')
      f.provider.mockResolvedValueOnce(Response.json({ id: 'owner123' }))
        .mockResolvedValueOnce(Response.json([poll()]))
        .mockResolvedValueOnce(Response.json({ id: 'different123' }))
      await expect(f.read()).rejects.toThrow('Misskey current account does not match')
    } finally { f.dom.window.close() }
  })

  it('reports provider authorization and upstream failures without publishing items', async () => {
    const f = fixture()
    try {
      await expect(recommendation.read({ page: null, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
      f.provider.mockResolvedValueOnce(new Response(null, { status: 401 }))
      await expect(f.read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
      f.provider.mockResolvedValueOnce(Response.json({ id: 'owner123' }))
        .mockResolvedValueOnce(new Response(null, { status: 403 }))
      await expect(f.read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
      f.provider.mockResolvedValueOnce(new Response(null, { status: 503 }))
      await expect(f.read()).rejects.toThrow('Misskey recommendation read unavailable')
    } finally { f.dom.window.close() }
  })
})
