// @vitest-environment jsdom
/** The bridge answers only the implemented messages from its own frame and drops or refuses everything else. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { McpAppCallResult } from '../src/types.ts'
import { AppBridge, MCP_APPS_PROTOCOL_VERSION, RPC_ERROR, type BridgeOptions } from '../src/client/bridge.ts'
import { mountFrame, settle } from './frame.client.ts'

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

function fixture(overrides: Partial<BridgeOptions> = {}) {
  const frame = mountFrame()
  const callTool = vi.fn<BridgeOptions['callTool']>(async () => ({ ok: true, result: { content: [{ type: 'text', text: 'done' }], isError: false } }))
  const resize = vi.fn()
  const bridge = new AppBridge({
    listener: window, frame: () => frame.contentWindow, hostInfo: { name: 'cantilune', version: '1' },
    callTool, toolResult: () => [{ type: 'text', text: 'original result' }], resize, ...overrides,
  })
  cleanups.push(() => { bridge.dispose(); frame.remove() })
  const initialize = async () => {
    frame.fromApp({ jsonrpc: '2.0', method: 'ui/notifications/initialized' })
    await settle()
  }
  return { frame, callTool, resize, bridge, initialize }
}

describe('handshake', () => {
  it('answers ping and ui/initialize to the frame window', async () => {
    const { frame } = fixture()
    frame.fromApp({ jsonrpc: '2.0', id: 1, method: 'ping' })
    frame.fromApp({ jsonrpc: '2.0', id: 'a', method: 'ui/initialize', params: { protocolVersion: '1' } })
    await settle()
    const [ping, init] = frame.sent()
    expect(ping).toEqual({ jsonrpc: '2.0', id: 1, result: {} })
    expect(init).toMatchObject({ id: 'a', result: { protocolVersion: MCP_APPS_PROTOCOL_VERSION, hostInfo: { name: 'cantilune' } } })
    expect(new Set(frame.posted.mock.calls.map(call => call[1]))).toEqual(new Set(['*']))
  })

  it('delivers the original tool result once, after the initialized notification', async () => {
    const { frame, initialize } = fixture()
    await initialize()
    await initialize()
    expect(frame.sent()).toEqual([{
      jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: 'original result' }], isError: false },
    }])
  })
})

describe('tools/call', () => {
  it('refuses a call before the handshake without running anything', async () => {
    const { frame, callTool } = fixture()
    frame.fromApp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } })
    await settle()
    expect(callTool).not.toHaveBeenCalled()
    expect(frame.sent()[0]).toMatchObject({ id: 1, error: { code: RPC_ERROR.invalidRequest } })
  })

  it('forwards name and arguments and relays the result', async () => {
    const { frame, callTool, initialize } = fixture()
    await initialize()
    frame.fromApp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'mcp__demo__echo', arguments: { a: 1 } } })
    frame.fromApp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'mcp__demo__echo' } })
    await settle()
    expect(callTool.mock.calls.map(call => [call[0], call[1]])).toEqual([['mcp__demo__echo', { a: 1 }], ['mcp__demo__echo', {}]])
    expect(frame.sent().slice(1)).toEqual([
      { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'done' }], isError: false } },
      { jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: 'done' }], isError: false } },
    ])
  })

  it.each([
    ['no params', undefined],
    ['an empty name', { name: '' }],
    ['a numeric name', { name: 4 }],
    ['array arguments', { name: 'x', arguments: [] }],
  ])('rejects malformed params: %s', async (_label, params) => {
    const { frame, callTool, initialize } = fixture()
    await initialize()
    frame.fromApp({ jsonrpc: '2.0', id: 9, method: 'tools/call', params })
    await settle()
    expect(callTool).not.toHaveBeenCalled()
    expect(frame.sent().at(-1)).toMatchObject({ id: 9, error: { code: RPC_ERROR.invalidParams } })
  })

  it('relays a typed refusal and hides a thrown failure', async () => {
    const { frame, callTool, initialize } = fixture()
    await initialize()
    callTool.mockResolvedValueOnce({ ok: false, code: 'tool-unavailable', message: 'The Session has no tool named x' })
    callTool.mockRejectedValueOnce(new Error('/private/host/path leaked'))
    frame.fromApp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } })
    frame.fromApp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'y' } })
    await settle()
    const [, refused, failed] = frame.sent()
    expect(refused).toMatchObject({ id: 1, error: { code: RPC_ERROR.toolRefused, message: 'The Session has no tool named x' } })
    expect(failed).toMatchObject({ id: 2, error: { code: RPC_ERROR.internal } })
    expect(JSON.stringify(failed)).not.toContain('private')
  })

  it('sends no reply for a call that settles after dispose', async () => {
    const pending = Promise.withResolvers<McpAppCallResult>()
    const { frame, bridge, initialize } = fixture({ callTool: () => pending.promise })
    await initialize()
    frame.fromApp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } })
    await settle()
    bridge.dispose()
    pending.resolve({ ok: true, result: { content: [], isError: false } })
    await settle()
    expect(frame.sent().map(message => message.method ?? message.id)).toEqual(['ui/notifications/tool-result', 'ui/notifications/teardown'])
  })

  it('cancels in-flight calls on dispose and sends no late reply', async () => {
    const pending = Promise.withResolvers<never>()
    let seen: AbortSignal | undefined
    const { frame, bridge, initialize } = fixture({ callTool: (_name, _args, signal) => { seen = signal; return pending.promise } })
    await initialize()
    frame.fromApp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } })
    await settle()
    bridge.dispose()
    expect(seen?.aborted).toBe(true)
    pending.reject(new Error('late'))
    await settle()
    expect(frame.sent().map(message => message.method ?? message.id)).toEqual(['ui/notifications/tool-result', 'ui/notifications/teardown'])
  })
})

describe('unsupported requests', () => {
  it.each(['ui/open-link', 'ui/message', 'ui/request-display-mode', 'resources/read', 'sampling/createMessage'])('answers %s with method-not-found', async (method) => {
    const { frame, callTool } = fixture()
    frame.fromApp({ jsonrpc: '2.0', id: 1, method, params: { url: 'https://example.com' } })
    await settle()
    expect(frame.sent()).toEqual([{ jsonrpc: '2.0', id: 1, error: { code: RPC_ERROR.methodNotFound, message: `Method ${method} is not supported by this host` } }])
    expect(callTool).not.toHaveBeenCalled()
  })
})

describe('message authenticity', () => {
  it('drops messages from another window, another origin, or with no source', async () => {
    const { frame, callTool, initialize } = fixture()
    const other = mountFrame()
    cleanups.push(() => { other.remove() })
    await initialize()
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } }
    frame.fromApp(request, { source: other.contentWindow })
    frame.fromApp(request, { source: window })
    frame.fromApp(request, { source: null })
    frame.fromApp(request, { origin: 'https://evil.example' })
    frame.fromApp(request, { origin: window.location.origin })
    await settle()
    expect(callTool).not.toHaveBeenCalled()
    expect(frame.sent()).toHaveLength(1)
  })

  it.each([
    ['a string', 'hello'],
    ['null', null],
    ['an array', [1]],
    ['a missing version', { id: 1, method: 'ping' }],
    ['a wrong version', { jsonrpc: '1.0', id: 1, method: 'ping' }],
    ['a non-string method', { jsonrpc: '2.0', id: 1, method: 3 }],
    ['an object id', { jsonrpc: '2.0', id: {}, method: 'ping' }],
  ])('drops %s', async (_label, data) => {
    const { frame } = fixture()
    frame.fromApp(data)
    await settle()
    expect(frame.posted).not.toHaveBeenCalled()
  })

  it('posts nothing when the frame has detached', async () => {
    const frame = mountFrame()
    let live: Window | null = frame.contentWindow
    const bridge = new AppBridge({
      listener: window, frame: () => live, hostInfo: { name: 'c', version: '1' }, callTool: vi.fn(), toolResult: () => [], resize: vi.fn(),
    })
    cleanups.push(() => { bridge.dispose(); frame.remove() })
    live = null
    frame.fromApp({ jsonrpc: '2.0', id: 1, method: 'ping' })
    await settle()
    expect(frame.posted).not.toHaveBeenCalled()
  })
})

describe('size-changed and dispose', () => {
  it('forwards a finite non-negative height and ignores the rest', () => {
    const { frame, resize } = fixture()
    for (const height of [120, Number.NaN, -5, '200', undefined]) frame.fromApp({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height } })
    frame.fromApp({ jsonrpc: '2.0', method: 'ui/notifications/size-changed' })
    frame.fromApp({ jsonrpc: '2.0', method: 'ui/notifications/unknown', params: {} })
    expect(resize.mock.calls).toEqual([[120]])
  })

  it('stops listening and announces teardown once', async () => {
    const { frame, bridge } = fixture()
    bridge.dispose()
    bridge.dispose()
    frame.fromApp({ jsonrpc: '2.0', id: 1, method: 'ping' })
    await settle()
    expect(frame.sent()).toEqual([{ jsonrpc: '2.0', method: 'ui/notifications/teardown', params: {} }])
  })
})
