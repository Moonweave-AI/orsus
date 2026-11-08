/** Read text from a retained first-party WeChat public article URL. */
import type { LocalFeedReader } from '../../feed-descriptor.ts'
import { record, text } from './d01-transport.ts'

const origin = 'https://mp.weixin.qq.com'
const shortPath = /^\/s\/[A-Za-z0-9_-]{8,64}\/?$/
const parameters = {
  __biz: /^[A-Za-z0-9+/_-]{6,40}={0,2}$/,
  mid: /^[1-9][0-9]{0,19}$/,
  idx: /^[1-9][0-9]{0,3}$/,
  sn: /^[a-f0-9]{32}$/,
}

/** The two article URL forms published by WeChat. */
export const wechatArticleInput = 'https://mp\\.weixin\\.qq\\.com/(?:s/[A-Za-z0-9_-]{8,64}/?(?:\\?[^#]{1,1024})?|s\\?[^#]{1,1024})'

function articleUrl(value: unknown): URL | undefined {
  const parsed = URL.parse(text(value))
  if (!parsed || parsed.origin !== origin || parsed.username || parsed.password) return undefined
  if (shortPath.test(parsed.pathname)) return new URL(parsed.pathname.replace(/\/$/, ''), origin)
  if (parsed.pathname !== '/s') return undefined
  const url = new URL('/s', origin)
  for (const [name, pattern] of Object.entries(parameters)) {
    const value = parsed.searchParams.get(name)
    if (!value || !pattern.test(value) || parsed.searchParams.getAll(name).length !== 1) return undefined
    url.searchParams.set(name, value)
  }
  return url
}

/** Read the article body while preserving the retained link identity and rejecting a verification page. */
export const readWechatArticle: LocalFeedReader = async ({ page, args }) => {
  const id = text(args.article)
  const url = articleUrl(id)
  if (!page || !url) throw new Error('A WeChat public article URL is required')
  await page.goto(url.href)
  await page.wait({ selector: '.rich_media_title, #js_verify_page' })
  const state: unknown = await page.evaluate(() => {
    const element = document.querySelector<HTMLElement>('#js_content') ?? document.querySelector<HTMLElement>('#js_image_desc')
    const title = document.querySelector('.rich_media_title')?.textContent.trim()
    const body = element?.innerText.trim()
    return { url: location.href, title, body: body?.slice(0, 100000), truncated: (body?.length ?? 0) > 100000 }
  })
  const result = record(state)
  const title = text(result.title)
  const body = text(result.body)
  if (articleUrl(result.url)?.href !== url.href || !title || !body) throw new Error('WeChat did not return the selected article body')
  return [{ id, title, url: url.href, content: { text: body, format: 'text', ...(result.truncated === true && { truncated: true }) } }]
}
