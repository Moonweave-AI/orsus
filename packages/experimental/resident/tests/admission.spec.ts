/** Registered admission preconditions refuse thread opens and Session use through the real resident service. */

import { describe, expect, it } from 'vitest'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import { SessionId, SessionUseDenied } from '@moonweaveai/cantilune-session'
import { ResidentAdmissionDenied, TopicKey } from '../src/index.ts'
import type { ResidentId } from '../src/index.ts'
import { ResidentAdmissionChecks } from '../src/admission.ts'
import { approval, charterDraft, provisionRequest } from './harness.ts'
import { bootHost, makeDisk, threadsOf } from './threads-fixtures.ts'
import type { Host } from './threads-fixtures.ts'

async function provisioned(host: Host): Promise<ResidentId> {
  return (await host.ctx.residents.provision(provisionRequest('Ada', { charter: charterDraft() }), approval)).id
}

describe('resident admission preconditions', () => {
  it('refuses a thread open before any record is written and admits again after the disposer runs', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const remove = host.ctx.residents.registerAdmissionPrecondition({ deny: () => 'reconciling' })
    await expect(host.ctx.residents.openThread(id, TopicKey('feature/a'))).rejects.toMatchObject({
      code: 'admission-denied', residentId: id, reason: 'reconciling',
    })
    expect(threadsOf(host, id)).toEqual([])
    remove()
    remove()
    await expect(host.ctx.residents.openThread(id, TopicKey('feature/a'))).resolves.toBeDefined()
    expect(threadsOf(host, id)).toHaveLength(1)
  })

  it('names an empty denial and denies Session use and running turns on an open thread', async () => {
    const host = await bootHost(await makeDisk(), { script: ['hang'] })
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    host.ctx.residents.registerAdmissionPrecondition({ deny: resident => resident === id ? '' : undefined })
    await expect(host.ctx.residents.openThread(id, TopicKey('feature/b'))).rejects.toThrow(ResidentAdmissionDenied)
    await expect(host.ctx.residents.openThread(id, TopicKey('feature/b'))).rejects.toMatchObject({ reason: 'Admission was refused.' })
    expect(() => { host.ctx.sessions.assertUse(agent.id, 'fork') }).toThrow(SessionUseDenied)
    expect(() => { host.ctx.sessions.assertToolUse(agent.id, agent.session) }).toThrow(/refused/)
    const started = new Promise<void>((resolve) => {
      host.ctx.on('agent/status', ({ status }) => { if (status === 'running') resolve() })
    })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await started
    await agent.whenIdle()
    expect(agent.session.snapshotEvents().filter(event => event.type === 'step/start')).toEqual([])
  })

  it('denies a descendant Session of a refused resident through the Session use policy', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const parent = await host.ctx.residents.openThread(id, TopicKey('main'))
    const child = await host.ctx.agents.create({ sessionId: SessionId('admission-child'),
      meta: { parentSession: parent.id }, agentOptions: { provider: 'mock', model: 'mock' } })
    expect(() => { host.ctx.sessions.assertToolUse(child.agent.id, child.agent.session) }).not.toThrow()
    host.ctx.residents.registerAdmissionPrecondition({ deny: () => 'reconciling' })
    expect(() => { host.ctx.sessions.assertToolUse(child.agent.id, child.agent.session) }).toThrow(/reconciling/)
  })

  it('does not refuse another resident', async () => {
    const host = await bootHost(await makeDisk())
    const first = await provisioned(host)
    const second = (await host.ctx.residents.provision(provisionRequest('Bob'), approval)).id
    host.ctx.residents.registerAdmissionPrecondition({ deny: resident => resident === first ? 'held' : undefined })
    await expect(host.ctx.residents.openThread(first, TopicKey('main'))).rejects.toBeInstanceOf(ResidentAdmissionDenied)
    await expect(host.ctx.residents.openThread(second, TopicKey('main'))).resolves.toBeDefined()
  })

  it('rejects registration after the checks close and drops existing checks', () => {
    const checks = new ResidentAdmissionChecks()
    checks.register({ deny: () => 'held' })
    expect(checks.deny('r' as ResidentId)).toBe('held')
    checks.close()
    expect(checks.deny('r' as ResidentId)).toBeUndefined()
    expect(() => checks.register({ deny: () => undefined })).toThrow('closed')
  })
})
