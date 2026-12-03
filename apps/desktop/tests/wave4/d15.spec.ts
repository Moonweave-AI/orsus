import type { IPage } from '@jackwener/opencli/types'
import { describe, expect, it, vi } from 'vitest'
import { loadOpenCliCommand, openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { createFeedFetch } from '../../src/feed-http.ts'
import { wave4D15Feeds } from '../../src/feed-sources/wave4/d15.ts'

function sourceNamed(name: string) {
  const source = openCliFeedDescriptors.find(entry => entry.sourceName === name)
  if (!source) throw new Error(`Missing feed source ${name}`)
  return source
}

describe('bundled OpenCLI native operations', () => {
  it('loads each native search or detail from the actual read-only command registry', async () => {
    for (const binding of wave4D15Feeds) {
      const source = sourceNamed(binding.sourceName)
      for (const operation of [binding.search, binding.detail]) {
        if (!operation) continue
        expect([source.search?.command, source.detail?.command]).toContain(operation.command)
        await expect(loadOpenCliCommand(operation.command)).resolves.toMatchObject({ access: 'read' })
      }
    }
  })

  it('executes a registry search through the same guarded fetch and normalizer as the worker', async () => {
    const source = sourceNamed('npm')
    const command = source.search?.command
    if (!command || !command.networkOrigins) throw new Error('Missing npm search')
    expect(command.authentication).toBe('anonymous')
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ objects: [{
      package: { name: 'fixture', version: '1.0.0', description: 'Example library' },
      updated: '2026-11-04T19:01:00Z',
    }] }))
    const guarded = createFeedFetch(command.networkOrigins, 1, 8192, new AbortController().signal, transport)
    vi.stubGlobal('fetch', guarded)
    try {
      await expect(runFeedCommand(source, command, null, 1, 8192, 'graphs & tools')).resolves.toEqual([
        { id: 'fixture', title: 'fixture', url: 'https://www.npmjs.com/package/fixture', summary: 'Example library',
          publishedAt: '2026-11-04', excerpt: 'Example library', mediaType: 'article' },
      ])
      const request = new Request(transport.mock.calls[0]?.[0] ?? 'https://unexpected.invalid')
      const url = new URL(request.url)
      expect(url.origin).toBe('https://registry.npmjs.org')
      expect(url.searchParams.get('text')).toBe('graphs & tools')
      expect(url.searchParams.get('size')).toBe('1')
      await expect(runFeedCommand(source, command, null, 1, 8192, ' \n')).rejects.toThrow('Invalid feed resource')
      expect(transport).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reads Steam Featured & Recommended from the anonymous store carousel', async () => {
    const source = sourceNamed('Steam')
    const command = source.commands.F1
    if (!command || command.driver !== 'local') throw new Error('Missing Steam recommendations')
    expect(command.authentication).toBe('anonymous')
    const origin = 'https://store.steampowered.com'
    const page = Object.assign({} as IPage, {
      goto: vi.fn().mockResolvedValue(undefined), sleep: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([
        { id: '620', href: `${origin}/app/620/Portal_2/?snr=source`, title: 'Portal 2' },
        { id: '730', href: `${origin}/app/730/`, title: 'Counter-Strike 2' },
        { id: '620', href: `${origin}/app/620/`, title: 'Duplicate' },
        { id: '500', href: `${origin}/bundle/500/`, title: 'Bundle' },
        { id: '8', href: 'https://unsafe.test/app/8/', title: 'Other origin' },
      ]),
    })
    await expect(runFeedCommand(source, command, page, 20, 8192)).resolves.toEqual([
      { id: '620', title: 'Portal 2', url: `${origin}/app/620` },
      { id: '730', title: 'Counter-Strike 2', url: `${origin}/app/730` },
    ])
    expect(page.goto).toHaveBeenCalledWith(`${origin}/?l=english`)
    expect(page.evaluate).toHaveBeenCalledTimes(2)
  })

  it('reads 36Kr popularity articles from the official ranking in an anonymous browser', async () => {
    const source = sourceNamed('36氪')
    const command = source.commands.F4
    if (!command || command.driver !== 'local') throw new Error('Missing 36Kr popularity ranking')
    expect(command.authentication).toBe('anonymous')
    const rows = [{
      itemId: 4057514219131783, rank: 1, widgetTitle: '<em>Native</em> popularity article', publishTime: 1793923234381,
      route: 'detail_article?itemId=4057514219131783',
    }]
    const page = Object.assign({} as IPage, {
      goto: vi.fn().mockResolvedValue(undefined), sleep: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockRejectedValueOnce(new Error('Execution context was destroyed'))
        .mockResolvedValueOnce(null).mockResolvedValueOnce(rows),
    })
    await expect(runFeedCommand(source, command, page, 20, 8192)).resolves.toEqual([{
      id: '4057514219131783', title: 'Native popularity article', url: 'https://www.36kr.com/p/4057514219131783',
      publishedAt: new Date(1793923234381).toISOString(), summary: '36氪人气榜 · #1',
    }])
    expect(page.goto).toHaveBeenCalledWith('https://www.36kr.com/hot-list/catalog')
    page.evaluate.mockResolvedValueOnce([{ ...rows[0], route: 'detail_video?itemId=4057514219131783' }])
    await expect(runFeedCommand(source, command, page, 20, 8192)).rejects.toThrow('Invalid 36Kr ranked article')
  })

  it.each(['Gitee', 'Gitee国际与中国'])('reads daily trending projects for %s without an account session', async (name) => {
    const source = sourceNamed(name)
    const command = source.commands.F4
    if (!command || command.driver !== 'local') throw new Error('Missing Gitee daily trending')
    expect(command.authentication).toBe('anonymous')
    const rows = [{ url: 'https://gitee.com/owner/repo', title: 'Owner / Project', summary: 'Repository description' }]
    const page = Object.assign({} as IPage, {
      goto: vi.fn().mockResolvedValue(undefined), sleep: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValueOnce(rows),
    })
    await expect(runFeedCommand(source, command, page, 20, 8192)).resolves.toEqual([
      { id: 'https://gitee.com/owner/repo', title: 'Owner / Project', url: 'https://gitee.com/owner/repo', summary: 'Repository description' },
    ])
    expect(page.goto).toHaveBeenCalledWith('https://gitee.com/explore')
    page.evaluate.mockResolvedValueOnce([{ ...rows[0], url: 'https://unsafe.test/owner/repo' }])
    await expect(runFeedCommand(source, command, page, 20, 8192)).rejects.toThrow('Invalid Gitee trending project')
  })

  it.each([
    { source: 'npm', id: '@scope/pkg@1.2.3', urls: ['https://registry.npmjs.org/%40scope%2Fpkg'], responses: [
      () => Response.json({
        name: '@scope/pkg', readme: '# Complete README', 'dist-tags': { latest: '1.2.3' },
        versions: { '1.2.3': { name: '@scope/pkg', version: '1.2.3' } },
      }),
    ], text: '# Complete README', format: 'text' },
    { source: 'Docker Hub', id: 'library/nginx:2026-11-04T19:01:00Z', urls: ['https://hub.docker.com/v2/repositories/library/nginx/'], responses: [
      () => Response.json({ namespace: 'library', name: 'nginx', is_private: false, description: 'Excerpt', full_description: '# Image overview' }),
    ], text: '# Image overview', format: 'text' },
    { source: 'Flathub', id: 'org.gimp.GIMP:3.2.8:2026-11-04T00:00:00.000Z', urls: ['https://flathub.org/api/v2/appstream/org.gimp.GIMP'], responses: [
      () => Response.json({ id: 'org.gimp.GIMP', name: 'GIMP', description: '<p>App overview</p>', releases: [
        { version: '3.2.8', timestamp: '1793750400', description: '<p>Release notes</p>' },
      ] }),
    ], text: '<p>Release notes</p>', format: 'html' },
    { source: 'Crates.io', id: 'serde', urls: [
      'https://crates.io/api/v1/crates/serde/versions?per_page=10', 'https://static.crates.io/readmes/serde/serde-1.0.228.html',
    ], responses: [
      () => Response.json({ versions: [
        { crate: 'another', num: '2.0.0', yanked: false },
        { crate: 'serde', num: '2.0.0-alpha', yanked: false },
        { crate: 'serde', num: '1.0.229', yanked: true },
        { crate: 'serde', num: '1.0.228', yanked: false },
      ] }),
      () => new Response('<p>Complete crate documentation</p>', { headers: { 'content-type': 'text/html' } }),
    ], text: '<p>Complete crate documentation</p>', format: 'html' },
  ])('reads $source documentation for the retained identity through the worker transport', async ({ source: name, id, urls, responses, text, format }) => {
    const source = sourceNamed(name)
    const command = source.detail?.command
    if (!command || !command.networkOrigins || !command.maxRequests) throw new Error('Missing package detail command')
    const transport = vi.fn<typeof fetch>()
    for (const response of responses) transport.mockImplementationOnce(async () => response())
    const guarded = createFeedFetch(command.networkOrigins, command.maxRequests, 8192, new AbortController().signal, transport)
    vi.stubGlobal('fetch', guarded)
    try {
      await expect(runFeedCommand(source, command, null, 1, 8192, id)).resolves.toEqual([
        expect.objectContaining({ id, content: { text, format } }),
      ])
      expect(transport.mock.calls.map(([value]) => new Request(value).url)).toEqual(urls)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('returns attributed PMC article text and falls back to a PubMed abstract for another record or license', async () => {
    const source = sourceNamed('PubMed')
    const command = source.detail?.command
    if (!command?.networkOrigins || !command.maxRequests) throw new Error('Missing PubMed detail command')
    const pmid = '17299597'
    const pmcid = 'PMC1790863'
    const license = 'Creative Commons Attribution License (CC BY).'
    const envelope = (id: string, passages: unknown[]) => Response.json([{ documents: [{ id, passages }] }])
    const full = (id = pmid, terms = license, section = 'METHODS') => envelope(pmcid, [
      { infons: { type: 'front', 'article-id_pmid': id, 'article-id_pmc': pmcid, name_0: 'surname:Doe;given-names:Jane', license: terms }, text: 'Paper title' },
      { infons: { type: 'paragraph', section_type: section }, text: 'Full research methods and findings' },
    ])
    const abstract = () => envelope(pmid, [
      { infons: { type: 'title' }, text: 'Paper title' }, { infons: { type: 'abstract' }, text: 'Published abstract' },
    ])
    const get = async (...responses: Response[]) => {
      const transport = vi.fn<typeof fetch>()
      for (const response of responses) transport.mockResolvedValueOnce(response)
      const guarded = createFeedFetch(command.networkOrigins ?? [], command.maxRequests ?? 0, 8192, new AbortController().signal, transport)
      vi.stubGlobal('fetch', guarded)
      try {
        const items = await runFeedCommand(source, command, null, 1, 8192, pmid)
        return { item: items[0], paths: transport.mock.calls.map(([request]) => new URL(new Request(request).url).pathname) }
      } finally {
        vi.unstubAllGlobals()
      }
    }
    const pmcPath = `/research/bionlp/RESTful/pmcoa.cgi/BioC_json/${pmid}/unicode`
    const abstractPath = `/research/bionlp/RESTful/pubmed.cgi/BioC_json/${pmid}/unicode`
    expect(await get(full())).toEqual({
      item: { id: pmid, title: 'Paper title', url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`, content: {
        text: `Paper title\n\nJane Doe\n\nhttps://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/\n\n${license}\n\nFull research methods and findings`, format: 'text',
      } },
      paths: [pmcPath],
    })
    for (const body of [full('999'), full(pmid, 'Creative Commons Attribution License (CC BY-NC).'),
      full(pmid, license, 'ABSTRACT'), new Response('[Error] : No result can be found. <BR>')]) {
      expect(await get(body, abstract())).toEqual({
        item: { id: pmid, title: 'Paper title', url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`, summary: 'Published abstract' },
        paths: [pmcPath, abstractPath],
      })
    }
  })

  it('rejects foreign 36氪 detail URLs before navigation', async () => {
    const source = sourceNamed('36氪')
    const command = source.detail?.command
    if (!command) throw new Error('Missing 36氪 detail')
    const page = Object.assign({} as IPage, { goto: vi.fn().mockResolvedValue(undefined) })
    await expect(runFeedCommand(source, command, page, 10, 8192, 'https://example.net/p/1234567')).rejects.toThrow('Invalid feed resource')
    expect(page.goto).not.toHaveBeenCalled()
  })

  it('returns the requested X post when another thread post appears first', async () => {
    const source = sourceNamed('X Twitter')
    const command = source.detail?.command
    if (!command) throw new Error('Missing X detail')
    expect(command.authCookies).toEqual({ url: 'https://x.com', names: ['auth_token', 'ct0'] })
    const tweet = (id: string, body: string) => ({ content: { itemContent: { tweet_results: { result: {
      rest_id: id, legacy: { full_text: body }, core: { user_results: { result: { legacy: { screen_name: 'example' } } } },
    } } } } })
    const page = Object.assign({} as IPage, {
      goto: vi.fn().mockResolvedValue(undefined),
      getCookies: vi.fn().mockResolvedValue([{ name: 'ct0', value: 'fixture' }]),
      evaluate: vi.fn().mockResolvedValue({ data: { threaded_conversation_with_injections_v2: { instructions: [
        { entries: [tweet('1001', 'A reply'), tweet('1002', 'Requested post')] },
      ] } } }),
    })
    await expect(runFeedCommand(source, command, page, 1, 8192, '1002')).resolves.toEqual([
      { id: '1002', title: 'Requested post', url: 'https://x.com/example/status/1002',
        author: 'example', mediaType: 'article', content: { text: 'Requested post', format: 'text' } },
    ])
    await expect(runFeedCommand(source, command, page, 10, 8192, '1003')).rejects.toThrow('Feed detail identity did not match')
  })
})
