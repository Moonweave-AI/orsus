import { EventEmitter } from 'node:events'
import { request as httpRequest } from 'node:http'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import BrowserUseRegistry from '@moonweaveai/orsus-browser-use'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import {
  AgentTabCdpGateway,
  FakeElectronTabBridge,
  HostIpcElectronTabBridge,
  UpstreamCdpElectronTabBridge,
  agentTabPartitionName,
  createAgentBrowserTabsPlugin,
  resolveConfig,
  type HostIpcChannel,
} from '../src/index.ts'

function httpJson(url: string, headers: Record<string, string> = {}): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url)
    const req = httpRequest({
      host: parsed.hostname,
      port: Number(parsed.port),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({ status: res.statusCode ?? 0, json: JSON.parse(text) })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

function rawDataText(data: RawData): string {
  if (typeof data === 'string') return data
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

class RealCdpWsClient {
  private nextId = 1
  private readonly pending = new Map<number, (reply: Record<string, unknown>) => void>()
  readonly events: Array<Record<string, unknown>> = []

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const msg = JSON.parse(rawDataText(data)) as Record<string, unknown>
      if (typeof msg.id === 'number') {
        const resolve = this.pending.get(msg.id)
        if (resolve !== undefined) {
          this.pending.delete(msg.id)
          resolve(msg)
        }
      } else {
        this.events.push(msg)
      }
    })
  }

  static connect(url: string, headers?: Record<string, string>): Promise<RealCdpWsClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, headers === undefined ? undefined : { headers })
      ws.once('open', () => { resolve(new RealCdpWsClient(ws)) })
      ws.once('error', reject)
    })
  }

  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP timeout waiting for ${method}`))
      }, 5000)
      timer.unref()
      this.pending.set(id, (reply) => {
        clearTimeout(timer)
        resolve(reply)
      })
      this.ws.send(JSON.stringify({
        id,
        method,
        ...(params === undefined ? {} : { params }),
        ...(sessionId === undefined ? {} : { sessionId }),
      }))
    })
  }

  close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return Promise.resolve()
    return new Promise((resolve) => {
      this.ws.once('close', () => { resolve() })
      this.ws.close()
    })
  }
}

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

function createFakeAgent(id: string): Agent {
  return fakeOf<Agent>({
    id: brandString<SessionId>(id),
    ctx: new Context(),
  })
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const stop of cleanups.splice(0).reverse()) await stop()
})

describe('CDP client attach end-to-end (HTTP /json/version + WebSocket + Playwright-MCP flow)', () => {
  it('completes Playwright-MCP-style discovery and flat-session CDP attach over /cdp/<secret> path auth', async () => {
    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(BrowserUseRegistry)
    const agent = createFakeAgent('playwright-attach-agent')
    const agents = new Map<SessionId, Agent>([[agent.id, agent]])
    ctx.provide('agents', { get: (id: SessionId) => agents.get(id) } as never)

    const bridge = new FakeElectronTabBridge()
    await ctx.plugin(createAgentBrowserTabsPlugin({
      bridge,
      resolvePlacement: a => ({ partitionKey: `resident-${a.id}`, workspaceDir: `/tmp/ws-${a.id}` }),
    }), { requireBearerAuth: true })

    const tab = await ctx.agentBrowserTabs.open(agent)

    // Step 1: Discover via tokenized /cdp/<secret>/json/version (Playwright MCP --cdp-endpoint flow).
    const version = await httpJson(`${tab.tokenizedEndpoint}/json/version`)
    expect(version.status).toBe(200)
    const versionBody = version.json as { webSocketDebuggerUrl: string; 'Protocol-Version': string }
    expect(versionBody['Protocol-Version']).toBe('1.3')
    expect(versionBody.webSocketDebuggerUrl).toBe(tab.tokenizedWsEndpoint)

    // Step 2: Inspect /json/list via tokenized endpoint.
    const list = await httpJson(`${tab.tokenizedEndpoint}/json/list`)
    expect(list.status).toBe(200)
    const entries = list.json as Array<{ id: string; webSocketDebuggerUrl: string }>
    expect(entries).toHaveLength(1)
    expect(entries[0]!.id).toBe(tab.targetId)

    // Step 3: Attach WebSocket client using the discovered webSocketDebuggerUrl.
    const cdp = await RealCdpWsClient.connect(versionBody.webSocketDebuggerUrl)
    cleanups.push(() => cdp.close())

    // Step 4: Execute Playwright handshake: Browser.getVersion -> Target.getBrowserContexts -> Target.setAutoAttach.
    const browserVersion = await cdp.send('Browser.getVersion')
    expect(browserVersion.result).toMatchObject({ protocolVersion: '1.3' })

    const contexts = await cdp.send('Target.getBrowserContexts')
    expect(contexts.result).toEqual({ browserContextIds: [tab.partition] })

    const targets = await cdp.send('Target.getTargets')
    expect(targets.result).toMatchObject({ targetInfos: [{ targetId: tab.targetId }] })

    const autoAttach = await cdp.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    })
    expect(autoAttach.error).toBeUndefined()

    const attachedEvent = cdp.events.find(e => e.method === 'Target.attachedToTarget')
    expect(attachedEvent).toBeDefined()
    const sessionId = (attachedEvent!.params as { sessionId: string }).sessionId
    expect(sessionId).toBeTruthy()

    // Step 5: Navigate and evaluate JavaScript inside the flat-attached session.
    const nav = await cdp.send('Page.navigate', { url: 'https://example.com/hello' }, sessionId)
    expect(nav.error).toBeUndefined()
    expect(nav.sessionId).toBe(sessionId)

    const evalHref = await cdp.send('Runtime.evaluate', { expression: 'location.href' }, sessionId)
    expect(evalHref.result).toEqual({ result: { type: 'string', value: 'https://example.com/hello' } })

    const evalMath = await cdp.send('Runtime.evaluate', { expression: '1 + 1' }, sessionId)
    expect(evalMath.result).toEqual({ result: { type: 'number', value: 2 } })

    // Page.frameNavigated event was delivered with the flat sessionId.
    const navigatedEvent = cdp.events.find(e => e.method === 'Page.frameNavigated')
    expect(navigatedEvent).toMatchObject({
      method: 'Page.frameNavigated',
      sessionId,
      params: { frame: { url: 'https://example.com/hello' } },
    })
  })

  it('proxies real upstream CDP WebSocket commands and events via UpstreamCdpElectronTabBridge + Bearer header auth', async () => {
    // Spin up a real loopback WebSocket CDP target server simulating a Chromium page target.
    const upstreamWss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await new Promise<void>(resolve => upstreamWss.once('listening', resolve))
    const upstreamPort = (upstreamWss.address() as { port: number }).port
    cleanups.push(async () => {
      for (const client of upstreamWss.clients) client.terminate()
      await new Promise<void>((resolve) => { upstreamWss.close(() => { resolve() }) })
    })

    let currentUrl = 'about:blank'
    upstreamWss.on('connection', (socket) => {
      socket.on('message', (raw) => {
        const msg = JSON.parse(rawDataText(raw)) as {
          id: number
          method: string
          params?: Record<string, unknown>
        }
        if (msg.method === 'Page.navigate') {
          currentUrl = typeof msg.params?.url === 'string' ? msg.params.url : ''
          socket.send(JSON.stringify({ id: msg.id, result: { frameId: 'up-frame-1' } }))
          socket.send(JSON.stringify({
            method: 'Page.frameNavigated',
            params: { frame: { id: 'up-frame-1', url: currentUrl } },
          }))
          return
        }
        if (msg.method === 'Runtime.evaluate') {
          const expr = typeof msg.params?.expression === 'string' ? msg.params.expression : ''
          socket.send(JSON.stringify({
            id: msg.id,
            result: { result: { type: 'string', value: `upstream:${expr}@${currentUrl}` } },
          }))
          return
        }
        socket.send(JSON.stringify({ id: msg.id, result: {} }))
      })
    })

    const cfg = resolveConfig({ requireBearerAuth: true })
    const bridge = new UpstreamCdpElectronTabBridge({
      commandTimeoutMs: cfg.commandTimeoutMs,
      maxMessageBytes: cfg.maxMessageBytes,
      resolveUpstreamWsUrl: async () => ({
        wsUrl: `ws://127.0.0.1:${upstreamPort}/devtools/page/real-target-99`,
        targetId: 'real-target-99',
        url: 'about:blank',
        title: 'Blank',
      }),
    })
    cleanups.push(() => bridge.dispose())

    const opened = await bridge.openTab({
      tabId: 'upstream-tab-1',
      partitionKey: 'resident-upstream',
      workspaceDir: '/tmp/ws-upstream',
    })
    const gateway = await AgentTabCdpGateway.listen({
      port: 0,
      tabId: opened.tabId,
      targetId: opened.targetId,
      partition: opened.partition,
      initialUrl: opened.url,
      initialTitle: opened.title,
      requireBearerAuth: true,
      maxConnections: cfg.maxConnections,
      maxMessageBytes: cfg.maxMessageBytes,
      commandTimeoutMs: cfg.commandTimeoutMs,
      sitePolicy: cfg.sitePolicy,
      bridge,
    })
    cleanups.push(() => gateway.close())

    const authHeaders = { authorization: `Bearer ${gateway.bearerSecret!}` }
    const version = await httpJson(`${gateway.endpoint}/json/version`, authHeaders)
    expect(version.status).toBe(200)
    const wsUrl = (version.json as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl

    const client = await RealCdpWsClient.connect(wsUrl, authHeaders)
    cleanups.push(() => client.close())

    const nav = await client.send('Page.navigate', { url: 'https://real-upstream.example/page' })
    expect(nav.result).toEqual({ frameId: 'up-frame-1' })

    const evalRes = await client.send('Runtime.evaluate', { expression: 'window.name' })
    expect(evalRes.result).toEqual({
      result: { type: 'string', value: 'upstream:window.name@https://real-upstream.example/page' },
    })
    expect(client.events.some(e => e.method === 'Page.frameNavigated')).toBe(true)
  })

  it('round-trips HostIpcElectronTabBridge over an injectable Node IPC channel', async () => {
    const emitter = new EventEmitter()
    const sentToMain: Array<Record<string, unknown>> = []
    const channel: HostIpcChannel = {
      send: (message, cb) => {
        const record = message as Record<string, unknown>
        sentToMain.push(record)
        cb?.(null)
        // Simulate Desktop main responses asynchronously.
        queueMicrotask(() => {
          if (record.type === 'agentTab.open') {
            emitter.emit('message', {
              type: 'agentTab.opened',
              requestId: record.requestId,
              tabId: record.tabId,
              targetId: 'ipc-target-7',
              partition: agentTabPartitionName(String(record.partitionKey)),
              url: 'about:blank',
              title: '',
            })
          } else if (record.type === 'agentTab.cdpCommand') {
            emitter.emit('message', {
              type: 'agentTab.cdpResponse',
              requestId: record.requestId,
              tabId: record.tabId,
              result: { echoed: record.method },
            })
          } else if (record.type === 'agentTab.reparent') {
            emitter.emit('message', {
              type: 'agentTab.reparented',
              requestId: record.requestId,
              tabId: record.tabId,
              mode: record.mode,
            })
          } else if (record.type === 'agentTab.clearPartition') {
            emitter.emit('message', record.partitionKey === 'busy'
              ? { type: 'agentTab.error', requestId: record.requestId, tabId: '', code: 'PARTITION_CLEAR_FAILED', message: 'Busy' }
              : { type: 'agentTab.partitionCleared', requestId: record.requestId, partitionKey: record.partitionKey })
          } else if (record.type === 'agentTab.close') {
            emitter.emit('message', {
              type: 'agentTab.closed',
              requestId: record.requestId,
              tabId: record.tabId,
              reason: 'closed',
            })
          }
        })
        return true
      },
      on: (event, listener) => { emitter.on(event, listener) },
      off: (event, listener) => { emitter.off(event, listener) },
    }

    const bridge = new HostIpcElectronTabBridge({ commandTimeoutMs: 5000, channel })
    cleanups.push(() => bridge.dispose())
    expect(bridge.connected).toBe(true)

    const opened = await bridge.openTab({
      tabId: 'ipc-tab',
      partitionKey: 'resident-ipc',
      workspaceDir: '/tmp/ws-ipc',
    })
    expect(opened.targetId).toBe('ipc-target-7')

    const events: Array<{ method: string }> = []
    const unsub = bridge.onCdpEvent('ipc-tab', (evt) => { events.push({ method: evt.method }) })
    emitter.emit('message', { type: 'agentTab.cdpEvent', tabId: 'ipc-tab', method: 'Page.loadEventFired' })
    expect(events).toEqual([{ method: 'Page.loadEventFired' }])
    unsub()

    const cdpReply = await bridge.sendCdpCommand('ipc-tab', 'Runtime.evaluate', { expression: '42' })
    expect(cdpReply).toEqual({ echoed: 'Runtime.evaluate' })

    bridge.setVisibility('ipc-tab', true, { x: 0, y: 0, width: 800, height: 600 })
    await bridge.reparentTab('ipc-tab', 'dock', { x: 0, y: 0, width: 800, height: 600 })
    await bridge.closeTab('ipc-tab')
    await bridge.clearPartition('resident-ipc')
    await expect(bridge.clearPartition('busy')).rejects.toMatchObject({ code: 'AGENT_TAB_PARTITION_CLEAR_FAILED' })
    expect(sentToMain.map(m => m.type)).toEqual([
      'agentTab.open',
      'agentTab.cdpCommand',
      'agentTab.setVisibility',
      'agentTab.reparent',
      'agentTab.close',
      'agentTab.clearPartition',
      'agentTab.clearPartition',
    ])
  })
})
