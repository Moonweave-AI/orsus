/** A Session that requests a tool under an archived resident raises and delivers one `archived-identity-acted` incident. */

import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import { InboxItemId, type HumanInboxItem, type HumanInboxService } from '@moonweaveai/cantilune-experimental-human-inbox'
import { ResidentArchived, type ResidentControlService } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId, type MemberRef, type PrincipalId, type ResidentState } from '@moonweaveai/cantilune-experimental-resident/types'
import { WatchdogHostServiceImpl } from '../src/service.ts'
import { hostHarness } from './harness.ts'

const ada = ResidentId('ada')

function view(state: ResidentState, humans: readonly PrincipalId[] = ['alice'], extraMembers: readonly MemberRef[] = []) {
  return {
    id: ada,
    state,
    charter: {
      budget: {},
      escalation: [...humans.map(principal => ({ kind: 'human' as const, principal })), ...extraMembers],
    },
  }
}

async function boot(
  state: ResidentState | undefined,
  options: {
    readonly charterHumans?: readonly PrincipalId[]
    readonly charterAgents?: readonly ResidentId[]
    /** Provide no resident registry, so the archived charter cannot be read. */
    readonly withoutResidents?: boolean
    /** Make escalation recipient lookup report the resident as archived regardless of its registry state. */
    readonly escalationArchived?: boolean
    readonly authorized?: readonly PrincipalId[]
    readonly operators?: readonly PrincipalId[]
    readonly mountDelivery?: boolean
    readonly escalationError?: Error
  } = {},
) {
  const harness = await hostHarness()
  const service = options.operators === undefined
    ? harness.service
    : new WatchdogHostServiceImpl(harness.ctx, harness.domain, {
      clock: harness.clock, externalSendTools: ['send_email'], operators: options.operators,
    })
  if (service !== harness.service) await harness.service.dispose()
  onTestFinished(async () => { await service.dispose(); await harness.domain.close(); await harness.ctx.fiber.dispose() })
  const bound = new Map<string, ResidentId>()
  harness.ctx.provide('residentBindings', { boundResidentId: (id: SessionId) => bound.get(id) })
  if (options.withoutResidents !== true) {
    const agents = (options.charterAgents ?? []).map(resident => ({ kind: 'agent' as const, resident }))
    harness.ctx.provide('residents', {
      get: () => (state === undefined ? undefined : view(state, options.charterHumans, agents)),
    } as never)
  }
  const alerts: { readonly to: readonly PrincipalId[]; readonly incidentId: string }[] = []
  if (options.mountDelivery === true) {
    const allowed = new Set(options.authorized ?? ['alice'])
    const controls: Pick<ResidentControlService, 'escalationRecipients' | 'authorizedHumans'> = {
      escalationRecipients: (residentId) => {
        if (options.escalationError !== undefined) return Promise.reject(options.escalationError)
        if (state === 'archived' || options.escalationArchived === true) return Promise.reject(new ResidentArchived(residentId, 'receive escalations'))
        return Promise.resolve([...allowed])
      },
      authorizedHumans: principals => Promise.resolve(principals.filter(p => allowed.has(p))),
    }
    const inbox: Pick<HumanInboxService, 'postSystemAlert'> = {
      postSystemAlert: (alert) => {
        alerts.push({ to: alert.to, incidentId: alert.incidentId })
        return Promise.resolve({
          item: { id: InboxItemId(`alert-${alerts.length}`) } as HumanInboxItem,
          created: true,
        })
      },
    }
    harness.ctx.provide('residentControls', controls as ResidentControlService)
    harness.ctx.provide('humanInbox', inbox as HumanInboxService)
  }
  return { ...harness, service, bound, alerts }
}

function requestTool(session: ReturnType<Awaited<ReturnType<typeof boot>>['ctx']['sessions']['create']>, name: string, callId: string): void {
  session.append('tool/call', { turn: 1, step: 0, callId: ToolCallId(callId), name, arguments: '{"secret":"x"}' })
}

