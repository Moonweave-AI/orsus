import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { EgressAuditEvent } from '@moonweaveai/dsh-experimental-environment-egress'
import { EnvironmentError, EnvironmentId, environmentHost, type FakeEnvironment } from './environment-host.ts'
import { WatchdogAuditFailed, WatchdogClosed, WatchdogEnvironmentControlUnavailable } from '../src/errors.ts'

const contexts: Context[] = []
const ID = EnvironmentId('env-1')
const running = (overrides: Partial<FakeEnvironment> = {}): FakeEnvironment => ({
  id: ID, state: 'running', stats: { memoryMiB: 512, cpuSeconds: 42, diskMiB: 300, running: true }, ...overrides,
})
const request = { environmentId: ID, rule: 'environment-cpu-runaway', reason: 'cpu above limit' }

async function boot(
  environments: FakeEnvironment[],
  options: Parameters<typeof environmentHost>[1] = {},
) {
  const host = await environmentHost(environments, options)
  contexts.push(host.ctx)
  return host
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
})

describe('queryEnvironments', () => {
  it('reports running environments with their metered state and counted activity', async () => {
    const { ctx, service, clock } = await boot([running(), running({ id: EnvironmentId('env-2'), state: 'suspended' })])
    const at = clock.now().getTime()
    ctx.emit('environment/lifecycle', { kind: 'resumed', from: 'suspended', environmentId: ID, owner: { kind: 'resident', id: 'r' }, at })
    const egress = (action: EgressAuditEvent['action'], decision: 'allow' | 'deny'): EgressAuditEvent => ({
      seq: 1, timestamp: at, component: 'gateway', environmentId: ID, action, target: 'example.com:443', decision, posture: 'balanced',
      tainted: false, reason: 'test',
    })
    ctx.emit('egress/audit', egress('http-forward', 'allow'))
    ctx.emit('egress/audit', egress('http-connect', 'deny'))
    ctx.emit('egress/audit', egress('policy-update', 'allow'))
    await expect(service.queryEnvironments({ windowMinutes: 10 })).resolves.toEqual([{
      environmentId: ID, ownerKind: 'resident', cpuSeconds: 42, diskMiB: 300, restarts: 1, egressRequests: 2, egressDenied: 1,
    }])
  })

  it('reports an unmeasured disk as null, omits an environment whose stats fail, and forgets a destroyed one', async () => {
    const warn = vi.fn()
    const { ctx, service, clock } = await boot([
      running({ stats: { memoryMiB: 1, cpuSeconds: 1, running: true } }),
      running({ id: EnvironmentId('env-2'), stats: new Error('provider down') }),
    ])
    vi.spyOn(ctx.logger, 'warn').mockImplementation(warn)
    const owner = { kind: 'resident', id: 'r' } as const
    ctx.emit('environment/lifecycle', { kind: 'resumed', from: 'stopped', environmentId: ID, owner, at: clock.now().getTime() })
    await expect(service.queryEnvironments({ windowMinutes: 5 }))
      .resolves.toMatchObject([{ environmentId: ID, diskMiB: null, restarts: 1 }])
    expect(warn).toHaveBeenCalledOnce()
    ctx.emit('environment/lifecycle', {
      kind: 'destroyed', reason: 'requested', keepVolumes: false, environmentId: ID, owner, at: clock.now().getTime(),
    })
    await expect(service.queryEnvironments({ windowMinutes: 5 })).resolves.toMatchObject([{ restarts: 0 }])
  })

  it('answers with no samples when no environment service is mounted', async () => {
    const { service } = await boot([], { environmentService: false })
    await expect(service.queryEnvironments({ windowMinutes: 5 })).resolves.toEqual([])
  })
})

describe('queryCapabilities', () => {
  it('advertises the environment operations only when their services are mounted', async () => {
    expect(await (await boot([running()])).service.queryCapabilities()).toEqual(['deliverNotification', 'queryEnvironments', 'suspendEnvironment'])
    expect(await (await boot([running()], { inbox: false })).service.queryCapabilities()).toEqual(['deliverNotification', 'queryEnvironments'])
    expect(await (await boot([], { environmentService: false })).service.queryCapabilities()).toEqual(['deliverNotification'])
  })
})

