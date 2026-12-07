import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a11.ts'
import type { FeedFlow } from '../../src/types.ts'

function parser(sourceName: string, flow: FeedFlow): (body: string) => readonly {
  id: string
  title: string
  url?: string
  publishedAt?: string
}[] {
  const parse = publicRoutes.find(route => route.sourceName === sourceName && route.flow === flow)?.parse
    ?? inputSources.get(sourceName)?.parse
  if (!parse) throw new Error(`Missing ${sourceName} ${flow} parser`)
  return parse
}

describe('wave 1 group a11 feeds', () => {
  it('declares DEV tag and author inputs and leaves duplicate routes to their owners', () => {
    const declared = [
      ...publicRoutes.map(route => [route.sourceName, route.flow]),
      ...[...inputSources].flatMap(([name, adapter]) => adapter.flows.map(flow => [name, flow])),
    ]
    expect(inputSources.get('Dev.to')?.flows).toEqual(expect.arrayContaining(['F3', 'F5']))
    expect(declared).not.toContainEqual(['Stack Overflow', 'F3'])
    expect(declared).not.toContainEqual(['Hugging Face', 'F4'])
    expect(declared).not.toContainEqual(['Hugging Face', 'F5'])
    expect(declared).not.toContainEqual(['Product Hunt', 'F4'])
    expect(declared).not.toContainEqual(['Product Hunt', 'F5'])
    expect(declared).not.toContainEqual(['Crossref', 'F5'])
    expect(declared).not.toContainEqual(['Hugging Face Daily Papers', 'F4'])
    expect(inputSources.has('Crossref')).toBe(false)
    expect(publicRoutes.find(route => route.sourceName === 'Crossref')?.url).toContain('sort=is-referenced-by-count')
  })

  it('parses DEV top articles and drops rows without a DEV url', () => {
    const parse = parser('Dev.to', 'F4')
    expect(parse(JSON.stringify([
      { id: 7, title: ' Post ', url: 'https://dev.to/ben/post', published_at: '2026-11-01T00:00:00Z' },
      { id: 8, title: 'Elsewhere', url: 'https://example.com/post' },
    ]))).toEqual([{ id: '7', title: 'Post', url: 'https://dev.to/ben/post', publishedAt: '2026-11-01T00:00:00Z' }])
    expect(() => parse('{}')).toThrow('Invalid DEV articles')
  })

  it('parses hot Stack Overflow questions and drops untitled rows', () => {
    const parse = parser('Stack Overflow', 'F4')
    expect(parse(JSON.stringify({ items: [
      { question_id: 12, title: ' How? ', creation_date: 1700000000 },
      { question_id: 13, title: ' ' },
    ] }))).toEqual([{
      id: '12', title: 'How?', url: 'https://stackoverflow.com/questions/12', publishedAt: '2023-11-14T22:13:20.000Z',
    }])
    expect(() => parse('{}')).toThrow('Invalid Stack Overflow questions')
  })

  it('parses Hugging Face model updates and likes', () => {
    const selected = parser('Hugging Face', 'F2')
    expect(selected(JSON.stringify([
      { id: 'google/model', lastModified: '2026-11-02T00:00:00.000Z' },
      { createdAt: '2026-11-03T00:00:00.000Z', repo: { name: 'julien-c/demo', type: 'space' } },
      { repo: { name: 'julien-c/demo', type: 'other' } },
    ]))).toEqual([
      { id: 'google/model', title: 'google/model', url: 'https://huggingface.co/google/model', publishedAt: '2026-11-02T00:00:00.000Z' },
      { id: 'space:julien-c/demo', title: 'julien-c/demo', url: 'https://huggingface.co/spaces/julien-c/demo', publishedAt: '2026-11-03T00:00:00.000Z' },
    ])
    expect(() => selected('{}')).toThrow('Invalid Hugging Face selection')
  })

  it('parses OpenAlex, OpenReview, DBLP, and Semantic Scholar documents', () => {
    const openAlex = parser('OpenAlex', 'F4')
    expect(openAlex(JSON.stringify({ results: [
      { id: 'https://openalex.org/W1234', title: ' Paper ', publication_date: '2026-11-01' },
      { id: 'https://example.com/W1234', title: 'Outside' },
    ] }))).toEqual([{ id: 'https://openalex.org/W1234', title: 'Paper', url: 'https://openalex.org/W1234', publishedAt: '2026-11-01' }])
    expect(() => openAlex('{}')).toThrow('Invalid OpenAlex works response')

    const openReview = parser('OpenReview', 'F4')
    expect(openReview(JSON.stringify({ notes: [
      { id: 'abcdefgh', invitations: ['ICLR.cc/2025/Conference/-/Submission'], content: { title: { value: ' Paper ' } }, cdate: 1700000000000 },
      { id: 'review01', invitations: ['ICLR.cc/2025/Conference/-/Official_Review'], content: { title: { value: 'Review' } } },
      { id: 'short', invitations: ['DBLP.org/-/Record'], content: { title: { value: 'Too short' } } },
    ] }))).toEqual([{
      id: 'abcdefgh', title: 'Paper', url: 'https://openreview.net/forum?id=abcdefgh', publishedAt: '2023-11-14T22:13:20.000Z',
    }])
    expect(() => openReview('{}')).toThrow('Invalid OpenReview notes response')

    const dblp = parser('DBLP', 'F4')
    expect(dblp(JSON.stringify({ results: { bindings: [
      { paper: { type: 'uri', value: 'https://dblp.org/rec/conf/nips/Example25' }, title: { type: 'literal', value: ' Paper ' }, year: { type: 'literal', value: '2025' } },
      { paper: { type: 'uri', value: 'https://example.com/rec/x' }, title: { type: 'literal', value: 'Outside' } },
    ] } }))).toEqual([{ id: 'https://dblp.org/rec/conf/nips/Example25', title: 'Paper', url: 'https://dblp.org/rec/conf/nips/Example25', publishedAt: '2025' }])
    expect(() => dblp('{}')).toThrow('Invalid DBLP SPARQL response')

    const scholar = parser('Semantic Scholar', 'F4')
    expect(scholar(JSON.stringify({ data: [
      { paperId: 'a'.repeat(40), title: ' Cited ' },
      { citingPaper: { paperId: 'b'.repeat(40), title: ' Citation ' } },
      { paperId: 'short', title: 'Skipped' },
    ] }))).toEqual([
      { id: 'a'.repeat(40), title: 'Cited', url: `https://www.semanticscholar.org/paper/${'a'.repeat(40)}` },
      { id: 'b'.repeat(40), title: 'Citation', url: `https://www.semanticscholar.org/paper/${'b'.repeat(40)}` },
    ])
    expect(() => scholar('{}')).toThrow('Invalid Semantic Scholar response')
  })

  it('resolves selected resources and rejects other flows and ids', () => {
    expect(inputSources.get('Dev.to')?.resolve('ben', 'F2')?.href).toBe('https://dev.to/feed/ben')
    expect(inputSources.get('Dev.to')?.resolve('../ben', 'F2')).toBeUndefined()
    expect(inputSources.get('Dev.to')?.resolve('ben', 'F4')).toBeUndefined()
    expect(inputSources.get('Stack Overflow')?.resolve('22656', 'F5')?.href).toBe('https://stackoverflow.com/feeds/user/22656')
    expect(inputSources.get('Stack Overflow')?.resolve('022656', 'F5')).toBeUndefined()
    expect(inputSources.get('Product Hunt')?.resolve('developer-tools', 'F3')?.href).toBe('https://www.producthunt.com/feed?category=developer-tools')
    expect(inputSources.get('Product Hunt')?.resolve('not-a-real-category', 'F3')).toBeUndefined()
    const huggingFace = inputSources.get('Hugging Face')
    expect(huggingFace?.resolve('google', 'F2')?.href).toBe('https://huggingface.co/api/models?author=google&sort=lastModified&limit=20')
    expect(huggingFace?.resolve('julien-c', 'F6')?.pathname).toBe('/api/users/julien-c/likes')
    expect(huggingFace?.resolve('-google', 'F2')).toBeUndefined()
    const dblp = inputSources.get('DBLP')
    expect(dblp?.resolve('56/953', 'F5')?.searchParams.get('query')).toContain('https://dblp.org/pid/56/953')
    expect(dblp?.resolve('conf/nips', 'F2')?.searchParams.get('query')).toContain('https://dblp.org/streams/conf/nips')
    expect(dblp?.resolve('conf/../x', 'F2')).toBeUndefined()
    const openAlex = inputSources.get('OpenAlex')
    expect(openAlex?.resolve('A5023888391', 'F5')?.searchParams.get('filter')).toBe('authorships.author.id:A5023888391')
    expect(openAlex?.resolve('S137773608', 'F2')?.searchParams.get('filter')).toBe('primary_location.source.id:S137773608')
    expect(openAlex?.resolve('W1234', 'F5')).toBeUndefined()
    const openReview = inputSources.get('OpenReview')
    expect(openReview?.resolve('attention', 'F2')?.searchParams.get('type')).toBe('exact')
    expect(openReview?.resolve('ICLR.cc/2025/Conference', 'F3')?.searchParams.get('type')).toBe('prefix')
    expect(openReview?.resolve('Yoshua Bengio', 'F5')?.searchParams.get('type')).toBe('terms')
    expect(openReview?.resolve('../venue', 'F3')).toBeUndefined()
    const scholar = inputSources.get('Semantic Scholar')
    const paper = 'F'.repeat(40)
    expect(scholar?.resolve(paper, 'F2')?.pathname).toBe(`/graph/v1/paper/${paper.toLowerCase()}/citations`)
    expect(scholar?.resolve('1741101', 'F5')?.pathname).toBe('/graph/v1/author/1741101/papers')
    expect(scholar?.resolve('1741101', 'F6')).toBeUndefined()
    const twitch = inputSources.get('Twitch')
    expect(twitch?.resolve('riotgames', 'F5')?.searchParams.get('operation')).toBe('videos')
    expect(twitch?.resolve('18122', 'F3')?.searchParams.get('operation')).toBe('game')
    expect(twitch?.resolve('ab', 'F2')).toBeUndefined()
    expect(twitch?.resolve('riotgames', 'F1')).toBeUndefined()
  })

  it('reads Twitch and OpenAlex through their fixed-origin transports', async () => {
    const twitch = inputSources.get('Twitch')
    const fetchTwitch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: { user: { stream: null } } }))
      .mockResolvedValueOnce(Response.json({ data: { user: { videos: { edges: [
        { node: { id: '12', title: ' VOD ', publishedAt: '2026-11-04T20:45:31Z' } },
        { node: { id: 'bad', title: 'Skipped' } },
      ] } } } }))
      .mockResolvedValueOnce(Response.json({ data: { game: { streams: { edges: [
        { node: { id: '9', title: ' Live ', broadcaster: { login: 'sodapoppin' } } },
      ] } } } }))
      .mockResolvedValueOnce(new Response('no', { status: 503 }))
    const offline = twitch?.resolve('riotgames', 'F2')
    const videos = twitch?.resolve('riotgames', 'F5')
    const game = twitch?.resolve('18122', 'F3')
    if (!twitch?.readFixed || !offline || !videos || !game) throw new Error('Missing Twitch reader')
    expect(await twitch.readFixed(offline, fetchTwitch)).toEqual([])
    expect(await twitch.readFixed(videos, fetchTwitch)).toEqual([{
      id: '12', title: 'VOD', url: 'https://www.twitch.tv/videos/12', publishedAt: '2026-11-04T20:45:31Z',
    }])
    expect(await twitch.readFixed(game, fetchTwitch)).toEqual([{ id: '9', title: 'Live', url: 'https://www.twitch.tv/sodapoppin' }])
    await expect(twitch.readFixed(videos, fetchTwitch)).rejects.toThrow('Twitch feed request failed: 503')
    await expect(twitch.readFixed(new URL('https://gql.twitch.tv/gql?operation=live&id=ab'), fetchTwitch)).rejects.toThrow('Invalid Twitch feed request')
    const twitchHeaders: unknown = expect.objectContaining({ 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko' })
    expect(fetchTwitch).toHaveBeenCalledWith('https://gql.twitch.tv/gql', expect.objectContaining({
      method: 'POST', headers: twitchHeaders,
    }))

    const openAlex = inputSources.get('OpenAlex')
    const fetchAlex = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ results: [{ id: 'https://openalex.org/W1234', title: 'Paper' }] }))
      .mockResolvedValueOnce(new Response('no', { status: 503 }))
    const url = openAlex?.resolve('A5023888391', 'F5')
    if (!openAlex?.readFixed || !url) throw new Error('Missing OpenAlex reader')
    expect(await openAlex.readFixed(url, fetchAlex)).toEqual([{ id: 'https://openalex.org/W1234', title: 'Paper', url: 'https://openalex.org/W1234' }])
    expect(fetchAlex).toHaveBeenCalledWith(url, { headers: { Accept: 'application/json', 'User-Agent': DEFAULT_USER_AGENT } })
    await expect(openAlex.readFixed(url, fetchAlex)).rejects.toThrow('Feed request failed: 503')
  })

  it('rejects a missing Twitch channel, category, and video list', async () => {
    const twitch = inputSources.get('Twitch')
    const videos = twitch?.resolve('riotgames', 'F5')
    const game = twitch?.resolve('18122', 'F3')
    if (!twitch?.readFixed || !videos || !game) throw new Error('Missing Twitch reader')
    const fetchTwitch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: { user: null } }))
      .mockResolvedValueOnce(Response.json({ data: { user: {} } }))
      .mockResolvedValueOnce(Response.json({ data: { game: null } }))
      .mockResolvedValueOnce(Response.json({}))
    await expect(twitch.readFixed(videos, fetchTwitch)).rejects.toThrow('Invalid Twitch channel')
    await expect(twitch.readFixed(videos, fetchTwitch)).rejects.toThrow('Invalid Twitch videos')
    await expect(twitch.readFixed(game, fetchTwitch)).rejects.toThrow('Invalid Twitch category')
    await expect(twitch.readFixed(videos, fetchTwitch)).rejects.toThrow('Invalid Twitch response')
  })
})
