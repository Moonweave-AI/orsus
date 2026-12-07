/** CCTV-13's published popular news programmes and public programme synopses. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { parse } from 'parse5'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, classText, element, elements, hasClass, text } from './d11-html.ts'

const sourceName = '央视新闻'
const origin = 'https://tv.cctv.com'
const newsChannel = origin + '/cctv13/'

function program(value: string | undefined): { id: string; url: URL } | undefined {
  const url = value && URL.parse(value)
  if (!url || url.origin !== origin || url.username || url.password || url.search || url.hash) return undefined
  const id = /^\/lm\/([a-z0-9]{2,32})\/index\.shtml$/.exec(url.pathname)?.[1]
  return id ? { id, url } : undefined
}

function readPopularPrograms(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const channel = element(page, node => node.tagName === 'meta' && attribute(node, 'property') === 'og:title')
  const modules = [...elements(page)].filter(node => hasClass(node, 'pindao19777_ind08') && classText(node, 'tit_l') === '热门栏目')
  const list = modules.length === 1 && modules[0] && element(modules[0], node => node.tagName === 'ul' && hasClass(node, 'swiper-wrapper'))
  if (!channel || attribute(channel, 'content') !== 'CCTV-13新闻频道节目官网_CCTV节目官网_央视网' || !list) {
    throw new Error('央视新闻热门栏目不可用')
  }
  const cards = [...elements(list)].filter(node => node.tagName === 'li' && hasClass(node, 'swiper-slide') && !hasClass(node, 'morelm'))
  if (!cards.length || cards.length > 20) throw new Error('央视新闻热门栏目列表无效')
  const seen = new Set<string>()
  return cards.map((card) => {
    const titleSection = element(card, node => hasClass(node, 'txt'))
    const imageSection = element(card, node => hasClass(node, 'img'))
    const titleLink = titleSection && element(titleSection, node => node.tagName === 'a')
    const imageLink = imageSection && element(imageSection, node => node.tagName === 'a')
    const title = titleLink && text(titleLink)
    const item = titleLink && program(attribute(titleLink, 'href'))
    if (!item || !imageLink || attribute(imageLink, 'href') !== item.url.href || !title || title.length > 128 || seen.has(item.id)) {
      throw new Error('央视新闻热门栏目条目无效')
    }
    seen.add(item.id)
    return { id: item.id, title, url: item.url.href }
  })
}

/** Collect the official CCTV-13 热门栏目 programme cards in their published order. */
export const cctv13PopularPrograms: FeedRoute = {
  sourceName, flow: 'F4', url: newsChannel, userAgent: DEFAULT_USER_AGENT,
  alternateAddressOnReset: true, parse: readPopularPrograms,
}

/** Return the exact retained programme page's public synopsis. */
export const cctv13PopularProgramDetails: NativeFeedDetailRoute = {
  sourceName, coverage: 'summary', accept: 'text/html', userAgent: DEFAULT_USER_AGENT, alternateAddressOnReset: true,
  resolve(item, flow) {
    const selected = flow === 'F4' ? program(item.url) : undefined
    return selected?.id === item.id ? selected.url : undefined
  },
  parse(body, item) {
    const selected = program(item.url)
    if (!selected || selected.id !== item.id) return undefined
    const page = parse(body)
    const meta = (key: string, value: string) => {
      const field = element(page, node => node.tagName === 'meta' && attribute(node, key) === value)
      return field && attribute(field, 'content')?.trim()
    }
    const title = element(page, node => node.tagName === 'title')
    const expected = item.title + '_CCTV节目官网'
    const synopsis = meta('property', 'og:description')
    const catalog = meta('name', 'catalogs')
    return title && text(title) === expected && meta('property', 'og:title') === expected && meta('name', 'pagetype') === '2'
      && catalog && /^PAGE[A-Za-z0-9]{10,40}$/.test(catalog) && synopsis && meta('name', 'description') === synopsis
      ? { text: synopsis, format: 'text' } : undefined
  },
}