describe('suspendEnvironment', () => {
  it('audits who asked and why before it suspends and the outcome after', async () => {
    const { ctx, service, suspend } = await boot([running()])
    await expect(service.suspendEnvironment(request)).resolves.toEqual({ recorded: true, enforced: true })
    expect(suspend).toHaveBeenCalledExactlyOnceWith(ID, { force: true })
    await vi.waitFor(() => { expect(ctx.humanInbox.auditStream!.read({ kind: 'environment-lifecycle' })).toHaveLength(1) })
    const records = ctx.humanInbox.auditStream!.read({ limit: 10 })
    expect(records.map(record => [record.kind, record.detail['phase'] ?? record.detail['kind']])).toEqual([
      ['environment-control', 'requested'], ['environment-lifecycle', 'suspended'], ['environment-control', 'suspended'],
    ])
    expect(records[0]).toMatchObject({
      actor: { kind: 'system', source: 'watchdog' }, subject: ID,
      detail: { operation: 'suspend', requestedBy: 'watchdog', rule: 'environment-cpu-runaway', reason: 'cpu above limit' },
    })
  })

  it('changes and records nothing for an unknown or already suspended environment', async () => {
    const { ctx, service, suspend } = await boot([running({ state: 'suspended' })])
    await expect(service.suspendEnvironment(request)).resolves.toEqual({ recorded: false, enforced: false })
    await expect(service.suspendEnvironment({ ...request, environmentId: 'nope' })).resolves.toEqual({ recorded: false, enforced: false })
    expect(suspend).not.toHaveBeenCalled()
    expect(ctx.humanInbox.auditStream!.read()).toEqual([])
  })

  it('leaves the environment running when the request cannot be audited', async () => {
    const { ctx, service, suspend } = await boot([running()])
    const error = await service.suspendEnvironment({ ...request, reason: 'wrote /Users/someone/project' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(WatchdogAuditFailed)
    expect((error as WatchdogAuditFailed).code).toBe('WATCHDOG_AUDIT_FAILED')
    expect(suspend).not.toHaveBeenCalled()
    expect(ctx.humanInbox.auditStream!.read()).toEqual([])
  })

  it('audits a failed suspension with the owner error code and not its message', async () => {
    const failure = new EnvironmentError('failed at /Users/someone/data', 'ENVIRONMENT_INVALID_STATE')
    const { ctx, service } = await boot([running()], { suspendError: failure })
    await expect(service.suspendEnvironment(request)).resolves.toEqual({ recorded: true, enforced: false })
    const records = ctx.humanInbox.auditStream!.read()
    expect(records.map(record => record.detail['phase'])).toEqual(['requested', 'failed'])
    expect(records[1]?.detail['errorCode']).toBe('ENVIRONMENT_INVALID_STATE')
    expect(JSON.stringify(records)).not.toContain('/Users/')
  })

  it('names an unknown failure code and logs an outcome record that could not be stored', async () => {
    const { ctx, service } = await boot([running()], { suspendError: new Error('boom') })
    const stream = ctx.humanInbox.auditStream!
    const append = stream.append.bind(stream)
    let calls = 0
    vi.spyOn(stream, 'append').mockImplementation((record) => {
      calls += 1
      return calls === 1 ? append(record) : Promise.reject(new Error('disk full'))
    })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    await expect(service.suspendEnvironment(request)).resolves.toEqual({ recorded: true, enforced: false })
    expect(warn).toHaveBeenCalledWith('Watchdog could not store the outcome of an environment suspension.', expect.objectContaining({ environment: ID }))
  })

  it('fails loud without the environment service or the audit stream', async () => {
    const noEnvironments = await boot([], { environmentService: false })
    await expect(noEnvironments.service.suspendEnvironment(request)).rejects.toMatchObject({ code: 'WATCHDOG_ENVIRONMENT_CONTROL_UNAVAILABLE', missing: 'environments' })
    const noInbox = await boot([running()], { inbox: false })
    await expect(noInbox.service.suspendEnvironment(request)).rejects.toBeInstanceOf(WatchdogEnvironmentControlUnavailable)
    await expect(noInbox.service.suspendEnvironment(request)).rejects.toMatchObject({ missing: 'audit-stream' })
    expect(noInbox.suspend).not.toHaveBeenCalled()
  })

  it('refuses after the service is disposed', async () => {
    const { service } = await boot([running()])
    await service.dispose()
    await expect(service.suspendEnvironment(request)).rejects.toBeInstanceOf(WatchdogClosed)
  })
})
