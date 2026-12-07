/** Attempt-only native observations over live and restored production Sessions. */

import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { afterEach, expect, it } from 'vitest'
import SessionStore, { SessionId, type Session } from '@moonweaveai/cantilune-session'
import * as Persistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import SqliteSessionQuery from '@moonweaveai/cantilune-session-query-sqlite'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import Storage from '@moonweaveai/cantilune-storage'
import * as Sqlite from '@moonweaveai/cantilune-storage-sqlite'
import * as Domain from '@moonweaveai/cantilune-storage-domain'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import type { RunRecord } from '@moonweaveai/cantilune-space/types'
import { createNativeRuntimeEvents } from '../src/native-events.ts'

const contexts: Context[] = []
const directories: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

async function setup(root?: string) {
  if (root === undefined) {
    root = await mkdtemp(join(tmpdir(), 'cantilune-native-events-'))
    directories.push(root)
  }
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(Persistence, { root, compression: 'none' })
  await ctx.plugin(SqliteSessionQuery, { path: ':memory:', openAt: 'never' })
  return { ctx, root }
}

function attempt(sessionId: string, from: number | null, to: number | null): RunRecord & { id: string } {
  return { id: randomUUID(), revision: 1, artifacts: [], executionResource: null, executionSnapshot: null, submissionNote: null,
    spaceId: 'space', taskPageId: 'task', attempt: 1,
    phase: to === null ? 'running' : 'submitted', sessionId, ownerPrincipalId: 'member', planRevision: 1,
    inputPins: [], outputRevisionIds: [], workSetRevision: 1, stageLabel: null, sessionSeqFrom: from,
    sessionSeqTo: to, failure: null, startedAt: '2026-10-26T12:00:00.000Z', endedAt: null }
}

function appendMessage(session: Session, text: string): void {
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })
}

it('paginates only the fixed attempt event range inside a continued live Session', async () => {
  const { ctx } = await setup()
  const session = ctx.sessions.create(SessionId(randomUUID()))
  appendMessage(session, 'private history before the attempt')
  const from = session.seq
  appendMessage(session, 'attempt first'); appendMessage(session, 'attempt second')
  const to = session.seq - 1
  appendMessage(session, 'private continued history after the attempt')
  const run = attempt(String(session.id), from, to)
  const read = createNativeRuntimeEvents(ctx.sessionQuery, { getRun: () => run })
  const signal = new AbortController().signal
  const first = await read(run, { offset: 0, limit: 1, signal })
  expect(first.total).toBe(2)
  expect(first.items).toHaveLength(1)
  expect(JSON.stringify(first.items)).toContain('attempt first')
  expect(JSON.stringify(first.items)).not.toContain('private')
  const second = await read(run, { offset: 1, limit: 100, signal })
  expect(second.items).toHaveLength(1)
  expect(JSON.stringify(second.items)).toContain('attempt second')
  expect(JSON.stringify(second.items)).not.toContain('private')
  expect(await read(run, { offset: 2, limit: 1, signal })).toEqual({ items: [], total: 2 })
})

it('reads the same attempt range from real JSONL persistence after the live store is disposed', async () => {
  const { ctx, root } = await setup()
  const session = ctx.sessions.create(SessionId(randomUUID()))
  for (const text of ['earlier private conversation', 'stored attempt evidence', 'later private conversation']) {
    appendMessage(session, text)
  }
  const run = attempt(String(session.id), 1, 1)
  const signal = new AbortController().signal
  const live = await createNativeRuntimeEvents(ctx.sessionQuery, { getRun: () => run })(run, { offset: 0, limit: 100, signal })
  using observed = await ctx.sessionQuery.observeSession(session.id, { projectionMode: 'none' })
  const writer = await ctx.sessionPersistence.create(observed.header)
  try { await writer.append(observed.events) } finally { await writer.close() }
  await ctx.fiber.dispose()
  const restored = (await setup(root)).ctx
  expect(restored.sessions.get(session.id)).toBeUndefined()
  const cold = await createNativeRuntimeEvents(restored.sessionQuery, { getRun: () => run })(run, { offset: 0, limit: 100, signal })
  expect(cold).toEqual(live)
  expect(JSON.stringify(cold.items)).toContain('stored attempt evidence')
  expect(JSON.stringify(cold.items)).not.toContain('private')
  expect(restored.sessions.get(session.id)).toBeUndefined()
})

