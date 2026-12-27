/** The page follows the graph through forwarded events and one short read per change. */
import { Context } from '@moonweaveai/cordis'
import type { ClientModuleLoader } from '@moonweaveai/orsus-client-modules/client'
import { expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

interface Options {
  interactions?: 'answer' | 'passive'
  connected?: boolean
  fetch?: ((input: string, init: RequestInit) => Promise<Response>) | null
}

async function mount(options: Options = {}) {
  const ctx = new Context()
  const sync = vi.fn(async (_graph: unknown) => {})
  const reload = vi.fn(async () => {})
  const fetch = options.fetch === undefined
    ? vi.fn(async () => Response.json({ rev: 'r' }))
    : options.fetch
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const eventSource = vi.fn()
  vi.stubGlobal('EventSource', eventSource)
  ctx.provide('modules', { entries: { sync, reload } } as unknown as ClientModuleLoader)
  ctx.provide('connection', {
    interactions: options.interactions ?? 'answer',
    generation: { getSnapshot: () => options.connected === true ? {} : undefined },
    ...fetch === null ? {} : { http: { fetch } },
  } as never)
  ctx.provide('remote', {
    $on: (event: string, listener: (...args: unknown[]) => void) => {
      listeners.set(event, listener)
      return () => {}
    },
  } as never)
  const errors = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  const fiber = ctx.plugin({ apply, inject })
  await fiber.await()
  return { ctx, fiber, sync, reload, fetch, listeners, errors, eventSource }
}

it('reads the graph after each connection and change, and reloads rebuilt bundles, holding no request open', async () => {
  const page = await mount()
  expect(page.fetch).not.toHaveBeenCalled()
  page.ctx.emit('connection/reset')
  await vi.waitFor(() => { expect(page.sync).toHaveBeenCalledWith({ rev: 'r' }) })
  expect(page.fetch).toHaveBeenCalledWith('api/plugins/graph', expect.objectContaining({ method: 'GET' }))
  page.listeners.get('client-hmr/graph-changed')!()
  await vi.waitFor(() => { expect(page.sync).toHaveBeenCalledTimes(2) })
  page.listeners.get('client-hmr/rebuilt')!('a', 'r1')
  expect(page.reload).toHaveBeenCalledWith('a', 'r1')
  expect(page.eventSource).not.toHaveBeenCalled()
  await page.fiber.dispose()
})

it('turns changes during a read into one more read and applies only the newest answer', async () => {
  const answers: ((response: Response) => void)[] = []
  const fetch = vi.fn(() => new Promise<Response>((resolve) => { answers.push(resolve) }))
  const page = await mount({ connected: true, fetch })
  const changed = page.listeners.get('client-hmr/graph-changed')!
  changed()
  changed()
  changed()
  expect(fetch).toHaveBeenCalledTimes(1)
  answers[0]!(Response.json({ rev: 'old' }))
  await vi.waitFor(() => { expect(fetch).toHaveBeenCalledTimes(2) })
  answers[1]!(Response.json({ rev: 'new' }))
  await vi.waitFor(() => { expect(page.sync).toHaveBeenCalledWith({ rev: 'new' }) })
  expect(page.sync).toHaveBeenCalledTimes(1)
  await page.fiber.dispose()
})

it('reads once on a page without an event stream, and not at all without an HTTP carrier', async () => {
  const passive = await mount({ interactions: 'passive' })
  await vi.waitFor(() => { expect(passive.sync).toHaveBeenCalledOnce() })
  expect(passive.listeners.size).toBe(0)
  await passive.fiber.dispose()
  const worker = await mount({ connected: true, fetch: null })
  await settle()
  expect(worker.sync).not.toHaveBeenCalled()
  await worker.fiber.dispose()
})

it('reports a refused read and reads again at the next change', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response('no', { status: 503 }))
    .mockResolvedValue(Response.json({ rev: 'r' }))
  const page = await mount({ connected: true, fetch })
  await vi.waitFor(() => {
    expect(page.errors).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('answered 503') as string }))
  })
  page.listeners.get('client-hmr/graph-changed')!()
  await vi.waitFor(() => { expect(page.sync).toHaveBeenCalledOnce() })
  await page.fiber.dispose()
})

it('aborts its read on disposal without reporting it', async () => {
  let signal: AbortSignal | undefined
  const fetch = vi.fn((_input: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    signal = init.signal ?? undefined
    signal?.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')) })
  }))
  const page = await mount({ connected: true, fetch })
  await page.fiber.dispose()
  await settle()
  expect(signal?.aborted).toBe(true)
  expect(page.errors).not.toHaveBeenCalled()
})
