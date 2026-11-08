import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c04.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)

function embed(data: unknown): string {
  const encoded = JSON.stringify(data).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  return `<textarea id="__APP_DATA__">${encoded}</textarea>`
}

function tigerCard(id: number, title: string, link = `https://laohu8.com/post/${id}`): Record<string, unknown> {
  return { cardType: 'TWEET', cardData: [{ tweetId: id, title, gmtCreate: 1793782260000, shareLink: link }] }
}

describe('c04 public parsers', () => {
  it('keeps the Tiger hot tab and drops a card whose link does not match its id', () => {
    const parse = route('老虎社区', 'F4')?.parse
    if (!parse) throw new Error('Missing Tiger hot parser')
    const cards = Array.from({ length: 33 }, (_, index) => tigerCard(625704268181584 + index, index === 1 ? ' ' : `帖子${index}`))
    cards.splice(2, 0, tigerCard(12, 'Moved', 'https://evil.test/post/12'))
    expect(parse(embed({ hotFeedData: { list: cards } }))).toEqual([
      { id: '625704268181584', title: '帖子0', url: 'https://www.laohu8.com/post/625704268181584', publishedAt: '2026-11-04T08:51:00.000Z' },
      ...Array.from({ length: 29 }, (_, index) => ({
        id: String(625704268181584 + index + 2),
        title: `帖子${index + 2}`,
        url: `https://www.laohu8.com/post/${625704268181584 + index + 2}`,
        publishedAt: '2026-11-04T08:51:00.000Z',
      })),
    ])
    expect(parse(embed({ hotFeedData: { list: cards } }))).toHaveLength(30)
    expect(() => parse('<html></html>')).toThrow('Invalid Tiger hot feed')
    expect(() => parse(embed({ hotFeedData: { list: [] } }))).toThrow('Invalid Tiger hot feed')
    expect(route('老虎社区', 'F4')?.url).toBe('https://www.laohu8.com/community')
  })

  it('keeps Aliyun group articles and questions and drops courses, lives, and blank titles', () => {
    const aliyun = inputSources.get('阿里云开发者社区')
    const parse = aliyun?.parse
    if (!parse || !aliyun) throw new Error('Missing Aliyun parser')
    const old = `<ul>
      <li class="all-list-box"><a href="/ask/665741"><h3 class="question-title"> GraphScope </h3></a><span class="time">2024-07-22</span></li>
      <li class="all-list-box"><a href="https://edu.aliyun.com/course/316050"><h3>课程</h3></a><span class="time">1课时</span></li>
      <li class="all-list-box"><a href="/live/250966"><h3>直播</h3></a></li>
      <li class="all-list-box"><a href="/article/1110055"><h3> Lindorm </h3></a><span class="time">2022-12-12</span></li>
      <li class="all-list-box"><a href="/article/1110055"><h3>重复</h3></a></li>
      <li class="all-list-box"><a href="/article/8"><h3> </h3></a></li>
    </ul>`
    expect(parse(old)).toEqual([
      { id: 'ask:665741', title: 'GraphScope', url: 'https://developer.aliyun.com/ask/665741', publishedAt: '2024-07-22' },
      { id: 'article:1110055', title: 'Lindorm', url: 'https://developer.aliyun.com/article/1110055', publishedAt: '2022-12-12' },
    ])
    const rows = Array.from({ length: 31 }, (_, index) => `<a class="feed-item-content-title" href="/ask/${698376 + index}"><h3>问题${index}</h3></a>`).join('')
    const parsed = parse(`${rows}<a class="feed-item-content-title" href="/live/1"><h3>直播</h3></a>`)
    expect(parsed).toHaveLength(30)
    expect(parsed[0]).toEqual({ id: 'ask:698376', title: '问题0', url: 'https://developer.aliyun.com/ask/698376' })
    expect(parsed.some(item => item.id === 'ask:698406')).toBe(false)
    expect(() => parse('<html></html>')).toThrow('Invalid Aliyun group')
    expect(aliyun.resolve('alitech', 'F3')?.href).toBe('https://developer.aliyun.com/group/alitech/')
    for (const item of publicRoutes) expect(item.url).not.toContain('rsshub.app')
  })

  it('keeps the Qbitai hot-article block and drops rows outside it', () => {
    const parse = route('量子位', 'F4')?.parse
    if (!parse) throw new Error('Missing Qbitai parser')
    const inside = Array.from({ length: 33 }, (_, index) => {
      const id = 506904 + index
      const date = index === 1 ? '2026-11-02' : '2026-10-31'
      const title = index === 2 ? ' ' : `热门${index}`
      return `<a href="https://www.qbitai.com/2026/10/${id}.html"><h4>${title}</h4><div class="info">${date}</div></a>`
    }).join('')
    const body = `<a href="https://www.qbitai.com/2026/11/507999.html"><h4>栏外</h4><div class="info">2026-11-03</div></a>
      <!--热门文章 start-->${inside}<!--热门文章 end-->`
    const parsed = parse(body)
    expect(parsed).toHaveLength(30)
    expect(parsed[0]).toEqual({ id: '506904', title: '热门0', url: 'https://www.qbitai.com/2026/10/506904.html', publishedAt: '2026-10-31' })
    expect(parsed.some(item => item.title === '栏外' || item.id === '506905')).toBe(false)
    expect(() => parse('<html><!--热门文章 end--></html>')).toThrow('Invalid Qbitai hot articles')
    expect(route('量子位', 'F4')?.url).toBe('https://www.qbitai.com/')
  })
})

