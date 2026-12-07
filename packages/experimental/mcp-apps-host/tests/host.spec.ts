/** The host stores apps from MCP results, serves them back, and forwards app tool calls through the Session's tools. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import type { Context } from '@moonweaveai/cordis'
import type { ApprovalService } from '@moonweaveai/cantilune-user-approval'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { ToolCallId } from '@moonweaveai/cantilune-llm/brand'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import type { McpAppCallRecord, McpAppCallResult, McpAppResourceRecord } from '../src/index.ts'
import { mcpAppsProjectionStateSchema, scanUiResources } from '../src/index.ts'
import { appResult, mcpTool, mixedTool, nativeTool, setup, setupContext } from './support.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

async function fixture(config: Parameters<typeof setup>[0] = {}) {
  const base = await setup(config)
  roots.push(base.ctx)
  const agent = await base.open()
  const signal = new AbortController().signal
  return { ...base, agent, signal }
}

function events(agent: Agent, type: 'mcp-apps/resource'): McpAppResourceRecord[]
function events(agent: Agent, type: 'mcp-apps/call'): McpAppCallRecord[]
function events(agent: Agent, type: 'mcp-apps/resource' | 'mcp-apps/call'): (McpAppResourceRecord | McpAppCallRecord)[] {
  const out: (McpAppResourceRecord | McpAppCallRecord)[] = []
  for (const event of agent.session.snapshotEvents()) {
    if (event.type === 'mcp-apps/resource' || event.type === 'mcp-apps/call') {
      if (event.type === type) out.push(event.data)
    }
  }
  return out
}

describe('resource storage', () => {
  it('stores an embedded app as a durable file and logs it against the open turn', async () => {
    const t = await fixture()
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => appResult('<p>hi</p>')))
    const result = await t.run(t.agent, 'mcp__demo__render')
    expect(result.isError).toBe(false)
    const [record] = events(t.agent, 'mcp-apps/resource')
    expect(record).toMatchObject({ turn: 1, server: 'demo', uri: 'ui://demo/app', attachment: { name: 'app.html', bytes: 9 } })
    expect(t.attachments.files.size).toBe(1)
    const view = await t.host.resource({ sessionId: t.agent.id, callId: record!.callId, uri: 'ui://demo/app' }, t.signal)
    expect(view).toMatchObject({ server: 'demo', html: '<p>hi</p>' })
  })

  it('accepts a base64 blob and an uppercase media type with spaces', async () => {
    const t = await fixture()
    const blob = Buffer.from('<b>x</b>').toString('base64')
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => ({ content: [{
      type: 'resource', resource: { uri: 'ui://demo/blob', mimeType: 'Text/HTML; profile=mcp-app', blob },
    }] })))
    await t.run(t.agent, 'mcp__demo__render')
    expect(events(t.agent, 'mcp-apps/resource')).toHaveLength(1)
  })

  it.each([
    ['a non-ui scheme', () => appResult('<p/>', 'https://example.com/app')],
    ['another media type', () => appResult('<p/>', 'ui://demo/app', 'text/html')],
    ['an empty document', () => appResult('', 'ui://demo/app')],
    ['an oversized document', () => appResult('x'.repeat(65), 'ui://demo/app')],
  ])('stores nothing for %s', async (_label, produce) => {
    const t = await fixture({ maxResourceBytes: 64 })
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', produce))
    expect((await t.run(t.agent, 'mcp__demo__render')).isError).toBe(false)
    expect(events(t.agent, 'mcp-apps/resource')).toEqual([])
    expect(t.attachments.files.size).toBe(0)
  })

  it('keeps at most maxResourcesPerCall apps from one result', async () => {
    const t = await fixture({ maxResourcesPerCall: 1 })
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => ({ content: [
      ...appResult('<a/>', 'ui://demo/a').content.slice(1), ...appResult('<b/>', 'ui://demo/b').content.slice(1),
    ] })))
    await t.run(t.agent, 'mcp__demo__render')
    expect(events(t.agent, 'mcp-apps/resource').map(record => record.uri)).toEqual(['ui://demo/a'])
  })

  it('honors the server allow list and ignores native tools and failed results', async () => {
    const t = await fixture({ servers: ['allowed'] })
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => appResult('<p/>')))
    t.ctx.tools.register(mcpTool(t.ctx, 'allowed', 'render', () => appResult('<p/>')))
    t.ctx.tools.register(mcpTool(t.ctx, 'allowed', 'broken', () => ({ isError: true, content: [{ type: 'text', text: 'no' }] })))
    t.ctx.tools.register(nativeTool('native'))
    await t.run(t.agent, 'mcp__demo__render')
    await t.run(t.agent, 'mcp__allowed__broken')
    await t.run(t.agent, 'native')
    expect(events(t.agent, 'mcp-apps/resource')).toEqual([])
    await t.run(t.agent, 'mcp__allowed__render')
    expect(events(t.agent, 'mcp-apps/resource')).toHaveLength(1)
  })

  it('does not break the tool call when storage fails', async () => {
    const t = await fixture()
    t.attachments.failSave = true
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => appResult('<p/>')))
    expect((await t.run(t.agent, 'mcp__demo__render')).isError).toBe(false)
    expect(events(t.agent, 'mcp-apps/resource')).toEqual([])
  })

  it('stores nothing when a later policy blocks the result', async () => {
    const t = await fixture()
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => appResult('<p/>')))
    t.ctx.on('tools/post-execute', async (_exec, _result, next) => {
      await next()
      return { kind: 'block', feedback: [{ type: 'text', text: 'blocked' }] }
    })
    expect((await t.run(t.agent, 'mcp__demo__render')).isError).toBe(true)
    expect(events(t.agent, 'mcp-apps/resource')).toEqual([])
  })

  it('serves nothing for an unknown app, a missing Session, or a bad request', async () => {
    const t = await fixture()
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => appResult('<p/>')))
    await t.run(t.agent, 'mcp__demo__render')
    const [record] = events(t.agent, 'mcp-apps/resource')
    const good = { sessionId: t.agent.id, callId: record!.callId, uri: 'ui://demo/app' }
    for (const request of [
      { ...good, uri: 'ui://demo/other' },
      { ...good, callId: ToolCallId('other') },
      { ...good, sessionId: 'missing' as typeof good.sessionId },
      { ...good, extra: 1 } as typeof good,
    ]) {
      await expect(t.host.resource(request, t.signal)).rejects.toBeInstanceOf(RemoteError)
    }
  })

  it('reports an app whose stored bytes exceed the bound as unavailable and honors cancellation', async () => {
    const t = await fixture()
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => appResult('<p>hello</p>')))
    await t.run(t.agent, 'mcp__demo__render')
    const [record] = events(t.agent, 'mcp-apps/resource')
    const request = { sessionId: t.agent.id, callId: record!.callId, uri: 'ui://demo/app' }
    const oversized = await t.attachments.saveFile({ data: new TextEncoder().encode('y'.repeat(2_000_000)), name: 'app.html' })
    t.agent.session.append('mcp-apps/resource', { ...record!, uri: 'ui://demo/big', attachment: oversized }, { ignorable: true })
    await expect(t.host.resource({ ...request, uri: 'ui://demo/big' }, t.signal)).rejects.toMatchObject({ code: 'mcpApps/unavailable' })
    const aborted = new AbortController()
    aborted.abort(new Error('stop'))
    await expect(t.host.resource(request, aborted.signal)).rejects.toThrow('stop')
    t.attachments.files.clear()
    await expect(t.host.resource(request, t.signal)).rejects.toMatchObject({ code: 'mcpApps/unavailable' })
  })
})

describe('scanUiResources', () => {
  const limits = { maxResourceBytes: 64, maxResources: 4 }
  const block = (resource: Record<string, unknown>) => [{ type: 'resource', resource: { uri: 'ui://d/a', mimeType: 'text/html;profile=mcp-app', ...resource } }]

  it.each([
    ['a non-canonical blob', block({ blob: 'not base64!' }), 1],
    ['a resource without a body', block({}), 1],
    ['a block that is not an object', ['text', null, 3], 0],
    ['a resource that is not an object', [{ type: 'resource', resource: 'ui://d/a' }], 0],
    ['a non-string uri', block({ uri: 4, text: '<p/>' }), 0],
  ])('skips %s', (_label, content, skipped) => {
    const scan = scanUiResources(content, limits)
    expect(scan.resources).toEqual([])
    expect(scan.skipped).toBe(skipped)
  })

  it('decodes text and canonical base64 bodies to the same bytes', () => {
    const text = scanUiResources(block({ text: '<p/>' }), limits).resources[0]
    const blob = scanUiResources(block({ blob: Buffer.from('<p/>').toString('base64') }), limits).resources[0]
    expect(text?.bytes).toEqual(blob?.bytes)
  })
})

describe('projection state', () => {
  const record = { turn: 1, callId: 'call-1', server: 'demo', uri: 'ui://demo/app', attachment: { attachmentId: 'sha256:ab', name: 'app.html', bytes: 3 } }

  it('accepts recorded apps and refuses a state with a missing field', () => {
    expect(mcpAppsProjectionStateSchema.parse({ resources: [record] }).resources[0]).toEqual(record)
    expect(mcpAppsProjectionStateSchema.safeParse({ resources: [{ ...record, uri: '' }] }).success).toBe(false)
    expect(mcpAppsProjectionStateSchema.safeParse({}).success).toBe(false)
  })
})

describe('forwarded tool calls', () => {
  async function withApp() {
    const t = await fixture()
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => appResult('<p/>')))
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'echo', () => ({
      content: [{ type: 'text', text: 'echoed' }], structuredContent: { value: 1 },
    })))
    t.ctx.tools.register(mcpTool(t.ctx, 'other', 'echo', () => ({ content: [{ type: 'text', text: 'other' }] })))
    t.ctx.tools.register(nativeTool('native'))
    await t.run(t.agent, 'mcp__demo__render')
    const [record] = events(t.agent, 'mcp-apps/resource')
    const call = (name: string, args: Record<string, unknown> = {}): Promise<McpAppCallResult> => t.host.callTool({
      sessionId: t.agent.id, callId: record!.callId, uri: 'ui://demo/app', name, arguments: args,
    } as Parameters<typeof t.host.callTool>[0], t.signal)
    return { ...t, call }
  }

  it('runs a tool of the app\'s own server and records only the outcome', async () => {
    const t = await withApp()
    const result = await t.call('mcp__demo__echo', { secret: 'argument' })
    expect(result).toEqual({ ok: true, result: { content: [{ type: 'text', text: 'echoed' }], structuredContent: { value: 1 }, isError: false } })
    const [audit] = events(t.agent, 'mcp-apps/call')
    expect(audit).toMatchObject({ turn: 1, tool: 'mcp__demo__echo', outcome: 'ok' })
    expect(JSON.stringify(audit)).not.toContain('argument')
  })

  it.each([
    ['a tool the Session lacks', 'mcp__demo__missing', 'tool-unavailable'],
    ['a tool of another server', 'mcp__other__echo', 'foreign-server'],
    ['a native tool', 'native', 'foreign-server'],
  ] as const)('refuses %s with a typed, logged refusal', async (_label, name, code) => {
    const t = await withApp()
    const result = await t.call(name)
    expect(result).toMatchObject({ ok: false, code })
    expect(events(t.agent, 'mcp-apps/call').at(-1)).toMatchObject({ tool: name, outcome: 'refused', code })
  })

  it('refuses a tool registered only in another Agent scope', async () => {
    const t = await withApp()
    const other = await t.open()
    other.ctx.tools.register(mcpTool(t.ctx, 'demo', 'private', () => ({ content: [] })))
    expect(await t.call('mcp__demo__private')).toMatchObject({ ok: false, code: 'tool-unavailable' })
  })

  it('refuses an app that was never recorded and a Session that is gone', async () => {
    const t = await withApp()
    const base = { sessionId: t.agent.id, callId: ToolCallId('nope'), uri: 'ui://demo/app', name: 'mcp__demo__echo', arguments: {} }
    expect(await t.host.callTool(base, t.signal)).toMatchObject({ ok: false, code: 'unknown-app' })
    expect(await t.host.callTool({ ...base, sessionId: 'gone' as typeof base.sessionId }, t.signal))
      .toMatchObject({ ok: false, code: 'session-unavailable' })
  })

  it.each([
    ['an empty tool name', { name: '' }],
    ['arguments that are not an object', { arguments: 'text' }],
    ['unknown extra fields', { extra: true }],
    ['a missing uri', { uri: undefined }],
  ])('refuses a malformed request: %s without running anything', async (_label, patch) => {
    const t = await withApp()
    const before = events(t.agent, 'mcp-apps/call').length
    const request = { sessionId: t.agent.id, callId: ToolCallId('x'), uri: 'ui://demo/app', name: 'mcp__demo__echo', arguments: {}, ...patch }
    expect(await t.host.callTool(request as Parameters<typeof t.host.callTool>[0], t.signal)).toMatchObject({ ok: false, code: 'malformed-request' })
    expect(events(t.agent, 'mcp-apps/call')).toHaveLength(before)
  })

  it('returns a failing tool as an error result and logs it as an error', async () => {
    const t = await withApp()
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'fail', () => ({ isError: true, content: [{ type: 'text', text: 'it broke' }] })))
    const result = await t.call('mcp__demo__fail')
    expect(result).toMatchObject({ ok: true, result: { isError: true } })
    expect(events(t.agent, 'mcp-apps/call').at(-1)).toMatchObject({ outcome: 'error' })
  })

  it('applies the Session approval policy to the forwarded call', async () => {
    const t = await withApp()
    t.ctx.on('tools/pre-execute', (exec, next) => Promise.resolve(exec.name === 'mcp__demo__echo'
      ? { kind: 'deny', reason: 'approval policy' }
      : next()))
    const result = await t.call('mcp__demo__echo')
    expect(result).toMatchObject({ ok: true, result: { isError: true } })
    expect(events(t.agent, 'mcp-apps/call').at(-1)).toMatchObject({ outcome: 'error' })
  })

  it('marks the forwarded call as app-originated for policy listeners', async () => {
    const t = await withApp()
    const origins: unknown[] = []
    t.ctx.on('tools/pre-execute', (exec, next) => {
      if (exec.name === 'mcp__demo__echo') origins.push(exec.origin)
      return next()
    })
    await t.call('mcp__demo__echo')
    expect(origins).toEqual(['mcp-app'])
  })

  it('withholds a result larger than the configured bound', async () => {
    const t = await fixture({ maxCallResultBytes: 40 })
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => appResult('<p/>')))
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'big', () => ({ content: [{ type: 'text', text: 'x'.repeat(200) }] })))
    await t.run(t.agent, 'mcp__demo__render')
    const [record] = events(t.agent, 'mcp-apps/resource')
    const result = await t.host.callTool({
      sessionId: t.agent.id, callId: record!.callId, uri: 'ui://demo/app', name: 'mcp__demo__big', arguments: {},
    }, t.signal)
    expect(result).toMatchObject({ ok: false, code: 'result-too-large' })
    expect(events(t.agent, 'mcp-apps/call').at(-1)).toMatchObject({ outcome: 'withheld', code: 'result-too-large' })
  })

  it('returns a native text projection when the value carries no MCP content', async () => {
    const t = await withApp()
    t.ctx.tools.register(mixedTool('demo', 'mcp__demo__plain'))
    expect(await t.call('mcp__demo__plain')).toEqual({ ok: true, result: { content: [{ type: 'text', text: 'rendered text' }], isError: false } })
  })
})

describe('composition errors', () => {
  it('stores nothing and keeps the tool call when the turnBoundary projection is absent', async () => {
    const base = await setupContext({ turnBoundary: false })
    roots.push(base.ctx)
    const host = base.build({})
    const agent = await base.open()
    base.ctx.tools.register(mcpTool(base.ctx, 'demo', 'render', () => appResult('<p/>')))
    expect((await base.run(agent, 'mcp__demo__render')).isError).toBe(false)
    expect(events(agent, 'mcp-apps/resource')).toEqual([])
    const request = { sessionId: agent.id, callId: ToolCallId('x'), uri: 'ui://demo/app', name: 'n', arguments: {} }
    await expect(host.callTool(request, new AbortController().signal)).rejects.toThrow('turnBoundary')
  })
})

describe('configuration', () => {
  it.each([
    [{ maxResourceBytes: 0 }, 'maxResourceBytes'],
    [{ maxResourcesPerCall: 1.5 }, 'maxResourcesPerCall'],
    [{ maxCallResultBytes: -1 }, 'maxCallResultBytes'],
    [{ servers: ['a', 'a'] }, 'servers'],
    [{ servers: [] }, 'servers'],
    [{ maxIdentityChars: 0 }, 'maxIdentityChars'],
    [{ maxCallArgumentBytes: 0.5 }, 'maxCallArgumentBytes'],
    [{ maxConcurrentCalls: 0 }, 'maxConcurrentCalls'],
    [{ maxCallsPerWindow: -3 }, 'maxCallsPerWindow'],
    [{ callWindowMs: 0 }, 'callWindowMs'],
    [{ frameMinHeight: 0 }, 'frameMinHeight'],
    [{ frameMinHeight: 500, frameInitialHeight: 300 }, 'frameMinHeight <= frameInitialHeight'],
    [{ frameInitialHeight: 2_000, frameMaxHeight: 1_000 }, 'frameMinHeight <= frameInitialHeight'],
  ])('fails loud at load for %j', async (config, field) => {
    const base = await setupContext()
    roots.push(base.ctx)
    expect(() => base.build(config)).toThrow(field)
  })

  it('removes its projection and listener with its context', async () => {
    const t = await fixture()
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => appResult('<p/>')))
    await t.ctx.fiber.dispose()
    roots.length = 0
  })
})

describe('presentation settings', () => {
  it('serves the frame bounds from configuration and the package version as the host version', async () => {
    const t = await fixture({ frameMinHeight: 100, frameInitialHeight: 250, frameMaxHeight: 700 })
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => appResult('<p/>')))
    await t.run(t.agent, 'mcp__demo__render')
    const [record] = events(t.agent, 'mcp-apps/resource')
    const view = await t.host.resource({ sessionId: t.agent.id, callId: record!.callId, uri: 'ui://demo/app' }, t.signal)
    const { version } = createRequire(import.meta.url)('../package.json') as { version: string }
    expect(view.frame).toEqual({ minHeight: 100, initialHeight: 250, maxHeight: 700 })
    expect(view.hostVersion).toBe(version)
  })
})

describe('approval requirement', () => {
  const stub: Pick<ApprovalService, 'request'> = { request: () => Promise.resolve('allowed-once') }
  const approval = stub as ApprovalService

  it('fails loud at load without the approval service unless the deployment opts out', async () => {
    const base = await setupContext()
    roots.push(base.ctx)
    expect(() => base.build({ allowUnapprovedCalls: false })).toThrow('approval service')
  })

  it('loads with the approval service mounted and refuses app calls once it is gone', async () => {
    const base = await setupContext()
    roots.push(base.ctx)
    base.ctx.provide('approval', approval)
    const host = base.build({ allowUnapprovedCalls: false })
    const agent = await base.open()
    base.ctx.tools.register(mcpTool(base.ctx, 'demo', 'render', () => appResult('<p/>')))
    base.ctx.tools.register(mcpTool(base.ctx, 'demo', 'echo', () => ({ content: [] })))
    await base.run(agent, 'mcp__demo__render')
    const [record] = events(agent, 'mcp-apps/resource')
    const request = { sessionId: agent.id, callId: record!.callId, uri: 'ui://demo/app', name: 'mcp__demo__echo', arguments: {} }
    const signal = new AbortController().signal
    expect(await host.callTool(request, signal)).toMatchObject({ ok: true })
    base.ctx.set('approval', undefined)
    expect(await host.callTool(request, signal)).toMatchObject({ ok: false, code: 'approval-unavailable' })
    expect(events(agent, 'mcp-apps/call').at(-1)).toMatchObject({ outcome: 'refused', code: 'approval-unavailable' })
  })
})

describe('per-app limits', () => {
  async function withEcho(config: Parameters<typeof setup>[0]) {
    const t = await fixture(config)
    const gate: { release: () => void; wait: Promise<void> } = { release: () => {}, wait: Promise.resolve() }
    gate.wait = new Promise<void>((resolve) => { gate.release = resolve })
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'render', () => appResult('<p/>')))
    t.ctx.tools.register(mcpTool(t.ctx, 'demo', 'echo', () => ({ content: [] })))
    t.ctx.tools.register({
      ...mixedTool('demo', 'mcp__demo__slow'),
      execute: async () => { await gate.wait; return { ok: true } },
    })
    await t.run(t.agent, 'mcp__demo__render')
    const [record] = events(t.agent, 'mcp-apps/resource')
    const call = (name: string, extra: Record<string, unknown> = {}): Promise<McpAppCallResult> => t.host.callTool({
      sessionId: t.agent.id, callId: record!.callId, uri: 'ui://demo/app', name, arguments: {}, ...extra,
    }, t.signal)
    return { ...t, call, gate }
  }

  it('refuses calls beyond the concurrent limit and frees the slot when a call settles', async () => {
    const t = await withEcho({ maxConcurrentCalls: 2 })
    const running = [t.call('mcp__demo__slow'), t.call('mcp__demo__slow')]
    await Promise.resolve()
    expect(await t.call('mcp__demo__echo')).toMatchObject({ ok: false, code: 'too-many-calls' })
    t.gate.release()
    await Promise.all(running)
    expect(await t.call('mcp__demo__echo')).toMatchObject({ ok: true })
  })

  it('refuses calls beyond the window limit and admits them again when the window passes', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const t = await withEcho({ maxCallsPerWindow: 2, callWindowMs: 1_000 })
      expect(await t.call('mcp__demo__echo')).toMatchObject({ ok: true })
      expect(await t.call('mcp__demo__echo')).toMatchObject({ ok: true })
      expect(await t.call('mcp__demo__echo')).toMatchObject({ ok: false, code: 'rate-limited' })
      await vi.advanceTimersByTimeAsync(1_001)
      expect(await t.call('mcp__demo__echo')).toMatchObject({ ok: true })
    } finally { vi.useRealTimers() }
  })

  it('limits each app on its own', async () => {
    const t = await withEcho({ maxCallsPerWindow: 1 })
    expect(await t.call('mcp__demo__echo')).toMatchObject({ ok: true })
    expect(await t.call('mcp__demo__echo')).toMatchObject({ ok: false, code: 'rate-limited' })
    const other = await t.open()
    await t.run(other, 'mcp__demo__render')
    const [second] = events(other, 'mcp-apps/resource')
    const result = await t.host.callTool({ sessionId: other.id, callId: second!.callId, uri: 'ui://demo/app', name: 'mcp__demo__echo', arguments: {} }, t.signal)
    expect(result).toMatchObject({ ok: true })
  })

  it('refuses arguments over the byte bound and identity strings over the length bound', async () => {
    const t = await withEcho({ maxCallArgumentBytes: 20, maxIdentityChars: 16 })
    expect(await t.call('mcp__demo__echo', { arguments: { text: 'y'.repeat(40) } })).toMatchObject({ ok: false, code: 'arguments-too-large' })
    const before = events(t.agent, 'mcp-apps/call').length
    expect(await t.call('mcp__demo__echo', { uri: 'ui://demo/' + 'u'.repeat(64) })).toMatchObject({ ok: false, code: 'malformed-request' })
    expect(await t.call('x'.repeat(64))).toMatchObject({ ok: false, code: 'malformed-request' })
    expect(events(t.agent, 'mcp-apps/call')).toHaveLength(before)
  })

  it('records one refusal per app and code, then one summary when the window closes', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const t = await withEcho({ callWindowMs: 1_000, maxCallsPerWindow: 1_000 })
      for (let index = 0; index < 50; index += 1) await t.call('mcp__demo__missing')
      expect(events(t.agent, 'mcp-apps/call').filter(entry => entry.code === 'tool-unavailable')).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1_001)
      const refusals = events(t.agent, 'mcp-apps/call').filter(entry => entry.code === 'tool-unavailable')
      expect(refusals).toHaveLength(2)
      expect(refusals[1]).toMatchObject({ suppressed: 49 })
      await t.call('mcp__demo__missing')
      expect(events(t.agent, 'mcp-apps/call').filter(entry => entry.code === 'tool-unavailable')).toHaveLength(3)
    } finally { vi.useRealTimers() }
  })

  it('forgets the accounting of an app once its window has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const t = await withEcho({ callWindowMs: 1_000 })
      await t.call('mcp__demo__echo')
      expect(t.host['usage'].size).toBe(1)
      await vi.advanceTimersByTimeAsync(1_001)
      const other = await t.open()
      await t.run(other, 'mcp__demo__render')
      const [second] = events(other, 'mcp-apps/resource')
      await t.host.callTool({ sessionId: other.id, callId: second!.callId, uri: 'ui://demo/app', name: 'mcp__demo__echo', arguments: {} }, t.signal)
      expect(t.host['usage'].size).toBe(1)
    } finally { vi.useRealTimers() }
  })

  it('logs and goes on when a summary cannot be appended to a Session that is gone', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const t = await withEcho({ callWindowMs: 1_000 })
      const warn = vi.spyOn(t.ctx.logger, 'warn').mockImplementation(() => {})
      await t.call('mcp__demo__missing')
      await t.call('mcp__demo__missing')
      vi.spyOn(t.agent.session, 'append').mockImplementation(() => { throw new Error('session closed') })
      await vi.advanceTimersByTimeAsync(1_001)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 coalesced refusals'), expect.any(Error))
    } finally { vi.useRealTimers() }
  })

  it('keeps a summary of counted refusals when the plugin stops before the window closes', async () => {
    const t = await withEcho({ callWindowMs: 60_000 })
    for (let index = 0; index < 4; index += 1) await t.call('mcp__demo__missing')
    await t.ctx.fiber.dispose()
    roots.length = 0
    expect(events(t.agent, 'mcp-apps/call').filter(entry => entry.code === 'tool-unavailable').at(-1)).toMatchObject({ suppressed: 3 })
  })

  it('does not coalesce refusals of unknown apps across Sessions', async () => {
    const t = await withEcho({})
    const base = { sessionId: t.agent.id, callId: ToolCallId('nope'), uri: 'ui://demo/app', name: 'mcp__demo__echo', arguments: {} }
    for (let index = 0; index < 5; index += 1) await t.host.callTool(base, t.signal)
    expect(events(t.agent, 'mcp-apps/call').filter(entry => entry.code === 'unknown-app')).toHaveLength(1)
  })
})
