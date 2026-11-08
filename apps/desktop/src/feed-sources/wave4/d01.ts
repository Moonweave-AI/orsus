/** Browser-session feeds and native item operations for Chinese social and video sites. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { capture, date, decimal, json, list, record, text } from './d01-transport.ts'
import { baiduReaderHome, baijiahaoFollowing, baijiahaoLogin, readBaijiahaoRecommendations } from './d01-baijiahao.ts'
import {
  iqiyiDetailInput, readIqiyiCreator, readIqiyiDetail, readTencentDetail, readTencentUpdates, readYangshipinDetail,
  tencentDetailInput, tencentUpdateInput, yangshipinDetailInput,
} from './d01-video.ts'
import { readWechatArticle, wechatArticleInput } from './d01-wechat.ts'
import { wechatChannelsCreatorFeed } from './d01-wechat-channels.ts'
import {
  readXiaohongshuCreator, readXiaohongshuMutualUpdates, readXiaohongshuPersonal, readXiaohongshuRecommendations,
} from './d01-xiaohongshu.ts'

const XHS = 'https://www.xiaohongshu.com'
const ZHIHU = 'https://www.zhihu.com'
const DOUYIN = 'https://www.douyin.com'
const KUAISHOU = 'https://www.kuaishou.com'
const JIKE = 'https://web.okjike.com'
const JIKE_API = 'https://api.ruguoapp.com'
const LOFTER = 'https://www.lofter.com'
const ZSXQ = 'https://wx.zsxq.com'
const ZSXQ_API = 'https://api.zsxq.com'
const ACFUN = 'https://www.acfun.cn'
const YOUKU = 'https://www.youku.com'
const YOUKU_RANK = 'https://t.youku.com/yep/page/s/hot_search_rank'
const TENCENT_VIDEO = 'https://v.qq.com'
const SOHU = 'https://tv.sohu.com'
const SOHU_API = 'https://api.tv.sohu.com'
const SOHU_ACCOUNT = 'https://my.tv.sohu.com'
const YANGSHIPIN = 'https://www.yangshipin.cn'
const BAIJIAHAO = 'https://baijiahao.baidu.com'
const IQIYI = 'https://www.iqiyi.com'
const JSON_HEADERS = { accept: 'application/json' }
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const DECIMAL = '[1-9][0-9]{0,30}'
const DOUYIN_CREATOR = 'MS4wLjABAAAA[A-Za-z0-9_-]{8,116}'
const JIKE_ID = '[a-fA-F0-9]{24}'
const KUAISHOU_ID = '[a-zA-Z0-9_-]{1,64}'

interface Row {
  readonly id: string
  readonly title: string
  readonly url: string
  readonly publishedAt?: string | undefined
  readonly summary?: string | undefined
  readonly content?: string | undefined
}

function inputValue(value: unknown, pattern: string): string {
  if (typeof value !== 'string' || !new RegExp(`^(?:${pattern})$`).test(value) || !value.trim()) {
    throw new Error('Invalid platform resource')
  }
  return value
}

function rows(values: readonly unknown[], project: (value: unknown) => Row | undefined, label: string): Row[] {
  const unique = new Map<string, Row>()
  for (const value of values) {
    const row = project(value)
    if (row && !unique.has(row.id)) unique.set(row.id, row)
  }
  if (values.length && !unique.size) throw new Error(`Invalid ${label} entries`)
  return [...unique.values()]
}

function browserCommand(read: LocalFeedReader, options: Omit<Extract<FeedCommand, { driver: 'local' }>, 'driver' | 'browser' | 'args' | 'read' | 'parameters'> = {}): FeedCommand {
  return {
    ...options,
    driver: 'local', browser: true, args: {}, read,
    ...(options.input && { parameters: [{ name: options.input.argument, required: true }] }),
    fields: { publishedAt: 'publishedAt', ...options.fields },
  }
}

const loginRequired = { authentication: 'required' } as const
const publicPage = { authentication: 'anonymous' } as const

function accountCookies(url: string, ...names: readonly (string | readonly string[])[]) {
  return { ...loginRequired, authCookies: { url, names } }
}

const xhsAccount = accountCookies(XHS, 'web_session')
const zhihuAccount = accountCookies(ZHIHU, 'z_c0')
const douyinAccount = accountCookies(DOUYIN, ['sessionid', 'sessionid_ss'])
const kuaishouAccount = accountCookies(KUAISHOU, ['kuaishou.server.web_st', 'kuaishou.server.webday7_st'])
const jikeAccount = { ...loginRequired, authStorage: { origin: JIKE, names: ['JK_ACCESS_TOKEN'] } }
const lofterAccount = accountCookies(LOFTER, 'LOFTER-PHONE-LOGIN-AUTH')
const zsxqAccount = accountCookies(ZSXQ, 'zsxq_access_token')
const youkuAccount = accountCookies(YOUKU, ['disrd', 'P_pck_rm', 'P_gck', 'P_sck'])
const iqiyiAccount = accountCookies(IQIYI, 'P00001')
const tencentAccount = accountCookies(TENCENT_VIDEO, 'vqq_vusession', 'vqq_vuserid')
const sohuAccount = accountCookies(SOHU_ACCOUNT, ['ppinf', 'ppinfo', 'passport'])
const acfunAccount = accountCookies(ACFUN, 'acPasstoken', 'auth_key')

function go(url: string): (page: IPage) => Promise<void> {
  return async (page) => { await page.goto(url) }
}

function onLogin(origin: string, pattern: string): (page: IPage) => Promise<boolean> {
  return async page => page.evaluate(config =>
    location.origin === config.origin && new RegExp(config.pattern).test(location.pathname), { origin, pattern })
}

const xhsTrending: LocalFeedReader = async ({ page }) => {
  const payload = await capture(page, { origin: 'https://edith.xiaohongshu.com', path: '/api/sns/web/v1/search/querytrending', method: 'POST' }, async (active) => {
    await active.goto(`${XHS}/explore`)
    if (await onLogin(XHS, '^/login/?$')(active)) throw new FeedAuthRequiredError()
    const selector = '#search-input, .search-input'
    await active.wait({ selector })
    if (!await active.evaluate((value) => {
      const input = document.querySelector(value)
      if (!(input instanceof HTMLElement)) return false
      input.click()
      return true
    }, selector)) throw new Error('Xiaohongshu search control is unavailable')
  })
  if (payload.success !== true || payload.code !== 0) throw new Error('Xiaohongshu rejected the trending request')
  const data = record(payload.data)
  return rows(list(data.items ?? data.list ?? data.trendings ?? data.queries, 'Xiaohongshu trending'), (value) => {
    const entry = record(value)
    const keyword = text(entry.name ?? entry.word ?? entry.keyword ?? entry.title ?? entry.query)
    return keyword ? { id: keyword, title: keyword, url: `${XHS}/search_result?keyword=${encodeURIComponent(keyword)}` } : undefined
  }, 'Xiaohongshu trending')
}

function zhihuItem(item: Record<string, unknown>): Row | undefined {
  const id = decimal(item.id)
  const question = record(item.question)
  const questionId = decimal(question.id)
  const type = item.type
  const title = text(item.title) || text(question.title) || text(item.excerpt_title) || text(item.excerpt)
  if (!id || !title) return undefined
  let url: string
  switch (type) {
    case 'answer':
      if (!questionId) return undefined
      url = `${ZHIHU}/question/${questionId}/answer/${id}`
      break
    case 'question':
      url = `${ZHIHU}/question/${id}`
      break
    case 'article':
      url = `https://zhuanlan.zhihu.com/p/${id}`
      break
    case 'pin':
    case 'zvideo':
      url = `${ZHIHU}/${type}/${id}`
      break
    default:
      return undefined
  }
  return {
    id: `${type}:${id}`, title, url,
    publishedAt: date(item.created_time ?? item.created_at ?? item.created, 1000),
    summary: text(item.excerpt).slice(0, 512) || undefined,
  }
}

const zhihuTopic: LocalFeedReader = async ({ page, args }) => {
  const topic = inputValue(args.topic, DECIMAL)
  const payload = await capture(page, {
    origin: ZHIHU, path: `/api/v5.1/topics/${topic}/feeds/timeline_activity`, method: 'GET', preserveIds: true,
  }, go(`${ZHIHU}/topic/${topic}/newest`), onLogin(ZHIHU, '^/(?:signin|account/unhuman)/?$'))
  if (payload.error) throw new Error('Zhihu rejected the topic request')
  return rows(list(payload.data, 'Zhihu topic'), value => zhihuItem(record(record(value).target)), 'Zhihu topic')
}

const zhihuFollowing: LocalFeedReader = async ({ page }) => {
  const signedOut = onLogin(ZHIHU, '^/signin/?$')
  const payload = await capture(page, {
    origin: ZHIHU, path: '/api/v3/moments', method: 'GET', preserveIds: true,
  }, async (active) => {
    await active.goto(`${ZHIHU}/follow`)
    if (await signedOut(active)) throw new FeedAuthRequiredError()
  }, signedOut)
  if (payload.error) throw new Error('Zhihu rejected the following request')
  const paging = record(payload.paging)
  const entries = list(payload.data, 'Zhihu following')
  if (typeof paging.is_end !== 'boolean' || !entries.length && !paging.is_end) {
    throw new Error('Invalid Zhihu following page')
  }
  const moments = entries.flatMap((value) => {
    const entry = record(value)
    return entry.type === 'feed_group' ? list(entry.feeds ?? entry.list, 'Zhihu moment group') : [entry]
  })
  return rows(moments, (value) => {
    const moment = record(value)
    if (moment.type === 'feed_advert') return undefined
    const item = zhihuItem(record(moment.target))
    return item && { ...item, publishedAt: date(moment.updated_time, 1000) ?? item.publishedAt }
  }, 'Zhihu following')
}

const zhihuHot: LocalFeedReader = async ({ sessionFetch }) => {
  const payload = await json(sessionFetch, ZHIHU + '/api/v3/feed/topstory/hot-lists/total?limit=20',
    'Zhihu hot ranking', { headers: JSON_HEADERS }, true)
  if (payload.error) throw new Error('Zhihu rejected the hot ranking request')
  const entries = list(payload.data, 'Zhihu hot ranking')
  if (!entries.length) throw new Error('Zhihu hot ranking is unavailable')
  return rows(entries, (value) => {
    const item = record(value)
    const question = record(item.target)
    const id = decimal(question.id)
    const title = text(question.title)
    return id && title ? { id, title, url: `${ZHIHU}/question/${id}`, summary: text(item.detail_text) || undefined } : undefined
  }, 'Zhihu hot ranking')
}

async function zhihuActor(fetcher: typeof fetch): Promise<string> {
  const account = await json(fetcher, ZHIHU + '/api/v4/me?include=url_token', 'Zhihu account', { headers: JSON_HEADERS })
  const token = text(account.url_token)
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(token)) throw new Error('Zhihu account identity is unavailable')
  return token
}

function zhihuHistoryItem(value: unknown): Row | undefined {
  const entry = record(record(value).data)
  const extra = record(entry.extra)
  const id = decimal(extra.content_token)
  const type = extra.content_type
  const title = text(record(entry.header).title)
  if (!id || !title) return undefined
  const action = URL.parse(text(record(entry.action).url))
  const answer = action?.origin === ZHIHU && !action.username && !action.password
    ? /^\/question\/([1-9][0-9]{0,30})\/answer\/([1-9][0-9]{0,30})\/?$/.exec(action.pathname) : null
  const question = decimal(extra.question_token) || (answer?.[2] === id ? answer[1] : undefined)
  return zhihuItem({ id, type, title, question: { id: question }, excerpt: record(entry.content).summary })
}

const zhihuLibrary: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Zhihu saved items and history require a platform window')
  const token = await zhihuActor(sessionFetch)
  const get = async (path: string, label: string) => {
    const payload = await json(sessionFetch, ZHIHU + path, label, { headers: JSON_HEADERS }, true)
    const data = list(payload.data, label)
    const end = record(payload.paging).is_end
    if (payload.error || typeof end !== 'boolean' || !data.length && !end) throw new Error(`Invalid ${label} page`)
    return data
  }
  const history = await get('/api/v4/unify-consumption/read_history?offset=0&limit=10', 'Zhihu reading history')
  const historyContent = history.filter(value => record(record(record(value).data).extra).content_type !== 'profile')
  const viewed = rows(historyContent, zhihuHistoryItem, 'Zhihu reading history').slice(0, 10)
  const collections = await get(`/api/v4/people/${token}/collections?offset=0&limit=3&include=data%5B*%5D.updated_time`, 'Zhihu own collections')
  const items: unknown[] = []
  for (const entry of collections.slice(0, 3)) {
    const id = decimal(record(entry).id)
    if (!id) throw new Error('Invalid Zhihu collection ID')
    items.push(...(await get(`/api/v4/collections/${id}/items?offset=0&limit=6`, 'Zhihu saved items')).slice(0, 6))
  }
  if (await zhihuActor(sessionFetch) !== token) throw new FeedAuthRequiredError()
  const saved = rows(items, value => zhihuItem(record(record(value).content)), 'Zhihu saved items')
  return [...new Map([...viewed, ...saved].map(item => [item.id, item])).values()]
}

function douyinStream(view: 'following' | 'history'): LocalFeedReader {
  return async ({ page }) => {
    const following = view === 'following'
    const payload = await capture(page, {
      origin: DOUYIN, path: following ? '/aweme/v1/web/follow/feed/' : '/aweme/v1/web/history/read/', method: 'GET',
    }, go(following ? `${DOUYIN}/follow` : `${DOUYIN}/user/self?showTab=record`))
    if (payload.status_code !== 0) throw new Error('Douyin rejected the feed request')
    const entries = list(payload.aweme_list, 'Douyin video')
    if (!entries.length) throw new Error('Douyin feed is empty or the account is signed out')
    return rows(entries, (value) => {
      const item = record(value)
      const id = decimal(item.aweme_id)
      if (!id) return undefined
      const description = text(item.desc)
      return {
        id, title: text(item.item_title) || description || id, url: `${DOUYIN}/video/${id}`,
        publishedAt: date(item.create_time, 1000), summary: description.slice(0, 512) || undefined,
      }
    }, 'Douyin video')
  }
}

const douyinCreator: LocalFeedReader = async ({ page, args }) => {
  const id = inputValue(args.sec_uid, DOUYIN_CREATOR)
  const payload = await capture(page, {
    origin: DOUYIN, path: '/aweme/v1/web/aweme/post/', method: 'GET',
    matches: url => url.searchParams.get('sec_user_id') === id && url.searchParams.get('max_cursor') === '0',
  }, go(`${DOUYIN}/user/${id}`))
  if (payload.status_code !== 0) throw new Error('Douyin rejected the creator request')
  const entries = list(payload.aweme_list, 'Douyin creator posts')
  if (!entries.length) throw new Error('Douyin did not return readable creator posts')
  return rows(entries, (value) => {
    const item = record(value)
    if (record(item.author).sec_uid !== id) throw new Error('Douyin returned a different creator')
    const awemeId = decimal(item.aweme_id)
    const publishedAt = date(item.create_time, 1000)
    if (!awemeId || !publishedAt) return undefined
    const kind = item.aweme_type === 68 ? 'note' : 'video'
    const summary = text(item.desc).slice(0, 512)
    return {
      id: awemeId, title: text(item.item_title) || summary || awemeId,
      url: `${DOUYIN}/${kind}/${awemeId}`, publishedAt, summary: summary || undefined,
    }
  }, 'Douyin creator posts').sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

function kuaishouVideos(payload: Record<string, unknown>): Row[] {
  if (payload.result !== 1) throw new Error('Kuaishou rejected the video list request')
  return rows(list(payload.feeds, 'Kuaishou video'), (value) => {
    const photo = record(record(value).photo)
    const id = text(photo.id)
    if (!new RegExp(`^${KUAISHOU_ID}$`).test(id)) return undefined
    const description = text(photo.caption) || text(photo.originCaption)
    return { id, title: description || id, url: `${KUAISHOU}/short-video/${id}`, publishedAt: date(photo.timestamp, 1), summary: description.slice(0, 512) || undefined }
  }, 'Kuaishou video')
}

const kuaishouFollowing: LocalFeedReader = async ({ page }) => {
  const payload = await capture(page, {
    origin: KUAISHOU, path: '/rest/v/feed/myfollow', method: 'POST',
  }, go(`${KUAISHOU}/myFollow`))
  const items = kuaishouVideos(payload)
  if (!items.length) throw new Error('Kuaishou following feed is empty or the account is signed out')
  return items
}

const kuaishouCreator: LocalFeedReader = async ({ page, args }) => {
  const creator = inputValue(args.creator, KUAISHOU_ID)
  return kuaishouVideos(await capture(page, {
    origin: KUAISHOU, path: '/rest/v/profile/feed', method: 'POST',
    matchesRequest: body => body.user_id === creator && body.pcursor === '' && body.page === 'profile',
  }, go(`${KUAISHOU}/profile/${creator}`)))
}

const kuaishouHistory: LocalFeedReader = async ({ page, sessionFetch }) => {
  const account = await capture(page, {
    origin: KUAISHOU, path: '/rest/v/profile/get', method: 'GET',
  }, go(KUAISHOU))
  if (account.result !== 1 || !account.userId) throw new Error('Kuaishou account could not be verified')
  return kuaishouVideos(await json(sessionFetch, `${KUAISHOU}/rest/v/profile/history/list`, 'Kuaishou history', {
    method: 'POST', headers: { ...JSON_HEADERS, 'content-type': 'application/json' }, body: JSON.stringify({ pcursor: '', page: 'history' }),
  }))
}

const kuaishouSearch: LocalFeedReader = async ({ page, args }) => {
  const query = inputValue(args.query, QUERY)
  return kuaishouVideos(await capture(page, {
    origin: KUAISHOU, path: '/rest/v/search/feed', method: 'POST',
    matchesRequest: body => body.keyword === query && body.page === 'search',
  }, go(`${KUAISHOU}/search/${encodeURIComponent(query)}`)))
}

const kuaishouDetail: LocalFeedReader = async ({ args, sessionFetch }) => {
  const id = inputValue(args.photo, KUAISHOU_ID)
  const payload = await json(sessionFetch, KUAISHOU + '/graphql', 'Kuaishou video detail', {
    method: 'POST',
    headers: { ...JSON_HEADERS, 'content-type': 'application/json' },
    body: JSON.stringify({
      operationName: 'visionVideoDetail',
      variables: { photoId: id, page: 'search' },
      query: 'query visionVideoDetail($photoId:String,$page:String){visionVideoDetail(photoId:$photoId,page:$page){status photo{id caption timestamp}}}',
    }),
  })
  const detail = record(record(payload.data).visionVideoDetail)
  const photo = record(detail.photo)
  const caption = text(photo.caption)
  if (payload.errors || photo.id !== id || !caption) throw new Error('Kuaishou did not return the selected video caption')
  return [{
    id, title: caption.slice(0, 200), url: `${KUAISHOU}/short-video/${id}`, publishedAt: date(photo.timestamp, 1),
    summary: caption.slice(0, 512), content: caption.slice(0, 12000),
  }]
}

function jikeRow(value: unknown): Row | undefined {
  const post = record(value)
  const id = text(post.id)
  if (!new RegExp(`^${JIKE_ID}$`).test(id)) return undefined
  const path = post.type === 'ORIGINAL_POST' ? 'originalPost' : post.type === 'REPOST' ? 'repost' : undefined
  if (!path) return undefined
  const content = [text(post.content), text(record(post.target).content)].filter(Boolean).join('\n\n')
  const title = content.trim().split('\n')[0]?.slice(0, 200) || text(record(post.user).screenName) || id
  return { id, title, url: `${JIKE}/${path}/${id}`, publishedAt: text(post.createdAt) || undefined, summary: content.slice(0, 512) || undefined }
}

const jikeSignedOut = onLogin(JIKE, '^/login(?:/|$)')

function jikeStream(view: 'explore' | 'following' | 'collection'): LocalFeedReader {
  const endpoint = {
    explore: '/1.0/recommendFeed/list',
    following: '/1.0/personalUpdate/followingUpdates',
    collection: '/1.0/collections/list',
  }[view]
  return async ({ page }) => {
    const payload = await capture(page, {
      origin: JIKE_API, path: endpoint, method: 'POST',
      // The site retries authenticated requests after refreshing the session.
      waitForAuthRetry: true,
    }, async (active) => {
      await active.goto(`${JIKE}/${view === 'collection' ? 'me' : view}`)
      if (await jikeSignedOut(active)) throw new FeedAuthRequiredError()
      if (view === 'collection') {
        const selector = 'a[href^="/u/"][href$="/collection"]'
        await active.wait({ selector })
        const collection = await active.evaluate(value => document.querySelector(value)?.getAttribute('href'), selector)
        if (typeof collection !== 'string' || !/^\/u\/[A-Za-z0-9_-]{1,80}\/collection$/.test(collection)) {
          throw new Error('Jike collection page is unavailable')
        }
        await active.goto(new URL(collection, JIKE).href)
      }
    }, jikeSignedOut)
    if (payload.success !== true) throw new Error('Jike rejected the feed request')
    return rows(list(payload.data, 'Jike posts'), jikeRow, 'Jike post')
  }
}

const acfunFollowing: LocalFeedReader = async ({ sessionFetch }) => {
  const account = await json(sessionFetch, `${ACFUN}/rest/pc-direct/user/personalInfo`, 'AcFun account', { method: 'POST', headers: JSON_HEADERS })
  if (account.result === -401) throw new FeedAuthRequiredError()
  if (account.result !== 0 || !decimal(record(account.info).userId)) throw new Error('AcFun account could not be verified')
  const cursors = new Set(['0'])
  const collected: unknown[] = []
  let cursor = '0'
  for (let page = 0; page < 3; page++) {
    const url = new URL('/rest/pc-direct/feed/webPush', ACFUN)
    url.search = new URLSearchParams({ count: '60', pcursor: cursor }).toString()
    const result = await json(sessionFetch, url, 'AcFun following', { headers: JSON_HEADERS })
    if (result.result === -401) throw new FeedAuthRequiredError()
    if (result.result !== 0) throw new Error('AcFun rejected the following request')
    collected.push(...list(result.feedList, 'AcFun following'))
    const next = text(result.pcursor)
    if (next === 'no_more') break
    if (!decimal(next) || cursors.has(next)) throw new Error('Invalid AcFun feed cursor')
    cursors.add(next)
    cursor = next
  }
  return rows(collected, (value) => {
    const item = record(value)
    const id = decimal(item.resourceId)
    const title = text(item.caption)
    if (item.resourceType !== 2 || !id || !title) return undefined
    return { id, title, url: `${ACFUN}/v/ac${id}`, publishedAt: date(item.createTime, 1) }
  }, 'AcFun videos')
}

const authorSelector = `${DECIMAL}:${DECIMAL}`

const lofterFollowing: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('LOFTER requires a platform window')
  await page.goto(LOFTER + '/')
  if (await onLogin(LOFTER, '^/front/login/?$')(page)) throw new FeedAuthRequiredError()
  await page.wait({ selector: '#main div.m-mlist a.isayc' })
  const state: unknown = await page.evaluate((origin) => {
    if (location.origin !== origin || location.pathname !== '/' || !document.querySelector('span.lg2')?.textContent.trim()) return null
    return Array.from(document.querySelectorAll('#main div.m-mlist')).slice(0, 80).map(card => ({
      url: card.querySelector<HTMLAnchorElement>('a.isayc')?.href,
      title: card.querySelector('.m-icnt h2.tit')?.textContent.trim().slice(0, 200),
      summary: card.querySelector('.m-icnt .txt.digest')?.textContent.trim().slice(0, 512),
      author: card.querySelector('.w-who a.publishernick')?.textContent.trim().slice(0, 80),
      publishedAt: card.querySelector('time[datetime]')?.getAttribute('datetime'),
    }))
  }, LOFTER)
  const items = rows(list(state, 'LOFTER following'), (value) => {
    const entry = record(value)
    const url = URL.parse(text(entry.url))
    if (!url || url.protocol !== 'https:' || url.port || url.username || url.password
      || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.lofter\.com$/.test(url.hostname)) return undefined
    const slug = /^\/post\/[0-9a-f]{1,8}_([0-9a-f]{1,13})\/?$/.exec(url.pathname)?.[1]
    const id = slug ? decimal(Number.parseInt(slug, 16)) : ''
    const summary = text(entry.summary)
    const title = text(entry.title) || summary.slice(0, 200) || text(entry.author)
    const time = text(entry.publishedAt)
    return id && title ? {
      id, title, url: url.origin + url.pathname.replace(/\/$/, ''),
      summary: summary || undefined, publishedAt: time && Number.isFinite(Date.parse(time)) ? time : undefined,
    } : undefined
  }, 'LOFTER following')
  if (!items.length) throw new Error('LOFTER following updates are unavailable')
  return items
}

function zsxqTopic(value: unknown): Row | undefined {
  const topic = record(value)
  const post = record(topic.talk ?? topic.question ?? topic.task ?? topic.solution)
  const id = decimal(topic.topic_id)
  if (!id) return undefined
  const content = text(post.text)
  const title = text(topic.title) || text(record(post.article).title) || content.slice(0, 200)
  return title ? {
    id, title, url: `${ZSXQ}/topic/${id}`,
    publishedAt: text(topic.create_time) || undefined, summary: content.slice(0, 512) || undefined,
  } : undefined
}

const zsxqFollowing: LocalFeedReader = async ({ sessionFetch }) => {
  const url = new URL('/v2/dynamics?scope=general&count=30', ZSXQ_API)
  const payload = await json(sessionFetch, url, 'ZSXQ joined-group updates', { headers: JSON_HEADERS })
  if (payload.succeeded !== true) throw new Error('ZSXQ rejected the joined-group updates request')
  const updates = list(record(payload.resp_data).dynamics, 'ZSXQ joined-group updates')
  const topics = updates.slice(0, 30).flatMap((value) => {
    const update = record(value)
    if (!text(update.action)) throw new Error('Invalid ZSXQ group update')
    if (update.action !== 'create_topic') return []
    const topic = record(update.topic)
    if (!decimal(record(topic.group).group_id)) throw new Error('ZSXQ update is missing a group')
    return [topic]
  })
  return rows(topics, zsxqTopic, 'ZSXQ joined-group topics')
}

const zsxqGroup: LocalFeedReader = async ({ args, sessionFetch }) => {
  const group = inputValue(args.group, DECIMAL)
  const url = new URL('/v2/groups/' + group + '/topics?count=30', ZSXQ_API)
  const payload = await json(sessionFetch, url, 'ZSXQ group topics', { headers: JSON_HEADERS })
  if (payload.succeeded !== true) throw new Error('ZSXQ rejected the group topics request')
  const topics = list(record(payload.resp_data).topics, 'ZSXQ group topics')
  return rows(topics.slice(0, 30), (value) => {
    if (decimal(record(record(value).group).group_id) !== group) throw new Error('ZSXQ returned a topic from another group')
    return zsxqTopic(value)
  }, 'ZSXQ group topics')
}

const zsxqAuthor: LocalFeedReader = async ({ args, sessionFetch }) => {
  const [group, author] = inputValue(args.resource, authorSelector).split(':')
  const url = new URL(`/v2/groups/${group}/topics`, ZSXQ_API)
  url.searchParams.set('count', '20')
  const cursors = new Set<string>()
  const matched: Record<string, unknown>[] = []
  for (let page = 0; page < 3; page++) {
    const payload = await json(sessionFetch, url, 'ZSXQ group topics', { headers: JSON_HEADERS })
    if (payload.succeeded !== true) throw new Error('ZSXQ rejected the group topics request')
    const entries = list(record(payload.resp_data).topics, 'ZSXQ group topics')
    for (const value of entries) {
      const topic = record(value)
      const post = record(topic.talk ?? topic.question ?? topic.task ?? topic.solution)
      const owner = decimal(record(post.owner ?? topic.owner).user_id)
      if (!owner) throw new Error('ZSXQ topic owner is missing')
      if (owner === author) matched.push(topic)
    }
    if (entries.length < 20) break
    const cursor = text(record(entries.at(-1)).create_time)
    if (!cursor || cursors.has(cursor)) throw new Error('Invalid ZSXQ topic cursor')
    cursors.add(cursor)
    url.searchParams.set('end_time', cursor)
  }
  return rows(matched, zsxqTopic, 'ZSXQ author topics')
}

const zsxqFavorites: LocalFeedReader = async ({ sessionFetch }) => {
  const url = new URL('/v2/users/self/favorites?count=30', ZSXQ_API)
  const collected: unknown[] = []
  const cursors = new Set<string>()
  for (let page = 0; page < 3; page++) {
    const payload = await json(sessionFetch, url, 'ZSXQ favorites', { headers: JSON_HEADERS })
    if (payload.succeeded !== true) throw new Error('ZSXQ rejected the favorites request')
    const entries = list(record(payload.resp_data).favorites, 'ZSXQ favorites')
    collected.push(...entries)
    if (entries.length < 30) break
    const timestamp = Date.parse(text(record(entries.at(-1)).favor_time))
    if (!Number.isFinite(timestamp) || timestamp <= 0) throw new Error('Invalid ZSXQ favorite cursor')
    const cursor = new Date(timestamp - 1).toISOString()
    if (cursors.has(cursor)) throw new Error('Repeated ZSXQ favorite cursor')
    cursors.add(cursor)
    url.searchParams.set('end_time', cursor)
  }
  return rows(collected, favorite => zsxqTopic(record(favorite).topic), 'ZSXQ favorites')
}

const zsxqDetail: LocalFeedReader = async ({ args, sessionFetch }) => {
  const id = inputValue(args.topic, DECIMAL)
  const payload = await json(sessionFetch, ZSXQ_API + '/v2/topics/' + id + '/info', 'ZSXQ topic', { headers: JSON_HEADERS })
  if (payload.succeeded !== true) throw new Error('ZSXQ rejected the topic request')
  const response = record(payload.resp_data)
  const topic = record(response.topic ?? response)
  const post = record(topic.talk ?? topic.question ?? topic.task ?? topic.solution)
  const content = text(post.text ?? topic.content)
  if (decimal(topic.topic_id) !== id || !content || text(record(post.article).inline_article_url)) {
    throw new Error('ZSXQ topic body is unavailable')
  }
  return [{ id, title: text(topic.title) || content.slice(0, 200), content, url: ZSXQ + '/topic/' + id }]
}

const youkuHistory: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Youku requires a platform window')
  await page.goto(`${YOUKU}/ku/usc/index`)
  const state: unknown = await page.evaluate(() => {
    if (location.origin !== 'https://www.youku.com' || location.pathname !== '/ku/usc/index') return null
    const data: unknown = Reflect.get(window, '__INITIAL_DATA__')
    if (!data || typeof data !== 'object') return null
    const nested = 'data' in data ? data.data : undefined
    const dataList = nested && typeof nested === 'object' && 'dataList' in nested ? nested.dataList : undefined
    const entries: readonly unknown[] | null = Array.isArray(dataList) ? dataList : null
    const items = entries ? entries.slice(0, 100).map((item) => {
      if (!item || typeof item !== 'object') return null
      const id: unknown = Reflect.get(item, 'videoId')
      const displayTitle: unknown = Reflect.get(item, 'displayTitle')
      const title: unknown = displayTitle || Reflect.get(item, 'title')
      return { id, title }
    }) : null
    return { signedIn: 'userInfo' in data && !!data.userInfo, items }
  })
  const result = record(state)
  if (result.signedIn === false) throw new FeedAuthRequiredError()
  if (result.signedIn !== true) throw new Error('Youku account could not be verified')
  return rows(list(result.items, 'Youku viewing history'), (value) => {
    const item = record(value)
    const id = text(item.id)
    const title = text(item.title)
    if (!title || !/^[A-Za-z0-9+/]{8,80}={0,2}$/.test(id)) return undefined
    const url = new URL('/video', 'https://v.youku.com')
    url.searchParams.set('vid', id)
    return { id, title, url: url.href }
  }, 'Youku viewing history')
}

const youkuRank: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Youku requires a platform window')
  await page.goto(YOUKU_RANK)
  await page.wait({ selector: '#root .list-item a.item .keyword' })
  const state: unknown = await page.evaluate((url) => {
    if (location.origin + location.pathname !== url || document.title.trim() !== '优酷热搜榜') return null
    const chart = Array.from(document.querySelectorAll('#root .list-item')).find(
      block => block.querySelector('h5.item-title')?.textContent.trim() === '热门搜索',
    )
    return chart ? Array.from(chart.querySelectorAll('a.item')).slice(0, 20).map(link => ({
      url: link.getAttribute('href'),
      title: link.querySelector('.keyword')?.textContent.trim(),
      rank: link.querySelector('.order')?.textContent.trim(),
    })) : null
  }, YOUKU_RANK)
  const entries = list(state, 'Youku hot-search chart')
  const result = entries.map((value, index) => {
    const item = record(value)
    const url = URL.parse(text(item.url), YOUKU_RANK)
    const id = url?.origin === 'https://v.youku.com' && !url.username && !url.password
      ? /^\/v_nextstage\/id_([a-f0-9]{20})\.html$/.exec(url.pathname)?.[1] : undefined
    const title = text(item.title)
    if (!id || !title || item.rank !== String(index + 1)) throw new Error('Invalid Youku hot-search chart entry')
    return { id, title, url: 'https://v.youku.com/v_nextstage/id_' + id + '.html' }
  })
  if (!result.length || new Set(result.map(item => item.id)).size !== result.length) {
    throw new Error('Youku hot-search chart is unavailable')
  }
  return result
}

const youkuVideoPath = /^\/v_show\/id_(X[A-Za-z0-9]{7,80}={0,2})\.html$/
const youkuShowPath = /^\/v_nextstage\/id_([a-f0-9]{20})\.html$/
const youkuShowId = /^[a-f0-9]{20}$/
const youkuDetailPattern = 'https://v\\.youku\\.com/(?:v_show/id_X[A-Za-z0-9]{7,80}={0,2}\\.html|v_nextstage/id_[a-f0-9]{20}\\.html|video\\?s=[a-f0-9]{20})'

const youkuDetail: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Youku requires a platform window')
  const requested = new URL(inputValue(args.video, youkuDetailPattern))
  const videoId = youkuVideoPath.exec(requested.pathname)?.[1]
  const showId = youkuShowPath.exec(requested.pathname)?.[1] ?? requested.searchParams.get('s')
  if (!videoId && (!showId || !youkuShowId.test(showId))) throw new Error('Invalid Youku video')
  await page.goto(requested.href)
  await page.wait({ selector: 'script[type="application/ld+json"]' })
  const state: unknown = await page.evaluate(() => {
    const metadata = document.querySelector('script[type="application/ld+json"]')?.textContent
    return { page: location.origin + location.pathname, show: new URL(location.href).searchParams.get('s'),
      metadata: metadata?.slice(0, 131072) }
  })
  const result = record(state)
  const final = URL.parse(text(result.page))
  const finalVideo = final?.origin === requested.origin ? youkuVideoPath.exec(final.pathname)?.[1] : undefined
  if (!finalVideo || (videoId ? finalVideo !== videoId : result.show !== showId)) throw new Error('Youku video did not match the selected item')
  const data = record(JSON.parse(text(result.metadata)))
  const graph = list(data['@graph'], 'Youku video metadata').map(record)
  const video = graph.find(node => node['@type'] === 'VideoObject')
  const canonical = URL.parse(text(video?.contentUrl))
  if (!canonical || canonical.origin !== requested.origin || canonical.username || canonical.password
    || youkuVideoPath.exec(canonical.pathname)?.[1] !== finalVideo
    || (showId && canonical.searchParams.get('s') !== showId)) throw new Error('Youku video metadata did not match the selected item')
  const entry = videoId ? video : graph.find(node => node['@type'] === 'TVSeries' || node['@type'] === 'Movie')
  const title = text(entry?.name)
  const description = text(entry?.description)
  const content = (videoId ? description.split('视频内容简介:').at(-1) : description)?.trim()
  const id = videoId || showId
  if (!id || !title || !content) throw new Error('Youku video description is unavailable')
  return [{ id, title, url: requested.href, content }]
}

const youkuFollowing: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Youku requires a platform window')
  await page.goto(YOUKU + '/ku/usc/fav')
  const panel = '.playlist [role="tabpanel"][aria-hidden="false"]'
  await page.wait({ selector: panel })
  const signedIn = await page.evaluate(() => {
    const data: unknown = Reflect.get(window, '__INITIAL_DATA__')
    return data && typeof data === 'object' && 'userInfo' in data ? !!data.userInfo : null
  })
  if (signedIn === false) throw new FeedAuthRequiredError()
  if (signedIn !== true) throw new Error('Youku account could not be verified')
  await page.wait({ selector: panel + ' a[href*="v.youku.com/"]' })
  const state: unknown = await page.evaluate((selector) => {
    if (location.origin !== 'https://www.youku.com' || location.pathname !== '/ku/usc/fav') return null
    const data: unknown = Reflect.get(window, '__INITIAL_DATA__')
    if (!data || typeof data !== 'object' || !('userInfo' in data)) return null
    if (!data.userInfo) return { signedIn: false }
    const selected = document.querySelector('.playlist [role="tab"][aria-selected="true"]')
    if (selected?.textContent.trim() !== '在追') return null
    return {
      signedIn: true,
      items: [...document.querySelectorAll<HTMLAnchorElement>(selector + ' a[href]')].slice(0, 100).map(a => ({
        title: a.title || a.textContent.trim() || a.querySelector('img')?.alt,
        url: a.href,
      })),
    }
  }, panel)
  const result = record(state)
  if (result.signedIn === false) throw new FeedAuthRequiredError()
  if (result.signedIn !== true) throw new Error('Youku account could not be verified')
  const items = rows(list(result.items, 'Youku tracked shows'), (value) => {
    const item = record(value)
    const title = text(item.title)
    const url = videoUrl(item.url, ['v.youku.com'])
    const id = url?.pathname === '/video' && (url.searchParams.get('s') || url.searchParams.get('vid'))
    if (!id || !/^[a-zA-Z0-9+/=]{8,80}$/.test(id) || !title) return undefined
    const clean = new URL('/video', 'https://v.youku.com')
    clean.searchParams.set(url.searchParams.has('s') ? 's' : 'vid', id)
    return { id, title, url: clean.href }
  }, 'Youku tracked shows')
  if (!items.length) throw new Error('Youku tracked shows are not available in the rendered list')
  return items
}

function videoUrl(value: unknown, hosts: readonly string[]): URL | undefined {
  const href = text(value)
  const absolute = href.startsWith('//') ? 'https:' + href : href.replace(/^http:/, 'https:')
  if (!URL.canParse(absolute)) return undefined
  const url = new URL(absolute)
  if (url.protocol === 'https:' && !url.port && !url.username && !url.password && hosts.includes(url.hostname)) return url
}

function tencentStream(view: 'following' | 'history'): LocalFeedReader {
  return async ({ page }) => {
    const following = view === 'following'
    const payload = await capture(page, {
      origin: 'https://pbaccess.video.qq.com',
      path: following ? '/trpc.video_shortinfra.user_follow_page.UserFollowPageService/GetUserFollowPage'
        : '/trpc.video_history.interface_server.InterfaceService/GetList',
      method: 'POST',
    }, go(TENCENT_VIDEO + (following ? '/biu/u/subscribe' : '/biu/u/history')), async active =>
      active.evaluate(() => location.origin === 'https://v.qq.com' && !!document.querySelector('#mod_notlogin_pop')
        && document.querySelector('#mod_head_notice_trigger')?.classList.contains('none') === true))
    if (payload.ret !== 0 && payload.code !== 0) throw new Error('Tencent Video rejected the account request')
    const data = record(payload.data)
    const videos = following
      ? list(data.follower_video_list, 'Tencent Video followed creators').flatMap(value => list(record(value).video_infos, 'Tencent Video creator updates'))
      : list(data.msgs, 'Tencent Video viewing history')
    return rows(videos, (value) => {
      const item = record(value)
      const message = following ? item : record(item.msg)
      const poster = following ? item : record(item.poster)
      const id = text(message.vid)
      const title = text(poster.series_title) || text(poster.title)
      if (!/^[A-Za-z0-9]{8,32}$/.test(id) || !title) return undefined
      const cover = text(message.cid)
      const path = /^[A-Za-z0-9]{8,32}$/.test(cover) ? '/x/cover/' + cover + '/' + id + '.html' : '/x/page/' + id + '.html'
      return { id, title, url: TENCENT_VIDEO + path, publishedAt: following ? date(message.upload_time, 1000) : undefined }
    }, 'Tencent Video account videos')
  }
}

const tencentSearch: LocalFeedReader = async ({ page, args }) => {
  const query = inputValue(args.query, QUERY)
  const url = new URL('/x/search/', TENCENT_VIDEO)
  url.searchParams.set('q', query)
  const payload = await capture(page, {
    origin: 'https://pbaccess.video.qq.com',
    path: '/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch',
    method: 'POST',
  }, go(url.href))
  const data = record(payload.data)
  const direct = record(data.normalList)
  if (payload.ret !== 0 || data.errcode !== 0 || direct.errcode !== 0) {
    throw new Error('Tencent Video rejected the search request')
  }
  return rows(list(direct.itemList, 'Tencent Video search'), (value) => {
    const entry = record(value)
    const id = text(record(entry.doc).id)
    const video = record(entry.videoInfo)
    const title = text(video.title).replace(/<\/?em>/g, '').replace(/\u200b/g, '').trim()
    if (!id || !title) return undefined
    const kind = video.coverDoc && /^[a-z0-9]{15}$/.test(id) ? 'cover'
      : video.videoDoc && /^[a-z0-9]{11}$/.test(id) ? 'page' : undefined
    if (!kind) return undefined
    const description = text(video.descrip).replace(/<\/?em>/g, '').trim()
    return {
      id, title, url: TENCENT_VIDEO + '/x/' + kind + '/' + id + '.html',
      summary: description.slice(0, 512) || undefined,
    }
  }, 'Tencent Video search')
}

function sohuStream(view: 'following' | 'creator'): LocalFeedReader {
  return async ({ page, args, sessionFetch }) => {
    const following = view === 'following'
    const author = following ? undefined : inputValue(args.creator, DECIMAL)
    const path = author === undefined ? '/s/follow/index.html' : '/s/follow/authorHome.html?uid=' + author + '#/'
    const payload = await capture(page, {
      origin: 'https://hd-pc.my.tv.sohu.com',
      path: following ? '/feed/public/pc/v1/subscription/list' : '/feed/public/pc/v1/home/list',
      method: 'GET',
    }, async (active) => {
      await active.goto(SOHU + path)
      if (following) {
        const account = await json(sessionFetch, SOHU_ACCOUNT + '/user/a/profile/currinfo.do?appid=1074', 'Sohu account', { headers: JSON_HEADERS })
        if (account.status === -1) throw new FeedAuthRequiredError()
        if (account.status !== 1 || !decimal(record(account.data).id)) throw new Error('Sohu account could not be verified')
      }
    })
    if (payload.status !== 200) throw new Error('Sohu rejected the feed request')
    const entries = list(record(payload.data).feeds, 'Sohu feed')
    return rows(entries, (value) => {
      const item = record(value)
      const content = record(item.content)
      const video = record(content.content_video)
      const id = decimal(video.vid)
      const title = text(video.video_name)
      if (author && decimal(video.user_id) !== author) return undefined
      if (!id || !title) return undefined
      const supplied = videoUrl(video.original_video_url ?? video.playLink, ['tv.sohu.com', 'my.tv.sohu.com', 'm.tv.sohu.com'])
      if (supplied) {
        supplied.search = ''
        supplied.hash = ''
      }
      return { id, title, url: supplied?.href ?? 'https://m.tv.sohu.com/v' + id + '.shtml', publishedAt: date(video.publishTime, 1) }
    }, 'Sohu videos')
  }
}

const sohuRank: LocalFeedReader = async ({ fetch }) => {
  const payload = await json(fetch, SOHU_API + '/v4/rank/pc/video/labelPage.json?rankFileId=694&pageSize=10', 'Sohu daily comment chart')
  if (payload.status !== 200) throw new Error('Sohu rejected the chart request')
  const data = record(payload.data)
  const chart = record(data.customRankPageVo)
  const tabs = list(chart.tabInfoVos, 'Sohu chart')
  if (!tabs.some((value) => {
    const tab = record(value)
    return tab.rankFileId === chart.rankFeildId && tab.rankFileName === '评论日榜'
  })) throw new Error('Sohu daily comment chart is unavailable')
  return rows(list(data.rankContext, 'Sohu ranked videos'), (value) => {
    const item = record(value)
    const id = decimal(item.contentId)
    const title = text(item.name)
    const url = videoUrl(item.actionUrl, ['tv.sohu.com', 'my.tv.sohu.com', 'm.tv.sohu.com'])
    if (!id || !title || !url || item.contentType !== 1) return undefined
    url.search = ''
    url.hash = ''
    return { id, title, url: url.href }
  }, 'Sohu ranked videos')
}

const acfunSearch: LocalFeedReader = async ({ page, args }) => {
  const query = inputValue(args.query, QUERY)
  if (!page) throw new Error('AcFun requires a platform window')
  const url = new URL('/search', ACFUN)
  url.searchParams.set('keyword', query)
  await page.goto(url.href)
  await page.wait({ selector: '.video-list[data-empty]' })
  const result: unknown = await page.evaluate(() => {
    if (location.origin !== 'https://www.acfun.cn' || location.pathname !== '/search') return null
    const list = document.querySelector('.video-list[data-empty]')
    return {
      count: list?.getAttribute('data-empty'),
      rows: [...list?.querySelectorAll('.search-video[data-exposure-log]') ?? []].slice(0, 100).map((node) => {
        const link = node.querySelector<HTMLAnchorElement>('a[href^="/v/ac"]')
        const data = node.getAttribute('data-exposure-log')
        const exposure: unknown = data ? JSON.parse(data) : null
        return { url: link?.href, title: exposure && typeof exposure === 'object' && 'title' in exposure ? exposure.title : null }
      }),
    }
  })
  const state = record(result)
  const items = rows(list(state.rows, 'AcFun search'), (value) => {
    const item = record(value)
    const url = videoUrl(item.url, ['www.acfun.cn'])
    const id = url?.pathname.match(/^\/v\/ac([1-9][0-9]*)$/)?.[1]
    const title = text(item.title)
    return id && title ? { id, title, url: ACFUN + '/v/ac' + id } : undefined
  }, 'AcFun search')
  if (!items.length && state.count !== '0') throw new Error('AcFun search results are unavailable')
  return items
}

function iqiyiStream(view: 'following' | 'history'): LocalFeedReader {
  return async ({ page }) => {
    const following = view === 'following'
    const payload = await capture(page, {
      origin: 'https://mesh.if.iqiyi.com',
      path: following ? '/tvg/my/lw/my_sf_follow' : '/tvg/my/lw/v2/play_history',
      method: 'GET',
      ...(!following && { matches: (url: URL) => url.searchParams.get('only_long') !== '2' }),
    }, go(IQIYI + '/u/record?tab_id=' + (following ? 'zaizhui' : 'lishi')), async active =>
      active.evaluate(() => location.origin === 'https://www.iqiyi.com'
        && !!document.querySelector('[data-ai-entity^="个人中心未登录空态,"]')))
    if (payload.status_code !== 0) throw new Error('iQiyi rejected the account request')
    const data = record(payload.data)
    const items = list(following ? data.data ?? payload.data : data.records, 'iQiyi account videos')
    return rows(items, (value) => {
      const item = record(value)
      const url = videoUrl(item.page_url ?? item.videoLink, ['www.iqiyi.com', 'iqiyi.com'])
      const title = text(item.album_name ?? item.title)
      const id = url?.pathname.match(/^\/v_([a-zA-Z0-9]+)\.html$/)?.[1]
      if (!id || !title) return undefined
      return { id, title, url: IQIYI + '/v_' + id + '.html', summary: text(item.brief).slice(0, 512) || undefined }
    }, 'iQiyi account videos')
  }
}

const baijiaCreator: LocalFeedReader = async ({ page, args }) => {
  const author = inputValue(args.creator, DECIMAL)
  if (!page) throw new Error('Baijiahao requires a platform window')
  await page.goto(BAIJIAHAO + '/u?app_id=' + author)
  const selector = 'div[status="publish"][type="news"][shoubai_c_articleid][url^="https://baijiahao.baidu.com/s?id="]'
  await page.wait({ selector })
  const result: unknown = await page.evaluate(({ selector, author }) => {
    const url = new URL(location.href)
    if (!['https://baijiahao.baidu.com', 'https://author.baidu.com'].includes(url.origin)
      || !['/u', '/home'].includes(url.pathname) || url.searchParams.get('app_id') !== author) return null
    return [...document.querySelectorAll(selector)].slice(0, 100).map(element => ({
      id: element.getAttribute('shoubai_c_articleid'),
      title: element.getAttribute('title'),
      url: element.getAttribute('url'),
      publishedAt: element.getAttribute('publish_at'),
    }))
  }, { selector, author })
  const items = rows(list(result, 'Baijiahao author articles'), (value) => {
    const item = record(value)
    const id = decimal(item.id)
    const title = text(item.title)
    const url = videoUrl(item.url, ['baijiahao.baidu.com'])
    if (!id || !title || url?.pathname !== '/s' || url.searchParams.get('id') !== id) return undefined
    return { id, title, url: BAIJIAHAO + '/s?id=' + id, publishedAt: date(item.publishedAt, 1000) }
  }, 'Baijiahao author articles')
  if (!items.length) throw new Error('Baijiahao did not return any author articles')
  return items
}

const baijiaArticlePattern = 'https://baijiahao\\.baidu\\.com/s\\?id=' + DECIMAL
const baijiaArticle: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Baijiahao requires a platform window')
  const requested = new URL(inputValue(args.article, baijiaArticlePattern))
  const id = requested.searchParams.get('id')
  await page.goto(requested.href)
  await page.wait({ selector: '[data-testid="article"]' })
  const result: unknown = await page.evaluate((id) => {
    const url = new URL(location.href)
    if (url.origin !== 'https://baijiahao.baidu.com' || url.pathname !== '/s' || url.searchParams.get('id') !== id) return null
    const content = document.querySelector<HTMLElement>('[data-testid="article"]')?.innerText
    return { title: document.title, content: content?.slice(0, 100000), truncated: (content?.length ?? 0) > 100000 }
  }, id)
  const title = text(record(result).title)
  const content = text(record(result).content)
  if (!id || !title || !content) throw new Error('Baijiahao article text is unavailable')
  return [{ id, title, url: requested.href, content: { text: content, format: 'text', ...(record(result).truncated === true && { truncated: true }) } }]
}

function yangshipinItem(value: unknown): Row | undefined {
  const item = record(value)
  const id = text(item.target)
  const title = text(item.title)
  if (!/^[a-zA-Z0-9]{4,30}$/.test(id) || !title) return undefined
  const action = item.action
  if (action !== '1' && action !== '2' && action !== '3' && action !== '4') return undefined
  const url = new URL(action === '4' ? '/live/detail' : '/video/home', YANGSHIPIN)
  url.searchParams.set(action === '4' ? 'pid' : action === '1' ? 'vid' : 'cid', id)
  const episode = text(item.episode)
  if ((action === '2' || action === '3') && /^[a-zA-Z0-9]{4,30}$/.test(episode)) url.searchParams.set('vid', episode)
  return { id: url.href, title, url: url.href, summary: text(item.summary).slice(0, 512) || undefined }
}

function yangshipinHome(view: 'recommendations' | 'popular'): LocalFeedReader {
  return async ({ page }) => {
    if (!page) throw new Error('Yangshipin requires a platform window')
    await page.goto(YANGSHIPIN + '/')
    await page.wait({ selector: '.public .actComWidth-main' })
    const result: unknown = await page.evaluate((viewName) => {
      if (location.origin !== 'https://www.yangshipin.cn' || !['/', '/index.html'].includes(location.pathname)) return null
      const object = (value: unknown): Record<string, unknown> =>
        value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
      const popular = viewName === 'popular'
      const modules = [...document.querySelectorAll('.public')].slice(0, 60).flatMap((element) => {
        const component = object(Reflect.get(element, '__vue__'))
        const props = object(component.$props)
        const data = object(props.sourceData)
        if (props.tab !== 'PG00000022' || !Array.isArray(data.dataList)) return []
        if (popular ? data.title !== '热门视频' : data.title === '热门视频') return []
        const entries: readonly unknown[] = data.dataList
        return entries.slice(0, 30).map((entry) => {
          if (!entry || typeof entry !== 'object') return null
          const item = object(entry)
          const action = object(item.action)
          return { action: action.actionType, target: action.targetId, episode: action.secondId,
            title: item.title, summary: item.subTitle }
        })
      })
      return modules.slice(0, 300)
    }, view)
    const items = rows(list(result, 'Yangshipin home'), yangshipinItem, 'Yangshipin home')
    if (!items.length) throw new Error('Yangshipin home section is unavailable')
    return items
  }
}

const yangshipinSearch: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Yangshipin requires a platform window')
  const query = inputValue(args.query, QUERY)
  const url = new URL('/search/result', YANGSHIPIN)
  url.searchParams.set('query', query)
  await page.goto(url.href)
  await page.wait({ selector: '.search-result-l .searchA, .search-result-l .searchB, .search-result-l .searchE' })
  const result: unknown = await page.evaluate((query) => {
    const url = new URL(location.href)
    if (url.origin !== 'https://www.yangshipin.cn' || url.pathname !== '/search/result'
      || url.searchParams.get('query') !== query) return null
    const object = (value: unknown): Record<string, unknown> =>
      value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    const element = document.querySelector('.search.searchMinHeight')
    const component = object(element && Reflect.get(element, '__vue__'))
    const data = object(component.$data)
    if (object(component.$options).name !== 'search-result' || data.key !== query || data.loading !== false
      || data.page !== 2 || !Array.isArray(data.list)) return null
    const groups: readonly unknown[] = data.list
    return groups.slice(0, 8).flatMap((group) => {
      if (!group || typeof group !== 'object' || !('dataType' in group)) return []
      const listKey = group.dataType === 'live' ? 'liveList'
        : group.dataType === 'album' ? 'albumList'
          : group.dataType === 'video' ? 'videoList' : undefined
      const entries: unknown = listKey && Reflect.get(group, listKey)
      if (!Array.isArray(entries)) return []
      const values: readonly unknown[] = entries
      return values.slice(0, 30).map((entry) => {
        const item = object(entry)
        const action = object(item.action)
        return { action: action.actionType, target: action.targetId, episode: action.secondId,
          title: item.title, summary: item.descr }
      })
    })
  }, query)
  const items = rows(list(result, 'Yangshipin search'), yangshipinItem, 'Yangshipin search')
  if (!items.length) throw new Error('Yangshipin search results are unavailable')
  return items
}

function openCliSearch(
  site: string, argument = 'query',
  settings: { title?: string; id?: string; idCapture?: RegExp; publishedAt?: string; limit?: number; account?: typeof loginRequired & Pick<FeedCommand, 'authCookies' | 'authStorage'> } = {},
): FeedCommand {
  const { title, id, idCapture, publishedAt, limit, account } = settings
  return {
    site, name: 'search',
    args: limit === undefined ? {} : { limit },
    input: { kind: 'query', argument, pattern: QUERY },
    ...account,
    fields: { ...(title && { title }), ...(id && { id }), ...(idCapture && { idCapture }), ...(publishedAt && { publishedAt }) },
  }
}

const xhsNoteUrl = /https:\/\/www\.xiaohongshu\.com\/(?:explore|search_result|note)\/([a-fA-F0-9]{24})\/?(?:\?[^#\u0000-\u001f]{1,1900})?/
const xhsNotePattern = xhsNoteUrl.source
const douyinVideoUrl = /https:\/\/www\.douyin\.com\/video\/([0-9]{16,20})\/?/
const zhihuAnswerPath = `https://www\\.zhihu\\.com/(?:question/${DECIMAL}/)?answer/`
const zhihuAnswerUrl = new RegExp(`${zhihuAnswerPath}(${DECIMAL})/?`)
// Articles and questions keep their URL identity because the answer reader cannot read them.
const zhihuSearchIdentity = new RegExp(`(?:${zhihuAnswerPath})?(${DECIMAL}|https://(?:www\\.zhihu\\.com/question|zhuanlan\\.zhihu\\.com/p)/${DECIMAL})/?`)
const readZhihuAnswer: LocalFeedReader = async ({ page, args, sessionFetch }) => {
  const url = inputValue(args.answer, zhihuAnswerUrl.source)
  const id = zhihuAnswerUrl.exec(url)?.[1]
  if (!page || !id) throw new Error('Invalid Zhihu answer selection')
  await page.goto(`${ZHIHU}/answer/${id}`)
  const answer = await json(sessionFetch, `${ZHIHU}/api/v4/answers/${id}?include=content,created_time,question`,
    'Zhihu answer', { headers: JSON_HEADERS }, true)
  const question = record(answer.question)
  const segments = new URL(url).pathname.split('/')
  const title = text(question.title)
  const content = text(answer.content)
  if (decimal(answer.id) !== id || (segments[1] === 'question' && decimal(question.id) !== segments[2]) || !content) {
    throw new Error('Zhihu answer detail identity did not match')
  }
  const publishedAt = date(answer.created_time, 1000)
  return [{ id, url, title: title || id, content: { text: content, format: 'html' }, ...(publishedAt && { publishedAt }) }]
}
const xhsDetail: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Xiaohongshu requires a platform window')
  const input = new URL(inputValue(args.note, xhsNotePattern))
  const id = xhsNoteUrl.exec(input.href)?.[1]
  if (!id) throw new Error('Invalid Xiaohongshu note URL')
  const url = new URL('/explore/' + id, XHS)
  const token = input.searchParams.get('xsec_token')
  if (token && /^[A-Za-z0-9_=-]{1,512}$/.test(token)) {
    url.searchParams.set('xsec_token', token)
    const source = input.searchParams.get('xsec_source')
    if (source && ['pc_search', 'pc_user', 'pc_feed', 'pc_collect', 'pc_history'].includes(source)) url.searchParams.set('xsec_source', source)
    else if (input.pathname.startsWith('/search_result/')) url.searchParams.set('xsec_source', 'pc_search')
  }
  await page.goto(url.href)
  if (await onLogin(XHS, '^/login/?$')(page)) throw new FeedAuthRequiredError()
  await page.wait({ selector: '#noteContainer' })
  const detail: unknown = await page.evaluate((expectedId) => {
    if (location.origin !== 'https://www.xiaohongshu.com' || location.pathname !== '/explore/' + expectedId) return null
    const note = document.querySelector('#noteContainer')
    const title = note?.querySelector('#detail-title')?.textContent.trim()
    const content = note?.querySelector('#detail-desc')?.textContent.trim()
    return { title, content }
  }, id)
  const { title, content } = record(detail)
  if (!text(content)) throw new Error('Xiaohongshu note text is unavailable')
  return [{ id, title: text(title) || text(content).slice(0, 200), content: text(content), url: XHS + '/explore/' + id }]
}

const jikeDetailPattern = 'https://web\\.okjike\\.com/(?:originalPost|repost)/' + JIKE_ID + '/?'
const jikeDetail: LocalFeedReader = async ({ page, args }) => {
  const url = new URL(inputValue(args.post, jikeDetailPattern))
  const [type, id] = url.pathname.split('/').slice(1)
  const path = type === 'originalPost' ? '/1.0/originalPosts/get' : '/1.0/reposts/get'
  const payload = await capture(page, { origin: JIKE_API, path, method: 'GET' }, go(url.href), jikeSignedOut)
  if (payload.success !== true) throw new Error('Jike rejected the post request')
  const post = record(payload.data)
  const row = jikeRow(post)
  const content = [text(post.content), text(record(post.target).content)].filter(Boolean).join('\n\n')
  if (!row || row.id !== id || !content) throw new Error('Jike post text is unavailable')
  return [{ ...row, content }]
}

/** Site-specific browser feeds and item operations. */
export const wave4D01Feeds: readonly OpenCliFeedDescriptor[] = [
  wechatChannelsCreatorFeed,
  defineFeedSource('小红书', XHS, {
    F1: browserCommand(readXiaohongshuRecommendations, xhsAccount),
    F2: browserCommand(readXiaohongshuMutualUpdates, xhsAccount),
    F4: browserCommand(xhsTrending, xhsAccount),
    F5: browserCommand(readXiaohongshuCreator, { ...xhsAccount, input: { kind: 'account', argument: 'id', pattern: '[a-fA-F0-9]{24}' } }),
    F6: browserCommand(readXiaohongshuPersonal, xhsAccount),
  }, {
    search: { flow: 'F1', command: openCliSearch('xiaohongshu', 'query', {
      id: 'url', idCapture: xhsNoteUrl, publishedAt: 'published_at', limit: 20, account: xhsAccount,
    }) },
    detail: { input: 'url', command: browserCommand(xhsDetail, { ...xhsAccount, input: { kind: 'url', argument: 'note', pattern: xhsNotePattern } }) },
  }),
  defineFeedSource('知乎', ZHIHU, {
    F2: browserCommand(zhihuFollowing, zhihuAccount),
    F3: browserCommand(zhihuTopic, { ...zhihuAccount, input: { kind: 'community', argument: 'topic', pattern: DECIMAL } }),
    F4: browserCommand(zhihuHot, { ...zhihuAccount, origin: ZHIHU }),
    F5: {
      ...zhihuAccount, site: 'zhihu', name: 'user-answers', args: { limit: 20 },
      input: { kind: 'account', argument: 'user', pattern: '[A-Za-z0-9_-]{1,96}' },
      fields: { title: 'question', url: 'url', publishedAt: 'created' },
    },
    F6: browserCommand(zhihuLibrary, {
      ...zhihuAccount, origin: ZHIHU, maxRequests: 7, authCookies: { ...zhihuAccount.authCookies, verifyActor: zhihuActor },
    }),
  }, {
    search: { flow: 'F1', command: openCliSearch('zhihu', 'query', { id: 'url', idCapture: zhihuSearchIdentity, account: zhihuAccount }) },
    detail: { input: 'url', command: browserCommand(readZhihuAnswer, {
      ...zhihuAccount, input: { kind: 'url', argument: 'answer', pattern: zhihuAnswerUrl.source },
    }) },
  }),
  defineFeedSource('抖音', DOUYIN, {
    F2: browserCommand(douyinStream('following'), douyinAccount),
    F5: browserCommand(douyinCreator, { ...douyinAccount, input: { kind: 'account', argument: 'sec_uid', pattern: DOUYIN_CREATOR } }),
    F6: browserCommand(douyinStream('history'), douyinAccount),
  }, {
    search: { flow: 'F1', command: openCliSearch('douyin', 'query', {
      title: 'desc', id: 'url', idCapture: douyinVideoUrl, limit: 30, account: douyinAccount,
    }) },
    detail: { input: 'url', command: {
      ...douyinAccount, site: 'douyin', name: 'detail', args: {},
      input: { kind: 'url', argument: 'target', pattern: douyinVideoUrl.source },
      fields: { id: 'aweme_id', title: 'desc', url: 'share_url', publishedAt: 'created', content: 'desc' },
    } },
  }),
  defineFeedSource('快手', KUAISHOU, {
    F2: browserCommand(kuaishouFollowing, kuaishouAccount),
    F5: browserCommand(kuaishouCreator, { ...kuaishouAccount, input: { kind: 'account', argument: 'creator', pattern: KUAISHOU_ID } }),
    F6: browserCommand(kuaishouHistory, { ...kuaishouAccount, networkOrigins: [KUAISHOU], maxRequests: 1 }),
  }, {
    search: { flow: 'F1', command: browserCommand(kuaishouSearch, { ...kuaishouAccount, input: { kind: 'query', argument: 'query', pattern: QUERY } }) },
    detail: { input: 'id', command: browserCommand(kuaishouDetail, {
      ...kuaishouAccount, origin: KUAISHOU + '/brilliant', input: { kind: 'account', argument: 'photo', pattern: KUAISHOU_ID },
    }) },
  }),
  defineFeedSource('即刻', JIKE, {
    F1: browserCommand(jikeStream('explore'), jikeAccount),
    F2: browserCommand(jikeStream('following'), jikeAccount),
    F6: browserCommand(jikeStream('collection'), jikeAccount),
  }, {
    search: { flow: 'F1', command: openCliSearch('jike', 'query', { title: 'content', publishedAt: 'time', limit: 20, account: jikeAccount }) },
    detail: { input: 'url', command: browserCommand(jikeDetail, { ...jikeAccount, input: { kind: 'url', argument: 'post', pattern: jikeDetailPattern } }) },
  }),
  defineFeedSource('微信公众号文章', 'https://weixin.sogou.com', {}, {
    detail: { input: 'url', command: browserCommand(readWechatArticle, {
      ...publicPage, input: { kind: 'url', argument: 'article', pattern: wechatArticleInput },
    }) },
  }),
  defineFeedSource('LOFTER', LOFTER, {
    F2: browserCommand(lofterFollowing, lofterAccount),
  }, { loginUrl: LOFTER + '/front/login' }),
  defineFeedSource('知识星球', ZSXQ, {
    F2: browserCommand(zsxqFollowing, { ...zsxqAccount, origin: ZSXQ, networkOrigins: [ZSXQ_API], maxRequests: 1 }),
    F3: browserCommand(zsxqGroup, {
      ...zsxqAccount, origin: ZSXQ, networkOrigins: [ZSXQ_API], maxRequests: 1,
      input: { kind: 'community', argument: 'group', pattern: DECIMAL },
    }),
    F5: browserCommand(zsxqAuthor, {
      ...zsxqAccount, origin: ZSXQ, networkOrigins: [ZSXQ_API], maxRequests: 3,
      input: { kind: 'account', argument: 'resource', pattern: authorSelector },
    }),
    F6: browserCommand(zsxqFavorites, { ...zsxqAccount, origin: ZSXQ, networkOrigins: [ZSXQ_API], maxRequests: 3 }),
  }, {
    search: { flow: 'F3', command: openCliSearch('zsxq', 'keyword', { id: 'topic_id', publishedAt: 'time', limit: 20, account: zsxqAccount }) },
    detail: { input: 'id', command: browserCommand(zsxqDetail, {
      ...zsxqAccount, origin: ZSXQ, networkOrigins: [ZSXQ_API], maxRequests: 1,
      input: { kind: 'community', argument: 'topic', pattern: DECIMAL },
    }) },
  }),
  defineFeedSource('优酷', YOUKU, {
    F2: browserCommand(youkuFollowing, youkuAccount),
    F4: browserCommand(youkuRank, publicPage),
    F6: browserCommand(youkuHistory, youkuAccount),
  }, {
    loginUrl: `${YOUKU}/ku/usc/index`,
    detail: { input: 'url', command: browserCommand(youkuDetail, {
      ...publicPage, input: { kind: 'url', argument: 'video', pattern: youkuDetailPattern },
    }) },
  }),
  defineFeedSource('腾讯视频', TENCENT_VIDEO, {
    F2: browserCommand(tencentStream('following'), tencentAccount),
    F5: browserCommand(readTencentUpdates, { ...publicPage, input: { kind: 'channel', argument: 'resource', pattern: tencentUpdateInput } }),
    F6: browserCommand(tencentStream('history'), tencentAccount),
  }, {
    loginUrl: TENCENT_VIDEO + '/biu/u/history',
    search: { flow: 'F1', command: browserCommand(tencentSearch, { ...publicPage, input: { kind: 'query', argument: 'query', pattern: QUERY } }) },
    detail: { input: 'url', command: browserCommand(readTencentDetail, {
      ...publicPage, input: { kind: 'url', argument: 'video', pattern: tencentDetailInput },
    }) },
  }),
  defineFeedSource('搜狐视频', SOHU, {
    F2: browserCommand(sohuStream('following'), { ...sohuAccount, networkOrigins: [SOHU_ACCOUNT], maxRequests: 1 }),
    F4: { driver: 'local', browser: false, args: {}, networkOrigins: [SOHU_API], maxRequests: 1, read: sohuRank },
    F5: browserCommand(sohuStream('creator'), { ...publicPage, input: { kind: 'account', argument: 'creator', pattern: DECIMAL } }),
  }, { loginUrl: SOHU + '/s/follow/index.html' }),
  defineFeedSource('央视频', YANGSHIPIN, {
    F1: browserCommand(yangshipinHome('recommendations'), publicPage),
    F4: browserCommand(yangshipinHome('popular'), publicPage),
  }, {
    search: { flow: 'F1', command: browserCommand(yangshipinSearch, {
      ...publicPage, input: { kind: 'query', argument: 'query', pattern: QUERY },
    }) },
    detail: { input: 'url', command: browserCommand(readYangshipinDetail, {
      ...publicPage, input: { kind: 'url', argument: 'video', pattern: yangshipinDetailInput },
    }) },
  }),
  defineFeedSource('爱奇艺', IQIYI, {
    F2: browserCommand(iqiyiStream('following'), iqiyiAccount),
    F5: browserCommand(readIqiyiCreator, { ...publicPage, input: { kind: 'account', argument: 'creator', pattern: DECIMAL } }),
    F6: browserCommand(iqiyiStream('history'), iqiyiAccount),
  }, {
    loginUrl: IQIYI + '/u/record',
    detail: { input: 'id', command: browserCommand(readIqiyiDetail, {
      ...publicPage, input: { kind: 'community', argument: 'video', pattern: iqiyiDetailInput },
    }) },
  }),
  defineFeedSource('百度百家号', BAIJIAHAO, {
    F1: browserCommand(readBaijiahaoRecommendations, { ...publicPage, origin: baiduReaderHome }),
    F2: baijiahaoFollowing,
    F5: browserCommand(baijiaCreator, { ...publicPage, input: { kind: 'account', argument: 'creator', pattern: DECIMAL } }),
  }, {
    loginUrl: baijiahaoLogin,
    detail: { input: 'url', command: browserCommand(baijiaArticle, { ...publicPage, input: { kind: 'url', argument: 'article', pattern: baijiaArticlePattern } }) },
  }),
  defineFeedSource('AcFun', ACFUN, {
    F2: browserCommand(acfunFollowing, { ...acfunAccount, origin: ACFUN, networkOrigins: [ACFUN], maxRequests: 4 }),
  }, {
    search: { flow: 'F1', command: browserCommand(acfunSearch, { ...publicPage, input: { kind: 'query', argument: 'query', pattern: QUERY } }) },
  }),
]
