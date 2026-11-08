/** The signed-in 51CTO Blog Following tab. */
import { defineFeedSource, FeedAuthRequiredError } from '../../feed-descriptor.ts'
import { fixedUrl } from './d02-remote.ts'

const blog = 'https://blog.51cto.com'
const following = `${blog}/nav/following`
const account = 'https://home.51cto.com'
const articlePath = /^\/[a-z0-9_-]{1,80}\/([1-9]\d{0,13})$/i

/** Collect the first page of blog posts from the connected account's native Following tab. */
export const ctoBlogFollowing = defineFeedSource('51CTO', 'https://www.51cto.com', {
  F2: {
    driver: 'local', browser: true, origin: blog, args: {}, networkOrigins: [blog], authentication: 'required',
    authPage: {
      url: `${blog}/`,
      async verifyActor(page) {
        const status = await page.evaluate(() => {
          const signedIn: unknown = Reflect.get(window, 'isLogin')
          const id: unknown = Reflect.get(window, 'userId')
          return { signedIn, id }
        })
        if (status.signedIn === 0) return null
        const id = typeof status.id === 'string' || typeof status.id === 'number' && Number.isSafeInteger(status.id)
          ? String(status.id) : ''
        if (status.signedIn !== 1 || !/^[1-9]\d{0,13}$/.test(id)) throw new Error('51CTO blog account is unavailable')
        return id
      },
    },
    async read({ page }) {
      if (!page) throw new FeedAuthRequiredError()
      await page.goto(following)
      const list = await page.evaluate(() => {
        const feed = document.querySelector('article.aList')
        const declared: unknown = Reflect.get(window, 'cururl')
        return {
          url: location.href,
          declared,
          present: !!feed,
          empty: feed?.querySelector('.noList p')?.textContent.trim() === '暂无文章',
          items: Array.from(feed?.querySelectorAll(':scope > .article-item') ?? [], card => ({
            url: card.querySelector('.titlebox a.item_a')?.getAttribute('href'),
            title: card.querySelector('.titlebox a.item_a h3')?.textContent.trim(),
            summary: card.querySelector('.content')?.textContent.trim(),
          })).slice(0, 30),
        }
      })
      if (fixedUrl(list.url, account)?.pathname === '/index') throw new FeedAuthRequiredError()
      if (list.url !== following || list.declared !== following || !list.present || (!list.items.length && !list.empty)) {
        throw new Error('51CTO followed blog posts are unavailable')
      }
      const seen = new Set<string>()
      return list.items.flatMap((item) => {
        const link = fixedUrl(item.url, blog)
        const id = link && articlePath.exec(link.pathname)?.[1]
        if (!link || !id || !item.title) throw new Error('Invalid 51CTO followed blog post')
        if (seen.has(id)) return []
        seen.add(id)
        return [{ id, title: item.title, url: blog + link.pathname, ...(item.summary && { summary: item.summary }) }]
      })
    },
  },
}, { loginUrl: `${account}/index?from_service=blog&scene=login1&reback=${encodeURIComponent(following)}` })
