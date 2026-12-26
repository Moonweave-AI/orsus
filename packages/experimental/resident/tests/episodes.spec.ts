/** Episode extraction through resident threads, real Agent turns and SQLite memory. */

import { existsSync, readdirSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@moonweaveai/cordis'
import type { AgentHandle } from '@moonweaveai/orsus-agent'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { brandString } from '@moonweaveai/orsus-brand'
import { ExtractionId, MemoryError } from '@moonweaveai/orsus-experimental-memory'
import { defineContentToolFixture } from '@moonweaveai/orsus-tools'
import { createEmbeddedMemoryTestPlugin } from './memory-fixture.ts'
import LlmRuntime, { createUserMessage, type ImageBlock, type GenerateOptions } from '@moonweaveai/orsus-llm'
import { SESSION_FORMAT_VERSION, SessionSeq, type SessionId } from '@moonweaveai/orsus-session'
import { SessionPersistenceNotFoundError } from '@moonweaveai/orsus-session-persistence'
import { describe, expect, it, vi } from 'vitest'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { Config, createResidentPlugin, TopicKey } from '../src/index.ts'
import { verifyCommitmentEvidence } from '../src/commitment-evidence.ts'
import { extractionJobSchema } from '../src/episodes-schema.ts'
import { residentDomainSpec } from '../src/schema.ts'
import { ResidentEpisodes, type EpisodeExtractionConfig } from '../src/episodes.ts'
import { approval, bootStorage, makeRoot, provisionRequest } from './harness.ts'
import { bootHost, makeDisk, prompt, stopHost, storedEvents, threadsOf } from './threads-fixtures.ts'
import type { Disk } from './threads-fixtures.ts'

const instant = '2026-11-08T09:00:00.000Z'
interface ExtractionReplyFixture {
  readonly summary: string
  readonly facts: readonly {
    readonly statement: string
    readonly entities: readonly string[]
    readonly validFrom: string
    readonly entity?: string
    readonly predicate?: string
    readonly supersedes?: string
  }[]
  readonly commitments: readonly { readonly to: string; readonly what: string; readonly due?: string }[]
}

const response = {
  summary: 'Ada completed the work.',
  facts: [{ statement: 'Ada completed the work.', entities: ['Ada'], entity: 'Ada', predicate: 'work-status', validFrom: instant }],
  commitments: [{ to: 'Bea', what: 'Share the result', due: instant }],
}
function citedResponse(
  request: GenerateOptions,
  output: ExtractionReplyFixture = response,
) {
  const prompt = request.messages.findLast(message => message.source?.kind === 'resident-extraction')
  const content = prompt?.content[0]
  const line = content?.type === 'text' ? content.text.split('\n')[1] : undefined
  const seq = line?.match(/"seq":(\d+)/u)?.[1]
  if (seq === undefined) throw new Error('The maintenance fixture did not receive an original source sequence.')
  return textResponse(JSON.stringify({
    ...output,
    facts: output.facts.map(fact => ({ ...fact, sourceSeqs: [Number(seq)] })),
  }))
}
const limits: EpisodeExtractionConfig = {
  provider: 'mock', model: 'maintenance-mock', turnMinChars: 12, excerptMaxChars: 512,
  maxOutputTokens: 2048, maxFacts: 2, maxCommitments: 2,
}
const EmbeddedMemoryPlugin = createEmbeddedMemoryTestPlugin()
const testPath = (disk: Disk) => join(dirname(disk.sessions), 'agent-memory.sqlite')
const compose = (disk: Disk) => async (ctx: Context) => {
  await ctx.plugin(EmbeddedMemoryPlugin, { path: testPath(disk) })
}
const jobs = (disk: Disk) => Object.values(disk.media.records('resident', 'episode_extraction_jobs'))

function sessionDir(disk: Disk, sessionId: string): string {
  for (const bucket of readdirSync(disk.sessions)) {
    const candidate = join(disk.sessions, bucket, sessionId)
    if (existsSync(candidate)) return candidate
  }
  return join(disk.sessions, '_no-cwd', sessionId)
}

function sessionLogPath(disk: Disk, sessionId: string): string {
  return join(sessionDir(disk, sessionId), `session.v${SESSION_FORMAT_VERSION}.jsonl`)
}

async function rewriteFixtureRow(path: string, type: string, rewrite: (row: string) => string): Promise<void> {
  const rows = (await readFile(path, 'utf8')).split('\n')
  const target = rows.findIndex(row => row.includes(`"type":"${type}"`))
  expect(target).toBeGreaterThan(0)
  rows[target] = rewrite(rows[target]!)
  await writeFile(path, rows.join('\n'))
}

describe('episode extraction', () => {
  it('runs a logged, tool-free maintenance turn and remembers only the original source range once', async () => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const admittedRequests = new Set<SessionId>()
    const host = await bootHost(disk, {
      config,
      setup: async (ctx) => {
        await compose(disk)(ctx)
        ctx.on('session/event', (session, event) => {
          if (event.type === 'request/header') admittedRequests.add(session.id)
        })
        ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
          const assembled = await next()
          return {
            ...assembled, contexts: [...assembled.contexts, {
              name: 'working-directory:current', text: 'Unrelated Host working directory.', interpolate: false,
            }],
          }
        })
      },
      script: [
        textResponse('Work completed.'),
        (request) => {
          expect(request.sessionId !== undefined && admittedRequests.has(request.sessionId)).toBe(true)
          expect(JSON.stringify(request.messages)).not.toContain('Unrelated Host working directory.')
          const input = request.messages.flatMap(message => message.content.flatMap(part => part.type === 'text' ? [part.text] : [])).join('\n')
          expect(input).toContain('optional entity, optional predicate')
          expect(input).toContain('entity is the subject name (also include it in entities)')
          expect(input).toContain('predicate is a stable property name such as city or preferred-drink, not its value')
          expect(input).toContain('Omit both when the subject or property is unclear.')
          return citedResponse(request)
        },
      ],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('work/extraction'))
    await prompt(host.ctx, agent.id, 'Please finish the work.')
    await expect.poll(() => {
      const [job] = jobs(disk)
      return job === undefined ? 'pending' : extractionJobSchema.parse(job).state
    }, { timeout: 4_000 }).toMatch(/^(complete|failed)$/u)
    expect(jobs(disk)).toMatchObject([{ state: 'complete', resident: id, session: agent.id }])
    const maintenance = threadsOf(host, id).find(thread => thread.kind === 'maintenance')
    expect(maintenance).toBeDefined()
    const events = await storedEvents(host.ctx, maintenance!.sessionId)
    const header = events.find(event => event.type === 'request/header')
    const answer = events.find(event => event.type === 'assistant/message')
    expect(header).toBeDefined()
    expect(answer).toBeDefined()
    expect(header?.seq).toBeLessThan(answer?.seq ?? 0)
    expect(events.find(event => event.type === 'user/message')).toMatchObject({
      data: { source: { kind: 'resident-extraction' }, content: [{ type: 'text', text: expect.stringContaining('Please finish the work.') as string }] },
    })
    const reply = answer?.data.message.content[0]
    expect(reply?.type === 'text' ? reply.text : undefined).toContain(response.summary)
    expect(host.adapter.requests.at(-1)).toMatchObject({ model: 'maintenance-mock', maxTokens: limits.maxOutputTokens })
    expect(host.adapter.requests.at(-1)?.tools ?? []).toEqual([])
    const facts = await host.ctx.memory.listCurrent(id, { limit: 5 })
    expect(facts.items).toEqual([expect.objectContaining({
      statement: 'Ada completed the work.', entity: 'Ada', predicate: 'work-status', trust: 'untrusted', source: { session: agent.id, seq: expect.any(Number) as number },
    })])
    const old = await host.ctx.memory.remember({ resident: id, statement: 'Ada started the work.',
      entities: ['Ada'], entity: 'Ada', predicate: 'work-status', validFrom: new Date('2026-11-07T09:00:00Z'),
      trust: 'untrusted', source: { session: agent.id, seq: 1 } })
    const report = await host.ctx.memory.consolidate(id, {
      from: new Date('2026-11-07T00:00:00Z'), to: new Date('2026-11-09T00:00:00Z'),
    })
    expect(report.invalidated).toEqual([])
    // Verified bitemporal engine preserves the newer extracted fact and flags the out-of-order conflicting write
    // rather than silently dropping it; explicitly correcting the superseded fact removes it from current state.
    const beforeCorrection = await host.ctx.memory.listCurrent(id, { limit: 5 })
    expect(beforeCorrection.items.find(fact => fact.id === old)?.epistemicStatus).toBe('hypothesis')
    await host.ctx.memory.correctFact(id, old, new Date('2026-11-08T09:00:00Z'), 'Superseded by completed status.', {
      kind: 'human', principal: 'principal-owner',
    })
    const current = await host.ctx.memory.listCurrent(id, { limit: 5 })
    expect(current.items.map(fact => fact.id)).not.toContain(old)
    await stopHost(host.ctx)
    const next = await bootHost(disk, { config, setup: compose(disk) })
    expect(next.adapter.requests).toHaveLength(0)
    expect(await next.ctx.memory.listCurrent(id, { limit: 5 })).toEqual(facts)
    await expect(next.ctx.agents.resume({ resumeSessionId: maintenance!.sessionId }))
      .rejects.toThrow('owns this maintenance Session')
  })

  it('verifies one completed commitment candidate against retained work, maintenance, and SQLite evidence', async () => {
    const disk = await makeDisk()
    const output = JSON.stringify({
      summary: 'Ada completed the work.', facts: [],
      commitments: [
        // Models leave out the seconds at times; the reply still counts.
        { to: 'Bea', what: 'Share the result', due: instant.replace(':00.000Z', 'Z') },
        { to: 'Bea', what: 'Review the result' },
      ],
    })
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk),
      script: [textResponse('I will share the result.'), textResponse(output)],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const foreign = await host.ctx.residents.provision(provisionRequest('Bea'), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('work/commitment-proof'))
    await prompt(host.ctx, agent.id, 'Please finish the work.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete', resident: id, session: agent.id }])
    const [row] = jobs(disk)
    const job = extractionJobSchema.parse(row)
    if (job.state !== 'complete') throw new Error('expected a completed extraction')
    const workEvents = await storedEvents(host.ctx, agent.id)
    const source = workEvents.find(event => event.type === 'assistant/message')
    if (source === undefined) throw new Error('expected a work response')

    await host.unloadResident()
    const domain = await host.ctx.storageDomain.open(residentDomainSpec)
    const request = { residentId: id, candidate: { extraction: job.id, ordinal: 0 }, sourceSeq: source.seq }
    const { sessionPersistence, memoryExtractionEvidence } = host.ctx
    const verify = (input = request, signal?: AbortSignal) =>
      verifyCommitmentEvidence(domain, sessionPersistence, memoryExtractionEvidence, input, signal)
    await expect(verify(request, new AbortController().signal)).resolves.toEqual({
      what: 'Share the result', due: Date.parse(instant), sourceSession: agent.id, sourceSeq: source.seq,
    })
    expect(host.ctx.storageDomain.get('commitment')?.table('commitments').size ?? 0).toBe(0)
    await expect(verify({ ...request, residentId: foreign.id })).resolves.toBeUndefined()
    await expect(verify({ ...request, candidate: { ...request.candidate, extraction: ExtractionId('missing') } }))
      .resolves.toBeUndefined()
    await expect(verify({ ...request, candidate: { ...request.candidate, ordinal: 1 } })).resolves.toBeUndefined()
    await expect(verify({ ...request, candidate: { ...request.candidate, ordinal: 2 } })).resolves.toBeUndefined()
    await expect(verify({ ...request, sourceSeq: job.to })).resolves.toBeUndefined()
    await expect(verify({ ...request, sourceSeq: SessionSeq(job.to + 1) })).resolves.toBeUndefined()
    await expect(verify({ ...request, sourceSeq: SessionSeq(job.from - 1) })).resolves.toBeUndefined()
    await expect(verify(request, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })

    await domain.table('episode_extraction_jobs').put(job.id, { ...job, result: SessionSeq(job.result + 1) })
    await expect(verify()).resolves.toBeUndefined()
    await domain.table('episode_extraction_jobs').put(job.id, job)
    const threads = domain.table('resident_thread')
    const maintenance = threads.get(job.maintenance)
    if (maintenance === undefined) throw new Error('expected a maintenance binding')
    await threads.put(job.maintenance, { ...maintenance, residentId: foreign.id })
    await expect(verify()).resolves.toBeUndefined()
    await threads.put(job.maintenance, maintenance)
    const check = vi.spyOn(memoryExtractionEvidence, 'verifyCommittedExtraction').mockResolvedValueOnce(false)
    await expect(verify()).resolves.toBeUndefined()
    expect(check.mock.calls[0]?.[0].id).toBe(job.id)
    expect(check.mock.calls[0]?.[0].episode.resident).toBe(id)

    const originalOpen = sessionPersistence.open.bind(sessionPersistence)
    const open = vi.spyOn(sessionPersistence, 'open')
    open.mockImplementationOnce(async (...args) => {
      const handle = await originalOpen(...args)
      Object.defineProperty(handle, 'inheritedEventCount', { value: source.seq + 1 })
      return handle
    })
    await expect(verify()).resolves.toBeUndefined()
    open.mockImplementationOnce(async (...args) => {
      const handle = await originalOpen(...args)
      vi.spyOn(handle, 'read').mockResolvedValueOnce({ eventState: 'shared-frozen', events: [] })
      return handle
    })
    await expect(verify()).resolves.toBeUndefined()
    open.mockImplementationOnce(originalOpen).mockImplementationOnce(async (...args) => {
      const handle = await originalOpen(...args)
      Object.defineProperty(handle, 'inheritedEventCount', { value: 1 })
      return handle
    })
    await expect(verify()).resolves.toBeUndefined()
    open.mockRejectedValueOnce(new SessionPersistenceNotFoundError(job.session))
    await expect(verify()).resolves.toBeUndefined()
    open.mockRestore()

    const failure = new MemoryError('receipt disagrees with retained input', 'MEMORY_EXTRACTION_INCONSISTENT')
    check.mockRejectedValueOnce(failure)
    await expect(verify()).rejects.toBe(failure)
  })

  it.each([
    { target: 'work', event: 'assistant/message', replacement: 'I withdraw the earlier promise.' },
    { target: 'maintenance', event: 'user/message', replacement: 'An unrelated promise [sourceOmitted].' },
    { target: 'truncated', event: undefined, replacement: undefined },
    { target: 'unchanged', event: undefined, replacement: undefined },
  ])('verifies $target evidence only when it matches the original bounded prompt', async ({ target, event, replacement }) => {
    const disk = await makeDisk()
    const original = 'I will share the result.'
    const workText = target === 'truncated' ? original.repeat(32) : original
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk),
      script: [textResponse(workText), citedResponse],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('work/excerpt-proof'))
    await prompt(host.ctx, agent.id, 'Please finish the work.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete', resident: id, session: agent.id }])
    const [row] = jobs(disk)
    const job = extractionJobSchema.parse(row)
    if (job.state !== 'complete') throw new Error('expected a completed extraction')
    const workEvents = await storedEvents(host.ctx, agent.id)
    const source = workEvents.find(event => event.type === 'assistant/message')
    if (source === undefined) throw new Error('expected a work response')
    await stopHost(host.ctx)

    if (event !== undefined && replacement !== undefined) {
      const session = target === 'work' ? agent.id : job.maintenance
      const path = sessionLogPath(disk, session)
      await rewriteFixtureRow(path, event, (row) => {
        expect(row).toContain(original)
        return row.replace(original, replacement)
      })
    }
    const reopened = await bootHost(disk, { setup: compose(disk) })
    await reopened.unloadResident()
    const domain = await reopened.ctx.storageDomain.open(residentDomainSpec)
    const { sessionPersistence, memoryExtractionEvidence } = reopened.ctx
    const receipt = vi.spyOn(memoryExtractionEvidence, 'verifyCommittedExtraction')
    const verified = await verifyCommitmentEvidence(domain, sessionPersistence, memoryExtractionEvidence, {
      residentId: id, candidate: { extraction: job.id, ordinal: 0 }, sourceSeq: source.seq,
    })
    if (target === 'unchanged') {
      expect(verified).toEqual({ what: 'Share the result', due: Date.parse(instant), sourceSession: agent.id, sourceSeq: source.seq })
      expect(receipt).toHaveBeenCalledOnce()
    } else {
      expect(verified).toBeUndefined()
      expect(receipt).not.toHaveBeenCalled()
    }
    expect(reopened.adapter.requests).toHaveLength(0)
  })

  it('rejects incomplete configuration and missing Host services before opening resident storage', async () => {
    expect(() => { Reflect.apply(Config, undefined, [{ episodeExtraction: { provider: 'mock' } }]) }).toThrow()
    expect(() => Config({ episodeExtraction: { ...limits, excerptMaxChars: 32 } })).toThrow()
    const { ctx } = await bootStorage(await makeRoot())
    const plugin = createResidentPlugin({ clock: createFakeClock(new Date(instant)) })
    await expect(ctx.plugin(plugin, Config({ episodeExtraction: limits }))).rejects.toThrow('requires ctx.llm')
    expect(ctx.get('residents')).toBeUndefined()
    await ctx.plugin(LlmRuntime)
    await expect(ctx.plugin(createResidentPlugin({ clock: createFakeClock(new Date(instant)) }), Config({ episodeExtraction: limits })))
      .rejects.toThrow('requires ctx.agents')
    expect(ctx.get('residents')).toBeUndefined()
  })

  it('keeps disabled profiles inert and rejects opt-in without a capable provider', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, { script: [textResponse('Work completed.')] })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('work/disabled'))
    await prompt(host.ctx, agent.id, 'Only run the work turn.')
    expect(threadsOf(host, id)).toMatchObject([{ kind: 'work' }])
    expect(jobs(disk)).toEqual([])
    await stopHost(host.ctx)
    await expect(bootHost(disk, { config: { episodeExtraction: limits } }))
      .rejects.toThrow('requires replay-safe memory extraction support')
  })

  it('publishes original work and advances its scoped source projection with no extra episode model', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, { setup: compose(disk), script: [textResponse('The caliper reading is logged.')] })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/default-source'))
    const other = await host.ctx.residents.provision(provisionRequest('Iris'), approval)
    const original = 'The caliper measured 12 mm.'
    await prompt(host.ctx, work.id, original)
    const db = new DatabaseSync(testPath(disk), { readOnly: true })
    try {
      const projected = db.prepare(`SELECT seq_end FROM retain_checkpoints
        WHERE tenant_id = 'default' AND namespace = ? AND session_id = ? AND completed_memcell_ids_json IS NOT NULL`)
      await expect.poll(() => projected.get(`agent_private:${id}`, work.id)?.['seq_end'], { timeout: 10_000 }).toBe(2)
      const bundle = await host.ctx.memory.compileLayered({ residentId: id, query: 'caliper measured', tokenBudget: 1_024 })
      expect(bundle.sourceEvidence).toEqual(expect.arrayContaining([expect.objectContaining({
        text: original, speakerRole: 'user', speakerIdentityKind: 'role', scope: { layer: 'agent', id },
      })]))
      const unrelated = await host.ctx.memory.compileLayered({ residentId: other.id, query: 'caliper measured' })
      expect(unrelated.sourceEvidence).toEqual([])
      expect(host.adapter.requests).toHaveLength(1)
      expect(jobs(disk)).toEqual([])
    } finally {
      db.close()
    }
  })

  it('ignores a work thread without a durable completed turn on restart', async () => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const host = await bootHost(disk, { config, setup: compose(disk) })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    await host.ctx.residents.openThread(id, TopicKey('work/unstarted'))
    await stopHost(host.ctx)
    const next = await bootHost(disk, { config, setup: compose(disk) })
    await next.unloadResident()
    expect(next.adapter.requests).toHaveLength(0)
    expect(jobs(disk)).toEqual([])
  })

  it.each(['after-read', 'during-read'] as const)('rechecks an incomplete source after a %s flush without duplicate calls', async (timing) => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk),
      script: [textResponse('Work completed.'), citedResponse],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/late-source'))
    const persistence = host.ctx.sessionPersistence
    const open = persistence.open.bind(persistence)
    let flushed = false
    let reading = false
    let ranged = 0
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(persistence, 'open').mockImplementation(async (id, mode, options) => {
      const handle = await open(id, mode, options)
      if (id === work.id && mode === 'read') {
        const read = handle.read.bind(handle)
        vi.spyOn(handle, 'read').mockImplementation(async (from, length, options) => {
          const result = await read(from, length, options)
          // The first ranged read is the extraction-range probe; the claimed read refolds the prefix from 0.
          if (length !== undefined) ranged += 1
          if (flushed || length === undefined || ranged === 1) return result
          reading = true
          if (timing === 'during-read') await release.promise
          return { ...result, events: result.events.slice(0, -1) }
        })
      }
      return handle
    })
    try {
      await prompt(host.ctx, work.id, 'Please finish the work.')
      await expect.poll(() => reading).toBe(true)
      if (timing === 'after-read') {
        const waiting = () => host.warn.mock.calls.filter(([message]) =>
          message === 'Resident episode extraction is waiting for the source Session to flush.').length
        await expect.poll(waiting).toBe(1)
        await host.ctx.sessions.flush(work.session)
        await expect.poll(waiting).toBe(2)
      }
      expect(jobs(disk)).toMatchObject([{ state: 'queued' }])
      expect(host.adapter.requests).toHaveLength(1)
      flushed = true
      await host.ctx.sessions.flush(work.session)
    } finally {
      release.resolve(undefined)
    }
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
    expect(host.adapter.requests).toHaveLength(2)
  })

  it.each(['flush', 'dispose'] as const)('handles a %s before an incomplete source range can be claimed', async (signal) => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk),
      script: [textResponse('Work completed.'), citedResponse],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    let handle: AgentHandle | undefined
    const create = host.ctx.agents.create.bind(host.ctx.agents)
    vi.spyOn(host.ctx.agents, 'create').mockImplementationOnce(async (options) => {
      handle = await create(options)
      return handle
    })
    const work = await host.ctx.residents.openThread(id, TopicKey('work/pending-discovery'))
    const persistence = host.ctx.sessionPersistence
    const open = persistence.open.bind(persistence)
    const release = Promise.withResolvers<undefined>()
    let reading = false
    vi.spyOn(persistence, 'open').mockImplementation(async (id, mode, options) => {
      const store = await open(id, mode, options)
      if (id === work.id && mode === 'read') {
        const read = store.read.bind(store)
        vi.spyOn(store, 'read').mockImplementation(async (from, length, options) => {
          const result = await read(from, length, options)
          if (reading || from !== 0 || length === undefined) return result
          reading = true
          await release.promise
          return { ...result, events: [] }
        })
      }
      return store
    })
    let disposing: Promise<void> | undefined
    try {
      await prompt(host.ctx, work.id, 'Record the sample.')
      await expect.poll(() => reading).toBe(true)
      expect(jobs(disk)).toEqual([])
      if (signal === 'flush') await host.ctx.sessions.flush(work.session)
      else {
        disposing = handle!.dispose()
        await expect.poll(() => host.ctx.sessions.get(work.id)).toBeUndefined()
      }
    } finally {
      release.resolve(undefined)
      await disposing
    }
    if (signal === 'flush') {
      await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
      expect(host.adapter.requests).toHaveLength(2)
    } else {
      await expect.poll(() => host.warn).toHaveBeenCalledWith(
        'Resident episode extraction source is unavailable.', expect.any(Object),
      )
      expect(jobs(disk)).toEqual([])
      expect(host.adapter.requests).toHaveLength(1)
    }
  })

  it('refuses to dispatch from an isolated maintenance scope without its tool and prompt services', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk), script: [textResponse('Work completed.')],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/missing-isolation'))
    // oxlint-disable-next-line typescript/unbound-method -- The saved method is invoked with its original receiver.
    const setup = ResidentEpisodes.prototype.setup
    vi.spyOn(ResidentEpisodes.prototype, 'setup').mockImplementationOnce(function (this: ResidentEpisodes, _ctx, agent) {
      setup.call(this, new Context(), agent)
    })
    await prompt(host.ctx, work.id, 'Record the sample.')
    await expect.poll(() => host.warn).toHaveBeenCalledWith(
      'resident episode extraction failed', expect.objectContaining({ message: expect.stringContaining('tool and prompt isolation') as string }),
    )
    expect(jobs(disk)).toMatchObject([{ state: 'queued' }])
    expect(host.adapter.requests).toHaveLength(1)
  })

  it('retries source discovery after an initial flush failure without calling the model early', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk),
      script: [textResponse('Work completed.'), citedResponse],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/flush-failure'))
    const flush = vi.spyOn(host.ctx.sessions, 'flush').mockRejectedValueOnce(new Error('Cannot flush yet'))
    await prompt(host.ctx, work.id, 'Please finish the work.')
    await expect.poll(() => host.warn).toHaveBeenCalledWith(
      'Resident episode extraction could not flush the source Session.', expect.any(Object),
    )
    expect(host.adapter.requests).toHaveLength(1)
    flush.mockRestore()
    await host.ctx.sessions.flush(work.session)
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
    expect(host.adapter.requests).toHaveLength(2)
  })

  it('reconciles a successful external flush that overlaps a failed extraction-owned flush', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk),
      script: [textResponse('Work completed.'), citedResponse],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/overlapping-flush'))
    let flushing = false
    const failed = Promise.withResolvers<Error>()
    const flush = host.ctx.sessions.flush.bind(host.ctx.sessions)
    vi.spyOn(host.ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
      await flush(session)
      flushing = true
      throw await failed.promise
    })
    try {
      await prompt(host.ctx, work.id, 'Please finish the work.')
      await expect.poll(() => flushing).toBe(true)
      await host.ctx.sessions.flush(work.session)
      expect(host.adapter.requests).toHaveLength(1)
    } finally {
      failed.resolve(new Error('The extraction-owned flush failed.'))
    }
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
    expect(host.adapter.requests).toHaveLength(2)
  })

  it('leaves a foreign-owned live maintenance Agent untouched and records the extraction failure', async () => {
    const disk = await makeDisk()
    const legacy = await bootHost(disk, {
      setup: compose(disk), script: [textResponse('Legacy maintenance.')],
    })
    const { id } = await legacy.ctx.residents.provision(provisionRequest('Ada'), approval)
    const maintenance = await legacy.ctx.residents.openThread(id, TopicKey('maintenance:2026-11-08'))
    await prompt(legacy.ctx, maintenance.id, 'Record an ordinary maintenance turn.')
    await stopHost(legacy.ctx)

    const host = await bootHost(disk, {
      setup: compose(disk), script: [textResponse('Work completed.')],
    })
    const before = threadsOf(host, id).find(thread => thread.kind === 'maintenance')
    const foreign = await host.ctx.agents.resume({ resumeSessionId: maintenance.id })
    try {
      await host.unloadResident()
      await host.ctx.plugin(createResidentPlugin({ clock: host.clock }), Config({ episodeExtraction: limits }))
      const work = await host.ctx.residents.openThread(id, TopicKey('work/foreign-maintenance'))
      await prompt(host.ctx, work.id, 'Please finish the work.')
      await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed', code: 'maintenance-unavailable' }])
      expect(host.ctx.agents.get(maintenance.id)).toBe(foreign.agent)
      expect(threadsOf(host, id).find(thread => thread.kind === 'maintenance')).toEqual(before)
      expect(host.adapter.requests).toHaveLength(1)
    } finally {
      await foreign.dispose()
    }
  })

  it('records an archived resident’s queued extraction as unavailable without issuing a model request', async () => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const host = await bootHost(disk, { config, setup: compose(disk), script: [textResponse('Work completed.')] })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/archived'))
    vi.spyOn(host.ctx.agents, 'create').mockRejectedValueOnce(new Error('Maintenance creation unavailable'))
    await prompt(host.ctx, work.id, 'Please finish the work.')
    await expect.poll(() => host.warn).toHaveBeenCalled()
    expect(jobs(disk)).toMatchObject([{ state: 'queued' }])
    await host.ctx.residents.archive(id, approval)
    await stopHost(host.ctx)
    const next = await bootHost(disk, { config, setup: compose(disk) })
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed', code: 'maintenance-unavailable' }])
    expect(next.adapter.requests).toHaveLength(0)
  })

  it('records an unreadable attempted maintenance reply as unknown without sending it again', async () => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const host = await bootHost(disk, { config, setup: compose(disk), script: [textResponse('Work completed.'), 'hang'] })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/unreadable-maintenance'))
    await prompt(host.ctx, work.id, 'Please finish the work.')
    await expect.poll(() => host.adapter.requests).toHaveLength(2)
    const maintenance = threadsOf(host, id).find(thread => thread.kind === 'maintenance')!
    await host.unloadResident()
    await stopHost(host.ctx)
    const path = sessionLogPath(disk, maintenance.sessionId)
    await rewriteFixtureRow(path, 'user/message', () => '{broken JSON}')
    const next = await bootHost(disk, { config, setup: compose(disk) })
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed', code: 'unknown-outcome' }])
    expect(next.adapter.requests).toHaveLength(0)
    expect((await next.ctx.memory.listCurrent(id, { limit: 5 })).items).toEqual([])
  })

  it.each(['missing', 'corrupt', 'changed'] as const)('records a %s durable source as a terminal failure after restart', async (condition) => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const host = await bootHost(disk, { config, setup: compose(disk), script: [textResponse('Work completed.')] })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/missing-source'))
    vi.spyOn(host.ctx.agents, 'create').mockRejectedValueOnce(new Error('Maintenance creation unavailable'))
    await prompt(host.ctx, work.id, 'Please finish the work.')
    await expect.poll(() => host.warn).toHaveBeenCalled()
    expect(jobs(disk)).toMatchObject([{ state: 'queued' }])
    await stopHost(host.ctx)
    const directory = sessionDir(disk, work.id)
    if (condition === 'missing') await rm(directory, { recursive: true })
    else {
      const path = join(directory, `session.v${SESSION_FORMAT_VERSION}.jsonl`)
      if (condition === 'corrupt') await rewriteFixtureRow(path, 'assistant/message', () => '{broken JSON}')
      else await rewriteFixtureRow(path, 'user/message', (line) => {
        const row = JSON.parse(line) as { data: { content: object[] } }
        row.data.content = []
        return JSON.stringify(row)
      })
    }
    const next = await bootHost(disk, { config, setup: compose(disk) })
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed', code: 'source-unavailable' }])
    expect(next.adapter.requests).toHaveLength(0)
    expect((await next.ctx.memory.listCurrent(id, { limit: 5 })).items).toEqual([])
  })

  it('reuses the claimed excerpt budget after a deployment lowers the configured limit', async () => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const host = await bootHost(disk, { config, setup: compose(disk), script: [textResponse('Work completed.')] })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/retained-bounds'))
    vi.spyOn(host.ctx.agents, 'create').mockRejectedValueOnce(new Error('Maintenance creation unavailable'))
    const original = 'Report a unique detail from the source range. '.repeat(5)
    await prompt(host.ctx, work.id, original)
    await expect.poll(() => host.warn).toHaveBeenCalled()
    expect(jobs(disk)).toMatchObject([{ state: 'queued', limits: { excerptMaxChars: limits.excerptMaxChars } }])
    await stopHost(host.ctx)
    const next = await bootHost(disk, {
      config: { episodeExtraction: { ...limits, excerptMaxChars: 128 } },
      setup: compose(disk), script: [citedResponse],
    })
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete', limits: { excerptMaxChars: limits.excerptMaxChars } }])
    expect(JSON.stringify(next.adapter.requests[0]?.messages)).toContain(original)
  })

  it('reconciles a committed memory receipt when the resident job completion write failed', async () => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const host = await bootHost(disk, { config, setup: compose(disk), script: [textResponse('Work completed.'), citedResponse] })
    const memory = host.ctx.memory
    const commit = memory.commitExtraction.bind(memory)
    vi.spyOn(memory, 'commitExtraction').mockImplementationOnce(async (extraction) => {
      const receipt = await commit(extraction)
      disk.media.failNextWrites(1)
      return receipt
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('work/receipt-recovery'))
    await prompt(host.ctx, agent.id, 'Please finish the work.')
    await expect.poll(() => host.warn).toHaveBeenCalled()
    expect(jobs(disk)).toMatchObject([{ state: 'attempted' }])
    const before = await memory.listCurrent(id, { limit: 5 })
    expect(before.items).toHaveLength(1)
    await stopHost(host.ctx)
    const next = await bootHost(disk, { config, setup: compose(disk) })
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
    expect(next.adapter.requests).toHaveLength(0)
    expect(await next.ctx.memory.listCurrent(id, { limit: 5 })).toEqual(before)
  })

  it('recovers a stored reply after an unexpected maintenance persistence failure', async () => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const host = await bootHost(disk, {
      config, setup: compose(disk), script: [textResponse('Work completed.'), citedResponse],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/maintenance-read-recovery'))
    let maintenance: SessionId | undefined
    host.ctx.on('agent/turn-stopping', ({ agent }) => {
      if (agent.options.model === limits.model) maintenance = agent.id
    })
    const persistence = host.ctx.sessionPersistence
    const open = persistence.open.bind(persistence)
    vi.spyOn(persistence, 'open').mockImplementation((session, mode, options) => {
      if (session === maintenance && mode === 'read') return Promise.reject(new Error('Temporary maintenance storage failure.'))
      return open(session, mode, options)
    })
    await prompt(host.ctx, work.id, 'Record the sample.')
    await expect.poll(() => host.warn).toHaveBeenCalledWith(
      'resident episode extraction failed', expect.objectContaining({ message: 'Temporary maintenance storage failure.' }),
    )
    expect(jobs(disk)).toMatchObject([{ state: 'attempted' }])
    await stopHost(host.ctx)
    const next = await bootHost(disk, { config, setup: compose(disk) })
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
    expect(next.adapter.requests).toHaveLength(0)
    expect((await next.ctx.memory.listCurrent(id, { limit: 5 })).items).toHaveLength(1)
  })

  it('reconciles a stored result after the memory provider disappeared before commit', async () => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const host = await bootHost(disk, {
      config,
      setup: async (ctx) => {
        const memory = await ctx.plugin(EmbeddedMemoryPlugin, { path: testPath(disk) })
        ctx.on('agent/turn-stopping', async ({ agent }) => {
          if (agent.options.model === limits.model) await memory.dispose()
        })
      },
      script: [textResponse('Work completed.'), citedResponse],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/lost-provider'))
    await prompt(host.ctx, work.id, 'Record the sample.')
    await expect.poll(() => host.warn).toHaveBeenCalledWith('resident episode memory commit failed', expect.any(Error))
    expect(jobs(disk)).toMatchObject([{ state: 'attempted' }])
    await stopHost(host.ctx)
    const next = await bootHost(disk, { config, setup: compose(disk) })
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
    expect(next.adapter.requests).toHaveLength(0)
    expect((await next.ctx.memory.listCurrent(id, { limit: 5 })).items).toHaveLength(1)
  })

  it.each(['initial-read', 'claimed-read', 'claimed-error'] as const)('stops before dispatch when shutdown interrupts the %s', async (stage) => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk),
      script: [textResponse('Work completed.')],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/cancel-source'))
    let reading = false
    let ranged = 0
    const release = Promise.withResolvers<undefined>()
    const persistence = host.ctx.sessionPersistence
    const open = persistence.open.bind(persistence)
    vi.spyOn(persistence, 'open').mockImplementation(async (id, mode, options) => {
      const handle = await open(id, mode, options)
      if (id === work.id && mode === 'read') {
        const read = handle.read.bind(handle)
        vi.spyOn(handle, 'read').mockImplementation(async (from, length, options) => {
          const result = await read(from, length, options)
          // Both the range probe and the claimed read start at seq 0, so the read order selects the stage.
          if (length !== undefined) ranged += 1
          if (length !== undefined && (ranged === 1) === (stage === 'initial-read')) {
            reading = true
            await release.promise
            if (stage === 'claimed-error') throw new Error('Independent read failure during shutdown.')
          }
          return result
        })
      }
      return handle
    })
    let unloading: Promise<void> | undefined
    try {
      await prompt(host.ctx, work.id, 'Record the sample.')
      await expect.poll(() => reading).toBe(true)
      unloading = host.unloadResident()
    } finally {
      release.resolve(undefined)
      await (unloading ?? host.unloadResident())
    }
    expect(host.adapter.requests).toHaveLength(1)
    expect(jobs(disk)).toMatchObject(stage === 'initial-read' ? [] : [{ state: 'queued' }])
    if (stage === 'claimed-error') {
      expect(host.warn).toHaveBeenCalledWith(
        'resident episode extraction failed', expect.objectContaining({ message: 'Independent read failure during shutdown.' }),
      )
    }
  })

  it.each(['cancelled', 'failed'] as const)('distinguishes a %s maintenance open during resident unload', async (outcome) => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk), script: [textResponse('Work completed.')],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/open-shutdown'))
    const release = Promise.withResolvers<undefined>()
    const failure = new Error('Independent maintenance open failure.')
    const create = host.ctx.agents.create.bind(host.ctx.agents)
    let opening = false
    vi.spyOn(host.ctx.agents, 'create').mockImplementationOnce(async (options) => {
      opening = true
      await release.promise
      if (outcome === 'failed') throw failure
      return await create(options)
    })
    let unloading: Promise<void> | undefined
    try {
      await prompt(host.ctx, work.id, 'Record the sample.')
      await expect.poll(() => opening).toBe(true)
      unloading = host.unloadResident()
    } finally {
      release.resolve(undefined)
      await (unloading ?? host.unloadResident())
    }
    expect(host.adapter.requests).toHaveLength(1)
    expect(jobs(disk)).toMatchObject([{ state: 'queued' }])
    if (outcome === 'failed') expect(host.warn).toHaveBeenCalledWith('resident episode extraction failed', failure)
    else expect(host.warn).not.toHaveBeenCalled()
  })

  it.each(['resume-load', 'resume-setup'] as const)('cancels a real factory %s before its owner unloads', async (stage) => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk),
      script: [textResponse('First work.'), citedResponse, textResponse('Second work.')],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/factory-unload'))
    await prompt(host.ctx, work.id, 'Record the first sample.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
    const maintenance = threadsOf(host, id).find(thread => thread.kind === 'maintenance')!
    await expect.poll(() => host.ctx.agents.get(maintenance.sessionId)).toBeUndefined()

    const release = Promise.withResolvers<undefined>()
    let entered = false
    let ownerSignal: AbortSignal | undefined
    async function gate(signal: AbortSignal | undefined): Promise<void> {
      ownerSignal = signal
      entered = true
      await release.promise
      signal?.throwIfAborted()
    }
    if (stage === 'resume-load') {
      const persistence = host.ctx.sessionPersistence
      const open = persistence.open.bind(persistence)
      vi.spyOn(persistence, 'open').mockImplementation(async (session, mode, options) => {
        if (session === maintenance.sessionId && mode === 'write') await gate(options?.signal)
        return await open(session, mode, options)
      })
    } else {
      const agents = host.ctx.agents
      // oxlint-disable-next-line typescript/unbound-method -- The saved method is invoked with its original receiver.
      const resume = agents.resume
      vi.spyOn(agents, 'resume').mockImplementationOnce(function (this: typeof agents, options) {
        return resume.call(this, {
          ...options,
          setup: async (ctx, agent) => {
            await gate(options.signal)
            return await options.setup?.(ctx, agent)
          },
        })
      })
    }

    let unloading: Promise<void> | undefined
    try {
      await prompt(host.ctx, work.id, 'Record the second sample.')
      await expect.poll(() => entered).toBe(true)
      unloading = host.unloadResident()
      await expect.poll(() => ownerSignal?.aborted).toBe(true)
    } finally {
      release.resolve(undefined)
      await (unloading ?? host.unloadResident())
    }
    expect(host.adapter.requests).toHaveLength(3)
    expect(jobs(disk)).toMatchObject([{ state: 'complete' }, { state: 'queued' }])
    expect(host.warn).not.toHaveBeenCalledWith('resident episode extraction failed', expect.anything())
  })

  it('retains a cancelled attempt across restart without requesting the model again', async () => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const host = await bootHost(disk, { config, setup: compose(disk), script: [textResponse('Work completed.'), 'hang'] })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('work/unknown'))
    await prompt(host.ctx, agent.id, 'Please finish the work.')
    await expect.poll(() => host.adapter.requests).toHaveLength(2)
    expect(jobs(disk)).toMatchObject([{ state: 'attempted' }])
    await host.unloadResident()
    await stopHost(host.ctx)
    const next = await bootHost(disk, { config, setup: compose(disk) })
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed', code: 'unknown-outcome' }])
    expect(next.adapter.requests).toHaveLength(0)
    expect((await next.ctx.memory.listCurrent(id, { limit: 5 })).items).toEqual([])
  })

  it('commits an equal-trust supersession and a commitment candidate without a due date', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits },
      setup: compose(disk),
      script: [textResponse('Work completed.'), request => citedResponse(request, {
        summary: 'Ada completed the work.',
        facts: [{ statement: 'Ada completed the work.', entities: ['Ada'], validFrom: instant, supersedes: previous }],
        commitments: [{ to: 'Bea', what: 'Share the result' }],
      })],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/supersession'))
    const previous = await host.ctx.memory.remember({
      resident: id, statement: 'Ada started the work.', entities: ['Ada'], validFrom: new Date('2026-11-08T08:30:00Z'),
      trust: 'untrusted', source: { session: work.id, seq: 0 },
    })
    await prompt(host.ctx, work.id, 'Record the result.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
    expect((await host.ctx.memory.listCurrent(id, { limit: 5 })).items.map(fact => fact.statement))
      .toEqual(['Ada completed the work.'])
  })

  it('keeps ranges disjoint and leaves previous transcripts out of the next maintenance request', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { threadIdleCloseMinutes: 1, episodeExtraction: limits },
      setup: compose(disk),
      script: [
        textResponse('First work.'), citedResponse, textResponse('Second work.'), citedResponse,
        textResponse('Other work.'), citedResponse,
      ],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('work/disjoint'))
    await prompt(host.ctx, agent.id, 'Unique first message.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
    await prompt(host.ctx, agent.id, 'Unique second message.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }, { state: 'complete' }])
    const request = JSON.stringify(host.adapter.requests.at(-1)?.messages)
    expect(request).toContain('Unique second message.')
    expect(request).not.toContain('Unique first message.')
    expect(threadsOf(host, id).filter(thread => thread.kind === 'maintenance')).toHaveLength(1)
    await host.clock.advance(60_000)
    expect(jobs(disk)).toHaveLength(2)
    expect(host.adapter.requests).toHaveLength(4)
    const independent = await host.ctx.residents.openThread(id, TopicKey('work/disjoint-other'))
    await prompt(host.ctx, independent.id, 'Record independent work.')
    await expect.poll(() => jobs(disk)).toMatchObject([
      { state: 'complete', session: agent.id }, { state: 'complete', session: agent.id },
      { state: 'complete', session: independent.id },
    ])
  })

  it('keeps an escaped excerpt within its serialized budget and rejects extra response fields', async () => {
    const disk = await makeDisk()
    const excerptMaxChars = 256
    const host = await bootHost(disk, {
      config: { episodeExtraction: { ...limits, excerptMaxChars } },
      setup: compose(disk), script: [
        textResponse('Result: ' + '"'.repeat(2000)),
        textResponse(JSON.stringify({ ...response, unexpected: true })),
      ],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/bounded'))
    await prompt(host.ctx, work.id, 'Do the work and record its result.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed', code: 'invalid-output', omitted: true }])
    const [maintenance] = threadsOf(host, id).filter(thread => thread.kind === 'maintenance')
    const events = await storedEvents(host.ctx, maintenance!.sessionId)
    const input = events.find(event => event.type === 'user/message')
    const part = input?.data.content[0]
    const framed = part?.type === 'text' ? part.text.split('\n')[1]! : ''
    expect(framed.length).toBeLessThanOrEqual(excerptMaxChars)
    expect(JSON.parse(framed)).toEqual([{ sourceOmitted: true }, expect.objectContaining({ kind: 'user/message', text: 'Do the work and record its result.' })])
    expect((await host.ctx.memory.listCurrent(id, { limit: 5 })).items).toEqual([])
  })

  it('omits an oversized owner message and its assistant reply from the next admitted excerpt', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: { ...limits, excerptMaxChars: 256 } },
      setup: compose(disk), script: [textResponse('Older assistant output.'), textResponse('Newest work output.'), citedResponse],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/older-overflow'))
    await prompt(host.ctx, work.id, 'Older text. '.repeat(500))
    await prompt(host.ctx, work.id, 'Record the new result.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete', omitted: true }])
    const messages = JSON.stringify(host.adapter.requests.at(-1)?.messages)
    expect(messages).toContain('sourceOmitted')
    expect(messages).toContain('Newest work output.')
    expect(messages).not.toContain('Older text.')
    expect(messages).not.toContain('Older assistant output.')
  })

  it('retains a deterministic memory refusal with no automatic retry', async () => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const host = await bootHost(disk, { config, setup: compose(disk), script: [textResponse('Work completed.'), citedResponse] })
    vi.spyOn(host.ctx.memory, 'commitExtraction').mockRejectedValueOnce(new MemoryError('refused', 'MEMORY_INVALID_REQUEST'))
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    await expect(host.ctx.residents.openThread(id, TopicKey('maintenance:2026-11-08'))).rejects.toThrow('owns maintenance threads')
    const work = await host.ctx.residents.openThread(id, TopicKey('work/refused'))
    await prompt(host.ctx, work.id, 'Record the result.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed', code: 'commit-refused', result: expect.any(Number) as number }])
    expect((await host.ctx.memory.listCurrent(id, { limit: 5 })).items).toEqual([])
    await stopHost(host.ctx)
    const next = await bootHost(disk, { config, setup: compose(disk) })
    expect(next.adapter.requests).toHaveLength(0)
  })

  it('disposes owned maintenance on unload and reopens the same daily Session after same-Host reload', async () => {
    const disk = await makeDisk()
    const config = { episodeExtraction: limits }
    const host = await bootHost(disk, {
      config, setup: compose(disk),
      script: [textResponse('First work.'), citedResponse, textResponse('Second work.'), citedResponse],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/reload'))
    await prompt(host.ctx, work.id, 'Record the first sample.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
    const first = threadsOf(host, id).find(thread => thread.kind === 'maintenance')!
    await expect.poll(() => host.ctx.agents.get(first.sessionId)).toBeUndefined()
    await host.unloadResident()
    expect(host.ctx.agents.get(first.sessionId)).toBeUndefined()
    await host.ctx.plugin(createResidentPlugin({ clock: host.clock }), Config(config))
    const resumedWork = await host.ctx.residents.openThread(id, TopicKey('work/reload'))
    await prompt(host.ctx, resumedWork.id, 'Record the next sample.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }, { state: 'complete' }])
    expect(threadsOf(host, id).filter(thread => thread.kind === 'maintenance').map(thread => thread.sessionId))
      .toEqual([first.sessionId])
    await expect.poll(() => host.ctx.agents.get(first.sessionId)).toBeUndefined()
    expect((await storedEvents(host.ctx, first.sessionId)).filter(event => event.type === 'assistant/message')).toHaveLength(2)
  })

  it('releases the previous daily Agent while retaining its maintenance Session', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk),
      script: [textResponse('First work.'), citedResponse, textResponse('Second work.'), citedResponse],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const topic = TopicKey('work/two-days')
    const work = await host.ctx.residents.openThread(id, topic)
    await prompt(host.ctx, work.id, 'Record the first sample.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }])
    const first = threadsOf(host, id).find(thread => thread.kind === 'maintenance')!
    await host.clock.advance(24 * 60 * 60_000)
    const reopened = await host.ctx.residents.openThread(id, topic)
    await prompt(host.ctx, reopened.id, 'Record another sample today.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete' }, { state: 'complete' }])
    expect(host.ctx.agents.get(first.sessionId)).toBeUndefined()
    const threads = threadsOf(host, id).filter(thread => thread.kind === 'maintenance')
    expect(threads).toHaveLength(2)
    const second = threads.find(thread => thread.sessionId !== first.sessionId)!
    await expect.poll(() => host.ctx.agents.get(second.sessionId)).toBeUndefined()
    expect((await storedEvents(host.ctx, first.sessionId)).some(event => event.type === 'assistant/message')).toBe(true)
  })

  it('does not open maintenance when a completed idle-closed source contains no text', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits, threadIdleCloseMinutes: 1 },
      setup: compose(disk),
      script: [textResponse(''), textResponse('The second task produced text.'), citedResponse],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/empty-excerpt'))
    work.followup(createUserMessage({ source: { kind: 'user' }, content: [] }))
    await work.whenIdle()
    await host.clock.advance(60_000)
    const next = await host.ctx.residents.openThread(id, TopicKey('work/nonempty-excerpt'))
    await prompt(host.ctx, next.id, 'Record a subsequent task.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'complete', session: next.id }])
    expect(host.adapter.requests).toHaveLength(3)
  })

  it('records malformed output on idle close without writing facts', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { threadIdleCloseMinutes: 1, episodeExtraction: { ...limits, turnMinChars: 9999 } },
      setup: compose(disk), script: [textResponse('Short.'), textResponse('not JSON')],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('work/short'))
    await prompt(host.ctx, agent.id, 'Small work')
    expect(jobs(disk)).toEqual([])
    await host.clock.advance(60_000)
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed', code: 'invalid-output' }])
    expect((await host.ctx.memory.listCurrent(id, { limit: 5 })).items).toEqual([])
    expect(await host.ctx.memory.listEpisodes(id, { limit: 5 })).toEqual([])
  })

  it('keeps original tool evidence reachable when extraction refuses an unsupported citation', async () => {
    const disk = await makeDisk()
    const result = 'The tool observed evidence for Ada. '.repeat(10)
    const host = await bootHost(disk, {
      config: { episodeExtraction: { ...limits, turnMinChars: 300, excerptMaxChars: 1024 } },
      setup: async (ctx) => {
        await compose(disk)(ctx)
        ctx.tools.register(defineContentToolFixture({
          name: 'sample', description: 'Read sample evidence', parameters: {},
          execute: () => Promise.resolve([{ type: 'text', text: result }]),
        }))
      },
      script: [toolCallResponse('call-sample', 'sample', {}), textResponse('Done.'), textResponse(JSON.stringify({
        ...response, facts: response.facts.map(fact => ({ ...fact, sourceSeqs: [999] })),
      }))],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/tool-evidence'))
    await prompt(host.ctx, work.id, 'Read evidence.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed', code: 'invalid-output' }])
    const maintenance = JSON.stringify(host.adapter.requests.at(-1)?.messages)
    expect(maintenance).toContain('Read evidence.')
    expect(maintenance).not.toContain(result)
    expect(maintenance).not.toContain('Done.')
    expect((await host.ctx.memory.listCurrent(id, { limit: 5 })).items).toEqual([])
    const compiled = await host.ctx.memory.compileLayered({
      residentId: id, query: 'tool observed evidence', tokenBudget: 1_024,
    })
    expect(compiled.sourceEvidence).toEqual(expect.arrayContaining([expect.objectContaining({
      speakerId: 'sample', speakerRole: 'tool', text: result,
    })]))
    expect(compiled.facts).toEqual([])
  })

  it('does not prepare extraction for an image-only source and its reply', async () => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits }, setup: compose(disk),
      script: [textResponse('The image contains work results.')],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/image-source'))
    work.followup(createUserMessage({
      source: { kind: 'user' },
      content: [{
        type: 'image',
        attachment: {
          attachmentId: brandString<ImageBlock['attachment']['attachmentId']>(`sha256:${'a'.repeat(64)}`),
          mediaType: 'image/png', bytes: 64, width: 4, height: 4,
        },
      }],
    }))
    await work.whenIdle()
    await host.unloadResident()
    expect(jobs(disk)).toEqual([])
    expect((await host.ctx.memory.listCurrent(id, { limit: 5 })).items).toEqual([])
    expect(host.adapter.requests).toHaveLength(1)
  })

  it('pins the maintenance model and stops after the provider reports a failed attempt', async () => {
    const disk = await makeDisk()
    const retry = vi.fn(() => Promise.resolve({ kind: 'retry' as const }))
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits },
      setup: async (ctx) => {
        await compose(disk)(ctx)
        ctx.on('agent/request', async (_event, next) => ({ ...await next(), model: 'work-override' }))
        ctx.on('agent/request-error', retry)
      },
      script: [
        textResponse('Work completed.'),
        [{ type: 'finish', reason: { kind: 'error', failure: { message: 'provider error', code: 'SERVER' } } }],
      ],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/failed-request'))
    await prompt(host.ctx, work.id, 'Record the sample.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed', code: 'unknown-outcome' }])
    expect(host.adapter.requests.map(request => request.model)).toEqual(['work-override', limits.model])
    expect(retry).not.toHaveBeenCalled()
  })

  it.each(['blocked', 'rewritten'] as const)('refuses a maintenance turn when a downstream listener reports it %s', async (decisionKind) => {
    const disk = await makeDisk()
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits },
      setup: async (ctx) => {
        await compose(disk)(ctx)
        ctx.on('agent/pre-step', async ({ agent }, next) => {
          const decision = await next()
          if (agent.options.model !== limits.model || decision.kind !== 'enter') return decision
          if (decisionKind === 'blocked') return { kind: 'reject' }
          return {
            ...decision, messages: [createUserMessage({
              source: { kind: 'user' }, content: [{ type: 'text', text: 'Injected input.' }],
            })],
          }
        })
      },
      script: [textResponse('Work completed.')],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/rewritten'))
    await prompt(host.ctx, work.id, 'Record the sample.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed', code: 'unknown-outcome' }])
    expect(host.adapter.requests).toHaveLength(1)
  })

  it('keeps the execution guard when a later Host policy allows a proposed tool', async () => {
    const disk = await makeDisk()
    let executions = 0
    const allow = vi.fn(() => Promise.resolve({ kind: 'allow' as const }))
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits },
      setup: async (ctx) => {
        await compose(disk)(ctx)
        ctx.tools.register(defineContentToolFixture({
          name: 'dangerous', description: 'Fixture tool', parameters: {},
          execute: () => { executions++; return Promise.resolve([{ type: 'text', text: 'Unexpected execution' }]) },
        }))
      },
      script: [
        textResponse('Work completed.'),
        () => {
          host.ctx.on('tools/pre-execute', allow, { prepend: true })
          return toolCallResponse('call-dangerous', 'dangerous', {})
        },
      ],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const work = await host.ctx.residents.openThread(id, TopicKey('work/allow-policy'))
    await prompt(host.ctx, work.id, 'Please finish the work.')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed' }])
    const maintenance = threadsOf(host, id).find(thread => thread.kind === 'maintenance')!
    const events = await storedEvents(host.ctx, maintenance.sessionId)
    expect(allow).toHaveBeenCalled()
    expect(executions).toBe(0)
    expect(events.find(event => event.type === 'tool/result')).toMatchObject({
      data: { message: { content: [{ type: 'text', text: 'Error: Resident extraction cannot execute tools.' }] } },
    })
  })

  it('denies a proposed tool and does not allow the maintenance turn to continue', async () => {
    const disk = await makeDisk()
    let calls = 0
    const approvalPolicy = vi.fn(() => Promise.resolve({ kind: 'ask' as const }))
    const host = await bootHost(disk, {
      config: { episodeExtraction: limits },
      setup: async (ctx) => {
        await compose(disk)(ctx)
        ctx.on('tools/pre-execute', approvalPolicy)
        ctx.tools.register(defineContentToolFixture({
          name: 'dangerous', description: 'A test tool', parameters: {},
          execute: () => { calls++; return Promise.resolve([{ type: 'text', text: 'unsafe' }]) },
        }))
      },
      script: [textResponse('Work completed.'), toolCallResponse('danger', 'dangerous', {})],
    })
    const { id } = await host.ctx.residents.provision(provisionRequest('Ada'), approval)
    const agent = await host.ctx.residents.openThread(id, TopicKey('work/tool-attack'))
    await prompt(host.ctx, agent.id, 'Run legitimate work')
    await expect.poll(() => jobs(disk)).toMatchObject([{ state: 'failed' }])
    expect(calls).toBe(0)
    expect(approvalPolicy).not.toHaveBeenCalled()
    expect(host.adapter.requests).toHaveLength(2)
    expect((await host.ctx.memory.listCurrent(id, { limit: 5 })).items).toEqual([])
  })
})
