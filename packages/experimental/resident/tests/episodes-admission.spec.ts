/** Contend for extraction jobs through the real resident storage and Agent factory. */

import { createEmbeddedMemoryTestPlugin } from './memory-fixture.ts'
import { ExtractionId } from '@moonweaveai/orsus-experimental-memory'
import { expect, it, vi } from 'vitest'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { TopicKey } from '../src/index.ts'
import { ResidentEpisodes, type EpisodeExtractionConfig } from '../src/episodes.ts'
import { residentDomainSpec } from '../src/schema.ts'
import { ResidentThreads } from '../src/threads.ts'
import { approval, provisionRequest } from './harness.ts'
import { bootHost, makeDisk, prompt, storedEvents } from './threads-fixtures.ts'

const config: EpisodeExtractionConfig = {
  provider: 'mock', model: 'mock', turnMinChars: 1, excerptMaxChars: 512,
  maxOutputTokens: 512, maxFacts: 2, maxCommitments: 2,
}

async function sourceFixture(extra: ReturnType<typeof textResponse>[] = []) {
  const disk = await makeDisk()
  const host = await bootHost(disk, {
    setup: async (ctx) => { await ctx.plugin(createEmbeddedMemoryTestPlugin(), { path: ':memory:' }) },
    script: [textResponse('The work is done.'), ...extra],
  })
  const resident = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
  const work = await host.ctx.residents.openThread(resident.id, TopicKey('work/conflict'))
  await prompt(host.ctx, work.id, 'Please complete the work.')
  await host.ctx.sessions.flush(work.session)
  const events = await storedEvents(host.ctx, work.id)
  const reply = events.find(event => event.type === 'assistant/message')!
  const end = events.find(event => event.type === 'turn/end')!
  await host.unloadResident()
  const domain = await host.ctx.storageDomain.open(residentDomainSpec)
  const threads = new ResidentThreads({
    ctx: host.ctx, triageOwner: host.ctx, domain, resident: id => id === resident.id ? resident : undefined,
    bindings: { boundResidentId: id => domain.table('resident_thread').get(id)?.residentId },
    idleCloseMs: 120_000, memoryRecallBudgetMs: 15_000, clock: host.clock, humanDisplayName: undefined, extractionEnabled: true,
    denyAdmission: () => undefined,
    denyThreadAdmission: () => undefined,
  })
  const stopAuthority = host.ctx.sessions.registerUseAuthority('resident', threads.authorizeSessionUse)
  const start = () => new ResidentEpisodes(host.ctx, host.ctx, domain, threads, host.clock, config)
  return { host, resident, work, reply, end, domain, threads, stopAuthority, start }
}

it('leaves an overlapping range to the claim that reached durable storage first', async () => {
  const reply = textResponse(JSON.stringify({ summary: 'Independent work is done.', facts: [], commitments: [] }))
  const { host, resident, work, reply: originalReply, end, domain, threads, stopAuthority, start } = await sourceFixture([
    textResponse('Independent work is done.'), reply,
  ])
  const jobs = domain.table('episode_extraction_jobs')
  const release = Promise.withResolvers<undefined>()
  let reading = false
  const persistence = host.ctx.sessionPersistence
  const open = persistence.open.bind(persistence)
  vi.spyOn(persistence, 'open').mockImplementation(async (id, mode, options) => {
    const handle = await open(id, mode, options)
    if (id === work.id && mode === 'read') {
      const read = handle.read.bind(handle)
      vi.spyOn(handle, 'read').mockImplementation(async (from, length, options) => {
        const result = await read(from, length, options)
        reading = true
        await release.promise
        return result
      })
    }
    return handle
  })
  const worker = start()
  try {
    await expect.poll(() => reading).toBe(true)
    const independent = await threads.openThread(resident.id, TopicKey('work/independent'))
    await prompt(host.ctx, independent.id, 'Record independent work.')
    const id = ExtractionId('overlapping-claim')
    await jobs.put(id, {
      id, resident: resident.id, session: work.id, from: originalReply.seq, to: end.seq, omitted: true, state: 'queued',
      limits: { excerptMaxChars: 128, maxFacts: 2, maxCommitments: 2 },
    })
    release.resolve(undefined)
    await expect.poll(() => [...jobs.entries()].map(([, job]) => ({ state: job.state, session: job.session })))
      .toEqual(expect.arrayContaining([{ state: 'queued', session: work.id }, { state: 'complete', session: independent.id }]))
    expect([...jobs.entries()]).toHaveLength(2)
    expect(host.adapter.requests).toHaveLength(3)
  } finally {
    release.resolve(undefined)
    await worker.close()
    await threads.dispose()
    await stopAuthority()
    await domain.close()
  }
})

it('disposes a prepared maintenance Agent if its queued job changed before the attempt write', async () => {
  const { host, domain, threads, stopAuthority, start } = await sourceFixture()
  const jobs = domain.table('episode_extraction_jobs')
  const release = Promise.withResolvers<undefined>()
  let opening = false
  let disposed = false
  const create = host.ctx.agents.create.bind(host.ctx.agents)
  vi.spyOn(host.ctx.agents, 'create').mockImplementationOnce(async (options) => {
    opening = true
    await release.promise
    return await create(options)
  })
  const stop = host.ctx.on('agent/disposed', ({ agent }) => {
    const thread = domain.table('resident_thread').get(agent.id)
    if (thread?.kind === 'maintenance') disposed = true
  })
  const worker = start()
  try {
    await expect.poll(() => opening).toBe(true)
    const [entry] = [...jobs.entries()]
    const job = entry?.[1]
    expect(job?.state).toBe('queued')
    if (job?.state !== 'queued') throw new Error('The work range has no queued extraction job.')
    await jobs.put(job.id, { ...job, state: 'failed', code: 'maintenance-unavailable' })
    release.resolve(undefined)
    await expect.poll(() => disposed).toBe(true)
    expect([...jobs.entries()].map(([, job]) => job)).toMatchObject([
      { id: job.id, state: 'failed', code: 'maintenance-unavailable' },
    ])
    expect(host.adapter.requests).toHaveLength(1)
  } finally {
    release.resolve(undefined)
    stop()
    await worker.close()
    await threads.dispose()
    await stopAuthority()
    await domain.close()
  }
})

it('retains explicit single-valued predicate metadata from extraction output', async () => {
  const { parseExtractionOutput } = await import('../src/episodes.ts')
  const { SessionId, SessionSeq } = await import('@moonweaveai/orsus-session')
  const { ResidentId } = await import('../src/index.ts')
  const result = parseExtractionOutput({
    id: ExtractionId('metadata'), resident: ResidentId('ada'), session: SessionId('work'),
    from: SessionSeq(0), to: SessionSeq(2), limits: config,
  }, JSON.stringify({ summary: 'Ada changed her preference.', commitments: [], facts: [{
    statement: 'Ada prefers tea.', entities: ['Ada'], entity: 'Ada', predicate: 'preferred-drink',
    validFrom: '2026-11-08T00:00:00Z',
  }] }), 'untrusted')
  expect(result?.facts).toMatchObject([{ entity: 'Ada', predicate: 'preferred-drink', trust: 'untrusted' }])
  expect(result?.episode.trust).toBe('untrusted')
})
