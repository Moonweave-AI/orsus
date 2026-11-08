import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c07.ts'

const parse = (sourceName: string, flow: string) => publicRoutes.find(route => route.sourceName === sourceName
  && route.flow === flow)!.parse!
const author = '1a0bb43261244cc89b13f6a04670c639'

function nuxt(params: string, body: string, args: string): string {
  return `window.__NUXT__=(function(${params}){return ${body}}(${args}))`
}

describe('c07 public parsers', () => {
  it('keeps Mafengwo active groups in page order', () => {
    const read = parse('马蜂窝', 'F4')
    const page = '<h2>最活跃小组</h2><a href="/g/11786.html" title="旅行摄影"><img></a><a href="/g/11786.html">旅行摄影</a><a href="/g/10720.html">很爱住旅馆</a><h2>小组精选</h2><a href="/g/9.html">区外</a>'
    expect(read(page)).toEqual([
      { id: '11786', title: '旅行摄影', url: 'https://www.mafengwo.cn/g/11786.html' },
      { id: '10720', title: '很爱住旅馆', url: 'https://www.mafengwo.cn/g/10720.html' },
    ])
    expect(() => read('<h2>最新话题</h2>')).toThrow('Invalid Mafengwo active groups')
    expect(() => read('<h2>最活跃小组</h2><h2>小组精选</h2>')).toThrow('Invalid Mafengwo active groups')
  })

  it('keeps the OSChina hot-news ranks and ignores the column list', () => {
    const read = parse('开源中国OSChina', 'F4')
    const ranked = '<a class="ui circular small label type1">1</a><a class="header" href="https://www.oschina.net/news/503342"> Go &amp; Java </a>'
    const second = '<a class="ui circular small label type2">2</a><a class="header" href="https://www.oschina.net/news/503338/deepseek">DeepSeek</a>'
    const duplicate = '<a class="ui circular small label type3">3</a><a class="header" href="https://www.oschina.net/news/503342">Go</a>'
    const blank = '<a class="ui circular small label type4">4</a><a class="header" href="https://www.oschina.net/news/12"> </a>'
    const outside = '<a class="header" href="https://www.oschina.net/news/9">区外</a>'
    expect(read(`${outside}热门资讯${ranked}${second}${duplicate}${blank}<footer`)).toEqual([
      { id: '503342', title: 'Go & Java', url: 'https://www.oschina.net/news/503342' },
      { id: '503338', title: 'DeepSeek', url: 'https://www.oschina.net/news/503338/deepseek' },
    ])
    expect(() => read('热门资讯<footer')).toThrow('Invalid OSChina hot news')
    expect(() => read('<footer')).toThrow('Invalid OSChina hot news')
  })

  it('keeps Niconico stage recommendations and skips hidden cards', () => {
    const read = parse('Niconico', 'F1')
    const card = (id: string, title: string) => `<a class="StageRecommendVideoCard-content" href="https://www.nicovideo.jp/watch/${id}?ref=nicotop_stage_video_content"><div aria-label="${title}"></div></a>`
    const page = `StageRecommendVideoCard${card('sm24848610', ' Nostalogic ')}${card('sm24848610', 'Nostalogic')}<a href="https://www.nicovideo.jp/watch/sm1?ref=other">其他</a>`
    expect(read(page)).toEqual([{ id: 'sm24848610', title: 'Nostalogic', url: 'https://www.nicovideo.jp/watch/sm24848610' }])
    expect(() => read('<div>ニコニコ</div>')).toThrow('Invalid Niconico recommendations')
    expect(() => read('StageRecommendVideoCard')).toThrow('Invalid Niconico recommendations')
  })

  it('keeps the BBC Most read list inside its ordered section', () => {
    const read = parse('BBC', 'F4')
    const item = '<a href="/news/articles/cw33xm0de221o" class="link"><span aria-hidden="false">Married &amp; cancelled</span></a>'
    const page = `<div data-component="mostRead"><h2>Most read</h2><ol>${item}</ol>`
    expect(read(page)).toEqual([{
      id: 'cw33xm0de221o', title: 'Married & cancelled', url: 'https://www.bbc.co.uk/news/articles/cw33xm0de221o',
    }])
    expect(() => read('<div data-component="mostRead"><ol></ol>')).toThrow('Invalid BBC most read')
    expect(() => read('<ol><a href="/news/articles/cw33xm0de221o"><span>Outside</span></a></ol>')).toThrow('Invalid BBC most read')
  })

  it('keeps one Bahamut board topic list and drops paging links', () => {
    const boards = inputSources.get('Bahamut巴哈姆特')!
    const read = boards.parse
    if (!read) throw new Error('Missing Bahamut parser')
    const topic = '<a href="C.php?bsn=36390&snA=7519&tnum=228" class="b-list__main__title">PC版本FAQ</a>'
    const pageLink = '<a href="C.php?bsn=36390&snA=7519&page=10">10</a>'
    const other = '<p href="C.php?bsn=1&snA=2" class="b-list__main__title">其他板</p>'
    expect(read(topic + pageLink + other)).toEqual([{
      id: '36390-7519', title: 'PC版本FAQ', url: 'https://forum.gamer.com.tw/C.php?bsn=36390&snA=7519',
    }])
    expect(() => read('<div>兒少保護警示</div>')).toThrow('Invalid Bahamut board')
    expect(boards.resolve('36390', 'F3')?.href).toBe('https://forum.gamer.com.tw/B.php?bsn=36390')
    expect(boards.resolve('0', 'F3')).toBeUndefined()
    expect(boards.resolve('36390', 'F5')).toBeUndefined()
  })
})

