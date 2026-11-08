import { describe, expect, it } from 'vitest'
import { parseFeed } from '../src/parse.ts'
import { siteInputs } from '../src/routes/sites.ts'

const cases = [
  ['Discourse站点集群', 'F3', 'https://meta.discourse.org', 'https://meta.discourse.org/latest.rss'],
  ['WordPress自托管站点', 'F5', 'https://hackaday.com/blog/', 'https://hackaday.com/blog/feed/'],
  ['Ghost出版平台', 'F5', 'https://ghost.org/changelog', 'https://ghost.org/changelog/rss/'],
] as const

describe('site-selected feeds', () => {
  it.each(cases)('resolves %s and parses its feed', (name, flow, input, expected) => {
    const adapter = siteInputs.get(name)!
    expect(adapter.flows).toEqual([flow])
    expect(adapter.resolve(input, flow)?.href).toBe(expected)
    expect(adapter.resolve(input, 'F1')).toBeUndefined()
    expect(parseFeed('<rss version="2.0"><channel><item><guid>1</guid><title>Post</title></item></channel></rss>', expected)).toEqual([{ id: '1', title: 'Post' }])
  })

  it.each(cases)('rejects unsafe or ambiguous site URLs for %s', (name, flow) => {
    const adapter = siteInputs.get(name)!
    for (const input of ['http://example.com', 'https://user:pass@example.com', 'https://example.com:8443', 'https://example.com/?q=x', 'https://example.com/#part', 'invalid']) {
      expect(adapter.resolve(input, flow)).toBeUndefined()
    }
  })
})
