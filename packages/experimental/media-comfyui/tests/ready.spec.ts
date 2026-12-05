import { expect, it, vi } from 'vitest'
import type { ComfyTransport } from '../src/transport.ts'
import { runWhenComfyuiReady } from './support/ready.ts'

it('retries startup refusals with read-only probes before submitting the workflow once', async () => {
  const transport = vi.fn<ComfyTransport>()
    .mockRejectedValueOnce(new Error('ECONNREFUSED'))
    .mockResolvedValueOnce({ status: 503, body: Buffer.alloc(0) })
    .mockResolvedValueOnce({ status: 200, body: Buffer.from('{}') })
  const guard = new AbortController().signal
  const wait = vi.fn(() => Promise.resolve())
  const close = vi.fn(() => Promise.resolve())
  const run = vi.fn(() => {
    expect(transport).toHaveBeenCalledTimes(3)
    expect(close).toHaveBeenCalledOnce()
    return Promise.resolve('image')
  })
  await expect(runWhenComfyuiReady(() => Promise.resolve({ transport, close }), guard, wait, run)).resolves.toBe('image')
  expect(wait).toHaveBeenCalledTimes(2)
  expect(run).toHaveBeenCalledOnce()
  expect(transport.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ method: 'GET', path: '/system_stats' }, guard]))
})

it('fails on an unexpected readiness status without retrying it', async () => {
  const transport = vi.fn<ComfyTransport>().mockResolvedValue({ status: 401, body: Buffer.alloc(0) })
  const wait = vi.fn(() => Promise.resolve())
  const close = vi.fn(() => Promise.resolve())
  const run = vi.fn()
  const open = () => Promise.resolve({ transport, close })
  await expect(runWhenComfyuiReady(open, new AbortController().signal, wait, run)).rejects.toThrow('HTTP 401')
  expect(wait).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
})
