/** Developer catalog routes backed by OpenCLI. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

/** Public repository rankings for developer platforms. */
export const batch07Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('魔搭ModelScope', 'https://modelscope.cn', {
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://modelscope.cn'], maxRequests: 1,
      fields: { id: 'url', title: 'title', url: 'url' },
      async read({ fetch }) {
        const response = await fetch('https://modelscope.cn/api/v1/dolphin/models', {
          method: 'PUT', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ PageSize: 20, PageNumber: 1, SortBy: 'GmtModified', Target: '', SingleCriterion: [] }),
        })
        if (!response.ok) throw new Error(`ModelScope returned HTTP ${response.status}`)
        const payload = fields(await response.json())
        const models = fields(fields(payload.Data).Model).Models
        if (payload.Code !== 200 || !Array.isArray(models)) throw new Error('Invalid ModelScope models response')
        return models.flatMap((value) => {
          const model = fields(value)
          if (typeof model.Path !== 'string' || typeof model.Name !== 'string' || !model.Path || !model.Name) return []
          const url = `https://modelscope.cn/models/${encodeURIComponent(model.Path)}/${encodeURIComponent(model.Name)}`
          return [{ url, title: typeof model.ChineseName === 'string' && model.ChineseName ? model.ChineseName : model.Name }]
        })
      },
    },
  }),
  defineFeedSource('Gitee', 'https://gitee.com', {
    F4: { site: 'gitee', name: 'trending', args: { limit: 20 }, fields: { id: 'url', title: 'name', url: 'url' } },
  }),
  defineFeedSource('GitHub中国开发者关注', 'https://github.com', {
    F4: { site: 'github-trending', name: 'repos', authentication: 'anonymous', args: { since: 'daily', limit: 25 }, networkOrigins: ['https://github.com'], maxRequests: 1, fields: { id: 'repo', title: 'repo', url: 'url' } },
  }),
]
