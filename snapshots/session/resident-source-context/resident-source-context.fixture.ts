/** Exercise native Resident sources and the ordinary memory reader through the shipped Headless Host. */

import { deepEqual, equal, ok } from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { mock } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@moonweaveai/cordis'
import type { StreamChunk } from '@moonweaveai/orsus-llm'
import { loadFixtureModule } from '../load-fixture-module.mjs'
import type { SessionEvent } from '@moonweaveai/orsus-session'
import { z } from 'zod'

const { default: AgentPresets } = await loadFixtureModule('packages/preset/agent-preset-registry/src/index.ts') as typeof import('@moonweaveai/orsus-agent-preset-registry')
const { createUserMessage } = await loadFixtureModule('packages/llm/llm/src/index.ts') as typeof import('@moonweaveai/orsus-llm')
const { Config, TopicKey, apply: resident } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('../../../packages/experimental/resident/src/index.ts')
const { acceptAllResolver } = await import('../../../packages/experimental/resident/tests/charter-fixtures.ts') as typeof import('../../../packages/experimental/resident/tests/charter-fixtures.ts')
const { createEmbeddedMemoryTestPlugin } = await import('../../../packages/experimental/resident/tests/memory-fixture.ts') as typeof import('../../../packages/experimental/resident/tests/memory-fixture.ts')
const FixtureMemory = createEmbeddedMemoryTestPlugin()
const preset = 'resident-source-context-fixture'
const accepted = 'Caliper 🧭 measured 12 mm.'
const query = 'What did the caliper measure?'
const clock = '2026-12-12T12:00:00.000Z'
const past = '2020-01-01T00:00:00.000Z'
const budget = 1024

const sealSchema = z.object({
  sourceEvidenceCount: z.number(),
  tokens: z.number().int().nonnegative(),
  readerReceipt: z.object({
    contextPackId: z.string().min(1),
    queryId: z.string().min(1),
    recordedTimeCutoff: z.string(),
    presentedIds: z.array(z.string()),
    renderedHash: z.string(),
  }),
})

const storedReceiptSchema = z.object({
  reader: z.object({ namespace: z.string() }),
  reader_evidence: z.object({
    reader_presented_ids: z.array(z.string()),
    presented_rendered_sha256: z.string(),
    presented_source_spans: z.array(z.object({
      ref: z.string(), observation_id: z.string(), namespace: z.string(),
      start: z.number().int(), end: z.number().int(),
      rendered_start: z.number().int(), rendered_end: z.number().int(),
      offset_unit: z.literal('unicode_code_point'), source_content_hash: z.string(), excerpt_sha256: z.string(),
    })),
  }),
})

function text(content: readonly { readonly type: string; readonly text?: string }[]): string {
  return content.flatMap(part => part.type === 'text' && part.text !== undefined ? [part.text] : []).join('')
}

function digest(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex')
}

