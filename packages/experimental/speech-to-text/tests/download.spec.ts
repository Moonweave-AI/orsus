import { TimeoutReason } from '@moonweaveai/orsus-timeout'
import { afterEach, expect, it, vi } from 'vitest'
import { classifyDownloadFailure, orderSourceUrls } from '../src/index.ts'

const origins = ['https://first.example', 'https://second.example']
const asset = 'https://first.example/repo/model.onnx'
const urls = origins.map(origin => `${origin}/repo/model.onnx`)

afterEach(() => { vi.unstubAllGlobals() })

it('classifies nested and aggregate causes without publishing their messages', () => {
  const coded = Object.assign(new Error('private'), { code: 'ENOSPC' })
  expect(classifyDownloadFailure(new TypeError('fetch failed', { cause: new AggregateError([new Error('x'), coded]) })))
    .toEqual({ reason: 'storage', code: 'ENOSPC' })
  expect(classifyDownloadFailure(new TimeoutReason('SPEECH_TEST_TIMEOUT', 1))).toEqual({ reason: 'timeout' })
  expect(classifyDownloadFailure(new DOMException('expired', 'TimeoutError'))).toEqual({ reason: 'timeout' })
  expect(classifyDownloadFailure(new TypeError('fetch failed'))).toEqual({ reason: 'network' })
  expect(classifyDownloadFailure(Object.assign(new Error('x'), { code: 'PRIVATE' }))).toEqual({ reason: 'unknown' })
  expect(classifyDownloadFailure(Object.assign(new Error('x'), { code: 1 }))).toEqual({ reason: 'unknown' })
  const cyclic = new Error('cycle')
  cyclic.cause = cyclic
  expect(classifyDownloadFailure(cyclic)).toEqual({ reason: 'unknown' })
  expect(classifyDownloadFailure('rejection')).toEqual({ reason: 'unknown' })
})

it('puts the responding source first and keeps the others as fallbacks', async () => {
  const cancel = vi.fn(async () => {})
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    ({ ok: url === urls[1], status: url === urls[1] ? 200 : 503, body: { cancel } })))
  expect(await orderSourceUrls(asset, origins, 1000, new AbortController().signal, 'PROBE')).toEqual([urls[1], urls[0]])
  expect(cancel).toHaveBeenCalledTimes(2)
})

it('keeps the configured order when every probe fails', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === urls[0]) throw new Error('offline')
    return { ok: false, status: 404, body: null }
  }))
  expect(await orderSourceUrls(asset, origins, 1000, new AbortController().signal, 'PROBE')).toEqual(urls)
})

it('returns one deduplicated source without a probe and refuses a cancelled preparation', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  expect(await orderSourceUrls(asset, ['https://first.example', 'https://first.example/'], 1000,
    new AbortController().signal, 'PROBE')).toEqual([urls[0]])
  await expect(orderSourceUrls(asset, origins, 1000, AbortSignal.abort(new Error('cancelled')), 'PROBE'))
    .rejects.toThrow('cancelled')
  expect(request).not.toHaveBeenCalled()
})
