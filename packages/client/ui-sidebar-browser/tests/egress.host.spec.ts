/** The page check takes the proxy Orsus installed at launch. */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { installProxyFromEnvironment } from '@moonweaveai/orsus-http-proxy'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { handlePageInspect } from '../src/page-inspect.ts'

const seen: string[] = []
let proxy: Server
let proxyUrl: string

beforeAll(async () => {
  proxy = createServer((request, response) => {
    seen.push(request.url ?? '')
    response.writeHead(502); response.end('fake-proxy')
  })
  proxy.on('connect', (request, socket) => {
    seen.push(request.url ?? '')
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
  })
  const address = await new Promise<AddressInfo>((resolve) => {
    proxy.listen(0, '127.0.0.1', () => { resolve(proxy.address() as AddressInfo) })
  })
  proxyUrl = `http://127.0.0.1:${String(address.port)}`
})
afterAll(async () => { await new Promise<void>((resolve) => { proxy.close(() => { resolve() }) }) })

it('goes through the proxy', async () => {
  const dispose = await installProxyFromEnvironment(
    { get: name => (name === 'HTTP_PROXY' ? { value: proxyUrl } : undefined) }, () => undefined)
  try {
    const url = encodeURIComponent('http://orsus-probe.invalid/page')
    await handlePageInspect(new Request(`http://localhost:5000/api/sidebar-browser.page?url=${url}`))
  } finally {
    await dispose()
  }
  expect(seen.join(' ')).toContain('orsus-probe.invalid')
})
