import { describe, expect, it } from 'vitest'
import { feeds } from '../../src/feed-sources/wave2/b09.ts'

describe('b09 desktop flows', () => {
  it('reuses the existing origin and adds only missing read commands', () => {
    expect(feeds.map(source => ({
      sourceName: source.sourceName,
      origin: source.origin,
      commands: Object.entries(source.commands).flatMap(([flow, command]) => command.driver === 'local' ? [] : [`${flow} ${command.site}/${command.name}${command.input ? ` ${command.input.argument}` : ''}`]),
    }))).toEqual([
      { sourceName: '即刻', origin: 'https://web.okjike.com', commands: ['F3 jike/topic id', 'F5 jike/user username'] },
      { sourceName: '知乎', origin: 'https://www.zhihu.com', commands: ['F2 zhihu/following user', 'F6 zhihu/collections'] },
      { sourceName: '雪球', origin: 'https://xueqiu.com', commands: ['F1 xueqiu/hot'] },
      { sourceName: 'LinkedIn', origin: 'https://www.linkedin.com', commands: ['F2 linkedin/connections', 'F5 linkedin/posts profile-url'] },
      { sourceName: 'TikTok', origin: 'https://www.tiktok.com', commands: ['F2 tiktok/following', 'F5 tiktok/user username'] },
    ])
  })
})
