/** Prelude verification serves public packaged assets without exposing application or Host authority. */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { forwardWebRequest, serveWebDocument } from '../src/web-document.ts'
import { serveBeRealWidget } from '../src/bereal-widget.ts'

const roots: string[] = []
const state = `bereal.${'a'.repeat(43)}`
const challenge = `orsus-app://bereal-widget/challenge?state=${state}`
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

it('isolates the nonce-scoped SDK document and waits for an exact parent configuration without sending SMS', async () => {
  const response = await serveBeRealWidget(new Request(challenge), '/unused-public-assets')
  const text = await response.text()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('content-security-policy')).toContain("script-src 'nonce-")
  expect(response.headers.get('content-security-policy')).toContain("style-src 'unsafe-inline'")
  expect(response.headers.get('content-security-policy')).toContain('connect-src https://edge.prelude.dev data:')
  expect(response.headers.get('content-security-policy')).not.toContain("'unsafe-eval'")
  expect(text).toContain("import('/assets/feed-prelude/signals.js')")
  expect(text).toContain('event.source !== parent || event.origin !== request.parent')
  expect(text).toContain('config.state !== request.state')
  expect(text).toContain('implementedFeatures: []')
  expect(text).toContain("report('ready')")
  expect(text).not.toMatch(/phoneNumber|phone_number|request-code|token\/phone|__ORSUS_BOOT__|ipcRenderer|window\.orsus/u)
  const next = await serveBeRealWidget(new Request(challenge), '/unused-public-assets')
  expect(next.headers.get('content-security-policy')).not.toBe(response.headers.get('content-security-policy'))
  const head = await serveBeRealWidget(new Request(challenge, { method: 'HEAD' }), '/unused-public-assets')
  expect(head.status).toBe(200)
  expect(await head.text()).toBe('')
})

it('serves emitted SDK entry and worker as public JavaScript and rejects traversal and Host routes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bereal-sdk-assets-'))
  roots.push(root)
  await mkdir(join(root, 'assets/feed-prelude'), { recursive: true })
  await writeFile(join(root, 'assets/feed-prelude/signals.js'), 'export const dispatchSignals = () => {}')
  await writeFile(join(root, 'assets/core-worker-fixture.js'), 'self.onmessage = () => {}')
  await writeFile(join(root, 'index.html'), '<html><head></head></html>')
  for (const file of ['feed-prelude/signals.js', 'core-worker-fixture.js']) {
    const response = await serveBeRealWidget(new Request(`orsus-app://bereal-widget/assets/${file}`), root)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('javascript')
    expect(response.headers.get('content-security-policy')).toContain("worker-src 'self' blob:")
  }
  for (const route of ['/feeds/collect', '/plugins/private.js', '/index.html', '/assets/%2e%2e%2fsecret.js',
    '/assets/feed-prelude/signals.js?account=1', '/assets/missing.js']) {
    expect((await serveBeRealWidget(new Request(`orsus-app://bereal-widget${route}`), root)).status).toBe(404)
  }
})

it('rejects foreign origins, malformed attempts and non-read requests', async () => {
  for (const url of [challenge.replace('bereal-widget', 'app'), challenge.replace('orsus-app:', 'https:'),
    challenge.replace('bereal-widget', 'bereal-widget:443'),
    `${challenge}#fragment`, `${challenge}&state=${state}`, `${challenge}&sdkKey=foreign`,
    'orsus-app://bereal-widget/challenge', 'orsus-app://bereal-widget/challenge?state=arbitrary']) {
    expect((await serveBeRealWidget(new Request(url), '/unused-public-assets')).status).toBeGreaterThanOrEqual(400)
  }
  expect((await serveBeRealWidget(new Request(challenge, { method: 'POST' }), '/unused-public-assets')).status).toBe(405)
})

it('uses the actual main protocol callback without forwarding the SDK origin to the Host', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bereal-main-protocol-'))
  roots.push(root)
  const dist = join(root, 'node_modules/@moonweaveai/orsus-web-frontend/dist')
  await mkdir(join(dist, 'assets/feed-prelude'), { recursive: true })
  await writeFile(join(dist, 'assets/feed-prelude/signals.js'), 'export const protocolFixture = true')
  const main = await readFile(new URL('../src/main.ts', import.meta.url), 'utf8')
  const marker = 'protocol.handle(SCHEME,'
  const begin = main.indexOf(marker) + marker.length
  const end = main.indexOf('\n  })', begin) + 4
  if (begin < marker.length || end < begin) throw new Error('Missing Desktop protocol registration')
  const handler: unknown = runInNewContext(`(${main.slice(begin, end)})`, {
    URL, Promise, Response, join, resources: { orsus: root }, app: { getAppPath: () => '/unused-shell' },
    serveBeRealWidget, serveWebDocument, forwardWebRequest,
    SCREEN_BAR_HOST: 'screen-bar', SCREEN_OVERLAY_HOST: 'screen-overlay',
    serveScreenBarDocument: () => new Response('unused-screen-bar', { status: 404 }),
    serveScreenOverlayDocument: () => new Response('unused-screen-overlay', { status: 404 }),
    backend: { host: 'fixture' }, hostUrl: 'https://host.invalid/', hostCookie: 'fixture-only',
  })
  function isHandler(value: unknown): value is (request: Request) => Promise<Response> { return typeof value === 'function' }
  if (!isHandler(handler)) throw new Error('Invalid Desktop protocol callback')
  const network = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', network)
  try {
    expect((await handler(new Request(challenge))).status).toBe(200)
    const asset = await handler(new Request('orsus-app://bereal-widget/assets/feed-prelude/signals.js'))
    expect(asset.status).toBe(200)
    expect(await asset.text()).toContain('protocolFixture')
    expect((await handler(new Request('orsus-app://bereal-widget/feeds/collect'))).status).toBe(404)
    expect((await handler(new Request('orsus-app://app/feeds/collect', { headers: { origin: 'orsus-app://bereal-widget' } }))).status).toBe(403)
    expect(network).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})
