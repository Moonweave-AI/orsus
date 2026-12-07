/** Native developer queries and public reads through retained collector references. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'
import { wave4D10NativeDetails, wave4D10NativeSearch } from '../src/platform-batches/wave4/d10.ts'

function requestBody(value: RequestInit['body']): string {
  if (typeof value !== 'string') throw new Error('Expected a JSON text request body')
  return value
}

const publishedAt = '2026-11-01T00:00:00Z'
const pythonExtension = {
  extensionId: 'f1f59ae4-9318-4f3c-a9b5-81b2eaa5f8a5', publisher: { publisherName: 'ms-python' },
  extensionName: 'python', displayName: 'Python', lastUpdated: publishedAt, shortDescription: 'Python editing.',
}
const releaseUrl = 'https://github.com/nodejs/node/releases/tag/v22.14.0'
const githubRelease = { id: 12, name: 'Node v22.14.0', tag_name: 'v22.14.0', html_url: releaseUrl,
  draft: false, published_at: publishedAt, body: 'Published release notes.' }
const ideaVim = { id: 164, cdate: 1793491200000, name: 'IdeaVim', link: '/plugin/164-ideavim', description: '<p>Vim emulation.</p>' }
const sourceForge = { shortname: 'vlc', name: 'VLC', private: false, url: 'https://sourceforge.net/p/vlc/',
  summary: 'Media player', short_description: 'Open-source media player.' }
const pyPi = { info: { name: 'requests', version: '2.32.5', summary: 'HTTP library', description: 'Python HTTP for humans.' } }
const brew = { name: 'wget', full_name: 'wget', tap: 'homebrew/core', desc: 'Internet file retriever', versions: { stable: '1.25.0' } }
const aur = { Name: 'yay-bin', Version: '13.1.0-1', Description: 'Package helper', Depends: ['pacman'] }
const bitbucket = { name: 'aui', full_name: 'atlassian/aui', updated_on: publishedAt, is_private: false,
  links: { html: { href: 'https://bitbucket.org/atlassian/aui' } } }
const trending = '<link rel="canonical" href="https://github.com/trending/python"><h1>Trending</h1>'
  + '<article class="Box-row"><h2><a href="/owner/repo">repo</a></h2><p>Trending project.</p></article>'

it('queries public providers and reads bodies or metadata through the retained references', async () => {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL((typeof input === 'string' ? input : input instanceof URL ? input.href : input.url))
    expect(new Headers(init?.headers).get('authorization')).toBeNull()
    if (url.origin === 'https://huggingface.co') {
      if (url.pathname === '/api/datasets') {
        expect(url.searchParams.get('search')).toBe('wiki')
        return Response.json([{ id: 'wikimedia/wikipedia', private: false }, { id: 'user/private-data', private: true }])
      }
      expect(url.pathname).toBe('/datasets/wikimedia/wikipedia/raw/main/README.md')
      return new Response('# Wikipedia dataset')
    }
    if (url.href === 'https://api.github.com/repos/nodejs/node/releases/tags/v22.14.0') return Response.json(githubRelease)
    if (url.href === 'https://github.com/trending/python?since=weekly') return new Response(trending)
    if (url.href === 'https://api.github.com/repos/owner/repo/readme') {
      return Response.json({ encoding: 'base64', type: 'file', html_url: 'https://github.com/owner/repo/blob/main/README.md',
        content: Buffer.from('GitHub project README').toString('base64'), size: 21 })
    }
    if (url.href === 'https://sourceforge.net/rest/p/vlc') return Response.json(sourceForge)
    if (url.href === 'https://pypi.org/pypi/requests/2.32.5/json') return Response.json(pyPi)
    if (url.href === 'https://formulae.brew.sh/api/formula/wget.json') return Response.json(brew)
    if (url.origin === 'https://aur.archlinux.org') {
      if (url.pathname === '/rpc') {
        expect(url.searchParams.get('arg')).toBe('yay-bin')
        return Response.json({ version: 5, type: 'search', results: [aur] })
      }
      expect(url.searchParams.get('arg[]')).toBe('yay-bin')
      return Response.json({ version: 5, type: 'multiinfo', results: [aur] })
    }
    if (url.origin === 'https://marketplace.visualstudio.com') {
      expect(init?.method).toBe('POST')
      expect(JSON.parse(requestBody(init?.body))).toMatchObject({ filters: [{ criteria: [
        { filterType: 8, value: 'Microsoft.VisualStudio.Code' }, { filterType: 10, value: 'python' },
      ] }] })
      return Response.json({ results: [{ extensions: [pythonExtension] }] })
    }
    if (url.origin === 'https://ms-python.gallery.vsassets.io') {
      expect(url.pathname).toBe('/_apis/public/gallery/publisher/ms-python/extension/python/latest/assetbyname/Microsoft.VisualStudio.Services.Content.Details')
      return new Response('# Python for VS Code')
    }
    if (url.origin === 'https://plugins.jetbrains.com') {
      if (url.pathname === '/api/searchPlugins') {
        expect(url.searchParams.get('search')).toBe('ideaVim')
        return Response.json({ plugins: [ideaVim] })
      }
      expect(url.pathname).toBe('/api/plugins/164')
      return Response.json(ideaVim)
    }
    if (url.origin === 'https://api.bitbucket.org') {
      if (url.pathname === '/2.0/repositories/atlassian') {
        expect(url.searchParams.get('q')).toBe('is_private=false AND name~"aui"')
        return Response.json({ values: [bitbucket, { ...bitbucket, full_name: 'private/aui' }] })
      }
      expect(url.pathname).toBe('/2.0/repositories/atlassian/aui/src/HEAD/README.md')
      return new Response('# AUI repository README')
    }
    throw new Error(`Unexpected provider URL ${url}`)
  })
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  vi.stubGlobal('fetch', fetcher)
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    for (const [name, flow, query, content, kind] of [
      ['Hugging Face', 'F5', 'dataset:wiki', '# Wikipedia dataset', 'full'],
      ['GitHub Releases', 'F5', 'nodejs/node v22.14.0', githubRelease.body, 'full'],
      ['GitHub Trending', 'F4', 'python weekly', 'GitHub project README', 'full'],
      ['SourceForge', 'F4', 'vlc', sourceForge.short_description, 'summary'],
      ['PyPI', 'F5', 'requests==2.32.5', pyPi.info.description, 'full'],
      ['Homebrew', 'F5', 'wget', 'Formula: wget 1.25.0', 'summary'],
      ['AUR', 'F2', 'yay-bin', 'Dependencies: pacman', 'summary'],
      ['VS Code Marketplace', 'F5', 'python', '# Python for VS Code', 'full'],
      ['JetBrains Marketplace', 'F5', 'ideaVim', ideaVim.description, 'full'],
      ['Bitbucket', 'F3', 'atlassian/aui', '# AUI repository README', 'full'],
    ] as const) {
      const source = feeds.catalog().find(row => row.name === name)!
      expect(source.nativeSearchFlows).toContain(flow)
      const result = await feeds.search({ mode: 'native', source: source.id, flow, query })
      expect(result.status, name).toBe('ok')
      if (result.status !== 'ok') throw new Error('Expected a retained result')
      expect(result.items).toHaveLength(1)
      const expectedText: unknown = expect.stringContaining(content)
      await expect(feeds.readItem(result.items[0]!.ref), name).resolves.toMatchObject({
        status: 'ok', content: { kind, origin: 'native', text: expectedText },
      })
    }
    expect(fetcher).toHaveBeenCalledTimes(20)
  } finally {
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('rejects mismatched identities, wrong query scopes, and keyword terms where the provider needs an exact lookup', () => {
  const detail = (name: string) => wave4D10NativeDetails.find(route => route.sourceName === name)!
  const search = (name: string) => wave4D10NativeSearch.find(route => route.sourceName === name)!
  expect(detail('GitHub Releases').parse(JSON.stringify({ ...githubRelease, id: 14 }), { id: 'release:12', title: 'Node', url: releaseUrl })).toBeUndefined()
  expect(detail('JetBrains Marketplace').parse(JSON.stringify({ id: 22, pluginId: 165,
    link: '/plugin/164-ideavim/versions/stable/22', notes: 'Another plugin' }),
  { id: '22', title: 'Update', url: 'https://plugins.jetbrains.com/plugin/164-ideavim/versions/stable/22' })).toBeUndefined()
  expect(detail('SourceForge').parse(JSON.stringify({ ...sourceForge, private: true }), {
    id: 'vlc', title: 'VLC', url: 'https://sourceforge.net/projects/vlc/',
  })).toBeUndefined()
  expect(detail('AUR').parse(JSON.stringify({ version: 5, type: 'multiinfo', results: [{ ...aur, Name: 'different' }] }),
    { id: 'yay-bin:13.1.0-1', title: 'yay-bin', url: 'https://aur.archlinux.org/packages/yay-bin' })).toBeUndefined()
  expect(detail('PyPI').parse(JSON.stringify(pyPi),
    { id: 'requests==2.32.0', title: 'Requests', url: 'https://pypi.org/project/requests/2.32.0/' })).toBeUndefined()
  expect(detail('Homebrew').parse(JSON.stringify({ ...brew, tap: 'some/other' }),
    { id: 'wget', title: 'Wget', url: 'https://formulae.brew.sh/formula/wget' })).toBeUndefined()
  expect(detail('Hugging Face').resolve({ id: 'hub:model:owner/model', title: 'Model', url: 'https://huggingface.co/other/model' }, 'F5')).toBeUndefined()
  expect(detail('VS Code Marketplace').resolve({ id: pythonExtension.extensionId + ':' + publishedAt, title: 'Python',
    url: 'https://marketplace.visualstudio.com/items?itemName=foo.bar.python' }, 'F5')).toBeUndefined()
  expect(detail('Bitbucket').resolve({ id: '9', title: 'PR', url: 'https://bitbucket.org/atlassian/aui/pull-requests/10' }, 'F2')).toBeUndefined()
  expect(() => search('GitHub Trending').parse(trending, 'javascript weekly')).toThrow('Invalid GitHub Trending page')
  expect(search('GitHub Trending').parse(trending.replace('/trending/python', '/trending/c++'), 'c++ weekly'))
    .toMatchObject([{ id: 'owner/repo' }])
  for (const name of ['PyPI', 'Homebrew', 'SourceForge', 'GitHub Releases', 'Bitbucket']) {
    expect(() => search(name).resolve('media player')).toThrow()
  }
})
