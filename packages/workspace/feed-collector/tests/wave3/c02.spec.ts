import { describe, expect, it } from 'vitest'
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c02.ts'

const CNBLOGS = 'https://www.cnblogs.com/aggsite/topviews'
const TIKTOK = 'https://ads.tiktok.com/CreativeOne/KnowledgeAPI/GetHashtagList'
const COLUMN = 'https://m.yangshipin.cn/user?cpid=18033374314531908'

function parser(sourceName: string, flow: 'F4') {
  const parse = publicRoutes.find(route => route.sourceName === sourceName && route.flow === flow)?.parse
  if (!parse) throw new Error(`Missing parser: ${sourceName}/${flow}`)
  return parse
}

const cnblogs = `<title>48小时阅读排行 - 博客园</title><div id="post_list">
<article class="post-item" data-post-id="23544084"><a class="post-item-title" href="https://www.cnblogs.com/example/p/23544084"> Redacted &amp; Co </a></article>
<article class="post-item" data-post-id="0"><a class="post-item-title" href="https://www.cnblogs.com/example/p/0">Zero</a></article>
<article class="post-item"><a class="post-item-title" href="https://www.cnblogs.com/example/p/8">Missing id</a></article>
<article class="post-item" data-post-id="2"><a class="post-item-title" href="https://evil.test/p/2">Off</a></article>
<article class="post-item" data-post-id="3"><a class="post-item-title" href="https://www.cnblogs.com/example/p/9">Mismatch</a></article>
<article class="post-item" data-post-id="4"><a class="post-item-title" href="https://www.cnblogs.com/example/p/4">   </a></article>
<article class="post-item" data-post-id="6"><a class="post-item-title" href="https://www.cnblogs.com/example/p/6"></a></article>
<article class="post-item" data-post-id="5">No link</article>
<article class="post-item" data-post-id="23544084"><a class="post-item-title" href="https://www.cnblogs.com/example/p/23544084">Dup</a></article>
</div>`

const hashtags = JSON.stringify({
  BaseResp: { StatusCode: 0 }, pagination: { page: 1 },
  items: [
    { hashtagID: '20', hashtagName: ' second ', rankIndex: 2 },
    { hashtagID: '10', hashtagName: 'first', rankIndex: '1' },
    { hashtagID: '10', hashtagName: 'dup', rankIndex: '3' },
    { hashtagID: 'xx', hashtagName: 'bad', rankIndex: '4' },
    { hashtagID: '30', hashtagName: '   ', rankIndex: '5' },
    { hashtagID: '40', hashtagName: 'norank' },
    { hashtagID: '70', rankIndex: '1' },
    { hashtagID: '50', hashtagName: 'zero', rankIndex: '0' },
  ],
})

const column = [
  'window.__STATE_user__=',
  '{"payloads":{"userShareData":{"note":"a\\"b}c","video_list":[',
  '{"title":" Redacted ","vid":"u000024yi4n"},',
  '{"title":"Skip","vid":"NOT-A-VID"},',
  '{"title":"   ","vid":"p0000246xev"},',
  '{"vid":"i000005uzno"},',
  'null,["row"],42,',
  '{"title":"Redacted","vid":"u000024yi4n"}]}}}',
].join('')