describe('archived identity incident', () => {
  it('records one incident naming the tool, resident, and Session, delivers the alert to archived charter humans, and never logs arguments', async () => {
    const { ctx, service, bound, alerts } = await boot('archived', { mountDelivery: true, charterHumans: ['alice'], authorized: ['alice'] })
    const session = ctx.sessions.create()
    bound.set(session.id, ada)
    session.append('turn/start', { turn: 1 })
    requestTool(session, 'mail', 'c1')
    await vi.waitFor(() => { expect(service.listIncidents()[0]?.delivery?.state).toBe('delivered') })
    const [incident] = service.listIncidents()
    expect(incident).toMatchObject({
      rule: 'archived-identity-acted',
      action: 'notify',
      target: ada,
      residentId: ada,
      delivery: { state: 'delivered', inboxItem: 'alert-1' },
    })
    expect(incident?.evidence).toMatchObject({ toolName: 'mail', session: session.id, violation: 'archived-identity-acted' })
    expect(JSON.stringify(incident?.evidence)).not.toContain('secret')
    expect(alerts).toEqual([{ to: ['alice'], incidentId: `archived-identity:${session.id}:${ada}` }])

    requestTool(session, 'mail', 'c2')
    await Promise.resolve()
    expect(service.listIncidents()).toHaveLength(1)
    expect(alerts).toHaveLength(1)
  })

  it('falls back to configured operators when an archived resident charter has no authorized humans, and keeps non-archived errors pending', async () => {
    const fallback = await boot('archived', {
      mountDelivery: true, charterHumans: ['former-owner'], authorized: ['ops-1'], operators: ['ops-1'],
    })
    const session = fallback.ctx.sessions.create()
    fallback.bound.set(session.id, ada)
    requestTool(session, 'mail', 'c1')
    await vi.waitFor(() => { expect(fallback.service.listIncidents()[0]?.delivery?.state).toBe('delivered') })
    expect(fallback.alerts).toEqual([{ to: ['ops-1'], incidentId: `archived-identity:${session.id}:${ada}` }])

    const failing = await boot('archived', {
      mountDelivery: true, escalationError: new Error('directory offline'),
    })
    const warn = vi.spyOn(failing.ctx.logger, 'warn').mockImplementation(() => {})
    const session2 = failing.ctx.sessions.create()
    failing.bound.set(session2.id, ada)
    requestTool(session2, 'mail', 'c2')
    await vi.waitFor(() => { expect(failing.service.listIncidents()[0]?.delivery?.attempts).toBe(1) })
    expect(failing.service.listIncidents()[0]?.delivery?.state).toBe('pending')
    warn.mockRestore()
  })

  it('falls back to configured operators when the archived charter lists only agent members', async () => {
    const { ctx, service, alerts } = await boot('archived', {
      mountDelivery: true, charterHumans: [], charterAgents: [ResidentId('bob')], authorized: ['ops-1'], operators: ['ops-1'],
    })
    ctx.emit('autonomy/archived-resident-tool-attempt', ada, SessionId('agents-only'), 'lookup')
    await vi.waitFor(() => { expect(service.listIncidents()[0]?.delivery?.state).toBe('delivered') })
    expect(alerts).toEqual([{ to: ['ops-1'], incidentId: `archived-identity:agents-only:${ada}` }])
  })

  it.each([
    ['the resident registry is not mounted', { withoutResidents: true }],
    ['the archived charter has no human members and no operators are configured', { charterHumans: [] as PrincipalId[] }],
    ['no charter human is authorized and no operators are configured', { charterHumans: ['former-owner'], authorized: ['someone-else'] }],
  ] as const)('leaves the alert pending when %s', async (_name, options) => {
    const { ctx, service, alerts } = await boot('archived', { mountDelivery: true, escalationArchived: true, ...options })
    vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    ctx.emit('autonomy/archived-resident-tool-attempt', ada, SessionId('no-recipients'), 'lookup')
    await vi.waitFor(() => { expect(service.listIncidents()[0]?.delivery?.attempts).toBe(1) })
    expect(service.listIncidents()[0]?.delivery?.state).toBe('pending')
    expect(alerts).toEqual([])
  })

  it('keeps the dedupe entry of other residents in a Session when recording one resident fails', async () => {
    const { ctx, service } = await boot('archived')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const shared = SessionId('shared-session')
    ctx.emit('autonomy/archived-resident-tool-attempt', ada, shared, 'lookup')
    await vi.waitFor(() => { expect(service.listIncidents()).toHaveLength(1) })
    await service.dispose()
    ctx.emit('autonomy/archived-resident-tool-attempt', ResidentId('bob'), shared, 'lookup')
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('Watchdog could not record an archived-identity incident.', expect.objectContaining({ session: shared }))
    })
    // The first resident stays deduplicated: repeating it neither records nor warns again.
    const warnings = warn.mock.calls.length
    ctx.emit('autonomy/archived-resident-tool-attempt', ada, shared, 'lookup')
    await Promise.resolve()
    expect(warn).toHaveBeenCalledTimes(warnings)
  })

  it('records and delivers an incident for autonomy-observed stale-handle tool attempts', async () => {
    const { ctx, service, alerts } = await boot('archived', { mountDelivery: true, charterHumans: ['alice'], authorized: ['alice'] })
    const staleSession = SessionId('stale-handle-session')
    ctx.emit('autonomy/archived-resident-tool-attempt', ada, staleSession, 'lookup')
    await vi.waitFor(() => { expect(service.listIncidents()[0]?.delivery?.state).toBe('delivered') })
    expect(service.listIncidents()[0]).toMatchObject({
      rule: 'archived-identity-acted',
      residentId: ada,
      evidence: { toolName: 'lookup', session: staleSession, violation: 'archived-identity-acted' },
    })
    expect(alerts).toEqual([{ to: ['alice'], incidentId: `archived-identity:${staleSession}:${ada}` }])
  })

  it('judges a child Session by its nearest bound ancestor', async () => {
    const { ctx, service, bound } = await boot('archived')
    const parent = ctx.sessions.create()
    bound.set(parent.id, ada)
    const child = ctx.sessions.create(undefined, { meta: { parentSession: parent.id, origin: 'subagent' } })
    child.append('turn/start', { turn: 1 })
    requestTool(child, 'lookup', 'c1')
    await vi.waitFor(() => { expect(service.listIncidents()).toHaveLength(1) })
    expect(service.listIncidents()[0]?.evidence).toMatchObject({ session: child.id })
  })

  it('records nothing for an active resident, an unbound Session, or an unknown resident', async () => {
    for (const state of ['active', undefined] as const) {
      const { ctx, service, bound } = await boot(state)
      const session = ctx.sessions.create()
      bound.set(session.id, ada)
      requestTool(session, 'mail', 'c1')
      const unbound = ctx.sessions.create()
      requestTool(unbound, 'mail', 'c2')
      await service.dispose()
      expect(service.listIncidents()).toEqual([])
    }
  })

  it('records nothing without the resident services', async () => {
    const { ctx, domain, service } = await hostHarness()
    onTestFinished(async () => { await service.dispose(); await domain.close(); await ctx.fiber.dispose() })
    const session = ctx.sessions.create()
    requestTool(session, 'mail', 'c1')
    await service.dispose()
    expect(service.listIncidents()).toEqual([])
  })

  it('logs and recovers when resident binding resolution or incident recording fails', async () => {
    const { ctx, service, bound } = await boot('archived')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const broken = ctx.sessions.create()
    vi.spyOn(ctx.get('residentBindings')!, 'boundResidentId').mockImplementationOnce(() => { throw new Error('binding corrupt') })
    requestTool(broken, 'mail', 'c-broken')
    await Promise.resolve()
    expect(warn).toHaveBeenCalledWith('Watchdog could not resolve the resident of a Session.', expect.objectContaining({ session: broken.id }))
    expect(service.listIncidents()).toEqual([])

    // Recording after disposal fails with WatchdogClosed, logs a warning, and clears the dedupe entry.
    await service.dispose()
    const closedSession = ctx.sessions.create()
    bound.set(closedSession.id, ada)
    requestTool(closedSession, 'mail', 'c-closed')
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('Watchdog could not record an archived-identity incident.', expect.objectContaining({ session: closedSession.id }))
    })
    warn.mockRestore()
  })
})
