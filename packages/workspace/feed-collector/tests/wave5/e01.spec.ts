import { createCipheriv } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  wave5E01DetailRoutes,
  wave5E01Inputs,
  wave5E01Routes,
  wave5E01SearchRoutes,
} from '../../src/platform-batches/wave5/e01.ts'

const huxiuHot = JSON.stringify({
  success: true,
  data: [{
    aid: 4903114,
    title: '在农村，穷家娇子越来越多了',
    url: 'https://www.huxiu.com/article/4903114.html',
    publish_time: 1793840460,
  }],
})

const jingjiFlashes = JSON.stringify({
  catname: '快报',
  list: [{
    id: '1178102',
    title: '泰州市委书记姜冬冬带队在沪拜访重点企业',
    url: 'https://m.21jingji.com/timeline/5d6e3a8d46590a46335bbd489fa7133a.html',
    inputtime: '2026-11-07 12:55',
    content: '南方财经11月7日电，据泰州发布。',
  }],
})

const smzdmDay = JSON.stringify({
  error_code: 0,
  data: [
    {
      article_hash_id: 'al39d7x8',
      title: '南京“零元面馆”爆火：免费的午餐，不如自家厨房里的一碗实在',
      article_url: 'https://post.smzdm.com/talk/p/al39d7x8/',
      tab_name: '日榜',
      rank_index: 1,
    },
    {
      article_hash_id: 'avgd2wmn',
      title: '内存涨价时代如何装？2026双十一高性价比电脑配置推荐',
      article_url: 'https://post.smzdm.com/p/avgd2wmn/',
      tab_name: '日榜',
      rank_index: null,
    },
  ],
})

const huxiuArticle = '<script type="application/ld+json">{"@type":"NewsArticle","url":"https://www.huxiu.com/article/4903114.html","isAccessibleForFree":true}</script><div class="article__content" data-v-c49856e2><p>在所有塑造穷家娇子的文本里，《包氏父子》无疑是最典型之一。</p></div>'

const jingjiArticle = '<h1>泰州市委书记姜冬冬带队在沪拜访重点企业</h1><div class="txtContent" articleid="1178102" catid="800">南方财经11月7日电，据泰州发布。</div>'

const smzdmArticle = '<meta property="og:url" content="https://post.smzdm.com/talk/p/al39d7x8/" /><article id="articleId" articleid="80_123839676"><h1 class="item-name">南京“零元面馆”爆火：免费的午餐，不如自家厨房里的一碗实在</h1><p>近日，南京两家零元面馆因免费向公众提供素面走红网络。</p></article>'

const baijiaRank = JSON.stringify({
  errno: 0,
  errmsg: 'success',
  data: {
    list: [
      {
        rank: 1,
        type: 'ugc_video',
        title: '开胃小凉菜',
        url: 'https://mbd.baidu.com/newspage/data/videolanding?nid=sv_4526953272219604970',
      },
      {
        rank: 2,
        type: 'video',
        title: '游戏方法前二十种',
        url: 'https://mbd.baidu.com/newspage/data/videolanding?nid=sv_15338246685860696032',
      },
    ],
    page: { page_no: 1, page_size: 30 },
    list_detail: { chs_name: '新星内容榜', list_name: 'bjh_baijiabang_content_sp', list_id: 4218 },
  },
})

function encryptSearch(payload: string, key: string): string {
  const cipher = createCipheriv('aes-128-cbc', Buffer.from(key), Buffer.from('21jingji_search_'))
  return Buffer.concat([cipher.update(payload), cipher.final()]).toString('base64')
}

