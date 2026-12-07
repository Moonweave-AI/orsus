/** The `request_change` takeover request: approval prompt, approved start, and the failures the model can act on. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { PreToolDecision, ToolExecution } from '@moonweaveai/cantilune-tools'
import { readArguments } from '../src/tool.ts'
import { resolveRequest, type EnvironmentToolArguments } from '../src/request.ts'
import { IMAGE, boot, fakeAgent, fakeOf, type Harness } from './harness.ts'

let harness: Harness | undefined
afterEach(async () => {
  await harness?.dispose()
  harness = undefined
})

const withDisplay = () => boot({ image: IMAGE.replace('/env-core@', '/env-gui@') })

const CALL = { action: 'request_change', takeover: 'browser', reason: 'sign in to the portal' }

async function gate(h: Harness, args: unknown, agent: ReturnType<typeof fakeAgent>['agent'] | undefined): Promise<PreToolDecision> {
  const exec = fakeOf<ToolExecution>({ name: 'environment', arguments: args, ...agent === undefined ? {} : { agent } })
  return await h.ctx.waterfall('tools/pre-execute', exec, () => Promise.resolve({ kind: 'allow' as const }))
}

/** Provide a takeover service double that records starts. */
function provideTakeover(h: Harness, start: (agent: unknown, surface: string) => { id: string } = () => ({ id: 'takeover-1' })) {
  const calls: Array<{ agent: unknown; surface: string }> = []
  h.ctx.provide('environmentTakeover', fakeOf<Context['environmentTakeover']>({
    start: (agent: unknown, surface: string) => { calls.push({ agent, surface }); return start(agent, surface) },
  }))
  return calls
}

