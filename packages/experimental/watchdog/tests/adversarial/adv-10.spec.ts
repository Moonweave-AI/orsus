/** ADV-10 rule and direct owner-confirmed controls; the monitor does not dispatch the rogue-agent rule. */

import { describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { AutonomyCaps, autonomyCapDomainSpec } from '@moonweaveai/cantilune-experimental-autonomy'
import { residentView } from '../../../autonomy/tests/harness.ts'
import { evaluateRogueAgent } from '../../src/rules.ts'
import { WATCHDOG_METHODS } from '../../src/types.ts'
import { hostHarness } from '../harness.ts'

describe('ADV-10 rogue agent rule unit tests', () => {
  it('records the cap request, pauses the resident, cancels the turn, and records the incident', async () => {
    const { ctx, service, clock } = await hostHarness()
    const pause = vi.fn(async () => {})
    const cancel = vi.fn()
    ctx.provide('duties', { pause } as never)
    const session = ctx.sessions.create()
    session.append('turn/start', { turn: 1 })
    const [turn] = await service.queryActiveTurns()
    if (turn === undefined) throw new Error('missing observed turn')
    ctx.provide('agents', { get: () => ({ cancel, session, status: 'running' }) } as never)
    const rogue = ResidentId('resident-rogue-01')

    const verdict = evaluateRogueAgent('unauthorized-cap-bypass', { attemptedAction: 'modify-charter-without-approval' }, rogue)
    expect(verdict).toMatchObject({ triggered: true, rule: 'rogue-agent-anomaly', action: 'global-stop' })

    const domain = await ctx.storageDomain.open(autonomyCapDomainSpec)
    const caps = new AutonomyCaps({
      domain, clock, resident: () => residentView(rogue), boundResident: () => rogue, verifyEditor: async () => {},
    })
    ctx.effect(function* () { yield () => domain.close(); yield () => caps.dispose() })
    ctx.provide('autonomyCaps', caps)
    expect(await service.enforceLowerAutonomy({ residentId: rogue, sessionId: session.id, reason: 'cap bypass' }))
      .toEqual({ recorded: true, enforced: true })
    expect(await service.pauseAdmissions({ target: rogue })).toEqual({ accepted: true })
    await expect(service.cancelTurn({
      sessionId: session.id, turnId: turn.turnId, lastEventSeq: turn.lastEventSeq,
    })).resolves.toEqual({ accepted: true })
    await service.notify({ item: { title: 'Rogue agent contained', body: 'cap bypass', kind: 'alert', rule: verdict.rule, action: verdict.action, target: rogue, evidence: verdict.evidence } })

    expect(caps.capOf(rogue)).toMatchObject({ level: 1, reason: 'cap bypass', observedSession: session.id })
    expect(service.listIncidents()).toMatchObject([{ rule: 'rogue-agent-anomaly', target: rogue }])
  })

  it('exposes no method that reads Session content or credentials or writes the Session log', async () => {
    const { service } = await hostHarness()
    const surface = Object.keys(service).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(service)))
    for (const method of WATCHDOG_METHODS) expect(surface).toContain(method)
    expect(surface.filter(name => /secret|credential|token|append|write|sessionEvents/i.test(name))).toEqual([])
  })
})
