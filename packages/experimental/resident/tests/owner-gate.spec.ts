/** A deployment that requires budget and Workforce admission refuses residents while either owner is absent. */
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { credentialRef } from '@moonweaveai/cantilune-credentials'
import { Context } from '@moonweaveai/cordis'
import type { GenerateOptions, StreamChunk } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { admitResidentModelCall, TopicKey } from '../src/index.ts'
import { approval, provisionRequest } from './harness.ts'
import { bootHost, makeDisk, type Disk } from './threads-fixtures.ts'

const required = { requireBudgetAdmission: true, requireWorkforceAdmission: true }
const allow = { deny: () => undefined }
const API = credentialRef('VAULT_API')
const request = (sessionId?: SessionId): GenerateOptions =>
  ({ provider: 'mock', model: 'mock', messages: [], ...(sessionId === undefined ? {} : { sessionId }) })
const drain = async (stream: AsyncIterable<unknown>) => { for await (const _chunk of stream) break }

async function boot(disk?: Disk) {
  const host = await bootHost(disk ?? await makeDisk(), { config: required })
  const credentials = new MemoryCredentials(host.ctx, { VAULT_API: 'secret' })
  return { ...host, credentials }
}

async function owners(host: Awaited<ReturnType<typeof boot>>) {
  return {
    budget: host.ctx.residents.registerAdmissionPrecondition(allow, 'budget'),
    workforce: host.ctx.residents.registerAdmissionPrecondition(allow, 'workforce'),
  }
}

describe('required admission owners', () => {
  it('refuses thread opens until every required owner is registered, and again after one leaves', async () => {
    const host = await boot()
    const { ctx } = host
    const { id } = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const open = () => ctx.residents.openThread(id, TopicKey('main'))
    expect(ctx.residents.denyAdmission?.(id)).toBe('Required budget admission is not available.')
    await expect(open()).rejects.toMatchObject({ code: 'admission-denied', reason: 'Required budget admission is not available.' })
    ctx.residents.registerAdmissionPrecondition(allow, 'budget')
    expect(ctx.residents.denyAdmission?.(id)).toBe('Required workforce admission is not available.')
    await expect(open()).rejects.toMatchObject({ reason: 'Required workforce admission is not available.' })
    const leave = ctx.residents.registerAdmissionPrecondition(allow, 'workforce')
    expect(ctx.residents.denyAdmission?.(id)).toBeUndefined()
    const agent = await open()
    leave()
    expect(ctx.residents.denyAdmission?.(id)).toBe('Required workforce admission is not available.')
    expect(() => { ctx.sessions.assertUse(agent.id, 'fork') }).toThrow(/Required workforce admission/)
  })

  it('refuses model requests and credentials of residents and their descendants while an owner is absent', async () => {
    const host = await boot()
    const { ctx, credentials } = host
    const registered = await owners(host)
    const { id } = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await ctx.residents.openThread(id, TopicKey('main'))
    const create = async (sessionId: string, parentSession?: SessionId) => (await ctx.agents.create({
      sessionId: SessionId(sessionId), ...(parentSession === undefined ? {} : { meta: { parentSession } }),
      agentOptions: { provider: 'mock', model: 'mock' },
    })).agent
    const child = await create('child', agent.id)
    const ordinary = await create('ordinary')
    const resolveAs = (subject: Agent) => ctx.agents.withInitiator(subject, () => credentials.resolve(API))
    expect(await resolveAs(child)).toMatchObject({ value: 'secret' })
    registered.budget()
    for (const subject of [agent, child]) {
      expect(await resolveAs(subject)).toBeUndefined()
      expect(() => ctx.llm.stream(request(subject.id))).toThrow(/Required budget admission/)
      expect(() => ctx.agents.withInitiator(subject, () => ctx.llm.stream(request()))).toThrow(/Required budget admission/)
    }
    const orphan: Pick<Agent, 'id'> & { session: { header: { id: SessionId; parentSession: SessionId } } } = {
      id: SessionId('orphan'), session: { header: { id: SessionId('orphan'), parentSession: SessionId('gone') } },
    }
    expect(await resolveAs(orphan as Agent)).toBeUndefined()
    expect(await resolveAs(ordinary)).toMatchObject({ value: 'secret' })
    expect(await credentials.resolve(API)).toMatchObject({ value: 'secret' })
    expect(() => ctx.llm.stream(request(ordinary.id))).not.toThrow()
    expect(() => ctx.llm.stream(request())).not.toThrow()
    ctx.residents.registerAdmissionPrecondition(allow, 'budget')
    expect(await resolveAs(agent)).toMatchObject({ value: 'secret' })
    expect(() => ctx.llm.stream(request(agent.id))).not.toThrow()
  })

  it('resolves stored Sessions that are not live before dispatching their requests', async () => {
    const disk = await makeDisk()
    const first = await boot(disk)
    await owners(first)
    const { id } = await first.ctx.residents.provision(provisionRequest('Ada'), approval)
    const parent = await first.ctx.residents.openThread(id, TopicKey('main'))
    const store = async (sessionId: string, parentSession?: SessionId) => {
      const { agent } = await first.ctx.agents.create({
        sessionId: SessionId(sessionId), ...(parentSession === undefined ? {} : { meta: { parentSession } }),
        agentOptions: { provider: 'mock', model: 'mock' },
      })
      agent.session.append('turn/start', { turn: 1 })
    }
    await store('stored-child', parent.id)
    await store('stored-grandchild', SessionId('stored-child'))
    await store('stored-ordinary')
    await store('removed-parent')
    await store('stored-orphan', SessionId('removed-parent'))
    await first.ctx.sessionPersistence.flush()
    await first.ctx.fiber.dispose()
    for (const path of await readdir(disk.sessions, { recursive: true })) {
      if (path.includes('removed-parent')) await rm(join(disk.sessions, path), { recursive: true, force: true })
    }
    const second = await boot(disk)
    const read = (sessionId: string) => drain(second.ctx.llm.stream(request(SessionId(sessionId))))
    for (const sessionId of ['stored-child', 'stored-grandchild']) {
      await expect(read(sessionId)).rejects.toMatchObject({ code: 'admission-denied' })
    }
    await expect(read('stored-orphan')).rejects.toThrow(/unavailable/)
    const { signal } = new AbortController()
    await expect(drain(second.ctx.llm.stream({ ...request(SessionId('stored-child')), signal })))
      .rejects.toMatchObject({ code: 'admission-denied' })
    for (const sessionId of ['stored-ordinary', 'never-stored']) {
      await expect(read(sessionId)).resolves.toBeUndefined()
    }
  })

  it('dispatches an unknown stamped Session directly when nothing is stored', () => {
    const dispatched: AsyncIterable<StreamChunk> = (async function* () {})()
    const bindings = { boundResidentId: () => undefined }
    const refuse = () => { throw new Error('refused') }
    expect(admitResidentModelCall(new Context(), bindings, request(SessionId('unknown')), refuse, () => dispatched))
      .toBe(dispatched)
  })

  it('adds no gate by default', async () => {
    const { ctx } = await bootHost(await makeDisk())
    const { id } = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await expect(ctx.residents.openThread(id, TopicKey('main'))).resolves.toBeDefined()
  })
})
