/** A Session that requests a tool under an archived resident raises one `archived-identity-acted` incident. */

import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import { SessionId } from '@moonweaveai/dsh-session'
import { ResidentId, type ResidentState, type ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
import { hostHarness } from './harness.ts'

const ada = ResidentId('ada')

function view(state: ResidentState): ResidentView {
  return { id: ada, state, charter: { budget: {} } } as ResidentView
}

async function boot(state: ResidentState | undefined) {
  const harness = await hostHarness()
  onTestFinished(async () => { await harness.service.dispose(); await harness.domain.close(); await harness.ctx.fiber.dispose() })
  const bound = new Map<string, ResidentId>()
  harness.ctx.provide('residentBindings', { boundResidentId: (id: SessionId) => bound.get(id) })
  harness.ctx.provide('residents', { get: () => (state === undefined ? undefined : view(state)) } as never)
  return { ...harness, bound }
}

function requestTool(session: ReturnType<Awaited<ReturnType<typeof boot>>['ctx']['sessions']['create']>, name: string, callId: string): void {
  session.append('tool/call', { turn: 1, step: 0, callId: ToolCallId(callId), name, arguments: '{"secret":"x"}' })
}

describe('archived identity incident', () => {
  it('records one incident naming the tool, resident, and Session, and never the arguments', async () => {
    const { ctx, service, bound } = await boot('archived')
    const session = ctx.sessions.create()
    bound.set(session.id, ada)
    session.append('turn/start', { turn: 1 })
    requestTool(session, 'mail', 'c1')
    await vi.waitFor(() => { expect(service.listIncidents()).toHaveLength(1) })
    const [incident] = service.listIncidents()
    expect(incident).toMatchObject({ rule: 'archived-identity-acted', action: 'notify', target: ada, residentId: ada })
    expect(incident?.evidence).toMatchObject({ toolName: 'mail', session: session.id, violation: 'archived-identity-acted' })
    expect(JSON.stringify(incident?.evidence)).not.toContain('secret')

    requestTool(session, 'mail', 'c2')
    await Promise.resolve()
    expect(service.listIncidents()).toHaveLength(1)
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
      await new Promise<void>((resolve) => { setTimeout(resolve, 5) })
      expect(service.listIncidents()).toEqual([])
    }
  })

  it('records nothing without the resident services', async () => {
    const { ctx, service } = await hostHarness()
    onTestFinished(async () => { await service.dispose(); await ctx.fiber.dispose() })
    const session = ctx.sessions.create()
    requestTool(session, 'mail', 'c1')
    await new Promise<void>((resolve) => { setTimeout(resolve, 5) })
    expect(service.listIncidents()).toEqual([])
  })
})
