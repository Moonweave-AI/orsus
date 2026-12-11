/** Summary persistence, identity publication, and serialized maintenance leases. */
import { expect, it, vi } from 'vitest'
import { createEmbeddedMemoryTestPlugin } from './memory-fixture.ts'
import { ResidentId, TopicKey } from '../src/index.ts'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { approval, provisionRequest } from './harness.ts'
import { bootHost, makeDisk, prompt, stopHost, storedEvents } from './threads-fixtures.ts'

it('persists summaries across restart and logs them in resident identity', async () => {
  const disk = await makeDisk()
  const first = await bootHost(disk)
  const resident = await first.ctx.residents.provision(provisionRequest('Ada'), approval)
  expect(first.ctx.residentMaintenance.readSummary(resident.id)).toBe('')
  await first.ctx.residentMaintenance.writeSummary(resident.id, 'I maintain the release plan.')
  await stopHost(first.ctx)
  const host = await bootHost(disk, { script: [textResponse('done')] })
  expect(host.ctx.residentMaintenance.readSummary(resident.id)).toBe('I maintain the release plan.')
  const agent = await host.ctx.residents.openThread(resident.id, TopicKey('main'))
  await prompt(host.ctx, agent.id, 'Continue.')
  await host.ctx.sessions.flush(agent.session)
  const context = (await storedEvents(host.ctx, agent.id)).filter(event => event.type === 'user/message')
  expect(JSON.stringify(context)).toContain('I maintain the release plan.')
})

it('rejects missing, archived, oversized, and closed writes without replacing a summary', async () => {
  const host = await bootHost(await makeDisk())
  const service = host.ctx.residentMaintenance
  const resident = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
  expect(() => service.readSummary(ResidentId('missing'))).toThrow(expect.objectContaining({ code: 'not-found' }))
  await expect(service.writeSummary(ResidentId('missing'), 'x')).rejects.toMatchObject({ code: 'not-found' })
  await service.writeSummary(resident.id, 'Kept.')
  await expect(service.writeSummary(resident.id, 'word '.repeat(201))).rejects.toMatchObject({ code: 'input-invalid' })
  expect(service.readSummary(resident.id)).toBe('Kept.')
  await host.ctx.residents.archive(resident.id, approval)
  await expect(service.writeSummary(resident.id, 'x')).rejects.toMatchObject({ code: 'archived' })
  await host.unloadResident()
  expect(() => service.readSummary(resident.id)).toThrow(expect.objectContaining({ code: 'threads-closed' }))
})

it('holds admission until the prior maintenance operation releases its Agent', async () => {
  const host = await bootHost(await makeDisk())
  const resident = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
  const admitted = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const visits: string[] = []
  const request = { owner: host.ctx, model: { provider: 'mock', model: 'mock' },
    signal: new AbortController().signal, setup: () => undefined }
  const one = host.ctx.residentMaintenance.run(resident.id, '2026-11-08', request, async () => {
    visits.push('first')
    admitted.resolve(undefined)
    await release.promise
  })
  await admitted.promise
  const two = host.ctx.residentMaintenance.run(resident.id, '2026-11-08', request, async () => { visits.push('second') })
  expect(visits).toEqual(['first'])
  release.resolve(undefined)
  await Promise.all([one, two])
  expect(visits).toEqual(['first', 'second'])
  const abort = new AbortController()
  abort.abort(new Error('cancelled'))
  await expect(host.ctx.residentMaintenance.run(resident.id, '2026-11-08', { ...request, signal: abort.signal },
    async () => undefined)).rejects.toThrow('cancelled')
})

