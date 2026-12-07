/** Fixed Apple News share metadata uses the Host's public-address-pinned transport. */
import type { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import { expect, it, vi } from 'vitest'
import { appleNewsPublicMetadataFetch } from '../src/apple-news-local.ts'

const url = 'https://apple.news/AdFMWrpVxQk2Qp0AP_Is3OA'

it('reads only exact article share pages through the guarded Host provider', async () => {
  const read = vi.fn<HttpFetchProvider['fetch']>().mockResolvedValue({ url, statusCode: 200,
    body: { kind: 'html', content: '<meta property="og:title" content="A saved headline">' }, truncated: false })
  const transport = appleNewsPublicMetadataFetch({ fetch: read }, new AbortController().signal)
  expect(await (await transport(url)).text()).toContain('A saved headline')
  expect(read).toHaveBeenCalledWith({ url }, expect.any(AbortSignal), 'text/html')
  for (const target of ['https://127.0.0.1/private', 'https://apple.news/', url + '?other=1', 'https://other.example/AdFMWrpVxQk2Qp0AP_Is3OA']) {
    await expect(transport(target)).rejects.toThrow('Invalid Apple News share resource')
  }
  await expect(transport(url, { method: 'POST', body: 'ignored' })).rejects.toThrow('Invalid Apple News share resource')
  expect(read).toHaveBeenCalledTimes(1)
})

it('rejects redirected or truncated metadata and preserves upstream failure status', async () => {
  const read = vi.fn<HttpFetchProvider['fetch']>()
    .mockResolvedValueOnce({ url: 'https://publisher.example/article', statusCode: 200, body: { kind: 'html', content: 'different page' }, truncated: false })
    .mockResolvedValueOnce({ url, statusCode: 200, body: { kind: 'html', content: 'partial' }, truncated: true })
    .mockResolvedValueOnce({ url, statusCode: 401, body: { kind: 'text', content: '' }, truncated: false })
  const transport = appleNewsPublicMetadataFetch({ fetch: read }, new AbortController().signal)
  await expect(transport(url)).rejects.toThrow('share metadata unavailable')
  await expect(transport(url)).rejects.toThrow('share metadata unavailable')
  expect((await transport(url)).status).toBe(401)
})
