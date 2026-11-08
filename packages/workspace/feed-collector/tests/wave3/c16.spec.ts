import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c16.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)!

const recommendations = [
  '<div class="riliTabList"><ul>',
  '<li class="swiper-slide"><div class="item">抢先爆料</div></li>',
  '<li class="swiper-slide on"><div class="item">推荐</div></li>',
  '</ul></div><div class="riliCon">',
  '<ul class="swiper-slide" data-item="0"><li><a href="//www.3839.com/a/1.htm"><em>爆料游戏</em></a></li></ul>',
  '<ul class="swiper-slide" data-item="1">',
  '<li><a href="//www.3839.com/a/151743.htm"><em> 三角洲 </em></a></li>',
  '<li><a href="https://huodong3.3839.com/n/hykb/x"><em>活动</em></a></li>',
  '<li><a href="//www.3839.com/a/0.htm"><em>Zero</em></a></li>',
  '<li><a href="//www.3839.com/a/106235.htm"><em>原神</em></a></li>',
  '</ul></div>',
].join('')

describe('c16 parsers', () => {
  it('keeps the 好游快爆 推荐 tab in order and rejects a page without that tab', () => {
    const parse = route('好游快爆', 'F1').parse!
    expect(parse(recommendations)).toEqual([
      { id: '151743', title: '三角洲', url: 'https://www.3839.com/a/151743.htm' },
      { id: '106235', title: '原神', url: 'https://www.3839.com/a/106235.htm' },
    ])
    expect(() => parse(recommendations.replace('推荐', '热门'))).toThrow('Invalid 3839 recommendations')
    expect(route('好游快爆', 'F1').url).toBe('https://www.3839.com/')
    expect(route('好游快爆', 'F1').url).not.toContain('rsshub.app')
  })

  it('reads one game update log and stops at 30 rows', async () => {
    const games = inputSources.get('好游快爆')!
    const url = games.resolve('151743', 'F5')!
    expect(url.href).toBe('https://www.3839.com/a/151743.htm')
    expect(games.resolve('151743', 'F1')).toBeUndefined()
    expect(games.resolve('0', 'F5')).toBeUndefined()
    const rows = Array.from({ length: 31 }, (_, index) => {
      const day = String(index + 1).padStart(2, '0')
      return `<li><span>2026-10-${day}</span><p> 更新 ${index} </p></li>`
    }).join('')
    const body = `<div class="log-bd"><ul>${rows}<li><span>2026-13-40</span><p>坏日期</p></li><li><span>2026-10-01</span><p> </p></li></ul>`
    const items = await games.read!(url, async () => body)
    expect(items).toHaveLength(30)
    expect(items[0]).toMatchObject({ title: '更新 0', url: url.href, publishedAt: '2026-10-01' })
    expect(items[0]?.id).toMatch(/^151743-2026-10-01-[0-9a-f]+$/)
    expect(items[1]?.id).not.toBe(items[0]?.id)
    await expect(games.read!(url, async () => '<div class="log-bd"></div>')).rejects.toThrow('Invalid 3839 game updates')
    await expect(games.read!(new URL('https://www.3839.com/'), async () => body)).rejects.toThrow('Invalid 3839 game updates')
  })

  it('keeps AliExpress Bestsellers cards with a matching item id', () => {
    const parse = route('AliExpress', 'F4').parse!
    const card = (id: string, marked: string, title: string) => [
      `<a class="productContainer " href="//www.aliexpress.com/item/${id}.html?pvid=1" id="${marked}">`,
      `<div aria-label="${title}"></div></a>`,
    ].join('')
    const body = `<title> Bestsellers</title>${card('3256812408133394', '3256812408133394', ' Folding &amp; Drone ')}${card('3256806120330433', '999', 'Mismatch')}${card('12', '12', 'Short')}`
    expect(parse(body)).toEqual([{
      id: '3256812408133394', title: 'Folding & Drone', url: 'https://www.aliexpress.com/item/3256812408133394.html',
    }])
    expect(parse(`${body}${card('3256811398378552', '3256811398378552', 'Second')}`)).toHaveLength(2)
    expect(() => parse(card('3256812408133394', '3256812408133394', 'Folding Drone'))).toThrow('Invalid AliExpress bestsellers')
    expect(route('AliExpress', 'F4').url).not.toContain('rsshub.app')
  })
})
