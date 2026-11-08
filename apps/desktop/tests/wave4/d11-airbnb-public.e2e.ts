import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { airbnbConsumerFeeds } from '../../src/feed-sources/wave4/d11-airbnb.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

describe('Airbnb public host listings', () => {
  it('reads the selected public host profile', async () => {
    const command = airbnbConsumerFeeds.commands.F5
    if (command?.driver !== 'local') throw new Error('Missing Airbnb host reader')
    let dom: JSDOM | undefined
    const page = feedPageFixture({
      goto: async (url: string) => {
        const response = await fetch(url)
        if (!response.ok) throw new Error(`Airbnb returned HTTP ${response.status}`)
        dom = new JSDOM(await response.text(), { url: response.url, runScripts: 'outside-only' })
      },
      evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) => {
        if (!dom) throw new Error('Missing host page')
        return dom.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`)
      },
    })
    try {
      const rows = await command.read({ page, args: { host: '143747543' }, fetch: vi.fn<typeof fetch>() })
      expect(Array.isArray(rows)).toBe(true)
      const urlMatcher: unknown = expect.stringMatching(/^https:\/\/www\.airbnb\.com\/rooms\/[1-9]\d*$/)
      expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ url: urlMatcher, summary: 'Host 143747543 · public listing' })]))
    } finally {
      dom?.window.close()
    }
  })
})