function assertToolsReadOriginal(
  db: DatabaseSync, events: readonly SessionEvent[], readerRequest: readonly string[], namespace: string, sessionId: string,
): void {
  const answerStart = events.findIndex(event => event.type === 'user/message' && text(event.data.content) === query)
  ok(answerStart >= 0)
  const replyEvents = events.slice(answerStart + 1)
  const call = replyEvents.find(event => event.type === 'tool/call' && event.data.name === 'memory_recall')
  ok(call?.type === 'tool/call')
  const context = replyEvents.slice(0, replyEvents.indexOf(call)).flatMap(event => {
    if (event.type !== 'user/message') return []
    const source = event.data.source
    return source.kind === 'runtime-context' && source.form === 'snapshot'
      ? source.sections.filter(section => section.name === 'memory:layered')
      : []
  })
  equal(context.length, 1)
  const part = context[0]
  ok(part?.text.includes(accepted))
  ok(readerRequest.some(message => message.includes(part.text)), 'reader receives the committed memory context')

  const result = replyEvents.find(event => event.type === 'tool/result' && event.data.message.toolCallId === call.data.callId)
  ok(result?.type === 'tool/result')
  equal(result.data.message.isError, false)
  const body = text(result.data.message.content)
  const { sourceEvidenceCount, readerReceipt: receipt, tokens } = sealSchema.parse(result.data.meta)
  ok(sourceEvidenceCount > 0)
  ok(tokens > 0 && tokens <= budget)
  equal(receipt.recordedTimeCutoff, clock)
  equal(receipt.renderedHash, digest(body))

  const stored = db.prepare(`SELECT receipt_json FROM retrieval_runs
    WHERE tenant_id = 'default' AND query_id = ? AND context_pack_id = ?`).get(receipt.queryId, receipt.contextPackId)
  ok(typeof stored?.['receipt_json'] === 'string')
  const durable = storedReceiptSchema.parse(JSON.parse(stored['receipt_json']))
  equal(durable.reader.namespace, namespace)
  const evidence = durable.reader_evidence
  equal(evidence.presented_rendered_sha256, receipt.renderedHash)
  deepEqual(evidence.reader_presented_ids, receipt.presentedIds)
  equal(evidence.presented_source_spans.length, sourceEvidenceCount)

  const readObservation = db.prepare(`SELECT source_event_id, content, speaker_role FROM observations
    WHERE tenant_id = 'default' AND namespace = ? AND observation_id = ?`)
  const displayed = Array.from(body)
  const sourceEvent = events.find(event => event.type === 'user/message' && text(event.data.content) === accepted)
  ok(sourceEvent?.type === 'user/message')
  let originalReads = 0
  for (const span of evidence.presented_source_spans) {
    equal(span.namespace, namespace)
    const source = readObservation.get(namespace, span.observation_id)
    const content = source?.['content']
    ok(typeof content === 'string')
    equal(digest(content), span.source_content_hash)
    const excerpt = Array.from(content).slice(span.start, span.end).join('')
    equal(excerpt, displayed.slice(span.rendered_start, span.rendered_end).join(''))
    equal(digest(excerpt), span.excerpt_sha256)
    ok(body.includes(`[${span.ref}]`))
    if (source['source_event_id'] === JSON.stringify([sessionId, sourceEvent.seq])) {
      equal(source['speaker_role'], 'user')
      equal(excerpt, accepted)
      originalReads++
    }
  }
  equal(originalReads, 1)
}

async function* bootstrapReply(step: number): AsyncIterable<StreamChunk> {
  if (step === 2) {
    const id = 'resident-source-context-read'
    const name = 'memory_recall'
    const args = JSON.stringify({ query, layers: ['agent'], limit: 5, tokenBudget: budget })
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
    return
  }
  const reply = step === 1 ? 'Recorded the reading.' : 'The caliper measured 12 mm.'
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text: reply }
  yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

/**
 * Mount real storage, then let one ordinary Resident publish and recall its work.
 * @param ctx - isolated Headless Host context.
 */
