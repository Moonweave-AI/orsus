/** The two web addresses without a sign-in, answered over a real HTTP server: the sign-in redirect and deliveries. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountSignInCallback } from '../src/callback.ts'
import { mountDeliveryRoute } from '../src/events.ts'

interface Route {
  readonly kind: 'exact' | 'prefix'
  readonly path: string
  readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
}

const callback = vi.fn(async (_url: URL, _language: string | undefined) => ({ status: 200, html: '<p>done</p>' }))
const deliver = vi.fn(async (_id: string, _delivery: { readonly headers: object; readonly body: Uint8Array }) => 202 as const)
let ctx: Context
let server: Server
let base: string
const routes = new Set<Route>()

beforeEach(async () => {
  callback.mockClear()
  deliver.mockClear()
  ctx = new Context()
  ctx.provide('webServer', { register: (route: Route) => { routes.add(route); return () => { routes.delete(route) } } } as never)
  mountSignInCallback(ctx, { callback } as never)
  mountDeliveryRoute(ctx, { deliver }, 16)
  server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://host').pathname
    const route = [...routes].find(entry => entry.kind === 'exact' ? entry.path === path : path.startsWith(entry.path))
    if (route === undefined) { res.writeHead(404); res.end(); return }
    void route.handler(req, res)
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  await vi.waitFor(() => { expect(routes.size).toBe(2) })
})

afterEach(async () => {
  await ctx.fiber.dispose()
  expect(routes.size).toBe(0)
  await new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() })
})

describe('sign-in redirect', () => {
  const path = (): string => [...routes].find(route => route.kind === 'exact')?.path ?? ''

  it('hands the address and the language to the sign-in and answers with a page that cannot run or leak anything', async () => {
    const answer = await fetch(`${base}${path()}?code=abc&state=xyz`, { headers: { 'accept-language': 'zh-CN' } })
    expect(answer.status).toBe(200)
    expect(await answer.text()).toBe('<p>done</p>')
    expect(answer.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(answer.headers.get('referrer-policy')).toBe('no-referrer')
    expect(answer.headers.get('cache-control')).toBe('no-store')
    const [url, language] = callback.mock.calls[0] ?? []
    expect([url?.searchParams.get('code'), url?.searchParams.get('state'), language]).toEqual(['abc', 'xyz', 'zh-CN'])
  })

  it('answers no other method', async () => {
    const answer = await fetch(`${base}${path()}`, { method: 'POST' })
    expect([answer.status, answer.headers.get('allow')]).toEqual([405, 'GET'])
    expect(callback).not.toHaveBeenCalled()
  })
})

describe('deliveries', () => {
  const url = (rest: string): string => `${base}${[...routes].find(route => route.kind === 'prefix')?.path.replace(/\/$/, '') ?? ''}/${rest}`

  it('hands the body and headers of a delivery to its connection', async () => {
    const answer = await fetch(url('c1'), { method: 'POST', headers: { 'x-signature': 's' }, body: '{"a":1}' })
    expect(answer.status).toBe(202)
    const [id, delivery] = deliver.mock.calls[0] ?? []
    expect(id).toBe('c1')
    expect(new TextDecoder().decode(delivery?.body)).toBe('{"a":1}')
    expect(delivery?.headers).toMatchObject({ 'x-signature': 's' })
  })

  it('refuses another method, a missing connection, and a body over the limit without handing anything on', async () => {
    expect((await fetch(url('c1'))).status).toBe(405)
    expect((await fetch(url(''), { method: 'POST', body: 'x' })).status).toBe(404)
    expect((await fetch(url('c1'), { method: 'POST', body: 'x'.repeat(17) })).status).toBe(413)
    expect(deliver).not.toHaveBeenCalled()
  })
})
