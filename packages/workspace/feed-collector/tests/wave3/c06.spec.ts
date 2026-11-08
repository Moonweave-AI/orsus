import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c06.ts'

const parse = (sourceName: string, flow: string) => publicRoutes.find(route => route.sourceName === sourceName
  && route.flow === flow)!.parse!
const topicPage = (list: string) => `<div class="aw-question-list" id="c_question_list">${list}</div><div class="aw-footer"></div>`
const hotPage = (list: string) => `<li class="active"><a href="https://www.jisilu.cn/home/explore/category-__sort_type-hot__day-30" id="sort_control_hot">热门</a></li><div class="aw-question-list">${list}</div><div class="aw-footer"></div>`

describe('c06 public parsers', () => {
  it('keeps convertible-bond topic questions and drops bare links', () => {
    const read = parse('集思录', 'F3')
    expect(read(topicPage('<a href="https://www.jisilu.cn/question/526349"> 自爆家丑贴 </a><a href="https://www.jisilu.cn/question/524164">卖出技巧&amp;打新</a><a href="https://www.jisilu.cn/question/12">短</a>'))).toEqual([
      { id: '526349', title: '自爆家丑贴', url: 'https://www.jisilu.cn/question/526349' },
      { id: '524164', title: '卖出技巧&打新', url: 'https://www.jisilu.cn/question/524164' },
    ])
    expect(() => read(hotPage('<a href="https://www.jisilu.cn/question/526349">热门问题</a>'))).toThrow('Invalid Jisilu topic')
    expect(() => read(topicPage('<div>空</div>'))).toThrow('Invalid Jisilu topic')
  })

  it('keeps the active hot-question ranking and ignores the latest tab', () => {
    const read = parse('集思录', 'F4')
    expect(read(hotPage('<a href="https://www.jisilu.cn/question/525769">聊聊财务自由的几个层次</a>'))).toEqual([
      { id: '525769', title: '聊聊财务自由的几个层次', url: 'https://www.jisilu.cn/question/525769' },
    ])
    const latest = hotPage('<a href="https://www.jisilu.cn/question/525769">问题</a>').replace('class="active"', 'class="idle"')
    expect(() => read(latest)).toThrow('Invalid Jisilu hot questions')
    expect(publicRoutes.find(route => route.sourceName === '集思录' && route.flow === 'F4')!.url)
      .not.toBe(publicRoutes.find(route => route.sourceName === '集思录' && route.flow === 'F3')!.url)
  })

  it('keeps Daum main-news headlines inside the labeled section', () => {
    const read = parse('Daum News', 'F1')
    const id = '20261105212620893'
    const page = `이 시각 주요뉴스<a class="item_newsheadline2" href="https://v.daum.net/v/${id}"><strong class="tit_txt"> 주요 </strong></a><a class="item_newsheadline2" href="https://v.daum.net/v/1"><strong class="tit_txt">短</strong></a>box_comp<a class="item_newsheadline2" href="https://v.daum.net/v/20261105219999999"><strong class="tit_txt">区外</strong></a>`
    expect(read(page)).toEqual([{ id, title: '주요', url: `https://v.daum.net/v/${id}` }])
    expect(() => read('<div>news</div>')).toThrow('Invalid Daum main news')
  })

  it('keeps CSDN web-channel cards and drops cards without a detail url', () => {
    const read = parse('CSDN博客', 'F3')
    const card = '<div class="article-item"><a href="https://blog.csdn.net/2302_78391795">作者</a><a class="article-title" href="https://blog.csdn.net/2302_78391795/article/details/168124780"> Spug </a></div>'
    const bare = '<div class="article-item"><a href="https://blog.csdn.net/blogdevteam">规范</a></div>'
    expect(read(card + bare)).toEqual([{
      id: '168124780', title: 'Spug', url: 'https://blog.csdn.net/2302_78391795/article/details/168124780',
    }])
    expect(() => read('<div>前端</div>')).toThrow('Invalid CSDN web channel')
    expect(inputSources.has('CSDN博客')).toBe(false)
  })

  it('keeps the hidden hottest pane and skips headline and latest panes', () => {
    const read = parse('第一财经', 'F4')
    const page = [
      '<div id="headlist"><a href="/news/103427949.html"><h2>头条</h2></a></div>',
      '<div id="latest"><a href="/news/103428111.html"><h2>最新</h2></a></div>',
      '<div id="hotest"><a href="/news/103420264.html"><h2> 洗盘 </h2></a><a href="/news/12.html"><h2>短</h2></a><a href="https://evil.test/news/103420265.html"><h2>外链</h2></a></div>',
      '<div id="index_jgq"></div>',
    ].join('')
    expect(read(page)).toEqual([{ id: '103420264', title: '洗盘', url: 'https://www.yicai.com/news/103420264.html' }])
    expect(() => read('<div id="latest"></div>')).toThrow('Invalid Yicai hot list')
    expect(publicRoutes.find(route => route.sourceName === '第一财经' && route.flow === 'F4')!.url).toBe('https://www.yicai.com/')
    expect(publicRoutes.every(route => !route.url.includes('rsshub.app'))).toBe(true)
  })
})

describe('c06 input resolvers', () => {
  it('reads one Jisilu author profile and skips followed topics and site feedback', () => {
    const adapter = inputSources.get('集思录')!
    const read = adapter.parse!
    expect(adapter.resolve('哈哈哥哥', 'F5')?.href).toBe('https://www.jisilu.cn/people/%E5%93%88%E5%93%88%E5%93%A5%E5%93%A5')
    expect(adapter.resolve('david_1', 'F5')?.href).toBe('https://www.jisilu.cn/people/david_1')
    expect(adapter.resolve('../admin', 'F5')).toBeUndefined()
    expect(adapter.resolve('哈哈哥哥', 'F3')).toBeUndefined()
    const page = [
      '<title>哈哈哥哥 的个人主页 - 集思录</title>',
      '<h3><a>更多 »</a>回复</h3><a href="https://www.jisilu.cn/question/521016?show_all_answer-TRUE__answer_id-5439319">彻夜无眠</a>',
      '<h3>主题</h3><a href="https://www.jisilu.cn/question/524962">攒股收息</a>',
      '<h3>详细资料</h3><a href="https://www.jisilu.cn/question/48275">问题反馈</a>',
      '<h3>关注的话题</h3><a href="https://www.jisilu.cn/question/111111">别人的</a>',
    ].join('')
    expect(read(page)).toEqual([
      { id: '5439319', title: '彻夜无眠', url: 'https://www.jisilu.cn/question/521016#answer_5439319' },
      { id: '524962', title: '攒股收息', url: 'https://www.jisilu.cn/question/524962' },
    ])
    expect(() => read('<h3>主题</h3><a href="https://www.jisilu.cn/question/524962">攒股</a>')).toThrow('Invalid Jisilu author')
    expect(inputSources.has('YouTube Shorts')).toBe(false)
    expect(inputSources.has('Pleroma Akkoma')).toBe(false)
  })
})
