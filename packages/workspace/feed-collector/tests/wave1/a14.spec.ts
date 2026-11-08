import { expect, it, vi } from 'vitest'
import { getInputAdapter } from '../../src/input-routes.ts'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a14.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fixture request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function parse(sourceName: string, flow: 'F2' | 'F4' | 'F5') {
  const parseRoute = publicRoutes.find(route => route.sourceName === sourceName && route.flow === flow)?.parse
  if (!parseRoute) throw new Error(`Missing parser: ${sourceName}/${flow}`)
  return parseRoute
}

it('keeps fixed routes on https origins other than a relay', () => {
  expect(publicRoutes.length).toBeGreaterThan(0)
  for (const route of publicRoutes) {
    const url = new URL(route.url)
    expect(url.protocol).toBe('https:')
    expect(url.hostname).not.toBe('rsshub.app')
  }
})

it('normalizes npm changes, latest releases, and popularity search', () => {
  const changes = parse('npm', 'F5')
  expect(changes(JSON.stringify({ results: [
    { id: '@scope/name', changes: [{ rev: '2-ab' }] },
    { id: '../bad', changes: [{ rev: '2-ab' }] },
    { id: 'left-pad', changes: [{ rev: 'not-a-rev' }] },
  ] }))).toEqual([{ id: '@scope/name#2-ab', title: '@scope/name', url: 'https://www.npmjs.com/package/%40scope/name' }])
  expect(() => changes('{}')).toThrow('Invalid npm changes feed')
  const latest = inputSources.get('npm')!.parse!
  expect(latest(JSON.stringify({ name: 'left-pad', version: '1.3.0', description: ' Pad ' }))).toEqual([
    { id: 'left-pad@1.3.0', title: 'left-pad', url: 'https://www.npmjs.com/package/left-pad', summary: 'Pad' },
  ])
  expect(latest(JSON.stringify({ name: '../bad', version: '1' }))).toEqual([])
  expect(() => latest('[]')).toThrow('Invalid npm package document')
  const ranking = parse('npm', 'F4')
  expect(ranking(JSON.stringify({ results: [{ package: { name: 'async', version: '3.2.4', description: ' Helpers ', date: '2022-06-07', links: { npm: 'https://www.npmjs.com/package/async' } } }, { package: { name: 'not a name' } }] }))).toEqual([
    { id: 'async@3.2.4', title: 'async', url: 'https://www.npmjs.com/package/async', publishedAt: '2022-06-07', summary: 'Helpers' },
  ])
  expect(() => ranking('{"results":{}}')).toThrow('Invalid npms search')
})

it('normalizes Maven Central rankings and selected versions', () => {
  const ranking = parse('Maven Central', 'F4')
  const card = `<li><div data-test="index-component-card">
    <h3><a data-test="component-card-name-link" href="/artifact/org.slf4j/slf4j-nop">slf4j-nop</a></h3>
    <div data-test="latest-version-metadata">2.0.17</div>
  </div></li>`
  const page = `<section><h2 data-test="package-column-header">Most Popular Packages in Last 90 Days</h2><ul>${card}</ul>
    <h2 data-test="namespace-column-header">Most Popular Namespaces in Last 90 Days</h2><ul>${card.replace('slf4j-nop', 'other')}</ul></section>`
  expect(ranking(page)).toEqual([{
    id: 'org.slf4j:slf4j-nop:2.0.17', title: 'org.slf4j:slf4j-nop', url: 'https://central.sonatype.com/artifact/org.slf4j/slf4j-nop/2.0.17',
  }])
  expect(() => ranking('{}')).toThrow('Missing Maven Central popular package list')
  expect(() => ranking(page.replace('href="/artifact/', 'href="https://other.example/artifact/'))).toThrow('Invalid Maven Central popular package coordinates')
  const versions = inputSources.get('Maven Central')!.parse!
  expect(versions(JSON.stringify({ response: { docs: [{ g: 'com.google.guava', a: 'guava', v: '33.4.0', timestamp: 1700000000000 }, { g: 'com.google.guava' }] } }))).toEqual([
    { id: 'com.google.guava:guava:33.4.0', title: 'com.google.guava:guava:33.4.0', url: 'https://central.sonatype.com/artifact/com.google.guava/guava/33.4.0', publishedAt: '2023-11-14T22:13:20.000Z' },
  ])
  expect(() => versions('{"response":{}}')).toThrow('Invalid Maven Central versions')
})

