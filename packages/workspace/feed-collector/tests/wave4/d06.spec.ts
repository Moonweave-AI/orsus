import { expect, it, vi } from 'vitest'
import { wave4D06Inputs, wave4D06Routes } from '../../src/platform-batches/wave4/d06.ts'

it('reads only the published Mafengwo homepage recommendation cards', () => {
  const parse = wave4D06Routes.find(route => route.sourceName === '马蜂窝')?.parse
  if (!parse) throw new Error('Missing Mafengwo recommendation route')
  const card = (id: string, title: string, href = `https://m.mafengwo.cn/nb/public/sharejump.php?type=7&amp;id=${id}`) => `
    <a href="${href}" data-ine-mn="信息流" data-ine-it="${id}">
      <div class="title">${title}</div><dl><dd><div class="summary">Trip &amp; photos</div></dd></dl>
    </a>`
  const section = (cards: string) => `<section class="guideflow">
    <div class="recommand-strategy"><span>推荐攻略</span></div><div class="bd">${cards}</div></section>`
  expect(parse(card('11', 'Outside recommendations') + section(
    card('42', 'First guide') + card('77', 'Wrong page', 'https://m.mafengwo.cn/nb/public/sharejump.php?type=7&amp;id=999')
      + card('88', 'Second guide'),
  ))).toEqual([
    { id: '42', title: 'First guide', url: 'https://www.mafengwo.cn/i/42.html', summary: 'Trip & photos' },
    { id: '88', title: 'Second guide', url: 'https://www.mafengwo.cn/i/88.html', summary: 'Trip & photos' },
  ])
  expect(() => parse(section(card('42', 'External', 'https://example.org/nb/public/sharejump.php?type=7&amp;id=42'))))
    .toThrow('recognizable recommended guides')
  expect(() => parse('<title>WAF 拦截页面</title>')).toThrow('homepage recommendation section')
})

it('reads hot travel posts only for the selected Mafengwo destination', async () => {
  const adapter = wave4D06Inputs.find(([name]) => name === '马蜂窝')?.[1]
  if (!adapter?.readFixed) throw new Error('Missing Mafengwo destination reader')
  const selected = adapter.resolve('https://m.mafengwo.cn/mdd/11688', 'F4')
  if (!selected) throw new Error('Missing Mafengwo destination')
  expect(adapter.resolve('https://other.test/mdd/11688', 'F4')).toBeUndefined()
  expect(adapter.resolve('11688', 'F3')).toBeUndefined()
  const card = (id: string, title: string) => `<a href="/i/${id}.html" class="note"><p class="t2">${title}</p></a>`
  const fixture = (id: string) => `<section class="cityItem note"><h3>热门游记</h3><div class="cityNotes">
    ${card('42', 'First note')}${card('87', 'Second note')}${card('42', 'Repeated note')}
    <div class="showall"><a href="/yj/${id}">查看全部</a></div>
    </div></section><section><h3>问答</h3>${card('999', 'Outside module')}</section>`
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ html: fixture('11688') }))
  await expect(adapter.readFixed(selected, fetcher)).resolves.toEqual([
    { id: '42', title: 'First note', url: 'https://www.mafengwo.cn/i/42.html' },
    { id: '87', title: 'Second note', url: 'https://www.mafengwo.cn/i/87.html' },
  ])
  expect(fetcher.mock.calls[0]?.[0]).toBe('https://m.mafengwo.cn/mdd/mdd/getCommunity')
  expect(fetcher.mock.calls[0]?.[1]?.method).toBe('POST')
  const body = fetcher.mock.calls[0]?.[1]?.body
  if (typeof body !== 'string' && !(body instanceof URLSearchParams)) throw new Error('Expected a form request body')
  expect(body.toString()).toBe('mddid=11688')
  fetcher.mockResolvedValueOnce(Response.json({ html: fixture('10035') }))
  await expect(adapter.readFixed(selected, fetcher)).rejects.toThrow('selected destination')
})
