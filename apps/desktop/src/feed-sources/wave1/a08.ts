/** Desktop session feeds for wave 1 group a08. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const feedUserAgent = 'cantilune/0.0.1 (+https://github.com/deepseek-ai)'

function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function decodeHtml(value: string): string {
  return value.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

/** Public documents that require a request header the host collector does not send. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Naver Blog', 'https://blog.naver.com', {
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://section.blog.naver.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      async read({ fetch }) {
        const response = await fetch('https://section.blog.naver.com/ajax/DirectoryPostList.naver?directorySeq=0&currentPage=1&countPerPage=20', {
          headers: { 'User-Agent': feedUserAgent, Referer: 'https://section.blog.naver.com/' },
        })
        if (!response.ok) throw new Error(`Naver Blog directory returned HTTP ${response.status}`)
        const body = await response.text()
        const start = body.indexOf('{')
        if (start < 0) throw new Error('Invalid Naver Blog directory')
        const result = fields(fields(readJson(body.slice(start), 'Invalid Naver Blog directory')).result)
        if (!Array.isArray(result.postList)) throw new Error('Invalid Naver Blog directory')
        return result.postList.flatMap((value: unknown) => {
          const post = fields(value)
          const title = typeof post.title === 'string' ? post.title.trim() : ''
          if (typeof post.logNo !== 'number' || !Number.isSafeInteger(post.logNo) || !title || typeof post.postUrl !== 'string' || !post.postUrl.startsWith('https://')) return []
          const publishedAt = typeof post.addDate === 'number' && Number.isFinite(post.addDate) ? new Date(post.addDate).toISOString() : undefined
          return [{ id: String(post.logNo), title, url: post.postUrl, ...(publishedAt && { publishedAt }) }]
        })
      },
    },
  }),
  defineFeedSource('Y Combinator Jobs', 'https://www.ycombinator.com', {
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.workatastartup.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      async read({ fetch }) {
        const response = await fetch('https://www.workatastartup.com/jobs', {
          headers: { Accept: 'text/html', 'User-Agent': feedUserAgent },
        })
        if (!response.ok) throw new Error(`Y Combinator jobs returned HTTP ${response.status}`)
        const matched = /data-page="([^"]+)"/.exec(await response.text())
        if (!matched?.[1]) throw new Error('Invalid Y Combinator jobs index')
        const props = fields(fields(readJson(decodeHtml(matched[1]), 'Invalid Y Combinator jobs index')).props)
        if (!Array.isArray(props.jobs)) throw new Error('Invalid Y Combinator jobs index')
        return props.jobs.flatMap((value: unknown) => {
          const job = fields(value)
          const title = typeof job.title === 'string' ? job.title.trim() : ''
          const id = typeof job.id === 'number' && Number.isSafeInteger(job.id) ? String(job.id) : ''
          if (!id || !title || typeof job.companySlug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(job.companySlug)) return []
          const publishedAt = typeof job.companyLastActiveAt === 'string' ? job.companyLastActiveAt : undefined
          return [{ id, title, url: `https://www.ycombinator.com/companies/${job.companySlug}`, ...(publishedAt && { publishedAt }) }]
        })
      },
    },
  }),
]
