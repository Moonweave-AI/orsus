import { expect, it } from 'vitest'
import { feeds } from '../../src/feed-sources/wave2/b07.ts'

it('reads an Autohome brand section through the bundled command', () => {
  expect(feeds.map(source => source.sourceName)).toEqual(['汽车之家'])
  expect(feeds[0]?.origin).toBe('https://www.autohome.com.cn')
  expect(feeds[0]?.commands.F1).toBeUndefined()
  expect(feeds[0]?.commands.F4).toBeUndefined()
  expect(feeds[0]?.commands.F5).toBeUndefined()
  const brand = feeds[0]?.commands.F3
  if (!brand || brand.driver === 'local') throw new Error('missing autohome brand')
  expect(brand).toMatchObject({
    site: 'autohome', name: 'brand', args: { limit: 20 },
    input: { kind: 'query', argument: 'brand', pattern: '[A-Za-z\\u4e00-\\u9fff][A-Za-z0-9\\u4e00-\\u9fff·]{0,16}' },
    fields: { id: 'series_id', title: 'name', url: 'url' },
  })
})
