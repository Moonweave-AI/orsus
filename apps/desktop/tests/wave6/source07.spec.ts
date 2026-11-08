import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { wave6Source07Feeds } from '../../src/feed-sources/wave6/source07.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const ORIGIN = 'https://www.skland.com'
const path = '/web/v1/search/hot'

function command() {
  const result = wave6Source07Feeds[0]?.commands.F4
  if (!result || result.driver !== 'local') throw new Error('Missing Skland popular searches')
  return result
}

function response(payload: unknown, overrides: Record<string, unknown> = {}) {
  return {
    captureComplete: true, method: 'GET', url: `https://zonai.skland.com${path}?gameId=999`, responseStatus: 200,
    responseBodyTruncated: false, responseContentType: 'application/json', responsePreview: JSON.stringify(payload),
    ...overrides,
  }
}

function browser(responses: unknown[], opened = true) {
  const startNetworkCapture = vi.fn(async () => true)
  const goto = vi.fn(async () => {})
  const wait = vi.fn(async () => {})
  const evaluate = vi.fn(async (_expression: unknown, _argument?: unknown) => opened)
  const readNetworkCapture = vi.fn().mockResolvedValueOnce(responses).mockResolvedValue([])
  const page = feedPageFixture({ startNetworkCapture, goto, wait, evaluate, readNetworkCapture, sleep: async () => {} })
  return { page, goto, wait, startNetworkCapture, evaluate }
}

describe('Skland popular searches', () => {
  it('uses the native anonymous search control and retains the complete ordered list', async () => {
    const keywords = Array.from({ length: 40 }, (_, index) => `热词${index}`)
    const context = browser([response({ code: 0, data: { list: keywords.map(keyword => ({ keyword, icon: 1 })) } })])
    const fetch = vi.fn<typeof globalThis.fetch>()
    const items = await command().read({ page: context.page, args: {}, fetch })
    expect(items).toEqual(keywords.map(keyword => ({
      id: `keyword:${keyword}`, title: keyword, url: `${ORIGIN}/search?gameId=999&keyword=${encodeURIComponent(keyword)}`,
    })))
    expect(command().authentication).toBe('anonymous')
    expect(context.goto).toHaveBeenCalledWith(`${ORIGIN}/`)
    expect(context.wait).toHaveBeenCalledWith({ selector: 'input.searc-input' })
    expect(context.startNetworkCapture).toHaveBeenCalledWith(path)
    expect(context.evaluate.mock.calls[0]?.[1]).toBe(ORIGIN)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores a different game, provider or incomplete response', async () => {
    const payload = { code: 0, data: { list: [{ keyword: '塔露拉' }] } }
    const context = browser([
      response(payload, { url: `https://zonai.skland.com${path}?gameId=1` }),
      response(payload, { url: `https://other.invalid${path}?gameId=999` }),
      response(payload, { captureComplete: false }),
      response(payload),
    ])
    await expect(command().read({ page: context.page, args: {}, fetch: vi.fn() })).resolves.toEqual([{
      id: 'keyword:塔露拉', title: '塔露拉', url: `${ORIGIN}/search?gameId=999&keyword=${encodeURIComponent('塔露拉')}`,
    }])
  })

  it('fails visibly when the page, response, or keyword cannot be trusted', async () => {
    const read = (responses: unknown[], opened = true) => command().read({ page: browser(responses, opened).page, args: {},
      fetch: vi.fn() })
    await expect(command().read({ page: null, args: {}, fetch: vi.fn() })).rejects.toThrow('response capture is unavailable')
    await expect(read([], false)).rejects.toThrow('search control')
    await expect(read([])).rejects.toThrow('did not return')
    await expect(read([response({ code: 10002 })])).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read([response({ code: 1, data: { list: [] } })])).rejects.toThrow('rejected')
    await expect(read([response({ code: 0, data: {} })])).rejects.toThrow('Invalid Skland popular searches list')
    await expect(read([response({ code: 0, data: { list: [{ keyword: 'bad\u0000term' }] } })])).rejects.toThrow('invalid popular search term')
    await expect(read([response({ code: 0, data: { list: [] } }, { responseBodyTruncated: true })])).rejects.toThrow('Invalid captured JSON')
    await expect(read([response({ code: 0, data: { list: [] } })])).resolves.toEqual([])
  })
})
