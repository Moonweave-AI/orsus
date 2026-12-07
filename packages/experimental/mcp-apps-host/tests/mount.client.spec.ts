/** The Remote, conversation node, dictionaries, and turn-tail entry leave with the plugin. */
import assert from 'node:assert/strict'
import { Context, Service } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/cantilune-session/types'
import { ToolCallId } from '@moonweaveai/cantilune-llm/brand'
import { expect, it, vi } from 'vitest'
import { SlotRegistry } from '@moonweaveai/cantilune-client-ui-renderer/client'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import type { StoredEntry } from '@moonweaveai/cantilune-client-ui-slots'
import { RemoteError, type RemoteResult, type TypertRemoteContribution } from '@moonweaveai/cantilune-typert-protocol'
import type { McpAppCallRequest, McpAppCallResult, McpAppResourceRequest, McpAppResourceView } from '../src/types.ts'
import type { McpAppEntry } from '../src/client/node.ts'
import type { McpAppsInjected } from '../src/client/McpAppsTail.tsx'
import { inject, mountMcpApps } from '../src/client/mount.ts'
import { mcpAppsDefinition } from '../src/client/node.ts'
import { appView } from './frame.client.ts'

const contribution: TypertRemoteContribution = { package: '@moonweaveai/cantilune-experimental-mcp-apps-host', descriptors: [] }
const sessionId = SessionId('apps-session')
const entry: McpAppEntry = { seq: 1, callId: ToolCallId('call-1'), uri: 'ui://demo/app', server: 'demo', resultText: undefined }

async function fixture() {
  const ctx = new Context(), unmount = vi.fn(async () => {})
  class TestRemote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(value: TypertRemoteContribution) { expect(value).toBe(contribution); return unmount }
  }
  new TestRemote()
  const resource = vi.fn<(request: McpAppResourceRequest, signal: AbortSignal) => Promise<RemoteResult<McpAppResourceView>>>(
    async () => ({ ok: true, value: appView('<p>doc</p>') }))
  const callTool = vi.fn<(request: McpAppCallRequest, signal: AbortSignal) => Promise<RemoteResult<McpAppCallResult>>>(
    async () => ({ ok: true, value: { ok: false, code: 'tool-unavailable', message: 'no' } }))
  ctx.provide('remote.mcpApps', { resource, callTool } as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const unregister = vi.fn()
  const register = vi.fn(() => unregister)
  ctx.provide('uiConversation', { events: { register } } as never)
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: { 'conversation.chat.turnTail': { kind: 'list', scope: 'session' } } } as never, () => null)
  return { ctx, resource, callTool, unmount, register, unregister }
}

function actionsOf(slot: StoredEntry): McpAppsInjected['actionsFor'] {
  assert(typeof slot.inject === 'function')
  const face: McpAppsInjected = slot.inject() as never
  return sessionId => face.actionsFor(sessionId)
}

it('declares the services it needs', () => {
  expect(inject).toEqual(['remote', 'slots', 'locale', 'uiConversation'])
})

it('registers the node and turn-tail entry, binds Remote calls to the Session, and withdraws UI before the Remote', async () => {
  const b = await fixture()
  try {
    const dispose = await mountMcpApps(b.ctx, contribution)
    expect(b.register).toHaveBeenCalledWith(mcpAppsDefinition)
    const slot = b.ctx.slots.entries('conversation.chat.turnTail')[0]
    assert(slot !== undefined)
    const actionsFor = actionsOf(slot)
    const actions = actionsFor(sessionId)
    expect(actionsFor(sessionId)).toBe(actions)
    expect(actionsFor(SessionId('other'))).not.toBe(actions)
    const signal = new AbortController().signal
    expect(await actions.load(entry, signal)).toEqual(appView('<p>doc</p>'))
    expect(b.resource).toHaveBeenCalledWith({ sessionId, callId: entry.callId, uri: entry.uri }, signal)
    expect(await actions.callTool(entry, 'mcp__demo__echo', { a: 1 }, signal)).toEqual({ ok: false, code: 'tool-unavailable', message: 'no' })
    expect(b.callTool).toHaveBeenCalledWith({ sessionId, callId: entry.callId, uri: entry.uri, name: 'mcp__demo__echo', arguments: { a: 1 } }, signal)
    await dispose()
    expect(b.unregister).toHaveBeenCalledOnce()
    expect(b.unmount).toHaveBeenCalledOnce()
    expect(b.ctx.slots.entries('conversation.chat.turnTail')).toEqual([])
  } finally { await b.ctx.fiber.dispose() }
})

it('rejects when a Remote result is a transport failure', async () => {
  const b = await fixture()
  try {
    const error = new RemoteError('mcpApps/unavailable', 'The app is unavailable', {})
    b.resource.mockResolvedValueOnce({ ok: false, error })
    b.callTool.mockResolvedValueOnce({ ok: false, error })
    await mountMcpApps(b.ctx, contribution)
    const slot = b.ctx.slots.entries('conversation.chat.turnTail')[0]
    assert(slot !== undefined)
    const actions = actionsOf(slot)(sessionId), signal = new AbortController().signal
    await expect(actions.load(entry, signal)).rejects.toBe(error)
    await expect(actions.callTool(entry, 'x', {}, signal)).rejects.toBe(error)
  } finally { await b.ctx.fiber.dispose() }
})

it('unmounts the Remote when UI registration fails', async () => {
  const b = await fixture()
  try {
    b.register.mockImplementation(() => { throw new Error('conversation node refused') })
    await expect(mountMcpApps(b.ctx, contribution)).rejects.toThrow('conversation node refused')
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally { await b.ctx.fiber.dispose() }
})
