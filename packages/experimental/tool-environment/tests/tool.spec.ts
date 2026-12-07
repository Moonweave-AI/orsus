/** The `environment` tool over the real environment service, bindings, and tool registry. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionEvent } from '@moonweaveai/cantilune-session'
import type { ToolRunContext } from '@moonweaveai/cantilune-tools'
import { EnvironmentError } from '@moonweaveai/cantilune-experimental-environment'
import { ENVIRONMENT_ACTION_CLASSES, ENVIRONMENT_ACTIONS } from '../src/index.ts'
import { EnvironmentToolError } from '../src/errors.ts'
import { boot, fakeAgent, fakeOf, IMAGE, OTHER_IMAGE, provideEgress, type Harness } from './harness.ts'

let harness: Harness | undefined
afterEach(async () => {
  await harness?.dispose()
  harness = undefined
})

describe('environment tool: result metadata', () => {
  it('keeps identifiers and outcomes of a result for UI cards', async () => {
    harness = await boot()
    const output = harness.tool().output
    expect(output?.presentationMeta?.({}, { action: 'snapshot', snapshotId: 'snap_1', snapshots: [{ id: 'x' }] })).toEqual({ action: 'snapshot', snapshotId: 'snap_1' })
    expect(output?.presentationMeta?.({}, 'plain')).toEqual({})
  })
})

describe('environment tool: status and snapshot', () => {
  it('reports an unbound Session and refuses actions that need a binding', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    expect(await harness.run(agent, { action: 'status' })).toEqual({ action: 'status', bound: false })
    await expect(harness.run(agent, { action: 'snapshot' })).rejects.toThrow('not bound to an environment')
    await expect(harness.run(agent, { action: 'forward_port', port: 3000 })).rejects.toThrow('not bound')
  })

  it('needs a calling Agent and honors cancellation', async () => {
    harness = await boot()
    const tool = harness.tool()
    await expect(tool.execute({ action: 'status' }, fakeOf<ToolRunContext>({ signal: new AbortController().signal }))).rejects.toThrow('calling Agent')
    const { agent } = fakeAgent('s1')
    await expect(harness.run(agent, { action: 'status' }, AbortSignal.abort())).rejects.toThrow()
  })

  it('reports facts of the bound environment with its snapshots and live network policy', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const before = await harness.run(agent, { action: 'status' })
    expect(before).toMatchObject({
      action: 'status', bound: true, provider: 'docker', isolation: 'container', state: 'running', image: IMAGE,
      network: { posture: 'balanced', allow: [], deny: [] }, gui: false, snapshots: [], forwards: [], pendingChanges: [], lastChanges: [],
    })
    provideEgress(harness.ctx, { allow: ['a.example.com'] })
    const taken = await harness.run(agent, { action: 'snapshot', label: 'before-work' })
    expect(taken).toMatchObject({ action: 'snapshot', label: 'before-work' })
    const after = await harness.run(agent, { action: 'status' })
    expect(after).toMatchObject({
      network: { allow: ['a.example.com'] },
      snapshots: [{ id: taken.snapshotId, label: 'before-work' }],
    })
  })

  it('names an unlabeled snapshot with the time, and records a resident actor', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent, 'own', 'res-1')
    const taken = await harness.run(agent, { action: 'snapshot', label: '  ' })
    expect(String(taken.label)).toMatch(/^snapshot-\d{4}-\d{2}-\d{2}T/u)
    const stored = harness.ctx.environments.getSnapshot(taken.snapshotId as never)
    expect(stored?.createdBy).toEqual({ kind: 'resident', id: 'res-1' })
    const other = fakeAgent('s2')
    await harness.bind(other.agent, 'project')
    const second = await harness.run(other.agent, { action: 'snapshot', label: 'x' })
    expect(harness.ctx.environments.getSnapshot(second.snapshotId as never)?.createdBy).toEqual({ kind: 'system', id: 'session:s2' })
  })

  it('reports a bound environment that no longer exists', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const real = harness.ctx.environments.get.bind(harness.ctx.environments)
    harness.ctx.environments.get = () => undefined
    await expect(harness.run(agent, { action: 'status' })).rejects.toThrow('no longer exists')
    harness.ctx.environments.get = real
  })

  it('classifies each action', () => {
    expect(ENVIRONMENT_ACTIONS.map(action => ENVIRONMENT_ACTION_CLASSES[action])).toEqual([
      'routine', 'routine', 'environment-widen', 'environment-widen', 'routine',
    ])
  })
})

describe('environment tool: widening and restarting changes', () => {
  async function bound(options: { egress?: boolean; mode?: 'own' | 'ephemeral' | 'host' } = {}) {
    const h = await boot()
    harness = h
    const handle = fakeAgent('s1')
    await h.bind(handle.agent, options.mode ?? 'own')
    const egress = options.egress === false ? undefined : provideEgress(h.ctx)
    return { h, ...handle, egress }
  }

  it('widens the network at once, syncs the record, and snapshots first when configured', async () => {
    const { h, agent, egress } = await bound()
    h.approve(agent)
    const result = await h.run(agent, { action: 'request_change', change: 'widen_network', domains: ['API.Example.com', 'api.example.com.', 'pypi.org'], reason: 'install packages' })
    expect(result).toMatchObject({ change: 'widen_network', applied: 'now', allowed: ['api.example.com', 'pypi.org'] })
    expect(egress?.widenings).toEqual([{
      id: result.environmentId, revision: 1, domains: ['api.example.com', 'pypi.org'], approvedBy: 'alice',
      reason: 'install packages (approval approval-call-1)',
    }])
    expect(h.ctx.environments.get(result.environmentId as never)?.network.allow).toEqual(['api.example.com', 'pypi.org'])
  })

  it('records the approving principal, or the decision source when no person decided', async () => {
    const { h, agent } = await bound()
    const call = { action: 'request_change', change: 'widen_network', domains: ['a.com'], reason: 'r' }
    h.approve(agent, 'call-human', { by: 'alice', source: 'inbox' })
    h.approve(agent, 'call-policy', { source: 'policy' })
    h.approve(agent, 'call-unknown', {})
    const approvers: string[] = []
    const record = h.ctx.get('egress')!.widenPolicy.bind(h.ctx.get('egress'))
    h.ctx.get('egress')!.widenPolicy = (id, revision, widening) => { approvers.push(`${widening.approvedBy.kind}:${widening.approvedBy.id}`); return record(id, revision, widening) }
    for (const callId of ['call-human', 'call-policy', 'call-unknown']) await h.run(agent, call, undefined, callId)
    expect(approvers).toEqual(['human:alice', 'system:approval:policy', 'system:approval:unknown'])
  })

  it('refuses to widen without a recorded approval, a rejected one, or one logged for another call', async () => {
    const { h, agent, egress } = await bound()
    const call = { action: 'request_change', change: 'widen_network', domains: ['a.com'], reason: 'r' }
    await expect(h.run(agent, call)).rejects.toThrow('no approval is recorded')
    const session = agent.session
    h.ctx.emit('session/event', session, fakeOf<SessionEvent>({ type: 'approval/asked', data: { id: 'r1', toolName: 'environment', callId: 'call-1' } }))
    h.ctx.emit('session/event', session, fakeOf<SessionEvent>({ type: 'approval/decided', data: { id: 'r1', outcome: 'rejected' } }))
    h.ctx.emit('session/event', session, fakeOf<SessionEvent>({ type: 'approval/asked', data: { id: 'r2', toolName: 'bash' } }))
    h.ctx.emit('session/event', session, fakeOf<SessionEvent>({ type: 'approval/decided', data: { id: 'r2', outcome: 'allowed-once' } }))
    h.ctx.emit('session/event', session, fakeOf<SessionEvent>({ type: 'turn/start', data: {} }))
    h.approve(agent, 'other-call')
    await expect(h.run(agent, call)).rejects.toThrow('no approval is recorded')
    expect(egress?.widenings).toEqual([])
  })

  it('consumes the approval of a call when it finishes', async () => {
    const { h, agent } = await bound()
    const call = { action: 'request_change', change: 'widen_network', domains: ['a.com'], reason: 'r' }
    h.approve(agent)
    await h.run(agent, call)
    await expect(h.run(agent, call)).rejects.toThrow('no approval is recorded')
  })

  it('reports a widening whose record update failed', async () => {
    const { h, agent } = await bound()
    h.approve(agent)
    const warn = vi.spyOn(h.ctx.logger, 'warn')
    h.ctx.environments.updateRecord = () => Promise.reject(new Error('conflict at /Users/me/state.db'))
    const failure = await h.run(agent, { action: 'request_change', change: 'widen_network', domains: ['a.com'], reason: 'r' }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ message: 'The network is widened, but the environment record was not updated; the Host log has the details.' })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('syncing the widened network'), expect.objectContaining({ message: 'conflict at /Users/me/state.db' }))
  })

  it('refuses widening without the egress service, without a policy, and on the Host', async () => {
    const without = await bound({ egress: false })
    await expect(without.h.run(without.agent, { action: 'request_change', change: 'widen_network', domains: ['a.com'], reason: 'r' })).rejects.toThrow('egress service')
    await without.h.dispose()
    const none = await boot()
    harness = none
    const handle = fakeAgent('s1')
    await none.bind(handle.agent)
    provideEgress(none.ctx, { none: true })
    await expect(none.run(handle.agent, { action: 'request_change', change: 'widen_network', domains: ['a.com'], reason: 'r' })).rejects.toThrow('no network policy')
    await none.dispose()
    const host = await bound({ mode: 'host' })
    await expect(host.h.run(host.agent, { action: 'request_change', change: 'widen_network', domains: ['a.com'], reason: 'r' })).rejects.toThrow('Host environment')
  })

  it('validates request_change arguments before any effect', async () => {
    const { h, agent } = await bound()
    const bad: [object, string][] = [
      [{ action: 'request_change', reason: 'r' }, 'needs change'],
      [{ action: 'request_change', change: 'widen_network', domains: ['a.com'] }, 'non-empty reason'],
      [{ action: 'request_change', change: 'widen_network', domains: [], reason: 'r' }, 'needs domains'],
      [{ action: 'request_change', change: 'widen_network', reason: 'r' }, 'needs domains'],
      [{ action: 'request_change', change: 'widen_network', domains: ['a b'], reason: 'r' }, 'needs domains'],
      [{ action: 'request_change', change: 'add_gpu', gpus: 0, reason: 'r' }, 'needs gpus'],
      [{ action: 'request_change', change: 'add_gpu', reason: 'r' }, 'needs gpus'],
      [{ action: 'request_change', change: 'change_image', image: 'ubuntu:latest', reason: 'r' }, 'digest-pinned'],
      [{ action: 'request_change', change: 'change_image', reason: 'r' }, 'non-empty image'],
      [{ action: 'restore' }, 'non-empty snapshotId'],
      [{ action: 'forward_port', port: 0 }, 'needs port'],
      [{ action: 'forward_port' }, 'needs port'],
    ]
    for (const [args, message] of bad) await expect(h.run(agent, args)).rejects.toThrow(message)
  })

  it('queues a GPU change for the next turn boundary and applies it between leases', async () => {
    const { h, agent, setStatus } = await bound()
    setStatus('running')
    const queued = await h.run(agent, { action: 'request_change', change: 'add_gpu', gpus: 2, reason: 'training' })
    expect(queued).toMatchObject({ change: 'add_gpu', applied: 'queued' })
    const id = queued.environmentId as never
    expect(h.ctx.environments.get(id)?.resources.gpus).toBe(0)
    expect(await h.run(agent, { action: 'status' })).toMatchObject({ pendingChanges: ['add_gpu'] })
    await h.ctx.waterfall('agent/pre-step', { agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal }, () => Promise.resolve({ kind: 'enter', messages: [] }))
    expect(h.ctx.environments.get(id)).toMatchObject({ state: 'running', resources: { gpus: 2 } })
    expect(h.docker.calls.reconfigure).toHaveLength(1)
    expect(await h.run(agent, { action: 'status' })).toMatchObject({ pendingChanges: [], lastChanges: [{ label: 'add_gpu', ok: true }], resources: { gpus: 2 } })
  })

  it('applies an image change at once for an idle Agent and rejects no-op changes', async () => {
    const { h, agent } = await bound()
    const result = await h.run(agent, { action: 'request_change', change: 'change_image', image: OTHER_IMAGE, reason: 'newer tools' })
    expect(result).toMatchObject({ applied: 'applied' })
    expect(h.ctx.environments.get(result.environmentId as never)?.image).toBe(OTHER_IMAGE)
    await expect(h.run(agent, { action: 'request_change', change: 'change_image', image: OTHER_IMAGE, reason: 'r' })).rejects.toThrow('already uses')
    await expect(h.run(agent, { action: 'request_change', change: 'add_gpu', gpus: 0, reason: 'r' })).rejects.toThrow('needs gpus')
  })

  it('reports a restarting change that failed while applying', async () => {
    const { h, agent } = await bound()
    const other = fakeAgent('s2')
    await h.bind(other.agent, 'own')
    // A second lease on the shared environment keeps it from suspending.
    const owned = h.bindings.current(agent)!.data
    const lease = await h.ctx.environments.lease(owned.environmentId, { id: 'keeper', kind: 'job', priority: 'work' })
    await expect(h.run(agent, { action: 'request_change', change: 'add_gpu', gpus: 1, reason: 'r' })).rejects.toThrow('add_gpu failed')
    expect(await h.run(agent, { action: 'status' })).toMatchObject({
      lastChanges: [{ label: 'add_gpu', ok: false, message: 'add_gpu failed: The environment is in a state that does not allow this request, for example another lease is active; check status and retry.' }],
    })
    await lease.release()
  })

  it('refuses restarting changes on the Host and on ephemeral environments, and a GPU count that is not larger', async () => {
    const host = await bound({ mode: 'host' })
    await expect(host.h.run(host.agent, { action: 'request_change', change: 'add_gpu', gpus: 1, reason: 'r' })).rejects.toThrow('Host environment')
    await host.h.dispose()
    const ephemeral = await bound({ mode: 'ephemeral' })
    await expect(ephemeral.h.run(ephemeral.agent, { action: 'request_change', change: 'change_image', image: OTHER_IMAGE, reason: 'r' })).rejects.toThrow('ephemeral')
    await ephemeral.h.dispose()
    const own = await bound()
    own.h.docker.calls.reconfigure.length = 0
    await own.h.run(own.agent, { action: 'request_change', change: 'add_gpu', gpus: 1, reason: 'r' })
    await expect(own.h.run(own.agent, { action: 'request_change', change: 'add_gpu', gpus: 1, reason: 'r' })).rejects.toThrow('already has 1 GPUs')
  })
})

describe('environment tool: restore', () => {
  it('restores a snapshot between leases with the tool approval, and leaves other restores unanswered', async () => {
    harness = await boot()
    const { agent, setStatus } = fakeAgent('s1')
    await harness.bind(agent)
    const taken = await harness.run(agent, { action: 'snapshot', label: 'good' })
    setStatus('running')
    const queued = await harness.run(agent, { action: 'restore', snapshotId: taken.snapshotId })
    expect(queued).toMatchObject({ action: 'restore', applied: 'queued' })
    expect(harness.docker.calls.restore).toEqual([])
    await harness.ctx.waterfall('agent/pre-step', { agent, messages: [], turn: 1, step: 1, signal: new AbortController().signal }, () => Promise.resolve({ kind: 'enter', messages: [] }))
    expect(harness.docker.calls.restore).toHaveLength(1)
    expect(await harness.run(agent, { action: 'status' })).toMatchObject({ lastChanges: [{ label: 'restore good', ok: true }] })
    // The approval covers that one restore only.
    const environments = harness.ctx.environments
    harness.ctx.emit('agent/disposed', { agent })
    await vi.waitFor(() => { expect(environments.activeLeaseCount(queued.environmentId as never)).toBe(0) })
    await expect(harness.ctx.environments.restore(queued.environmentId as never, taken.snapshotId as never, { kind: 'system', id: 'x' })).rejects.toMatchObject({ code: 'ENVIRONMENT_RESTORE_NOT_APPROVED' })
  })

  it('reports a failed restore for an idle Agent and refuses foreign snapshots, the Host, and ephemeral bindings', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const taken = await harness.run(agent, { action: 'snapshot', label: 'good' })
    const warn = vi.spyOn(harness.ctx.logger, 'warn')
    harness.docker.provider.restore = () => Promise.reject(new Error('disk full at /Users/me/.colima/volumes/data'))
    const failure = await harness.run(agent, { action: 'restore', snapshotId: taken.snapshotId }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ message: 'restore good failed: The provider could not complete the request; the Host log has the details.' })
    expect(warn).toHaveBeenCalledWith('environment tool: restore good failed.', expect.objectContaining({ message: 'disk full at /Users/me/.colima/volumes/data' }))
    const status = JSON.stringify(await harness.run(agent, { action: 'status' }))
    expect(status).not.toContain('/Users')
    expect(status).toContain('restore good failed: The provider could not')
    await expect(harness.run(agent, { action: 'restore', snapshotId: 'missing' })).rejects.toThrow('does not belong')
    const other = fakeAgent('s2')
    await harness.bind(other.agent, 'project')
    await expect(harness.run(other.agent, { action: 'restore', snapshotId: taken.snapshotId })).rejects.toThrow('does not belong')
    const host = fakeAgent('s3')
    await harness.bind(host.agent, 'host')
    await expect(harness.run(host.agent, { action: 'restore', snapshotId: 'x' })).rejects.toThrow('Host environment')
    const eph = fakeAgent('s4')
    await harness.bind(eph.agent, 'ephemeral')
    await expect(harness.run(eph.agent, { action: 'restore', snapshotId: 'x' })).rejects.toThrow('ephemeral')
  })
})

describe('environment tool: failure text', () => {
  it('never shows provider text, and maps service failure codes to fixed text', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const warn = vi.spyOn(harness.ctx.logger, 'warn')
    harness.docker.provider.snapshot = () => Promise.reject(new Error('cannot write /Users/me/.colima/docker.sock'))
    const failure = await harness.run(agent, { action: 'snapshot', label: 'x' }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ message: 'environment snapshot failed: The provider could not complete the request; the Host log has the details.' })
    expect(warn).toHaveBeenCalledWith('environment tool: environment snapshot failed.', expect.any(Error))
    const failing = vi.spyOn(harness.ctx.environments, 'snapshot').mockRejectedValue(new EnvironmentError('capacity at /var/run', 'ENVIRONMENT_CAPACITY'))
    const capacity = await harness.run(agent, { action: 'snapshot' }).catch((error: unknown) => error)
    expect(capacity).toMatchObject({ message: 'environment snapshot failed: The Host has no capacity to start the environment right now; retry later.' })
    failing.mockRestore()
  })

  it('keeps its own messages and the abort error of a cancelled call unchanged', async () => {
    harness = await boot()
    const { agent } = fakeAgent('s1')
    await harness.bind(agent)
    const controller = new AbortController()
    harness.ctx.environments.snapshot = () => { controller.abort(); return Promise.reject(new Error('aborted at /Users/me')) }
    await expect(harness.run(agent, { action: 'snapshot' }, controller.signal)).rejects.toThrow('aborted at /Users/me')
    await expect(harness.run(agent, { action: 'restore', snapshotId: 'missing' })).rejects.toThrow(EnvironmentToolError)
  })
})

describe('environment tool: presentation and plugin', () => {
  it('titles each call and result', async () => {
    harness = await boot()
    const tool = harness.tool()
    const titles = [
      [{ action: 'status' }, 'Environment status'],
      [{ action: 'snapshot' }, 'Snapshot environment'],
      [{ action: 'restore' }, 'Restore environment'],
      [{ action: 'request_change', change: 'add_gpu' }, 'Request environment change: add_gpu'],
      [{ action: 'request_change' }, 'Request environment change'],
      [{ action: 'forward_port', port: 3000 }, 'Forward port 3000'],
      [{ action: 'forward_port' }, 'Forward port'],
    ] as const
    for (const [args, title] of titles) expect(tool.presentCall?.(args)).toMatchObject({ card: 'generic', title })
    const ok = { content: [], isError: false } as never
    expect(tool.presentResult?.({ action: 'status' }, ok)).toMatchObject({ title: 'Environment status' })
    expect(tool.presentResult?.({ action: 'status' }, { content: [], isError: true })).toBeUndefined()
    expect(tool.output.render({ action: 'status' }, { action: 'status' })).toEqual([{ type: 'text', text: '{"action":"status"}' }])
  })

  it('rejects an empty relay command at load and removes the tool at disposal', async () => {
    await expect(boot({ config: { relayCommand: ' ' } })).rejects.toThrow('relayCommand must not be empty')
    harness = await boot()
    expect(harness.ctx.tools.get('environment')).toBeDefined()
    expect(harness.ctx.tools.attestedEffect(harness.tool())).toMatchObject({ effect: 'write' })
    const { tools } = harness.ctx
    await harness.dispose()
    expect(tools.get('environment')).toBeUndefined()
    harness = undefined
  })
})
