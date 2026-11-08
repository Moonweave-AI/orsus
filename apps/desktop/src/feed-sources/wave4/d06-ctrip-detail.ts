/** Full text for the classic Ctrip travel diary and current community note pages. */
import type { LocalFeedReader } from '../../feed-descriptor.ts'

const classicPattern = 'https://you\\.ctrip\\.com/travels/[A-Za-z0-9_-]{1,100}/[1-9][0-9]{0,15}\\.html'
const mobile = 'https://m.ctrip.com'
const communityPath = '/webapp/you/community/detail'
const sharedPath = '/webapp/you/tripshoot/paipai/detail/detail'
const olderVideoPath = '/webapp/you/lvpai-taro/detail'
const notePaths = [communityPath, sharedPath, olderVideoPath]
const numericId = /^[1-9]\d{0,15}$/

/** Allowlisted URL forms for Ctrip travel diaries and community notes, including share links. */
export const ctripArticlePattern = `(?:${classicPattern}|https://m\\.ctrip\\.com(?:${notePaths.join('|')})\\?[^#\\r\\n]{1,1500})`

/** Identify a community note from its current URL or a first-party legacy share URL.
 * @param url - Parsed candidate note URL.
 * @returns The decimal note ID when the route and its article parameter are valid.
 */
export function ctripNoteId(url: URL): string | undefined {
  const id = url.searchParams.get('articleId')
  if (url.origin !== mobile || !notePaths.includes(url.pathname) || url.username || url.password
    || !id || !numericId.test(id) || url.searchParams.getAll('articleId').length !== 1) return undefined
  return id
}

/** Canonical community note link.
 * @param id - Validated decimal Ctrip article ID.
 * @returns The first-party community detail URL.
 */
export function ctripNoteUrl(id: string): string {
  return `${mobile}${communityPath}?articleId=${id}`
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

/** Open one exact Ctrip URL and read its own article body.
 * @param context - Isolated provider page and requested URL.
 * @returns One diary or note, with a stable identifier and its full readable body.
 */
export const readCtripArticle: LocalFeedReader = async ({ page, args }) => {
  const input = text(args.url)
  if (!input || !new RegExp(`^${ctripArticlePattern}$`).test(input)) throw new Error('Invalid Ctrip article URL')
  if (!page) throw new Error('Ctrip article details require the platform browser')
  const selected = new URL(input)
  if (selected.origin === mobile) {
    const id = ctripNoteId(selected)
    if (!id) throw new Error('Invalid Ctrip article URL')
    const url = ctripNoteUrl(id)
    await page.goto(url)
    const result = object(await page.evaluate<unknown>(`(() => {
      if (location.href !== ${JSON.stringify(url)}) return null;
      const data = document.querySelector('script#__NEXT_DATA__')?.textContent;
      const props = data && JSON.parse(data)?.props?.pageProps;
      const note = props?.initialState?.article;
      if (props?.query?.articleId !== ${JSON.stringify(id)} || String(note?.id) !== ${JSON.stringify(id)}) return null;
      return {
        title: note.summary?.title,
        content: typeof note.content === 'string' ? note.content.slice(0, 32001) : null,
        date: note.summary?.publishDisplayTime,
      };
    })()`))
    const title = text(result?.title)
    const content = text(result?.content)
    if (!title || !content) throw new Error('Matching Ctrip community note body was not available')
    if (content.length > 32000) throw new Error('Ctrip community note exceeds the readable body limit')
    const date = text(result?.date)
    return [{ id: `note-${id}`, title, url, content, ...(date && /^\d{4}-\d{2}-\d{2}$/.test(date) && { publishedAt: date }) }]
  }
  await page.goto(input)
  const value = object(await page.evaluate<unknown>(`(() => ({
    url: location.origin + location.pathname,
    title: document.querySelector('h1')?.innerText,
    content: document.querySelector('main .travel-content-wrapper')?.innerText?.slice(0, 32000),
  }))()`))
  const id = /\/([1-9][0-9]*)\.html$/.exec(input)?.[1]
  const title = text(value?.title)
  const content = text(value?.content)
  if (value?.url !== input || !id || !title || !content) throw new Error('Ctrip article body was not available')
  return [{ id, title, url: input, content }]
}
