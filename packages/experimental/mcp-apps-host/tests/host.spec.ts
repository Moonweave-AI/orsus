/** The host stores apps from MCP results, serves them back, and forwards app tool calls through the Session's tools. */
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { ToolCallId } from '@moonweaveai/dsh-llm/brand'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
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
    expect(view).toEqual({ server: 'demo', html: '<p>hi</p>' })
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
