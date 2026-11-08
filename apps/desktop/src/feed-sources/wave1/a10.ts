/** Desktop session feeds for wave 1 group a10. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { socialSession } from '../global-social-session.ts'

const remoteXmlEntities = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]])

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function taggedText(block: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>(?:\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))\\s*</${name}>`).exec(block)
  const text = (match?.[1]
    ?? match?.[2]?.replace(/&(amp|lt|gt|quot|apos);/g, (value, key: string) => remoteXmlEntities.get(key) ?? value))?.trim()
  return text || undefined
}

function remoteJobLink(block: string): string | undefined {
  const url = taggedText(block, 'link') ?? taggedText(block, 'guid')
  return url && /^https:\/\/weworkremotely\.com\/remote-jobs\/[a-z0-9-]+$/.test(url) ? url : undefined
}

function readRemoteJobs(xml: string): { id: string; title: string; url: string; publishedAt?: string; content?: string }[] {
  const start = xml.trimStart()
  if (!start.startsWith('<?xml') && !start.startsWith('<rss')) throw new Error('Invalid We Work Remotely feed')
  if (!start.includes('<item>')) throw new Error('Invalid We Work Remotely feed')
  return start.split('<item>').slice(1).flatMap((part) => {
    const block = part.split('</item>')[0] ?? ''
    const title = taggedText(block, 'title')?.replace(/\s+/g, ' ')
    const url = remoteJobLink(block)
    if (!title || !url) return []
    const publishedAt = taggedText(block, 'pubDate')
    const content = taggedText(block, 'description')
    return [{ id: url, title, url, ...(publishedAt && { publishedAt }), ...(content && { content }) }]
  })
}

/** Desktop flow commands for this group. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('We Work Remotely', 'https://weworkremotely.com', {
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://weworkremotely.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt', content: 'content', contentFormat: 'html' },
      async read({ fetch }) {
        const response = await fetch('https://weworkremotely.com/remote-jobs.rss')
        if (!response.ok) throw new Error(`We Work Remotely returned HTTP ${response.status}`)
        return readRemoteJobs(await response.text())
      },
    },
  }),
  defineFeedSource('魔搭ModelScope', 'https://modelscope.cn', {
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://modelscope.cn'], maxRequests: 1,
      fields: { id: 'url', title: 'title', url: 'url' },
      async read({ fetch }) {
        const response = await fetch('https://modelscope.cn/api/v1/dolphin/models', {
          method: 'PUT', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ PageSize: 20, PageNumber: 1, SortBy: 'Default', Target: '', SingleCriterion: [] }),
        })
        if (!response.ok) throw new Error(`ModelScope returned HTTP ${response.status}`)
        const payload = record(await response.json())
        const models = record(record(payload.Data).Model).Models
        if (payload.Code !== 200 || !Array.isArray(models)) throw new Error('Invalid ModelScope models response')
        return models.flatMap((value) => {
          const model = record(value)
          if (typeof model.Path !== 'string' || typeof model.Name !== 'string' || !model.Path || !model.Name) return []
          const url = `https://modelscope.cn/models/${encodeURIComponent(model.Path)}/${encodeURIComponent(model.Name)}`
          const title = typeof model.ChineseName === 'string' && model.ChineseName ? model.ChineseName : model.Name
          return [{ url, title }]
        })
      },
    },
  }),
  defineFeedSource('Instagram', 'https://www.instagram.com', {
    F1: { site: 'instagram', name: 'explore', args: { limit: 20 }, ...socialSession.instagram, fields: { id: 'rank', title: 'caption' } },
    F2: { site: 'instagram', name: 'following', args: { limit: 20 }, input: { kind: 'account', argument: 'username', pattern: '[A-Za-z0-9._]{1,30}' }, fields: { id: 'username', title: 'name' } },
    F5: { site: 'instagram', name: 'user', args: { limit: 20 }, input: { kind: 'account', argument: 'username', pattern: '[A-Za-z0-9._]{1,30}' }, fields: { id: 'index', title: 'caption', publishedAt: 'date' } },
    F6: { site: 'instagram', name: 'saved', args: { limit: 20 }, ...socialSession.instagram, fields: { id: 'index', title: 'caption' } },
  }),
  defineFeedSource('Reddit', 'https://www.reddit.com', {
    F2: { site: 'reddit', name: 'subscribed', args: { limit: 20 }, fields: { id: 'id', title: 'title', url: 'url' } },
    F6: { site: 'reddit', name: 'saved', args: { limit: 20 }, ...socialSession.reddit, fields: { title: 'title', url: 'url' } },
  }),
  defineFeedSource('X Twitter', 'https://x.com', {
    F3: { site: 'twitter', name: 'list-tweets', args: { limit: 20 }, ...socialSession.twitter, input: { kind: 'query', argument: 'listId', pattern: '[0-9]{1,20}' }, fields: { title: 'text', url: 'url', publishedAt: 'created_at' } },
    F5: { site: 'twitter', name: 'tweets', args: { limit: 20 }, ...socialSession.twitter, input: { kind: 'account', argument: 'username', pattern: '[A-Za-z0-9_]{1,15}' }, fields: { title: 'text', url: 'url', publishedAt: 'created_at' } },
  }),
]