describe('environment tool: takeover request', () => {
  it('asks with a takeover prompt that says what the human does and when it applies', async () => {
    harness = await withDisplay()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    provideTakeover(harness)
    const decision = await gate(harness, CALL, agent)
    const text = decision.kind === 'ask' ? decision.reason ?? '' : ''
    expect(text).toContain('Reason: sign in to the portal')
    expect(text).toContain('takeover (browser)')
    expect(text).toContain('+ you control the browser until you return control')
    expect(text).toContain('Takes effect when you approve')
  })

  it('skips approval and rejects the tool call on an isolated binding without a display', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const calls = provideTakeover(harness)
    expect(await gate(harness, CALL, agent)).toEqual({ kind: 'allow' })
    harness.approve(agent)
    await expect(harness.run(agent, CALL)).rejects.toThrow('needs an environment image with a virtual display')
    expect(calls).toEqual([])
  })

  it('does not ask when the call cannot run: unbound, Host world, no takeover service, or a bad request', async () => {
    harness = await withDisplay()
    const { agent } = fakeAgent('s1')
    expect(await gate(harness, CALL, agent)).toEqual({ kind: 'allow' })
    await harness.bind(agent)
    expect(await gate(harness, CALL, agent)).toEqual({ kind: 'allow' })
    provideTakeover(harness)
    const host = fakeAgent('s2')
    await harness.bind(host.agent, 'host')
    expect(await gate(harness, CALL, host.agent)).toEqual({ kind: 'allow' })
    expect(await gate(harness, { ...CALL, reason: '' }, agent)).toEqual({ kind: 'allow' })
    expect(await gate(harness, { ...CALL, change: 'add_gpu' }, agent)).toEqual({ kind: 'allow' })
  })

  it('starts the takeover after approval and reports the identifiers, not the human state', async () => {
    harness = await withDisplay()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const calls = provideTakeover(harness)
    harness.approve(agent)
    const result = await harness.run(agent, CALL)
    expect(result).toMatchObject({ action: 'request_change', change: 'takeover', surface: 'browser', takeoverId: 'takeover-1', applied: 'now' })
    expect(result.environmentId).toEqual(expect.any(String))
    expect(calls).toEqual([{ agent, surface: 'browser' }])
    const output = harness.tool().output
    expect(output?.presentationMeta?.({}, { action: 'request_change', surface: 'browser', takeoverId: 'takeover-1', applied: 'now' })).toMatchObject({ surface: 'browser', takeoverId: 'takeover-1' })
  })

  it('refuses to start without a recorded approval', async () => {
    harness = await withDisplay()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const calls = provideTakeover(harness)
    await expect(harness.run(agent, CALL)).rejects.toThrow('needs an approved request')
    expect(calls).toEqual([])
  })

  it('keeps approval ownership and cleanup separate for Sessions that reuse a call id', async () => {
    harness = await withDisplay()
    const { agent: first } = fakeAgent('s1')
    const { agent: second } = fakeAgent('s2')
    await harness.bind(first)
    await harness.bind(second)
    const calls = provideTakeover(harness)
    harness.approve(first)
    await expect(harness.run(second, CALL)).rejects.toThrow('needs an approved request')
    await harness.run(second, { action: 'status' })
    await expect(harness.run(first, CALL)).resolves.toMatchObject({ takeoverId: 'takeover-1' })
    expect(calls).toEqual([{ agent: first, surface: 'browser' }])
  })

  it('tells the model when the environment view is not mounted, and for an unbound or Host Session', async () => {
    harness = await withDisplay()
    const { agent } = fakeAgent('s1')
    await expect(harness.run(agent, CALL)).rejects.toThrow('not bound')
    await harness.bind(agent)
    harness.approve(agent)
    await expect(harness.run(agent, CALL)).rejects.toThrow('needs the environment view')
    const host = fakeAgent('s2')
    await harness.bind(host.agent, 'host')
    await expect(harness.run(host.agent, CALL)).rejects.toThrow('does not apply to the Host environment')
  })

  it('tells the model when the takeover service is not usable', async () => {
    harness = await withDisplay()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    harness.ctx.provide('environmentTakeover', fakeOf<Context['environmentTakeover']>({}))
    harness.approve(agent)
    await expect(harness.run(agent, CALL)).rejects.toThrow('needs the environment view')
  })

  it('maps takeover start failures to fixed text and hides unknown ones', async () => {
    harness = await withDisplay()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const coded = (code: string): Error => Object.assign(new Error('Host path /Users/x/secret'), { code })
    let failure: unknown = coded('VIEW_TAKEOVER_ACTIVE')
    provideTakeover(harness, () => { throw failure })
    harness.approve(agent)
    await expect(harness.run(agent, CALL)).rejects.toThrow('takeover failed: A takeover is already in progress for this Session.')
    failure = coded('VIEW_CLOSED')
    harness.approve(agent)
    await expect(harness.run(agent, CALL)).rejects.toThrow('takeover failed: The takeover service is stopping.')
    failure = coded('OTHER')
    harness.approve(agent)
    const warn = vi.spyOn(harness.ctx.logger, 'warn').mockImplementation(() => {})
    const error = await harness.run(agent, CALL).catch((caught: unknown) => caught)
    expect((error as Error).message).toBe('environment request_change failed: The provider could not complete the request.')
    expect(warn).toHaveBeenCalledExactlyOnceWith('environment tool: environment request_change failed.')
    failure = 'not an error'
    harness.approve(agent)
    await expect(harness.run(agent, CALL)).rejects.toThrow('request_change failed')
  })

  it('validates the request: a reason is required and change and takeover are exclusive', () => {
    expect(resolveRequest({ action: 'request_change', takeover: 'browser', reason: ' sign in ' })).toEqual({
      action: 'request_change', change: { kind: 'takeover', surface: 'browser', reason: 'sign in' },
    })
    expect(() => resolveRequest({ action: 'request_change', takeover: 'browser' })).toThrow('non-empty reason')
    expect(() => resolveRequest({ action: 'request_change', takeover: 'browser', change: 'add_gpu', reason: 'r' })).toThrow('either change or takeover')
    expect(() => resolveRequest({ action: 'request_change', reason: 'r' })).toThrow('takeover: browser')
  })

  it('reads the takeover argument and titles the call for the card', async () => {
    expect(readArguments(CALL)).toMatchObject({ takeover: 'browser' })
    expect(readArguments({ action: 'status', takeover: 5 })).toMatchObject({ takeover: undefined })
    harness = await withDisplay()
    const tool = harness.tool()
    const takeover: EnvironmentToolArguments = { action: 'request_change', takeover: 'browser', reason: 'sign in' }
    const gpu: EnvironmentToolArguments = { action: 'request_change', change: 'add_gpu' }
    expect(tool.presentCall?.(takeover)).toMatchObject({ title: 'Request browser takeover' })
    expect(tool.presentCall?.(gpu)).toMatchObject({ title: 'Request environment change: add_gpu' })
  })
})