export function apply(ctx: Context): void {
  mock.timers.enable({ apis: ['Date'], now: new Date(clock) })
  ctx.on('dispose', () => mock.timers.reset())
  let started = false
  ctx.on('agent/turn-stopping', async ({ signal }) => {
    if (started) return
    started = true
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)])
    if (ctx.get('agentPresets') === undefined) await ctx.plugin(AgentPresets, { default: preset })
    await ctx.get('agentPresets')!.register({
      id: preset, plugins: [{ name: '@moonweaveai/orsus-experimental-tool-memory' }],
    })
    const path = join(process.cwd(), '.orsus', 'resident-source-context.sqlite')
    await ctx.plugin(FixtureMemory, { path })
    await ctx.plugin({ inject: ['storageDomain'], apply: resident }, Config({}))

    const residents = ctx.get('residents')!
    residents.registerCharterResolver(acceptAllResolver)
    const provision = async (name: string) => residents.provision({
      name,
      charter: {
        role: { title: 'Research analyst' }, purpose: 'Read measurements.', domains: [], accountabilities: [],
        duties: [], autonomy: {
          read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
          'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
        },
        budget: { dailyTokenLimit: 1000 }, scopes: [], escalation: [], quietHours: [],
        presetId: preset, personaPage: { spaceId: 'research', pageId: 'persona-' + name }, kpis: [],
      },
    }, { kind: 'human', principal: 'fixture-owner', at: new Date(clock), requestId: 'fixture-provision-' + name })
    const { id } = await provision('Ada')
    const { id: other } = await provision('Iris')
    const work = await residents.openThread(id, TopicKey('work/source-context'))
    const events: SessionEvent[] = []
    let requests = 0
    let readerRequest: readonly string[] = []
    let current: ReturnType<typeof Promise.withResolvers<void>> | undefined
    const stopLogging = ctx.on('session/event', (session, event) => {
      if (session.id !== work.id) return
      events.push(event)
      if (event.type !== 'turn/end') return
      if (event.data.reason.kind === 'completed') current?.resolve()
      else current?.reject(new Error('The ordinary Resident work turn did not complete'))
    })
    const stopReading = ctx.on('llm/stream', (options, next) => {
      if (options.sessionId !== work.id) return next()
      requests++
      if (requests === 2) readerRequest = options.messages.map(message => text(message.content))
      return process.env.ORSUS_HEADLESS_SOURCE_BOOTSTRAP === '1' ? bootstrapReply(requests) : next()
    }, { prepend: true })
    const abort = () => current?.reject(deadline.reason)
    deadline.addEventListener('abort', abort, { once: true })
    const turn = async (input: string, rpcId: string) => {
      deadline.throwIfAborted()
      current = Promise.withResolvers<void>()
      work.followup(createUserMessage({
        source: { kind: 'user', rpcId, ownerEntry: true }, content: [{ type: 'text', text: input }],
      }))
      await current.promise
    }
    const namespace = 'agent_private:' + id
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      await turn(accepted, 'accepted-work')
      const memory = ctx.get('memory')!
      const latest = async (residentId = id, asOf?: Date, recordedBy?: Date) =>
        memory.compileLayered({ residentId, query, asOf, recordedBy, tokenBudget: budget })
      const hasOriginal = (bundle: Awaited<ReturnType<typeof latest>>) =>
        bundle.sourceEvidence?.some(source => source.text === accepted) === true
      while (!hasOriginal(await latest())) await delay(10, undefined, { signal: deadline })
      ok(!hasOriginal(await latest(other)), 'another Resident cannot read the accepted source')
      ok(!hasOriginal(await latest(id, new Date(past))), 'single as-of read excludes the future source')
      ok(!hasOriginal(await latest(id, new Date(past), new Date(clock))), 'valid-time cutoff excludes the later utterance')
      ok(!hasOriginal(await latest(id, new Date(clock), new Date(past))), 'recorded-time cutoff excludes later knowledge')
      await turn(query, 'reader')
      assertToolsReadOriginal(db, events, readerRequest, namespace, work.id)

      const count = db.prepare(`SELECT COUNT(*) AS n FROM observations
        WHERE tenant_id = 'default' AND namespace = ? AND session_id = ? AND content = ?`)
      const seen = (content: string) => count.get(namespace, work.id, content)?.['n']
      while (seen(query) !== 1) await delay(10, undefined, { signal: deadline })
      equal(seen(accepted), 1)
      const result = events.find(event => event.type === 'tool/result')
      ok(result?.type === 'tool/result')
      equal(seen(text(result.data.message.content)), 0, 'recall output does not become a new source')
      equal(requests, 3, 'one work model call plus tool request and answer')
    } finally {
      db.close()
      deadline.removeEventListener('abort', abort)
      stopReading()
      stopLogging()
    }
  })
}