it('reads dated releases for the selected Maven artifact from repository metadata and its directory', async () => {
  const adapter = getInputAdapter('Maven Central', 'F5')
  const read = adapter?.readFixed
  const url = adapter?.resolve('org.slf4j:slf4j-nop', 'F5')
  if (!adapter || !read || !url) throw new Error('Missing Maven Central release reader')
  expect(adapter.resolve('org..slf4j:slf4j-nop', 'F5')).toBeUndefined()
  expect(adapter.resolve('org.slf4j:../../slf4j-nop', 'F5')).toBeUndefined()
  expect(adapter.resolve('org.slf4j:slf4j-nop:1', 'F5')).toBeUndefined()
  expect(url.href).toBe('https://repo.maven.apache.org/maven2/org/slf4j/slf4j-nop/maven-metadata.xml')
  const metadata = `<metadata><groupId>org.slf4j</groupId><artifactId>slf4j-nop</artifactId>
    <versioning><versions><version>2.0.0</version><version>2.0.17</version></versions></versioning></metadata>`
  const directory = `<h1>org/slf4j/slf4j-nop</h1><pre id="contents">
<a href="../">../</a>
<a href="2.0.0/">2.0.0/</a>    2022-08-20 10:20    -
<a href="2.0.17/">2.0.17/</a>  2025-02-25 16:14    -
<a href="unrelated/">unrelated/</a>  2026-10-01 16:14    -
</pre>`
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(metadata))
    .mockResolvedValueOnce(new Response(directory))
  const releases = await read(url, fetcher)
  expect(fetcher.mock.calls.map(([target]) => requestUrl(target))).toEqual([
    url.href, 'https://repo.maven.apache.org/maven2/org/slf4j/slf4j-nop/',
  ])
  expect(releases.map(({ id, publishedAt }) => ({ id, publishedAt }))).toEqual([
    { id: 'org.slf4j:slf4j-nop:2.0.17', publishedAt: '2025-02-25T16:14:00.000Z' },
    { id: 'org.slf4j:slf4j-nop:2.0.0', publishedAt: '2022-08-20T10:20:00.000Z' },
  ])
  fetcher.mockResolvedValueOnce(new Response(metadata.replace('<groupId>org.slf4j', '<groupId>other')))
  await expect(read(url, fetcher)).rejects.toThrow('Maven Central artifact metadata mismatch')
})

it('normalizes NuGet popularity, Figshare articles, and OSF records', () => {
  expect(parse('NuGet', 'F4')(JSON.stringify({ data: [{ id: 'Newtonsoft.Json', version: '13.0.4', title: ' Json.NET ', description: ' JSON ' }, { id: '../bad', version: '1' }] }))).toEqual([
    { id: 'Newtonsoft.Json@13.0.4', title: 'Json.NET', url: 'https://www.nuget.org/packages/Newtonsoft.Json/13.0.4', summary: 'JSON' },
  ])
  expect(() => parse('NuGet', 'F4')('{}')).toThrow('Invalid NuGet search')
  const articles = inputSources.get('Figshare')!.parse!
  expect(articles(JSON.stringify([{ id: 12, title: ' Dataset ', published_date: '2026-11-05T00:00:00Z' }, { id: 0, title: 'no' }]))).toEqual([
    { id: '12', title: 'Dataset', url: 'https://figshare.com/articles/article/12', publishedAt: '2026-11-05T00:00:00Z' },
  ])
  expect(() => articles('{}')).toThrow('Invalid Figshare articles')
  const osf = parse('OSF', 'F5')
  expect(osf(JSON.stringify({ data: [
    { id: '8y5as', type: 'nodes', attributes: { title: ' Project ', date_modified: '2026-11-05', description: ' Notes ' }, links: { html: 'https://osf.io/8y5as/' } },
    { id: 'w4jnq_v1', type: 'preprints', attributes: { title: 'Paper' } },
    { id: 'bad', type: 'users', attributes: { title: 'Person' } },
  ] }))).toEqual([
    { id: '8y5as', title: 'Project', url: 'https://osf.io/8y5as/', publishedAt: '2026-11-05', summary: 'Notes' },
    { id: 'w4jnq_v1', title: 'Paper', url: 'https://osf.io/preprints/osf/w4jnq' },
  ])
  expect(() => osf('{}')).toThrow('Invalid OSF collection')
})