describe('c04 input readers', () => {
  it('selects a Tiger theme or author and drops a post with a mismatched link', () => {
    const adapter = inputSources.get('老虎社区')
    if (!adapter?.parse) throw new Error('Missing Tiger adapter')
    const parse = adapter.parse
    const theme = '8714ceddeb344b299d5586ee1515f7f7'
    const author = '3527667596890271'
    expect(adapter.resolve(theme, 'F3')?.href).toBe(`https://www.laohu8.com/subject/theme/${theme}`)
    expect(adapter.resolve(`https://laohu8.com/subject/theme/${theme}/`, 'F3')?.href).toBe(`https://www.laohu8.com/subject/theme/${theme}`)
    expect(adapter.resolve(author, 'F5')?.href).toBe(`https://www.laohu8.com/personal/${author}`)
    expect(adapter.resolve(`https://www.laohu8.com/personal/${author}/`, 'F5')?.href).toBe(`https://www.laohu8.com/personal/${author}`)
    expect(adapter.resolve(theme.toUpperCase(), 'F3')).toBeUndefined()
    expect(adapter.resolve(`https://evil.test/subject/theme/${theme}`, 'F3')).toBeUndefined()
    expect(adapter.resolve(author, 'F3')).toBeUndefined()
    expect(adapter.resolve('12', 'F5')).toBeUndefined()
    const post = { id: 626068529042952, title: ' A & B ', gmtCreate: 1793863967605, link: 'https://www.laohu8.com/post/626068529042952' }
    expect(parse(embed({ themeInfo: { themeId: theme }, allList: [post, { id: 4, title: 'Moved', link: 'https://evil.test/post/4' }] }))).toEqual([{
      id: '626068529042952', title: 'A & B', url: 'https://www.laohu8.com/post/626068529042952', publishedAt: '2026-11-05T07:32:47.605Z',
    }])
    expect(parse(embed({ userPageInfo: { id: author }, tweetList: [post] }))[0]?.title).toBe('A & B')
    expect(() => parse(embed({ allList: [post] }))).toThrow('Invalid Tiger community')
    expect(() => parse(embed({ themeInfo: { themeId: theme }, allList: [] }))).toThrow('Invalid Tiger theme')
    expect(() => parse(embed({ userPageInfo: {}, tweetList: [{ id: 1, title: '无链接' }] }))).toThrow('Invalid Tiger posts')
  })

  it('selects an Aliyun group slug and rejects another flow', () => {
    const adapter = inputSources.get('阿里云开发者社区')
    if (!adapter?.parse) throw new Error('Missing Aliyun adapter')
    expect(adapter.resolve('rocketmq', 'F3')?.href).toBe('https://developer.aliyun.com/group/rocketmq/')
    expect(adapter.resolve('https://developer.aliyun.com/group/aliyun_linux/', 'F3')?.pathname).toBe('/group/aliyun_linux/')
    expect(adapter.resolve('https://developer.aliyun.com/group/rocketmq/article/', 'F3')).toBeUndefined()
    expect(adapter.resolve('../rocketmq', 'F3')).toBeUndefined()
    expect(adapter.resolve('rocketmq', 'F5')).toBeUndefined()
    expect(adapter.parse('<a class="feed-item-content-title" href="/article/1679567"><h3>配置工具</h3></a>')).toEqual([{
      id: 'article:1679567', title: '配置工具', url: 'https://developer.aliyun.com/article/1679567',
    }])
  })
})