it('rereads a newly closed attempt after async observation and excludes subsequent conversation events', async () => {
  const { ctx } = await setup()
  const session = ctx.sessions.create(SessionId(randomUUID()))
  for (const text of ['before', 'attempt evidence', 'continued private conversation']) {
    appendMessage(session, text)
  }
  let run = attempt(String(session.id), 1, null)
  const read = createNativeRuntimeEvents({ observeSession: async (id, options) => {
    const observation = await ctx.sessionQuery.observeSession(id, options)
    run = { ...run, phase: 'submitted', sessionSeqTo: 1 }
    return observation
  } }, { getRun: () => run })
  const result = await read(run, { offset: 0, limit: 100, signal: new AbortController().signal })
  expect(result.total).toBe(1)
  expect(JSON.stringify(result.items)).toContain('attempt evidence')
  expect(JSON.stringify(result.items)).not.toContain('private')
})

it('uses one immutable cut for an active attempt when the live Session appends during observation', async () => {
  const { ctx } = await setup()
  const session = ctx.sessions.create(SessionId(randomUUID()))
  appendMessage(session, 'earlier private conversation')
  appendMessage(session, 'current attempt evidence')
  const run = attempt(String(session.id), 1, null)
  const read = createNativeRuntimeEvents({ observeSession: async (id, options) => {
    const observation = await ctx.sessionQuery.observeSession(id, options)
    appendMessage(session, 'later appended evidence')
    return observation
  } }, { getRun: () => run })
  const result = await read(run, { offset: 0, limit: 100, signal: new AbortController().signal })
  expect(result.total).toBe(1)
  expect(JSON.stringify(result.items)).toContain('current attempt evidence')
  expect(JSON.stringify(result.items)).not.toContain('private')
  expect(JSON.stringify(result.items)).not.toContain('later appended')
})

it('refuses closed attempts with unknown event limits instead of reading a continued Session', async () => {
  const { ctx } = await setup()
  const session = ctx.sessions.create(SessionId(randomUUID()))
  const run = { ...attempt(String(session.id), 0, null), phase: 'failed' as const, endedAt: '2026-10-26T12:01:00.000Z' }
  const read = createNativeRuntimeEvents(ctx.sessionQuery, { getRun: () => run })
  await expect(read(run, { offset: 0, limit: 100, signal: new AbortController().signal }))
    .rejects.toMatchObject({ code: 'agency/runtime-unavailable' })
})

it('includes the final event persisted by submitRun with the controller last-sequence convention', async () => {
  const { ctx, root } = await setup()
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Inclusive run events')
  const task = await registry.createPage({ spaceId: space.id, title: 'Check final event', kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', actorId: 'owner' })
  const member = await registry.upsertAgent({ spaceId: space.id, name: 'Worker', duty: '', instructions: '',
    modelId: 'test/model', toolPreset: 'danger-full-access', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await registry.transitionTask(task.page.id, 'queued', 'owner')
  const session = ctx.sessions.create(SessionId(randomUUID()))
  appendMessage(session, 'private earlier conversation')
  const started = await registry.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id, actorId: 'owner',
    readablePageIds: [], toolPreset: member.toolPreset, hold: true })
  await registry.attachRunSession(started.run.id, String(session.id))
  await registry.activateRun(started.run.id, session.seq)
  appendMessage(session, 'attempt evidence')
  appendMessage(session, 'final submission evidence')
  const lastSequence = session.seq - 1
  const submitted = await registry.submitRun(started.run.id, lastSequence, 'Ready for independent review')
  expect(submitted.sessionSeqTo).toBe(lastSequence)
  appendMessage(session, 'private later conversation')
  const events = await createNativeRuntimeEvents(ctx.sessionQuery, registry)(submitted,
    { offset: 0, limit: 100, signal: new AbortController().signal })
  expect(events.total).toBe(2)
  expect(events.items.at(-1)).toMatchObject({ event: { seq: lastSequence } })
  expect(JSON.stringify(events.items)).toContain('final submission evidence')
  expect(JSON.stringify(events.items)).not.toContain('private')
})