describe('c07 Jiuyan payloads', () => {
  it('keeps the stock-research topic and the 30-day heat order', () => {
    const topic = parse('韭研公社', 'F3')
    const heat = parse('韭研公社', 'F4')
    const topicPage = nuxt('a', '{routePath:"/study_hot/0_102",data:[{searchData:{category_id:a},list:[{article_id:"11fkn6521kb",title:"九阳",create_time:"2026-11-05 08:00:00",categoryIdSet:[a]},{article_id:"zzzzzzzz",title:"其他",categoryIdSet:["97"]}]}]}', '"102"')
    expect(topic(topicPage)).toEqual([{
      id: '11fkn6521kb', title: '九阳', url: 'https://www.jiuyangongshe.com/a/11fkn6521kb', publishedAt: '2026-11-05 08:00:00',
    }])
    const heatPage = nuxt('a,b', '{routePath:"/study_30",data:[{timeText:"30天热度",list:[{article_id:a,title:"\\u706b\\u7bad",create_time:"2026-10-08 23:00:42",integral:b}]}]}', '"11e7t064qv0",.5')
    expect(heat(heatPage)).toEqual([{
      id: '11e7t064qv0', title: '火箭', url: 'https://www.jiuyangongshe.com/a/11e7t064qv0', publishedAt: '2026-10-08 23:00:42',
    }])
    expect(() => topic(heatPage)).toThrow('Invalid Jiuyan topic')
    expect(() => heat(topicPage)).toThrow('Invalid Jiuyan 30-day heat')
    expect(() => heat('window.__NUXT__=1')).toThrow('Invalid Jiuyan 30-day heat')
  })

  it('keeps that author\'s articles and drops comments', () => {
    const users = inputSources.get('韭研公社')!
    const page = nuxt(
      'a,b',
      `{routePath:"/u/${author}",data:[{user_id:b,list:[{article_id:"4fl81rjbk2",title:"顺威",create_time:"2024-03-29 11:49:44",type:a,user:{user_id:b}},{article_id:"enj5uzzw8f",title:"<span>谢谢</span>",type:6,user:{user_id:b}}]}]}`,
      `1,"${author}"`,
    )
    expect(users.parse!(page)).toEqual([{
      id: '4fl81rjbk2', title: '顺威', url: 'https://www.jiuyangongshe.com/a/4fl81rjbk2', publishedAt: '2024-03-29 11:49:44',
    }])
    expect(users.resolve(author, 'F5')?.href).toBe(`https://www.jiuyangongshe.com/u/${author}`)
    expect(users.resolve(author.toUpperCase(), 'F5')).toBeUndefined()
    expect(users.resolve(author, 'F3')).toBeUndefined()
    expect(() => users.parse!(nuxt('', '{routePath:"/u/x",data:[{list:[]}]}', ''))).toThrow('Invalid Jiuyan author')
    expect(inputSources.has('GETTR')).toBe(false)
    expect(inputSources.has('Niconico')).toBe(false)
    expect(inputSources.has('开源中国社区')).toBe(false)
    expect(inputSources.has('语雀知识库更新')).toBe(false)
  })

  it('caps a Jiuyan heat list at 30 articles', () => {
    const list = Array.from({ length: 31 }, (_, index) => {
      const id = `heat${String(index).padStart(4, '0')}`
      return `{article_id:"${id}",title:"t${index}",create_time:"2026-11-05 01:02:03"}`
    }).join(',')
    const page = nuxt('', `{routePath:"/study_30",data:[{timeText:"30天热度",list:[${list}]}]}`, '')
    const items = parse('韭研公社', 'F4')(page)
    expect(items).toHaveLength(30)
    expect(items[0]?.id).toBe('heat0000')
    expect(items[29]?.id).toBe('heat0029')
  })
})
