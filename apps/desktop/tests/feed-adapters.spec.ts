import { describe, expect, it, vi } from 'vitest'
import { feedCatalog } from '@moonweaveai/cantilune-feed-collector/catalog'
import { loadOpenCliCommand, normalizeOpenCliRows, openCliFeedDescriptors, readOpenCliFeed } from '../src/feed-adapters.ts'
import { defineFeedSource, feedPageActorKey, type FeedCommand } from '../src/feed-descriptor.ts'
import { createFeedFetch } from '../src/feed-http.ts'
import { mergeFeedSources } from '../src/feed-sources/index.ts'
import type { IPage } from '@jackwener/opencli/types'
import { feedPageFixture } from './feed-page-fixture.ts'

describe('desktop OpenCLI feeds', () => {
  it('uses catalog identities and only declared flows', () => {
    for (const adapter of openCliFeedDescriptors) {
      const entry = feedCatalog.find(source => source.name === adapter.sourceName)
      expect(adapter.id).toBe(entry?.id)
      for (const flow of Object.keys(adapter.commands)) expect(entry?.flows).toContain(flow)
    }
  })

  it('loads every declared installed command as a read-only adapter', async () => {
    for (const source of openCliFeedDescriptors) {
      const commands = [...Object.entries(source.commands), ['search', source.search?.command], ['detail', source.detail?.command]] as const
      for (const [operation, command] of commands) {
        if (!command) continue
        await expect(loadOpenCliCommand(command), `${source.sourceName}/${operation}`).resolves.toMatchObject({ access: 'read' })
      }
    }
  })

  it('keeps saved articles and article detail on the SMZDM community source', () => {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === '什么值得买社区')
    expect(source?.commands.F6).toBeDefined()
    expect(source?.detail).toBeDefined()
    expect(source?.search).toBeUndefined()
  })

  it('merges different flows and rejects conflicts and invalid paths', () => {
    const first = defineFeedSource('微博', 'https://weibo.com', { F1: { site: 'weibo', name: 'feed', args: {} } })
    const second = defineFeedSource('微博', 'https://weibo.com', { F2: { site: 'weibo', name: 'feed', args: {} } })
    expect(Object.keys(mergeFeedSources([[first], [second]])[0]!.commands)).toEqual(['F1', 'F2'])
    expect(() => mergeFeedSources([[first], [first]])).toThrow('Duplicate feed flow')
    expect(() => mergeFeedSources([[first], [{ ...second, origin: 'https://example.com' }]])).toThrow('Conflicting feed source')
    expect(() => defineFeedSource('微博', 'https://weibo.com', { F1: { site: 'weibo', name: 'feed', args: {}, module: '../x.js' } })).toThrow()
  })

  it('isolates page actors on distinct HTTPS origins declared by their commands', async () => {
    const discovery = 'https://www.google.com'
    const activity = 'https://myactivity.google.com'
    const command = (origin: string): FeedCommand => ({
      driver: 'local', browser: true, authentication: 'required', origin, networkOrigins: [origin], args: {},
      authPage: { url: origin + '/fixture', verifyActor: async () => 'same-fixture-actor' },
      read: async () => [],
    })
    const first = command(discovery)
    const second = command(activity)
    const source = defineFeedSource('Google Discover', discovery, { F1: first, F6: second })
    expect(() => defineFeedSource('Google Discover', discovery, { F6: { ...second, networkOrigins: [discovery] } }))
      .toThrow('Invalid feed auth page')
    expect(() => defineFeedSource('Google Discover', discovery, { F6: { ...second, origin: discovery } }))
      .toThrow('Invalid feed auth page')
    const on = (origin: string) => feedPageFixture({ evaluate: async (_script: unknown, expected: string) => origin === expected })
    const firstKey = await feedPageActorKey(source.id, first.authPage!, on(discovery))
    const secondKey = await feedPageActorKey(source.id, second.authPage!, on(activity))
    expect(firstKey).toMatch(/^[a-f0-9]{64}$/)
    expect(secondKey).toMatch(/^[a-f0-9]{64}$/)
    expect(secondKey).not.toBe(firstKey)
    await expect(feedPageActorKey(source.id, second.authPage!, on(discovery))).rejects.toThrow('Unexpected feed actor origin')
  })

  it('normalizes adapter fields and bounds UTF-8 output', () => {
    const rows = [{ id: '1', text: '你好', url: 'https://example.com/1', time: 'today' }, { postId: '2', title: 'second' }]
    const first = [{ id: '1', title: '你好', url: 'https://example.com/1', publishedAt: 'today' }]
    expect(normalizeOpenCliRows(rows, 1, 1000)).toEqual(first)
    expect(normalizeOpenCliRows([{ key: 'a', headline: 'b', link: 'https://example.com' }], 1, 1000,
      { id: 'key', title: 'headline', url: 'link' })).toEqual([{ id: 'a', title: 'b', url: 'https://example.com' }])
    expect(normalizeOpenCliRows(rows, 10, Buffer.byteLength(JSON.stringify(first)))).toEqual(first)
    const detailed = [{ id: '1', title: 'Example', summary: 'Short', publishedAt: '2026-11-05', content: { text: '正文', format: 'text' } }]
    expect(normalizeOpenCliRows(detailed, 1, 1000)).toEqual(detailed)
    const { content: _body, ...metadata } = detailed[0]!
    expect(normalizeOpenCliRows(detailed, 1, Buffer.byteLength(JSON.stringify([metadata])))).toEqual([metadata])
    expect(() => normalizeOpenCliRows([{ title: 'missing id' }], 1, 100)).toThrow()
    expect(normalizeOpenCliRows([{ id: 'image-only', title: '' }], 1, 100)).toEqual([{ id: 'image-only', title: 'image-only' }])
    expect(() => normalizeOpenCliRows([{ id: '1', title: 'bad', url: 'javascript:alert(1)' }], 1, 100)).toThrow()
    expect(() => normalizeOpenCliRows({}, 1, 100)).toThrow()
  })

  it('runs the built-in Xiaohongshu feed with the supplied page', async () => {
    const descriptor = openCliFeedDescriptors.find(entry => entry.sourceName === '小红书')!
    const id = '0123456789abcdef01234567'
    const goto = vi.fn()
    const wait = vi.fn()
    const evaluate = vi.fn().mockResolvedValue([{ note_id: id, display_title: 'Title', xsec_token: 'token' }])
    const identity = {
      url: 'https://edith.xiaohongshu.com/api/sns/web/v2/user/me', method: 'GET', captureComplete: true,
      responseStatus: 200, responseContentType: 'application/json', responseBodyTruncated: false,
      responsePreview: JSON.stringify({ success: true, code: 0, data: { user_id: id, guest: false } }),
    }
    const page = new Proxy({} as IPage, {
      get(_target, property) {
        if (property === 'goto') return goto
        if (property === 'wait') return wait
        if (property === 'evaluate') return evaluate
        if (property === 'startNetworkCapture') return async () => true
        if (property === 'readNetworkCapture') return async () => [identity]
        throw new Error(`Unexpected page method: ${String(property)}`)
      },
    })
    const items = await readOpenCliFeed(descriptor, 'F1', page, 5, 4096)
    expect(items).toEqual([{ id, title: 'Title', url: 'https://www.xiaohongshu.com/explore/' + id + '?xsec_token=token&xsec_source=' }])
    expect(goto).toHaveBeenCalledWith('https://www.xiaohongshu.com/explore')
  })

  it('caps public adapter requests at the declared upstream limit', async () => {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === 'GitHub Trending')!
    const selected = source.commands.F4!
    const command = await loadOpenCliCommand(selected)
    if (command.browser !== false || !('func' in command) || !command.func) throw new Error('Expected a public function adapter')
    const invoke = vi.spyOn(command, 'func').mockResolvedValue([])
    try {
      await readOpenCliFeed(source, 'F4', null, 100, 4096)
      await readOpenCliFeed(source, 'F4', null, 10, 4096)
      const limits = invoke.mock.calls.map(([args]) => { const value: unknown = args.limit; return value })
      expect(limits).toEqual([25, 10])
    } finally {
      invoke.mockRestore()
    }
  })

  it('runs an installed command validator with its receiver before executing the adapter', async () => {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === 'GitHub Trending')!
    const command = await loadOpenCliCommand(source.commands.F4!)
    if (command.browser !== false || !('func' in command) || !command.func) throw new Error('Expected a public function adapter')
    const original = Object.getOwnPropertyDescriptor(command, 'validateArgs')
    const invoke = vi.spyOn(command, 'func').mockResolvedValue([])
    const validate = vi.fn(function (this: typeof command, _args: Record<string, unknown>) {
      expect(this).toBe(command)
      throw new Error('Fixture validator rejected feed arguments')
    })
    command.validateArgs = validate
    try {
      await expect(readOpenCliFeed(source, 'F4', null, 3, 4096)).rejects.toThrow('Fixture validator rejected feed arguments')
      expect(validate).toHaveBeenCalledOnce()
      expect(validate.mock.calls[0]?.[0]).toMatchObject({ limit: 3 })
      expect(invoke).not.toHaveBeenCalled()
    } finally {
      if (original === undefined) delete command.validateArgs
      else Object.defineProperty(command, 'validateArgs', original)
      invoke.mockRestore()
    }
  })

  it('reads a selected PubMed author with two guarded public requests', async () => {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === 'PubMed')!
    const command = source.commands.F2!
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ esearchresult: { idlist: ['12345'] } }))
      .mockResolvedValueOnce(Response.json({ result: { '12345': { title: 'Published article', pubdate: '2026 Jan' } } }))
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(createFeedFetch(
      command.networkOrigins ?? [source.origin], command.maxRequests ?? 1, 4096, new AbortController().signal, transport,
    ))
    try {
      expect(command.authentication).toBe('anonymous')
      expect(await readOpenCliFeed(source, 'F2', null, 5, 4096, 'Smith J')).toEqual([
        { id: '12345', title: 'Published article', url: 'https://pubmed.ncbi.nlm.nih.gov/12345/', publishedAt: '2026' },
      ])
      const urls = transport.mock.calls.map(([input, init]) => {
        const request = new Request(input, init)
        expect(request.headers.has('cookie')).toBe(false)
        return new URL(request.url)
      })
      expect(urls.map(url => [url.origin, url.pathname])).toEqual([
        ['https://eutils.ncbi.nlm.nih.gov', '/entrez/eutils/esearch.fcgi'],
        ['https://eutils.ncbi.nlm.nih.gov', '/entrez/eutils/esummary.fcgi'],
      ])
      expect(urls[0]?.searchParams.get('term')).toBe('Smith J[au]')
      expect(urls[1]?.searchParams.get('id')).toBe('12345')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('passes only valid resource inputs to the installed Reddit pipeline', async () => {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === 'Reddit')!
    const evaluate = vi.fn().mockResolvedValue([])
    const goto = vi.fn()
    const page = new Proxy({} as IPage, {
      get(_target, property) {
        if (property === 'evaluate') return evaluate
        if (property === 'goto') return goto
        throw new Error(`Unexpected page method: ${String(property)}`)
      },
    })
    await expect(readOpenCliFeed(source, 'F3', page, 5, 4096)).rejects.toThrow('Invalid feed resource')
    await expect(readOpenCliFeed(source, 'F3', page, 5, 4096, '../other')).rejects.toThrow('Invalid feed resource')
    expect(evaluate).not.toHaveBeenCalled()
    expect(goto).not.toHaveBeenCalled()
    await expect(readOpenCliFeed(source, 'F3', page, 5, 4096, 'python')).resolves.toEqual([])
    expect(goto).toHaveBeenCalledWith('https://reddit.com')
    expect(evaluate).toHaveBeenCalledWith(expect.stringContaining('python'))
  })

  it('rejects caller-created descriptors before invoking a page', async () => {
    const descriptor = openCliFeedDescriptors[0]!
    await expect(readOpenCliFeed({ ...descriptor }, 'F1', {} as IPage, 1, 100)).rejects.toThrow('Unknown feed adapter')
  })
})