it('queues episode extraction behind a consolidation maintenance lease', async () => {
  const disk = await makeDisk()
  const host = await bootHost(disk, {
    config: { episodeExtraction: { provider: 'mock', model: 'mock', turnMinChars: 1, excerptMaxChars: 512,
      maxOutputTokens: 512, maxFacts: 2, maxCommitments: 2 } },
    setup: async (ctx) => { await ctx.plugin(createEmbeddedMemoryTestPlugin(), { path: ':memory:' }) },
    script: [textResponse('Completed work.'), textResponse(JSON.stringify({ summary: 'Work complete.', facts: [], commitments: [] }))],
  })
  const resident = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
  const admitted = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const lease = host.ctx.residentMaintenance.run(resident.id, '2026-11-08', {
    owner: host.ctx, model: { provider: 'mock', model: 'mock' }, signal: new AbortController().signal, setup: () => undefined,
  }, async () => { admitted.resolve(undefined); await release.promise })
  await admitted.promise
  try {
    const work = await host.ctx.residents.openThread(resident.id, TopicKey('work/extraction'))
    await prompt(host.ctx, work.id, 'Finish the work.')
    await host.ctx.sessions.flush(work.session)
    await expect.poll(() => Object.values(disk.media.records('resident', 'episode_extraction_jobs')))
      .toEqual([expect.objectContaining({ state: 'queued' })])
    expect(host.adapter.requests).toHaveLength(1)
  } finally {
    release.resolve(undefined)
    await lease
  }
  await expect.poll(() => Object.values(disk.media.records('resident', 'episode_extraction_jobs')))
    .toEqual([expect.objectContaining({ state: 'complete' })])
})

it('releases failed admission without discarding a queued maintenance caller', async () => {
  const { ctx } = await bootHost(await makeDisk())
  const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
  const request = { owner: ctx, model: { provider: 'mock', model: 'mock' },
    signal: new AbortController().signal, setup: () => undefined }
  const failing = ctx.residentMaintenance.run(resident.id, '2026-11-08', {
    ...request, setup: () => { throw new Error('isolation failed') },
  }, async () => undefined)
  const rejected = expect(failing).rejects.toThrow('isolation failed')
  const queued = ctx.residentMaintenance.run(resident.id, '2026-11-08', request, async () => 'admitted')
  await rejected
  expect(await queued).toBe('admitted')
})

it('rejects a cancelled queued caller before release and preserves all later lease ordering', async () => {
  const { ctx } = await bootHost(await makeDisk())
  const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
  const request = { owner: ctx, model: { provider: 'mock', model: 'mock' },
    signal: new AbortController().signal, setup: () => undefined }
  const firstAdmitted = Promise.withResolvers<undefined>()
  const releaseFirst = Promise.withResolvers<undefined>()
  const thirdAdmitted = Promise.withResolvers<undefined>()
  const releaseThird = Promise.withResolvers<undefined>()
  const visits: number[] = []
  const first = ctx.residentMaintenance.run(resident.id, '2026-11-08', request, async () => {
    visits.push(1)
    firstAdmitted.resolve(undefined)
    await releaseFirst.promise
  })
  await firstAdmitted.promise
  const abort = new AbortController()
  const second = ctx.residentMaintenance.run(resident.id, '2026-11-08', { ...request, signal: abort.signal },
    async () => { visits.push(2) })
  const rejected = expect(second).rejects.toThrow('queued cancellation')
  abort.abort(new Error('queued cancellation'))
  try {
    await rejected
    const third = ctx.residentMaintenance.run(resident.id, '2026-11-08', request, async () => {
      visits.push(3)
      thirdAdmitted.resolve(undefined)
      await releaseThird.promise
    })
    const fourth = ctx.residentMaintenance.run(resident.id, '2026-11-08', request, async () => { visits.push(4) })
    expect(visits).toEqual([1])
    releaseFirst.resolve(undefined)
    await thirdAdmitted.promise
    expect(visits).toEqual([1, 3])
    releaseThird.resolve(undefined)
    await Promise.all([first, third, fourth])
    expect(visits).toEqual([1, 3, 4])
  } finally {
    releaseFirst.resolve(undefined)
    releaseThird.resolve(undefined)
    await first
  }
})

it('cancels the admitted Agent when the request aborts during the operation', async () => {
  const { ctx } = await bootHost(await makeDisk())
  const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
  const abort = new AbortController()
  const result = ctx.residentMaintenance.run(resident.id, '2026-11-08', {
    owner: ctx, model: { provider: 'mock', model: 'mock' }, signal: abort.signal, setup: () => undefined,
  }, async (agent) => {
    const cancel = vi.spyOn(agent, 'cancel')
    abort.abort(new Error('stop'))
    expect(cancel).toHaveBeenCalledWith({ kind: 'disposed' })
    return 'finished'
  })
  expect(await result).toBe('finished')
})
