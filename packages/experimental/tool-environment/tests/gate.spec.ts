/** The approval gate: which calls ask, and what the prompt shows. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PreToolDecision, ToolExecution } from '@moonweaveai/cantilune-tools'
import { approvalPrompt, readArguments } from '../src/tool.ts'
import { boot, fakeAgent, fakeOf, IMAGE, OTHER_IMAGE, provideEgress, type Harness } from './harness.ts'

let harness: Harness | undefined
afterEach(async () => {
  await harness?.dispose()
  harness = undefined
})

async function gate(h: Harness, name: string, args: unknown, agent?: ReturnType<typeof fakeAgent>['agent'], terminal: PreToolDecision = { kind: 'allow' }): Promise<PreToolDecision> {
  const exec = fakeOf<ToolExecution>({ name, arguments: args, ...agent === undefined ? {} : { agent } })
  return await h.ctx.waterfall('tools/pre-execute', exec, () => Promise.resolve(terminal))
}

describe('environment approval gate', () => {
  it('asks with the change diff for request_change and the snapshot for restore', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    provideEgress(harness.ctx, { allow: ['pypi.org', 'files.pythonhosted.org'] })
    const widen = await gate(harness, 'environment', { action: 'request_change', change: 'widen_network', domains: ['pypi.org'], reason: 'install' }, agent)
    expect(widen).toMatchObject({ kind: 'ask' })
    const text = widen.kind === 'ask' ? widen.reason ?? '' : ''
    expect(text).toContain('network.allow (2 allowed now, posture balanced)')
    expect(text).toContain('+ pypi.org')
    expect(text).toContain('Reason: install')
    expect(text).toContain('Takes effect at the next network request.')
    expect(widen.kind === 'ask' ? widen.displayReason : undefined).toEqual({ en: text })
    const stored = await gate(harness, 'environment', { action: 'request_change', change: 'widen_network', domains: ['x.org'], reason: 'r' }, agent)
    expect(stored.kind === 'ask' ? stored.reason : '').toContain('network.allow (2 allowed now, posture balanced)')
    const gpu = await gate(harness, 'environment', { action: 'request_change', change: 'add_gpu', gpus: 2, reason: 'train' }, agent)
    expect(gpu.kind === 'ask' ? gpu.reason : '').toContain('resources.gpus\n- 0\n+ 2')
    const image = await gate(harness, 'environment', { action: 'request_change', change: 'change_image', image: OTHER_IMAGE, reason: 'newer' }, agent)
    expect(image.kind === 'ask' ? image.reason : '').toContain(`+ ${OTHER_IMAGE}`)
    expect(image.kind === 'ask' ? image.reason : '').toContain('restarts')
    const taken = await harness.run(agent, { action: 'snapshot', label: 'good' })
    const restore = await gate(harness, 'environment', { action: 'restore', snapshotId: taken.snapshotId }, agent)
    expect(restore.kind === 'ask' ? restore.reason : '').toContain('Restore snapshot "good"')
  })

  it('lets routine, unrelated, unbound, unresolvable, and already denied calls through unchanged', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    const unbound = await gate(harness, 'environment', { action: 'request_change', change: 'add_gpu', gpus: 1, reason: 'r' }, agent)
    expect(unbound).toEqual({ kind: 'allow' })
    await harness.bind(agent)
    for (const args of [
      { action: 'status' }, { action: 'snapshot' }, { action: 'forward_port', port: 80 },
      { action: 'request_change', change: 'add_gpu' }, // invalid: no reason
      { action: 'restore', snapshotId: 'missing' },
      { action: 'unknown' }, 'text', null,
    ]) expect(await gate(harness, 'environment', args, agent)).toEqual({ kind: 'allow' })
    expect(await gate(harness, 'bash', { action: 'restore', snapshotId: 'x' }, agent)).toEqual({ kind: 'allow' })
    expect(await gate(harness, 'environment', { action: 'restore', snapshotId: 'x' })).toEqual({ kind: 'allow' })
    const denied = { kind: 'deny', reason: 'no' } as const
    expect(await gate(harness, 'environment', { action: 'request_change', change: 'add_gpu', gpus: 1, reason: 'r' }, agent, denied)).toEqual(denied)
  })

  it('does not ask for a call the body would refuse', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const widen = { action: 'request_change', change: 'widen_network', domains: ['a.com'], reason: 'r' }
    expect(await gate(harness, 'environment', widen, agent)).toEqual({ kind: 'allow' })
    provideEgress(harness.ctx, { none: true })
    expect(await gate(harness, 'environment', widen, agent)).toEqual({ kind: 'allow' })
    expect(await gate(harness, 'environment', { action: 'request_change', change: 'add_gpu', gpus: 1, reason: 'r' }, agent)).toMatchObject({ kind: 'ask' })
    expect(await gate(harness, 'environment', { action: 'request_change', change: 'change_image', image: IMAGE, reason: 'r' }, agent)).toEqual({ kind: 'allow' })
    const host = fakeAgent('s2')
    await harness.bind(host.agent, 'host')
    for (const args of [widen, { action: 'request_change', change: 'add_gpu', gpus: 1, reason: 'r' }, { action: 'restore', snapshotId: 'x' }]) {
      expect(await gate(harness, 'environment', args, host.agent)).toEqual({ kind: 'allow' })
    }
    const ephemeral = fakeAgent('s3')
    await harness.bind(ephemeral.agent, 'ephemeral')
    expect(await gate(harness, 'environment', { action: 'request_change', change: 'change_image', image: OTHER_IMAGE, reason: 'r' }, ephemeral.agent)).toEqual({ kind: 'allow' })
    const taken = await harness.run(agent, { action: 'snapshot', label: 'good' })
    const missing = vi.spyOn(harness.ctx.environments, 'getSnapshot').mockReturnValue(undefined)
    expect(await gate(harness, 'environment', { action: 'restore', snapshotId: taken.snapshotId }, agent)).toEqual({ kind: 'allow' })
    missing.mockRestore()
  })

  it('lets an unexpected failure of the preflight surface instead of hiding it', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    provideEgress(harness.ctx)
    harness.ctx.get('egress')!.getPolicy = () => { throw new Error('policy store down') }
    const request = { action: 'request_change', change: { kind: 'widen_network', domains: ['a.com'], reason: 'r' } } as const
    expect(() => approvalPrompt(harness!.ctx, agent, request)).toThrow('policy store down')
    // The gate hands the same failure to the tool body, which reports it, instead of asking.
    expect(await gate(harness, 'environment', { action: 'request_change', change: 'widen_network', domains: ['a.com'], reason: 'r' }, agent)).toEqual({ kind: 'allow' })
  })

  it('keeps the diff when an earlier listener already asked', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    provideEgress(harness.ctx)
    const widen = { action: 'request_change', change: 'widen_network', domains: ['pypi.org'], reason: 'install' }
    const plain = await gate(harness, 'environment', widen, agent, { kind: 'ask', reason: 'tainted turn' })
    expect(plain).toMatchObject({ kind: 'ask', reason: expect.stringMatching(/^tainted turn\n\nEnvironment .*\+ pypi\.org/su) as string })
    const localized = await gate(harness, 'environment', widen, agent, { kind: 'ask', reason: 'tainted', displayReason: { en: 'Tainted', zh: '受污染' } })
    expect(localized.kind === 'ask' ? localized.displayReason : undefined).toEqual({
      en: expect.stringContaining('Tainted\n\nEnvironment') as string, zh: expect.stringContaining('受污染\n\nEnvironment') as string,
    })
    const bare = await gate(harness, 'environment', widen, agent, { kind: 'ask' })
    expect(bare).toMatchObject({ kind: 'ask', reason: expect.stringContaining('+ pypi.org') as string })
    expect(await gate(harness, 'environment', { action: 'status' }, agent, { kind: 'ask', reason: 'x' })).toEqual({ kind: 'ask', reason: 'x' })
  })

  it('does not ask when the environment record is gone', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    harness.ctx.environments.get = () => undefined
    expect(approvalPrompt(harness.ctx, agent, { action: 'restore', snapshotId: 'x' })).toBeUndefined()
  })

  it('reads only typed fields of the arguments', () => {
    expect(readArguments({ action: 'request_change', change: 'add_gpu', gpus: 'two', domains: ['a', 1], port: '1', close: 'yes', label: 1 })).toEqual({
      action: 'request_change', change: 'add_gpu', gpus: undefined, domains: ['a'], port: undefined, close: undefined, label: undefined,
      snapshotId: undefined, image: undefined, reason: undefined,
    })
    expect(readArguments({ action: 'status', change: 5 })).toMatchObject({ change: undefined })
    expect(readArguments({ action: 'forward_port', port: 80, close: true })).toMatchObject({ port: 80, close: true })
  })
})