describe('wave 3 group c02 feeds', () => {
  const yangshipin = inputSources.get('央视频')!

  it('registers the verified public routes and one column adapter', () => {
    expect(publicRoutes.map(route => [route.sourceName, route.flow, route.url, route.userAgent])).toEqual([
      ['博客园', 'F4', CNBLOGS, DEFAULT_USER_AGENT],
      ['TikTok', 'F4', TIKTOK, DEFAULT_USER_AGENT],
    ])
    const tiktok = publicRoutes.find(route => route.sourceName === 'TikTok')!
    expect(JSON.parse(tiktok.postJson!)).toEqual({ timeRange: 7, countryCode: 'US', page: 1, limit: 20 })
    expect([...inputSources.keys()]).toEqual(['央视频'])
    expect(yangshipin.input).toBe('channel')
    expect(yangshipin.flows).toEqual(['F5'])
    expect(yangshipin.fixedOrigin).toBe('https://m.yangshipin.cn')
    expect(yangshipin.maxRequests).toBe(1)
    expect(yangshipin.resolve('18033374314531908', 'F5')?.href).toBe(COLUMN)
    expect(yangshipin.resolve('1234567890123', 'F5')?.href).toBe('https://m.yangshipin.cn/user?cpid=1234567890123')
    expect(yangshipin.resolve('18033374314531908', 'F1')).toBeUndefined()
    expect(yangshipin.resolve('123456789', 'F5')).toBeUndefined()
    expect(yangshipin.resolve('../x', 'F5')).toBeUndefined()
  })

  it('keeps 博客园 rank rows and rejects a page that is not the 48-hour rank', () => {
    const parse = parser('博客园', 'F4')
    expect(parse(cnblogs)).toEqual([{
      id: '23544084',
      title: 'Redacted & Co',
      url: 'https://www.cnblogs.com/example/p/23544084',
    }])
    expect(parse(`${cnblogs}<div id="pager_bottom"></div><article class="post-item" data-post-id="99"><a class="post-item-title" href="https://www.cnblogs.com/example/p/99">After</a></article>`)).toEqual([{
      id: '23544084',
      title: 'Redacted & Co',
      url: 'https://www.cnblogs.com/example/p/23544084',
    }])
    expect(() => parse('<title>48小时阅读排行</title>')).toThrow('Invalid CNBlogs 48-hour ranking')
    expect(() => parse('<div id="post_list"></div>')).toThrow('Invalid CNBlogs 48-hour ranking')
    expect(() => parse('<title>48小时阅读排行</title><div id="post_list"><article class="post-item">x</article></div>')).toThrow('Invalid CNBlogs 48-hour ranking')
    expect(() => parse('not html')).toThrow('Invalid CNBlogs 48-hour ranking')
  })

  it('keeps ranked TikTok hashtags and rejects access failures and unrelated responses', () => {
    const parse = parser('TikTok', 'F4')
    expect(parse(hashtags)).toEqual([
      { id: '10', title: 'first', url: 'https://www.tiktok.com/tag/first' },
      { id: '20', title: 'second', url: 'https://www.tiktok.com/tag/second' },
    ])
    expect(() => parse('<html>Creative Center</html>')).toThrow('Invalid TikTok hashtag ranking')
    expect(() => parse('{"code":40101,"msg":"no permission"}')).toThrow('Invalid TikTok hashtag ranking')
    expect(() => parse(hashtags.replace('"StatusCode":0', '"StatusCode":100'))).toThrow('Invalid TikTok hashtag ranking')
    expect(() => parse(hashtags.replace('"page":1', '"page":2'))).toThrow('Invalid TikTok hashtag ranking')
    expect(() => parse('{"BaseResp":{"StatusCode":0},"pagination":{"page":1},"items":[{"hashtagID":"xx","hashtagName":"bad"}]}')).toThrow('Invalid TikTok hashtag ranking')
    expect(() => parse('nope')).toThrow('Invalid TikTok hashtag ranking')
  })

  it('keeps one 央视频 column and rejects a document that is not its video list', () => {
    const parse = yangshipin.parse!
    expect(parse(column)).toEqual([{
      id: 'u000024yi4n',
      title: 'Redacted',
      url: 'https://m.yangshipin.cn/portrait_video?vid=u000024yi4n',
    }])
    expect(() => parse('window.__STATE_user__=1')).toThrow('Invalid Yangshipin column')
    expect(() => parse('window.__STATE_user__={"a":')).toThrow('Invalid Yangshipin column')
    expect(() => parse('window.__STATE_user__={not json}')).toThrow('Invalid Yangshipin column')
    expect(() => parse('window.__STATE_user__={"payloads":{"userShareData":{"video_list":{}}}}')).toThrow('Invalid Yangshipin column')
    expect(() => parse('window.__STATE_user__={"payloads":{"userShareData":{"video_list":[null]}}}')).toThrow('Invalid Yangshipin column')
    expect(() => parse('{}')).toThrow('Invalid Yangshipin column')
    expect(() => parse('not html')).toThrow('Invalid Yangshipin column')
  })

  it('reads a column with the verified user agent and reports an HTTP error', async () => {
    const read = yangshipin.readFixed!
    const url = new URL(COLUMN)
    const fetchPage: typeof fetch = async (input, init) => {
      expect(requestUrl(input)).toBe(COLUMN)
      expect(init).toMatchObject({ headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
      return new Response(column)
    }
    expect(await read(url, fetchPage)).toEqual([{
      id: 'u000024yi4n',
      title: 'Redacted',
      url: 'https://m.yangshipin.cn/portrait_video?vid=u000024yi4n',
    }])
    const denied: typeof fetch = async () => new Response('no', { status: 403 })
    await expect(read(url, denied)).rejects.toThrow('Yangshipin returned HTTP 403')
  })
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a captured fetch URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}