describe('wave 5 batch e01', () => {
  it('keeps only the endpoints that returned items', () => {
    expect(wave5E01Routes.map(route => `${route.sourceName}/${route.flow}`)).toEqual([
      '虎嗅/F4',
      '21世纪经济报道/F5',
      '什么值得买社区/F4',
      '百度百家号/F4',
    ])
    expect(wave5E01Inputs).toEqual([])
    expect(wave5E01SearchRoutes.map(route => route.sourceName)).toEqual(['21世纪经济报道'])
    expect(wave5E01DetailRoutes.map(route => route.sourceName)).toEqual(['虎嗅', '21世纪经济报道', '什么值得买社区'])
    const urls = wave5E01Routes.map(route => route.url).join('\n')
    expect(urls).not.toContain('baijiahao.baidu.com/builder/app/appinfo')
    expect(urls).toContain('activity/ranklist/Bjh_ranklistnew?list_name=bjh_baijiabang_content_sp')
    expect(urls).not.toContain('bbs.gfan.com')
    expect(urls).not.toContain('jiqizhixin.com')
    expect(urls).not.toContain('kandian.qq.com')
    expect(urls).not.toContain('channels.weixin.qq.com')
  })

  it('parses the Huxiu daily hot list and rejects a signed-out response', async () => {
    const route = wave5E01Routes.find(entry => entry.sourceName === '虎嗅')
    const items = route?.parse?.(huxiuHot)
    expect(items?.map(item => item.title)).toEqual(['在农村，穷家娇子越来越多了'])
    expect(items?.[0]?.url).toBe('https://www.huxiu.com/article/4903114.html')
    expect(() => route?.parse?.('{"success":true,"data":[]}')).toThrow('Invalid Huxiu hot articles')
    const denied: typeof fetch = async () => new Response('', { status: 401 })
    await expect(route?.read?.collect(denied)).rejects.toThrow('虎嗅热门榜需要登录')
  })

  it('parses 21jingji flashes and its own search results', async () => {
    // List client: https://static.21jingji.com/web_fed/js/index.js?v2
    // Search client: https://m.21jingji.com/channel/search/ and https://static.21jingji.com/plugin/crypto-js-4.0.0/crypto-js.js
    const route = wave5E01Routes.find(entry => entry.sourceName === '21世纪经济报道')
    const flashes = route?.parse?.(jingjiFlashes)
    expect(flashes?.[0]).toMatchObject({
      id: '1178102',
      title: '泰州市委书记姜冬冬带队在沪拜访重点企业',
      url: 'https://m.21jingji.com/timeline/5d6e3a8d46590a46335bbd489fa7133a.html',
    })
    const search = wave5E01SearchRoutes[0]
    if (!search || search.instance === true || !search.read) throw new Error('Missing 21jingji search')
    expect(search.resolve('华为').href).toBe('https://so.21jingji.com/elk/search/searchWeb/?keywords=%E5%8D%8E%E4%B8%BA&page=1')
    const key = '0123456789abcdef'
    const encrypted = encryptSearch(JSON.stringify([{
      id: 581507,
      title: '新鲜早科技｜华为辟谣代工传闻',
      url: 'https://m.21jingji.com/article/20231010/herald/57df89b6efcb94ff818e1bae0b277498.html',
      inputtime: '2023-10-10',
      description: '三星和SK海力士获准供应设备。',
    }]), key)
    const fetcher: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('/getSearchKey')) return new Response(JSON.stringify({ key }), { status: 200 })
      return new Response(JSON.stringify({ status: 1, page: 1, list: encrypted }), { status: 200 })
    }
    const body = await search.read.get(search.resolve('华为'), fetcher, '华为')
    expect(search.parse(body, '华为')[0]?.title).toContain('华为')
    const denied: typeof fetch = async () => new Response('', { status: 401 })
    await expect(search.read.get(search.resolve('华为'), denied, '华为')).rejects.toThrow('21世纪经济报道搜索需要登录')
  })

  it('parses the Baijiahao weekly content rank and rejects a login payload', () => {
    // Official page: https://baijiahao.baidu.com/builder/bjh-activity/newBaiJiaBang
    const route = wave5E01Routes.find(entry => entry.sourceName === '百度百家号')
    const items = route?.parse?.(baijiaRank)
    expect(items?.map(item => [item.id, item.summary])).toEqual([
      ['sv_4526953272219604970', '新星内容榜 #1'],
      ['sv_15338246685860696032', '新星内容榜 #2'],
    ])
    expect(items?.[0]?.url).toBe('https://mbd.baidu.com/newspage/data/videolanding?nid=sv_4526953272219604970')
    expect(() => route?.parse?.('{"errno":200400,"errmsg":"not login","data":{}}')).toThrow('Invalid Baijiahao content rank')
    expect(() => route?.parse?.('error version')).toThrow('Invalid Baijiahao content rank')
    expect(() => route?.parse?.(baijiaRank.replace('"rank":2', '"rank":9'))).toThrow('Invalid Baijiahao content rank')
  })

  it('parses the SMZDM daily community rank', async () => {
    // Community script: https://res.smzdm.com/pc/pc_shequ/dist/js/shequ/index.0e5b70d.js
    const route = wave5E01Routes.find(entry => entry.sourceName === '什么值得买社区')
    const items = route?.parse?.(smzdmDay)
    expect(items?.map(item => [item.id, item.summary])).toEqual([
      ['al39d7x8', '日榜 #1'],
      ['avgd2wmn', '日榜 #2'],
    ])
    const denied: typeof fetch = async () => new Response('', { status: 401 })
    await expect(route?.read?.collect(denied)).rejects.toThrow('什么值得买日榜需要登录')
  })

  it('reads verified article text and stops on a closed article', () => {
    const huxiu = wave5E01DetailRoutes.find(route => route.sourceName === '虎嗅')
    const item = { id: '4903114', url: 'https://www.huxiu.com/article/4903114.html', title: '在农村，穷家娇子越来越多了' }
    expect(huxiu?.instance === true ? undefined : huxiu?.parse(huxiuArticle, item)?.text).toContain('包氏父子')
    const closed = huxiuArticle.replace('"isAccessibleForFree":true', '"isAccessibleForFree":false')
    expect(huxiu?.instance === true ? undefined : huxiu?.parse(closed, item)).toBeUndefined()

    const jingji = wave5E01DetailRoutes.find(route => route.sourceName === '21世纪经济报道')
    const flash = { id: '1178102', title: '泰州市委书记姜冬冬带队在沪拜访重点企业', url: 'https://m.21jingji.com/timeline/5d6e3a8d46590a46335bbd489fa7133a.html' }
    expect(jingji?.instance === true ? undefined : jingji?.parse(jingjiArticle, flash)?.text).toContain('泰州发布')

    const smzdm = wave5E01DetailRoutes.find(route => route.sourceName === '什么值得买社区')
    const post = { id: 'al39d7x8', title: '南京“零元面馆”爆火：免费的午餐，不如自家厨房里的一碗实在', url: 'https://post.smzdm.com/talk/p/al39d7x8/' }
    expect(smzdm?.instance === true ? undefined : smzdm?.parse(smzdmArticle, post)?.text).toContain('零元面馆')
  })
})
