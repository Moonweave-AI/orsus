/** AP News reporter profiles and canonical public article reads. */
import { AP_HOME } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { FeedPublicVerificationRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = new URL(AP_HOME).origin
const authorPath = '/author/[a-z0-9]+(?:-[a-z0-9]+)*/?'
const articlePath = '/article/(?:[a-z0-9-]+-)?([a-f0-9]{32})/?'

/** Canonical AP News reporter profile supplied by the subscriber. */
export const apAuthorInput = 'https://apnews\\.com' + authorPath

/** AP News article path with its stable 32-character article ID. */
export const apArticleInput = 'https://apnews\\.com' + articlePath

function readApPage(kind: 'author' | 'article'): LocalFeedReader {
  return async ({ page, args }) => {
    const input = args[kind]
    const selected = typeof input === 'string' && URL.parse(input)
    if (!page || !selected || selected.origin !== origin || selected.username || selected.password
      || selected.search || selected.hash || selected.pathname.length > (kind === 'author' ? 109 : 320)
      || !new RegExp(`^${kind === 'author' ? authorPath : articlePath}$`).test(selected.pathname)) {
      throw new Error('Select an AP News reporter profile or article')
    }
    const target = origin + selected.pathname.replace(/\/$/, '')
    // The article list is ready before the page's advertising requests settle.
    const previous = await page.evaluate((target) => {
      const current = new URL(location.href)
      if (current.origin + current.pathname.replace(/\/$/, '') !== target) {
        setTimeout(() => { location.assign(target) }, 0)
      }
      return location.href
    }, target)
    const read = () => page.evaluate(({ target, articlePath, authorPath, kind, previous }) => {
      const expected = new URL(target)
      const articlePattern = new RegExp(`^${articlePath}$`)
      const article = (value: string | undefined | null) => {
        const url = value && URL.parse(value, target)
        const id = url && articlePattern.exec(url.pathname)?.[1]
        return id && url.origin === expected.origin && !url.username && !url.password
          ? { id, url: url.origin + url.pathname.replace(/\/$/, '') } : undefined
      }
      const current = new URL(location.href)
      const currentPath = current.pathname.replace(/\/$/, '')
      const selectedArticle = kind === 'article' ? article(target) : undefined
      if (document.readyState === 'loading' || (current.href === previous && current.origin + currentPath !== target)) {
        return { status: 'loading' } as const
      }
      if (current.origin !== expected.origin || current.hash
        || (currentPath !== expected.pathname && (!selectedArticle || article(current.href)?.id !== selectedArticle.id))
        || [...current.searchParams.keys()].some(key => !/^__cf_chl_(?:tk|rt_tk|f_tk)$/.test(key))) {
        throw new Error('AP News opened a different page')
      }
      if (document.title.trim() === 'Just a moment...'
        && document.querySelector('script[src^="/cdn-cgi/challenge-platform/"][src*="/orchestrate/chl_page/"]')) {
        return { status: 'verify' } as const
      }
      const meta = (key: string) => document.querySelector(`meta[property="og:${key}"]`)?.getAttribute('content')?.trim()
      const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
      const text = (node: Element | null | undefined) => node?.textContent.replace(/\s+/g, ' ').trim() ?? ''
      if (selectedArticle) {
        const identity = article(canonical)
        const title = meta('title')
        const summary = meta('description')
        if (!identity || identity.id !== selectedArticle.id || article(meta('url'))?.url !== identity.url
          || meta('type') !== 'article' || !title || !summary) throw new Error('AP News article synopsis is unavailable')
        const visible = (node: Element) => {
          if (node.closest('[hidden], [aria-hidden="true"], template, #paywall, .paywall, [data-paywall="true"]')) return false
          for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor)
            if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
          }
          return true
        }
        const story = document.querySelector('main.Page-main bsp-story-page .Page-storyBody')
        const authors = story?.querySelectorAll('.Page-byline .Page-authors a[href]') ?? []
        const authorPattern = new RegExp(`^${authorPath}$`)
        const byline = [...authors].some((link) => {
          const url = URL.parse(link.getAttribute('href') ?? '', expected)
          return url?.origin === expected.origin && !url.username && !url.password && !url.search && !url.hash
            && authorPattern.test(url.pathname) && text(link) && visible(link)
        })
        const body = story?.querySelector(':scope > .RichTextStoryBody.RichTextBody')
        const visibleText = (node: Node): string => {
          if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
          if (!(node instanceof Element) || node.matches('script, style, template') || !visible(node)) return ''
          return [...node.childNodes].map(visibleText).join('')
        }
        const content = byline && body && visible(body)
          ? [...body.children].filter(node => node.matches('p, h2, h3, blockquote, ul, ol'))
            .map(node => visibleText(node).trim()).filter(Boolean).join('\n\n') : ''
        return { status: 'ok', items: [{ ...identity, title, summary, ...(content && { content }) }] } as const
      }
      if (canonical !== target || meta('url') !== target || meta('type') !== 'profile'
        || !meta('title') || text(document.querySelector('h1.AuthorLead-name')) !== meta('title')) {
        throw new Error('AP News reporter profile is unavailable')
      }
      const form = document.querySelector('main.Page-main .AuthorPage-related-content form.SearchResultsModule-form')
      const input = form?.querySelector('input[name="q"][placeholder="Search for more articles by this reporter..."]')
      const cards = form?.querySelectorAll('.SearchResultsModule-ajaxContent bsp-list-loadmore.PageListStandardD > .PageList-items > .PageList-items-item > .PagePromo')
      if (!input || !cards?.length || cards.length > 30) throw new Error('AP News reporter articles are unavailable')
      const seen = new Set<string>()
      const items = [...cards].flatMap((card) => {
        const link = card.querySelector('bsp-custom-headline a[href]')
        const identity = article(link?.getAttribute('href'))
        if (!identity) return []
        const title = text(link?.querySelector('.PagePromoContentIcons-text'))
        if (!title || title.length > 512) throw new Error('Invalid AP News reporter article')
        if (seen.has(identity.id)) return []
        seen.add(identity.id)
        const excerpt = card.querySelector('.PagePromo-description a[href]')
        const summary = article(excerpt?.getAttribute('href'))?.id === identity.id ? text(excerpt) : ''
        return [{ ...identity, title, ...(summary && { summary }) }]
      })
      if (!items.length) throw new Error('AP News reporter articles are unavailable')
      return { status: 'ok', items } as const
    }, { target, articlePath, authorPath, kind, previous })
    let result = await read()
    for (let attempt = 0; attempt < 12 && result.status !== 'ok'; attempt++) {
      await page.sleep(0.5)
      result = await read()
    }
    if (result.status === 'verify') throw new FeedPublicVerificationRequiredError()
    if (result.status !== 'ok') throw new Error('AP News page is unavailable')
    return result.items
  }
}

/** Collect the selected reporter's public article cards in publisher order. */
export const readApAuthor = readApPage('author')

/** Read the selected article's visible bylined story or its public share synopsis. */
export const readApArticle = readApPage('article')
