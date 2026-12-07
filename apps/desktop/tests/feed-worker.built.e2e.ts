/** Exercise shipped Desktop worker operations through the compiled entry and a local CDP peer. */
import { createHash, randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { WebSocketServer } from 'ws'
import { expect, it } from 'vitest'
import { feedCatalog } from '@moonweaveai/cantilune-feed-collector/catalog'

const workerEntry = new URL('../lib/feed-worker.js', import.meta.url)

interface CdpRequest {
  readonly id: number
  readonly method: string
  readonly params?: { expression?: string; url?: string }
}

interface WorkerOperation {
  readonly source: string
  readonly operation: string
  readonly input?: string
  readonly instance?: string
  readonly accountKey?: string
  readonly maxBytes?: number
}

function sourceId(name: string): string {
  const source = feedCatalog.find(entry => entry.name === name)
  if (source === undefined) throw new Error(`Missing fixture source: ${name}`)
  return source.id
}

async function withFeedWorker(
  operation: WorkerOperation, evaluate: (expression: string) => unknown,
  capture?: { readonly url: string; readonly payload: object },
): Promise<{ result: unknown; calls: CdpRequest[]; connections: number }> {
  const path = `/${randomUUID()}`
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path })
  let worker: Worker | undefined
  let connections = 0
  const calls: CdpRequest[] = []
  try {
    await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject) })
    server.on('connection', (socket) => {
      connections++
      socket.on('error', () => { socket.terminate() })
      socket.on('message', (data) => {
        const raw = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? Buffer.from(data) : data
        const request = JSON.parse(raw.toString('utf8')) as CdpRequest
        calls.push(request)
        const result = request.method === 'Runtime.evaluate' ? { result: { value: evaluate(request.params?.expression ?? '') } }
          : request.method === 'Page.addScriptToEvaluateOnNewDocument' ? { identifier: 'script' }
            : request.method === 'Network.getResponseBody' && capture ? { body: JSON.stringify(capture.payload), base64Encoded: false } : {}
        socket.send(JSON.stringify({ id: request.id, result }))
        if (request.method === 'Page.navigate') {
          if (capture) {
            const requestId = String(request.id)
            socket.send(JSON.stringify({ method: 'Network.requestWillBeSent', params: { requestId, request: { url: capture.url, method: 'GET' } } }))
            socket.send(JSON.stringify({ method: 'Network.responseReceived', params: { requestId, response: { status: 200, mimeType: 'application/json' } } }))
            socket.send(JSON.stringify({ method: 'Network.loadingFinished', params: { requestId } }))
          }
          socket.send(JSON.stringify({ method: 'Page.loadEventFired', params: {} }))
        }
      })
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener address')
    const env = { ...process.env }
    delete env.OPENCLI_CDP_INIT_SCRIPT
    worker = new Worker(workerEntry, { workerData: {
      ...operation, endpoint: `ws://127.0.0.1:${address.port}${path}`,
      maxItems: 5, maxBytes: operation.maxBytes ?? 4096, timeoutMs: 10_000,
    }, env })
    const active = worker
    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error('Feed worker timed out')) }, 12_000)
      active.once('message', (value: unknown) => { clearTimeout(timer); resolve(value) })
      active.once('error', (error) => { clearTimeout(timer); reject(error) })
      active.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Feed worker exited before result: ${code}`)) })
    })
    return { result, calls, connections }
  } finally {
    await worker?.terminate()
    for (const socket of server.clients) socket.terminate()
    await new Promise<void>((resolve, reject) => { server.close((error) => { if (error) reject(error); else resolve() }) })
  }
}

it('reads the installed Xiaohongshu adapter through the built worker and CDP', { timeout: 15_000, retry: 0 }, async () => {
  const id = '0123456789abcdef01234567'
  const result = await withFeedWorker({ source: sourceId('小红书'), operation: 'F1' }, expression =>
    expression.includes('pinia') ? [{ note_id: id, display_title: 'Built adapter', xsec_token: 'token' }] : true, {
    url: 'https://edith.xiaohongshu.com/api/sns/web/v2/user/me',
    payload: { success: true, code: 0, data: { user_id: id, guest: false } },
  })
  expect(result.result).toEqual([{ id, title: 'Built adapter', url: 'https://www.xiaohongshu.com/explore/' + id + '?xsec_token=token&xsec_source=' }])
  expect(result.connections).toBe(1)
  expect(result.calls.map(call => call.method)).toEqual(expect.arrayContaining(['Page.navigate', 'Runtime.evaluate', 'Network.getResponseBody']))
})

it('binds authenticated Discourse requests to the selected instance origin', { timeout: 15_000, retry: 0 }, async () => {
  const instance = 'https://forum.example'
  const urls: string[] = []
  const documentOrigins: string[] = []
  const { result, calls } = await withFeedWorker({ source: sourceId('Discourse论坛通用'), operation: 'F2', instance }, (expression) => {
    const url = /"url":"([^"]+)"/u.exec(expression)?.[1]
    if (url === undefined) return true
    urls.push(url)
    documentOrigins.push(/"documentOrigin":"([^"]+)"/u.exec(expression)?.[1] ?? '')
    const payload = url.endsWith('/session/current.json')
      ? { current_user: { id: 42 } }
      : { topic_list: { topics: [{ id: 7, title: 'Followed topic' }] } }
    return { status: 200, headers: [], bytes: [...Buffer.from(JSON.stringify(payload))] }
  })
  expect(result).toEqual([{ id: `${instance}/t/7`, url: `${instance}/t/7`, title: 'Followed topic' }])
  expect(calls.filter(call => call.method === 'Page.navigate').map(call => call.params?.url)).toEqual([instance])
  expect(urls).toEqual([`${instance}/session/current.json`, `${instance}/latest.json?state=watching`, `${instance}/session/current.json`])
  expect(documentOrigins).toEqual([instance, instance, instance])
})

it('rejects noncanonical or private instance origins before issuing provider requests', { timeout: 15_000, retry: 0 }, async () => {
  for (const instance of ['https://forum.example/other', 'https://127.0.0.1']) {
    await expect(withFeedWorker({ source: sourceId('Discourse论坛通用'), operation: 'F2', instance }, () => true))
      .rejects.toThrow('Invalid feed worker request')
  }
})

it('returns the body of a public article through the built detail entry', { timeout: 15_000, retry: 0 }, async () => {
  const article = 'https://blog.csdn.net/fixture/article/details/123456'
  const content = 'Body from the public article.'
  const { result, calls } = await withFeedWorker({ source: sourceId('CSDN博客'), operation: 'detail', input: article }, expression =>
    expression.includes('#content_views') ? { url: article, title: 'Public article', content } : true)
  expect(result).toEqual([{ id: '123456', title: 'Public article', url: article, content: { format: 'text', text: content } }])
  expect(calls.filter(call => call.method === 'Page.navigate').map(call => call.params?.url)).toEqual([article])
})

it('loads the installed WA-JS bundle and binds WhatsApp results to the verified linked account', { timeout: 15_000, retry: 0 }, async () => {
  const source = sourceId('WhatsApp Channels')
  const origin = 'https://web.whatsapp.com'
  const actor = createHash('sha256').update('1555010001@c.us').digest('hex')
  const accountKey = createHash('sha256').update(JSON.stringify([source, origin, actor])).digest('hex')
  const row = { id: '120363000000000001@newsletter:fixture-update', title: 'Followed channel update',
    publishedAt: '2026-01-01T00:00:00.000Z', content: { text: 'Followed channel update', format: 'text' } }
  for (const switchActor of [false, true]) {
    let probes = 0
    let sdkLoads = 0
    const { result, calls } = await withFeedWorker({ source, operation: 'F2', accountKey, maxBytes: 1024 * 1024 }, (expression) => {
      if (expression.includes('wppconnect-team/wa-js v4.7.2') && expression.includes('self.WPP=')) {
        sdkLoads++
        return undefined
      }
      if (expression.includes(',"actor",0]')) {
        probes++
        return { status: 'actor', actor: switchActor && probes > 1 ? 'b'.repeat(64) : actor }
      }
      if (expression.includes(',"followedUpdates",5,null]')) return { status: 'ok', rows: [row] }
      return true
    })
    expect(sdkLoads).toBeGreaterThan(0)
    expect(probes).toBe(2)
    expect(calls.filter(call => call.method === 'Page.navigate').map(call => call.params?.url)).toEqual([origin])
    expect(result).toEqual(switchActor ? { status: 'auth-required' } : [row])
  }
})
