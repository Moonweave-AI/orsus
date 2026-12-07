/** Child turn breaches must cap the resident's bound ancestor and every descendant tool invocation. */

import { expect, it, vi } from 'vitest'
import type { ToolDefinition } from '@moonweaveai/cantilune-tools'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import type { ResidentMemoryLink } from '@moonweaveai/cantilune-experimental-resident'
import { boot, agentOf, charter, ResidentId, turnToken } from '../../autonomy/tests/harness.ts'
import { WatchdogFixtureSessionQuery } from './harness.ts'
import { WatchdogHostServiceImpl } from '../src/service.ts'
import { watchdogDomainSpec } from '../src/schema.ts'
import { WatchdogRunner } from '../src/runner.ts'

it('caps a resident after a nested child breach and refuses sibling and ancestor tool bodies', async () => {
  const host = await boot()
  await host.ctx.plugin(WatchdogFixtureSessionQuery)
  const parent = agentOf('parent', host.ctx)
  host.bind(parent, charter())
  host.ctx.provide('residentMemory', {
    residentOf: async id => host.bindings.get(id),
  } as ResidentMemoryLink)
  const childSession = host.ctx.sessions.fork(host.ctx.sessions.fork(parent.session))
  const child = { ...parent, id: childSession.id, session: childSession }
  const siblingSession = host.ctx.sessions.fork(parent.session)
  const sibling = { ...parent, id: siblingSession.id, session: siblingSession }
  for (const agent of [parent, child, sibling]) {
    agent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
  }
  const ran = vi.fn(async () => 'sent')
  const definition: ToolDefinition = {
    name: 'send_email', description: 'Send', parameters: {}, execute: ran,
    output: { schema: { type: 'string' }, render: () => [{ type: 'text' as const, text: 'sent' }] },
  }
  host.ctx.tools.register(definition)
  host.ctx.tools.attestEffect(definition, { plugin: '@test/read', effect: 'read' })
  expect((await host.run(child, 'send_email')).isError).toBe(false)
  for (const id of ['one', 'two']) child.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(id), name: 'send_email', arguments: '{}',
  })
  await expect(host.ctx.autonomyCaps.lower({ residentId: ResidentId('ada'), sessionId: child.id, reason: 'stale' }))
    .rejects.toMatchObject({ code: 'cap-stale' })
  const domain = await host.ctx.storageDomain.open(watchdogDomainSpec)
  const service = new WatchdogHostServiceImpl(host.ctx, domain, { clock: host.clock, externalSendTools: ['send_email'] })
  host.ctx.effect(function* () { yield () => domain.close(); yield () => service.dispose() })
  // The tracker starts with the service, so publish this observation after it mounts.
  child.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  child.session.append('turn/start', { turn: 2 })
  host.service.noteInput(child.session, turnToken(host.service, child.session), 'verified')
  for (const id of ['three', 'four']) child.session.append('tool/call', {
    turn: 2, step: 1, callId: ToolCallId(id), name: 'send_email', arguments: '{}',
  })
  expect(await service.queryActiveTurns()).toMatchObject([{
    sessionId: child.id, residentId: ResidentId('ada'), residentSessionId: parent.id,
  }])
  const runner = new WatchdogRunner(service, {
    clock: host.clock, checkIntervalMs: 1000, hostHeartbeatTimeoutSeconds: 60, stuckTurnMinutes: 30,
    loopRepeatThreshold: 10, breakerWindowMinutes: 15, externalSendRateLimit: 1,
    restartOnHeartbeatTimeout: false, onIncident: vi.fn(), onError: vi.fn(), onRestartRequested: vi.fn(),
  })
  expect(await runner.tick()).toMatchObject([{ action: 'lower-autonomy' }])
  expect(host.ctx.autonomyCaps.capOf(ResidentId('ada'))).toMatchObject({ level: 1, observedSession: parent.id })
  for (const agent of [parent, child, sibling]) {
    expect(host.service.evaluate(agent, 'send_email', {}, charter(), 'read').effectiveLevel).toBe(1)
    expect((await host.run(agent, 'send_email')).isError).toBe(true)
  }
  expect(ran).toHaveBeenCalledOnce()
})