it('normalizes ACM works, OpenML datasets, and studies', () => {
  const works = parse('ACM Digital Library', 'F4')
  expect(works(JSON.stringify({ message: { items: [
    { DOI: '10.1145/2939672.2939785', title: [' XGBoost '], published: { 'date-parts': [[2016, 8]] } },
    { DOI: 'not-a-doi', title: ['Skipped'] },
  ] } }))).toEqual([{ id: '10.1145/2939672.2939785', title: 'XGBoost', url: 'https://doi.org/10.1145%2F2939672.2939785', publishedAt: '2016-08-01' }])
  expect(() => works('{"message":{}}')).toThrow('Invalid ACM Crossref works')
  const datasets = parse('OpenML', 'F4')
  expect(datasets(JSON.stringify({ data: { dataset: [{ did: 3, name: ' kr-vs-kp ', version: 1 }, { name: 'missing' }] } }))).toEqual([
    { id: '3:1', title: 'kr-vs-kp', url: 'https://www.openml.org/d/3' },
  ])
  expect(() => datasets('{}')).toThrow('Invalid OpenML datasets')
  expect(parse('OpenML', 'F5')(JSON.stringify({ study_list: { study: [
    { id: '1', name: 'Old', creation_date: '2015-10-20 15:27:26' },
    { id: '9', name: ' New ', creation_date: '2026-09-13 17:49:42' },
    { id: 'x', name: 'Bad' },
  ] } }))).toEqual([
    { id: '9', title: 'New', url: 'https://www.openml.org/s/9', publishedAt: '2026-09-13 17:49:42' },
    { id: '1', title: 'Old', url: 'https://www.openml.org/s/1', publishedAt: '2015-10-20 15:27:26' },
  ])
  expect(() => parse('OpenML', 'F5')('{}')).toThrow('Invalid OpenML studies')
})

it('normalizes Gitee commits and repository events', () => {
  const parseGitee = inputSources.get('Gitee国际与中国')!.parse!
  expect(parseGitee(JSON.stringify([
    { sha: 'abc1234', html_url: 'https://gitee.com/x-extends/vxe-table/commit/abc1234', commit: { message: 'releases 4.23\nmore', author: { date: '2026-10-27T17:13:05+08:00' } } },
    { sha: 'zz', html_url: 'https://example.com/commit' },
  ]))).toEqual([{ id: 'abc1234', title: 'releases 4.23', url: 'https://gitee.com/x-extends/vxe-table/commit/abc1234', publishedAt: '2026-10-27T17:13:05+08:00' }])
  expect(parseGitee(JSON.stringify([
    { id: '15', type: 'CreateEvent', created_at: '2026-11-05T16:16:02+08:00', actor: { login: 'x' }, repo: { full_name: 'x-extends/vxe-table', human_name: 'XE/vxe-table' } },
    { id: 'bad', type: 'PushEvent', actor: { login: 'x' }, repo: { full_name: '../x' } },
  ]))).toEqual([{ id: '15', title: 'CreateEvent XE/vxe-table', url: 'https://gitee.com/x-extends/vxe-table', publishedAt: '2026-11-05T16:16:02+08:00' }])
  expect(parseGitee('[]')).toEqual([])
  expect(() => parseGitee('[{}]')).toThrow('Invalid Gitee feed')
  expect(() => parseGitee('{}')).toThrow('Invalid Gitee feed')
})

