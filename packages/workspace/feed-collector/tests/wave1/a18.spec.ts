import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a18.ts'

const publishedAt = '2023-11-14T22:13:20.000Z'
const claim = '0123456789abcdef0123456789abcdef01234567'

function parse(sourceName: string, flow: 'F1' | 'F4' | 'F5') {
  const parseRoute = publicRoutes.find(route => route.sourceName === sourceName && route.flow === flow)?.parse
  if (!parseRoute) throw new Error(`Missing ${sourceName} ${flow} parser`)
  return parseRoute
}

function adapter(name: string) {
  const found = inputSources.get(name)
  if (!found) throw new Error(`Missing ${name} input`)
  return found
}

describe('wave 1 group a18 feeds', () => {
  it('parses Dailymotion videos and resolves account feeds', () => {
    const parseDailymotion = parse('Dailymotion', 'F1')
    expect(parseDailymotion(JSON.stringify({ list: [
      { id: 'xabc', title: ' Hello ', url: 'https://www.dailymotion.com/video/xabc', created_time: 1700000000, description: ' Clip ' },
      { id: 'xdef', title: 'Plain', url: 'https://www.dailymotion.com/video/xdef', created_time: 10, description: '   ' },
      { id: 'xghi', title: 'Float', url: 'https://www.dailymotion.com/video/xghi', created_time: 1.5, description: 4 },
      { id: 'nope', title: 'Bad id', url: 'https://www.dailymotion.com/video/nope' },
      { id: 'xbad', title: 'Bad url', url: 'https://evil.test/xbad' },
      { id: 'xempty', title: '  ', url: 'https://www.dailymotion.com/video/xempty' },
      null,
      [],
    ] }))).toEqual([
      { id: 'xabc', title: 'Hello', url: 'https://www.dailymotion.com/video/xabc', publishedAt, summary: 'Clip' },
      { id: 'xdef', title: 'Plain', url: 'https://www.dailymotion.com/video/xdef' },
      { id: 'xghi', title: 'Float', url: 'https://www.dailymotion.com/video/xghi' },
    ])
    expect(() => parseDailymotion('{}')).toThrow('Invalid Dailymotion feed')
    expect(() => parseDailymotion('[]')).toThrow('Invalid Dailymotion feed')
    expect(() => parseDailymotion('null')).toThrow('Invalid Dailymotion feed')
    expect(() => parseDailymotion('1')).toThrow('Invalid Dailymotion feed')
    expect(() => parseDailymotion('not-json')).toThrow('Invalid Dailymotion feed')
    const daily = adapter('Dailymotion')
    expect(daily.resolve('news_desk', 'F2')?.href).toBe('https://api.dailymotion.com/user/news_desk/subscriptions?fields=id,title,url,created_time,description&limit=20')
    expect(daily.resolve('news_desk', 'F5')?.href).toBe('https://api.dailymotion.com/user/news_desk/videos?fields=id,title,url,created_time,description&limit=20')
    expect(daily.resolve('../news', 'F5')).toBeUndefined()
    expect(daily.resolve('news_desk', 'F1')).toBeUndefined()
  })

  it('parses Odysee searches and resolves a channel RSS', () => {
    const parseOdysee = parse('Odysee', 'F4')
    const canonical = 'lbry://@chan#a/video-name#abc'
    expect(parseOdysee(JSON.stringify({ result: { items: [
      { claim_id: claim, canonical_url: canonical, value: { title: ' Hello ', release_time: '1700000000' } },
      { claim_id: claim.replace('0', '1'), canonical_url: canonical, value: { title: 'Fallback', release_time: 'abc' }, meta: { creation_timestamp: 1700000000 } },
      { claim_id: claim.replace('0', '2'), canonical_url: canonical, value: { title: 'Undated', release_time: '0000000001' } },
      { claim_id: claim.replace('0', '3'), canonical_url: canonical, value: { title: 'Flag', release_time: true } },
      { claim_id: 'short', canonical_url: canonical, value: { title: 'Bad claim' } },
      { claim_id: claim, canonical_url: 'https://evil.test', value: { title: 'Bad url' } },
      { claim_id: claim, canonical_url: 'lbry://missing', value: { title: 'Bad path' } },
      { claim_id: claim, canonical_url: 4, value: { title: 'Bad type' } },
      { claim_id: claim, canonical_url: canonical, value: { title: '  ' } },
      { claim_id: claim },
      null,
    ] } }))).toEqual([
      { id: claim, title: 'Hello', url: 'https://odysee.com/@chan:a/video-name:abc', publishedAt },
      { id: claim.replace('0', '1'), title: 'Fallback', url: 'https://odysee.com/@chan:a/video-name:abc', publishedAt },
      { id: claim.replace('0', '2'), title: 'Undated', url: 'https://odysee.com/@chan:a/video-name:abc' },
      { id: claim.replace('0', '3'), title: 'Flag', url: 'https://odysee.com/@chan:a/video-name:abc' },
    ])
    expect(() => parseOdysee('{}')).toThrow('Invalid Odysee feed')
    expect(() => parseOdysee('{"result":[]}')).toThrow('Invalid Odysee feed')
    expect(() => parseOdysee('{"result":{"items":{}}}')).toThrow('Invalid Odysee feed')
    expect(() => parseOdysee('not-json')).toThrow('Invalid Odysee feed')
    expect(parse('Odysee', 'F1')(JSON.stringify({ result: { items: [] } }))).toEqual([])
    const odysee = adapter('Odysee')
    expect(odysee.resolve('@Odysee:8', 'F5')?.href).toBe('https://odysee.com/$/rss/@Odysee:8')
    expect(odysee.resolve('Odysee:8', 'F5')).toBeUndefined()
    expect(odysee.resolve('@Odysee', 'F5')).toBeUndefined()
    expect(odysee.resolve('@Odysee:8', 'F2')).toBeUndefined()
    expect(publicRoutes.find(route => route.sourceName === 'Odysee' && route.flow === 'F1')?.postJson).toContain('trending_mixed')
    expect(publicRoutes.find(route => route.sourceName === 'Odysee' && route.flow === 'F4')?.postJson).toContain('effective_amount')
  })

  it('parses JetBrains rankings and plugin updates', () => {
    const parsePlugins = parse('JetBrains Marketplace', 'F4')
    const link = '/plugin/8-name'
    expect(parsePlugins(JSON.stringify({ plugins: [
      { id: 8, name: ' Name ', link, cdate: 1700000000000, preview: ' About ' },
      { id: 9, name: 'String date', link: '/plugin/9--legacy', cdate: '1700000000000' },
      { id: 10, name: 'Small date', link: '/plugin/10-name', cdate: 10 },
      { id: 11, name: 'Other date', link: '/plugin/11-name', cdate: true },
      { id: 12, name: 'Bad date', link: '/plugin/12-name', cdate: 'soon' },
      { id: 17, name: 'Float date', link: '/plugin/17-name', cdate: 1.5 },
      { id: 1.5, name: 'Float', link },
      { id: 0, name: 'Zero', link },
      { id: '8', name: 'Text', link },
      { id: 13, name: '  ', link },
      { id: 14, name: 'Dots', link: '/plugin/14-../x' },
      { id: 15, name: 'Path', link: '/not-a-plugin' },
      { id: 16, name: 'Missing', link: 4 },
      null,
    ] }))).toEqual([
      { id: '8:1700000000000', title: 'Name', url: 'https://plugins.jetbrains.com/plugin/8-name', publishedAt, summary: 'About' },
      { id: '9:1700000000000', title: 'String date', url: 'https://plugins.jetbrains.com/plugin/9--legacy', publishedAt },
      { id: '10:10', title: 'Small date', url: 'https://plugins.jetbrains.com/plugin/10-name' },
      { id: '11:', title: 'Other date', url: 'https://plugins.jetbrains.com/plugin/11-name' },
      { id: '12:soon', title: 'Bad date', url: 'https://plugins.jetbrains.com/plugin/12-name' },
      { id: '17:1.5', title: 'Float date', url: 'https://plugins.jetbrains.com/plugin/17-name' },
    ])
    expect(() => parsePlugins('{}')).toThrow('Invalid JetBrains Marketplace feed')
    expect(() => parsePlugins('not-json')).toThrow('Invalid JetBrains Marketplace feed')
    const parseUpdates = adapter('JetBrains Marketplace').parse!
    expect(parseUpdates(JSON.stringify([
      { id: 20, version: ' 1.2.3 ', link: '/plugin/8-name/versions/stable/20', cdate: '1700000000000' },
      { id: 21, version: 'bare', link: '/plugin/8-name/versions/beta/21' },
      { id: 1.5, version: 'float', link: '/plugin/8-name/versions/stable/22' },
      { id: 0, version: 'zero', link: '/plugin/8-name/versions/stable/23' },
      { id: '20', version: 'text', link: '/plugin/8-name/versions/stable/24' },
      { id: 22, version: '  ', link: '/plugin/8-name/versions/stable/25' },
      { id: 23, version: 'bad', link: '/plugin/8-name/versions/stable/../26' },
      null,
    ]))).toEqual([
      { id: '20', title: '1.2.3', url: 'https://plugins.jetbrains.com/plugin/8-name/versions/stable/20', publishedAt },
      { id: '21', title: 'bare', url: 'https://plugins.jetbrains.com/plugin/8-name/versions/beta/21' },
    ])
    expect(() => parseUpdates('{}')).toThrow('Invalid JetBrains plugin updates')
    expect(() => parseUpdates('not-json')).toThrow('Invalid JetBrains plugin updates')
    const jetbrains = adapter('JetBrains Marketplace')
    expect(jetbrains.resolve('22282', 'F2')?.href).toBe('https://plugins.jetbrains.com/api/plugins/22282/updates?size=20')
    expect(jetbrains.resolve('0', 'F2')).toBeUndefined()
    expect(jetbrains.resolve('01', 'F2')).toBeUndefined()
    expect(jetbrains.resolve('22282', 'F5')).toBeUndefined()
  })

  it('parses package rankings and resolves package feeds', () => {
    const parsePackagist = parse('Packagist', 'F4')
    expect(parsePackagist(JSON.stringify({ packages: [
      { name: 'symfony/console', url: 'https://packagist.org/packages/symfony/console', description: ' CLI ' },
      { name: 'psr/log', url: 'https://packagist.org/packages/psr/log', description: '  ' },
      { name: '../evil', url: 'https://packagist.org/packages/../evil' },
      { name: 'symfony/console', url: 'https://evil.test/symfony/console' },
      { name: 4, url: 'https://packagist.org/packages/4' },
      null,
    ] }))).toEqual([
      { id: 'symfony/console', title: 'symfony/console', url: 'https://packagist.org/packages/symfony/console', summary: 'CLI' },
      { id: 'psr/log', title: 'psr/log', url: 'https://packagist.org/packages/psr/log' },
    ])
    expect(() => parsePackagist('{}')).toThrow('Invalid Packagist popular packages')
    expect(() => parsePackagist('not-json')).toThrow('Invalid Packagist popular packages')
    const packagist = adapter('Packagist')
    expect(packagist.resolve('symfony/console', 'F2')?.href).toBe('https://packagist.org/feeds/package.symfony/console.rss')
    expect(packagist.resolve('Symfony/Console', 'F2')).toBeUndefined()
    expect(packagist.resolve('a/../b', 'F2')).toBeUndefined()
    expect(packagist.resolve('symfony/console', 'F5')).toBeUndefined()
    const parseGems = parse('RubyGems', 'F4')
    expect(parseGems(JSON.stringify([
      { name: 'rake', version: ' 13.1.0 ', project_uri: 'https://rubygems.org/gems/rake', version_created_at: '2023-11-14T22:13:20.000Z', info: ' Tasks ', yanked: false },
      { name: 'json', version: '2.0.0', project_uri: 'https://rubygems.org/gems/json', version_created_at: 'yesterday' },
      { name: 'rack', version: '3', project_uri: 'https://rubygems.org/gems/rack' },
      { name: 4, version: '1', project_uri: 'https://rubygems.org/gems/4' },
      { name: 'minitest', version: '5', project_uri: 'https://rubygems.org/gems/minitest', yanked: true },
      { name: '../rake', version: '1', project_uri: 'https://rubygems.org/gems/../rake' },
      { name: 'rake', version: '1', project_uri: 'https://evil.test/gems/rake' },
      { name: 'rake', version: '  ', project_uri: 'https://rubygems.org/gems/rake' },
      null,
    ]))).toEqual([
      { id: 'rake:13.1.0', title: 'rake 13.1.0', url: 'https://rubygems.org/gems/rake', publishedAt, summary: 'Tasks' },
      { id: 'json:2.0.0', title: 'json 2.0.0', url: 'https://rubygems.org/gems/json' },
      { id: 'rack:3', title: 'rack 3', url: 'https://rubygems.org/gems/rack' },
    ])
    expect(() => parseGems('{}')).toThrow('Invalid RubyGems just-updated feed')
    expect(() => parseGems('not-json')).toThrow('Invalid RubyGems just-updated feed')
    const rubygems = adapter('RubyGems')
    expect(rubygems.resolve('rake', 'F2')?.href).toBe('https://rubygems.org/gems/rake/versions.atom')
    expect(rubygems.resolve('../rake', 'F2')).toBeUndefined()
    expect(rubygems.resolve('rake', 'F4')).toBeUndefined()
    expect(publicRoutes.map(route => `${route.sourceName}:${route.flow}`)).toEqual([
      'Dailymotion:F1', 'Dailymotion:F4', 'Odysee:F1', 'Odysee:F4', 'JetBrains Marketplace:F4', 'JetBrains Marketplace:F5', 'Packagist:F4', 'RubyGems:F4', 'Replicate:F5',
    ])
    expect(publicRoutes.find(route => route.sourceName === 'Replicate')?.url).toBe('https://replicate.com/blog/rss')
    expect(publicRoutes.some(route => route.flow === 'F5' && (route.sourceName === 'Packagist' || route.sourceName === 'RubyGems'))).toBe(false)
  })

  it('uses the selected Disqus endpoint to distinguish threads and comments', async () => {
    const disqus = adapter('Disqus公开讨论')
    expect(disqus.resolve('diygod-me', 'F3')?.href).toBe('https://diygod-me.disqus.com/latest.rss')
    expect(disqus.resolve('a', 'F3')?.href).toBe('https://a.disqus.com/latest.rss')
    expect(disqus.resolve('-bad', 'F3')).toBeUndefined()
    expect(disqus.resolve('bad-', 'F3')).toBeUndefined()
    expect(disqus.resolve('bad.forum', 'F3')).toBeUndefined()
    expect(disqus.resolve('diygod-me', 'F4')?.href).toBe('https://disqus.com/api/3.0/threads/listPopular.json?forum=diygod-me&interval=7d&limit=20&api_key=zgxiDh9lt6pW3WAq33sgp9bbWh3O1JvnThmS7P8vk7OlBGmtU9jkD4a5Y47S0BAn')
    expect(disqus.resolve('username:disqus', 'F5')?.href).toBe('https://disqus.com/api/3.0/users/listPosts.json?user=username%3Adisqus&related=thread&limit=20&api_key=zgxiDh9lt6pW3WAq33sgp9bbWh3O1JvnThmS7P8vk7OlBGmtU9jkD4a5Y47S0BAn')
    expect(disqus.resolve('bad user', 'F5')).toBeUndefined()
    const comments = disqus.resolve('username:disqus', 'F5')!
    const popular = disqus.resolve('diygod-me', 'F4')!
    await expect(disqus.read!(comments, async () => '{"code":0,"response":[{"id":"12","raw_message":"A note","createdAt":"2014-04-08T22:04:47","thread":{"link":"http://blog.disqus.com/post/1","title":"Thread"}}]}')).resolves.toEqual([{
      id: '12', title: 'A note', url: 'https://blog.disqus.com/post/1', publishedAt: '2014-04-08T22:04:47',
      content: { text: 'A note', format: 'text' },
    }])
    await expect(disqus.read!(comments, async () => '{"code":0,"response":[{"id":"12","raw_message":"A note","thread":"1"}]}')).rejects.toThrow('Invalid Disqus author posts')
    await expect(disqus.read!(popular, async () => JSON.stringify({ code: 0, response: [
      { id: '1', title: ' Hot ', raw_message: 'Thread starter', link: 'https://example.com/hot', createdAt: '2026-11-01T00:00:00' },
      { id: '1', title: 'Duplicate', link: 'https://example.com/dup', createdAt: '2026-11-01T00:00:00' },
      { id: '2', title: 'Skip', link: 'http://example.com/insecure' },
    ] }))).resolves.toEqual([{ id: '1', title: 'Hot', url: 'https://example.com/hot', publishedAt: '2026-11-01T00:00:00' }])
    await expect(disqus.read!(popular, async () => '{"code":0,"response":[]}')).resolves.toEqual([])
    await expect(disqus.read!(popular, async () => '{"code":2,"response":[]}')).rejects.toThrow('Invalid Disqus popular threads')
  })
})