it('resolves selected package, repository, journal, and account feeds', () => {
  expect(inputSources.get('PyPI')!.resolve('Requests', 'F2')?.href).toBe('https://pypi.org/rss/project/requests/releases.xml')
  expect(inputSources.get('PyPI')!.resolve('../pip', 'F2')).toBeUndefined()
  expect(inputSources.get('PyPI')!.resolve('requests', 'F4')).toBeUndefined()
  expect(inputSources.get('Homebrew')!.resolve('openssl@3', 'F2')?.href).toBe('https://github.com/Homebrew/homebrew-core/commits/main/Formula/o/openssl%403.rb.atom')
  expect(inputSources.get('Homebrew')!.resolve('gtk+', 'F2')?.href).toBe('https://github.com/Homebrew/homebrew-core/commits/main/Formula/g/gtk%2B.rb.atom')
  expect(inputSources.get('Homebrew')!.resolve('../wget', 'F2')).toBeUndefined()
  expect(inputSources.get('npm')!.resolve('@types/node', 'F2')?.href).toBe('https://registry.npmjs.org/%40types/node/latest')
  expect(inputSources.get('npm')!.resolve('Not A Name', 'F2')).toBeUndefined()
  const maven = inputSources.get('Maven Central')!.resolve('com.google.guava:guava', 'F2')!
  expect(maven.origin).toBe('https://search.maven.org')
  expect(maven.searchParams.get('q')).toBe('g:com.google.guava AND a:guava')
  expect(maven.searchParams.get('core')).toBe('gav')
  expect(inputSources.get('Maven Central')!.resolve('only-one', 'F2')).toBeUndefined()
  expect(inputSources.get('NuGet')!.resolve('Newtonsoft.Json', 'F2')?.href).toBe('https://www.nuget.org/packages/Newtonsoft.Json/atom.xml')
  expect(inputSources.get('NuGet')!.resolve('a/b', 'F2')).toBeUndefined()
  expect(inputSources.get('Gitee国际与中国')!.resolve('x-extends/vxe-table', 'F2')?.href).toBe('https://gitee.com/api/v5/repos/x-extends/vxe-table/commits?page=1&per_page=20')
  expect(inputSources.get('Gitee国际与中国')!.resolve('x-extends/vxe-table', 'F5')?.href).toBe('https://gitee.com/api/v5/repos/x-extends/vxe-table/events?limit=20&page=1')
  expect(inputSources.get('Gitee国际与中国')!.resolve('a/../b', 'F2')).toBeUndefined()
  expect(inputSources.get('Figshare')!.resolve('8793057', 'F2')?.href).toBe('https://api.figshare.com/v2/collections/8793057/articles?page=1&page_size=20')
  expect(inputSources.get('Figshare')!.resolve('0', 'F2')).toBeUndefined()
  expect(inputSources.get('OSF')!.resolve('dfbpr', 'F2')?.href).toBe('https://api.osf.io/v2/users/dfbpr/nodes/?page%5Bsize%5D=20&sort=-date_modified')
  expect(inputSources.get('OSF')!.resolve('nope', 'F2')).toBeUndefined()
  expect(inputSources.get('OpenML')!.resolve('1', 'F2')?.href).toBe('https://www.openml.org/api/v1/json/data/list/uploader/1/limit/20/status/active')
  expect(inputSources.get('OpenML')!.resolve('1', 'F5')).toBeUndefined()
  expect(inputSources.get('ACM Digital Library')!.resolve('jacm', 'F2')?.href).toBe('https://dl.acm.org/action/showFeed?type=etoc&feed=rss&jc=jacm')
  expect(inputSources.get('ACM Digital Library')!.resolve('JACM', 'F2')).toBeUndefined()
  expect(inputSources.get('IEEE Xplore')!.resolve('6287639', 'F2')?.href).toBe('https://ieeexplore.ieee.org/rss/TOC6287639.XML')
  expect(inputSources.get('IEEE Xplore')!.resolve('0', 'F2')).toBeUndefined()
})
