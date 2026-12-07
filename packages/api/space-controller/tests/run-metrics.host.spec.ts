/** Task metrics on the trusted Work Remote over live and persisted Sessions. */

import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import CantiluneToolRegistry from '@moonweaveai/cantilune-cantilune-tools'
import DataTree from '@moonweaveai/cantilune-data-tree'
import { createAssistantMessage, type TokenUsage } from '@moonweaveai/cantilune-llm'
import ProjectGraph from '@moonweaveai/cantilune-project-graph'
import SessionStore, { SessionId, type Session } from '@moonweaveai/cantilune-session'
import * as Persistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import SqliteSessionQuery from '@moonweaveai/cantilune-session-query-sqlite'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import Storage from '@moonweaveai/cantilune-storage'
import * as Domain from '@moonweaveai/cantilune-storage-domain'
import * as Sqlite from '@moonweaveai/cantilune-storage-sqlite'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import { afterEach, expect, it, vi } from 'vitest'
import SpaceController from '../src/index.ts'

const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  for (const { ctx, root } of resources.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-run-metrics-'))
  const ctx = new Context()
  resources.push({ ctx, root })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await ctx.plugin(SqliteSessionQuery, { path: ':memory:', openAt: 'never' })
  await ctx.plugin(DataTree)
  await ctx.plugin(ProjectGraph)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(CantiluneToolRegistry)
  await ctx.plugin(SpaceController, { autoReview: false })

  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Work session metrics')
  const { page } = await registry.createPage({ spaceId: space.id, title: 'Measure task progress',
    kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', actorId: 'owner' })
  await registry.transitionTask(page.id, 'queued', 'owner')
  const session = ctx.sessions.prepare(SessionId(randomUUID()))
  const detach = ctx.effect(() => ctx.sessions.enter(session))
  ctx.sessions.announce(session)
  const start = async (actorId = 'owner', legacy = false) => {
    const { run } = await registry.startRun({ taskPageId: page.id, ownerPrincipalId: 'owner', actorId,
      readablePageIds: [], toolPreset: 'read-only', hold: true })
    await registry.attachRunSession(run.id, String(session.id))
    await registry.activateRun(run.id, legacy ? null : session.seq)
    return { taskId: page.id, runId: run.id, actorId }
  }
  const read = (request: Parameters<SpaceController['taskRunMetrics']>[0]) =>
    ctx.spaceController.taskRunMetrics(request, new AbortController().signal)
  return { ctx, registry, space, session, detach, start, read }
}

function openStep(session: Session, turn: number) {
  session.append('turn/start', { turn })
  return session.append('step/start', { turn, step: 1 })
}

function recordUsage(session: Session, turn: number, usage: TokenUsage) {
  session.append('assistant/message', { turn, step: 1, usage, message: createAssistantMessage({
    content: [{ type: 'text', text: 'Private response' }], source: { provider: 'test', model: 'model' },
  }), stream: [] }, { surfaceOp: 'append' })
}

function closeStep(session: Session, turn: number) {
  const end = session.append('step/end', { turn, step: 1 })
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
  return end
}

it('reports the live step, then retains only this attempt’s settled timing and usage in a reused Session', async () => {
  const { ctx, registry, session, detach, start, read } = await setup()
  openStep(session, 1)
  recordUsage(session, 1, { inputTokens: 100, outputTokens: 200, costUsd: 7 })
  closeStep(session, 1)

  const request = await start()
  const liveStep = openStep(session, 2)
  expect(await read(request)).toEqual({ startedSteps: 1, completedSteps: 0, tokens: null, costUsd: null,
    latestStep: { turn: 2, step: 1, startedAt: liveStep.time, elapsedMs: null } })
  session.append('assistant/attempt', { turn: 2, step: 1, stream: [{ type: 'chunk', time: liveStep.time, chunk: {
    type: 'usage', usage: { inputTokens: 2, outputTokens: 1, costUsd: 0 },
  } }] })
  recordUsage(session, 2, { inputTokens: 7, outputTokens: 3, cacheReadTokens: 4, costUsd: 0 })
  const end = closeStep(session, 2)
  await registry.submitRun(request.runId, session.seq - 1)
  openStep(session, 3)
  recordUsage(session, 3, { inputTokens: 300, outputTokens: 400, costUsd: 9 })
  closeStep(session, 3)

  const expected = { startedSteps: 1, completedSteps: 1, tokens: 17, costUsd: 0,
    latestStep: { turn: 2, step: 1, startedAt: liveStep.time, elapsedMs: end.time - liveStep.time } }
  expect(await read(request)).toEqual(expected)
  using observation = await ctx.sessionQuery.observeSession(session.id, { projectionMode: 'none' })
  const writer = await ctx.sessionPersistence.create(observation.header)
  try { await writer.append(observation.events) } finally { await writer.close() }
  await detach()
  expect(ctx.sessions.get(session.id)).toBeUndefined()
  expect(await read(request)).toEqual(expected)
})

it('reports recorded tokens with no provider price and treats older unbounded attempts as unavailable', async () => {
  const unpriced = await setup()
  const request = await unpriced.start()
  openStep(unpriced.session, 1)
  recordUsage(unpriced.session, 1, { inputTokens: 2, outputTokens: 3, costUsd: 0.02 })
  closeStep(unpriced.session, 1)
  openStep(unpriced.session, 2)
  recordUsage(unpriced.session, 2, { inputTokens: 5, outputTokens: 3 })
  closeStep(unpriced.session, 2)
  expect(await unpriced.read(request)).toMatchObject({ startedSteps: 2, completedSteps: 2, tokens: 13, costUsd: null })

  const legacy = await setup()
  const old = await legacy.start('owner', true)
  openStep(legacy.session, 1)
  expect(await legacy.read(old)).toBeNull()
})

it('keeps the latest step’s timing unknown when a persisted interruption needs a synthetic ending', async () => {
  const { ctx, session, detach, start, read } = await setup()
  const request = await start()
  openStep(session, 1)
  recordUsage(session, 1, { inputTokens: 5, outputTokens: 3, costUsd: 0.01 })
  const live = await read(request)
  expect(live).toMatchObject({ startedSteps: 1, completedSteps: 0, tokens: 8, costUsd: 0.01,
    latestStep: { elapsedMs: null } })
  using observation = await ctx.sessionQuery.observeSession(session.id, { projectionMode: 'none' })
  const writer = await ctx.sessionPersistence.create(observation.header)
  try { await writer.append(observation.events) } finally { await writer.close() }
  await detach()
  expect(await read(request)).toEqual(live)
})

it('requires the task and attempt to match and rechecks the authorizer after asynchronous Session loading', async () => {
  const { ctx, registry, session, space, start, read } = await setup()
  await registry.setMember(space.id, 'authorizer', 'admin')
  const request = await start('authorizer')
  openStep(session, 1)
  await expect(read(request)).resolves.toMatchObject({ startedSteps: 1 })
  await expect(read({ ...request, actorId: 'owner' })).resolves.toBeNull()
  await expect(read({ ...request, taskId: randomUUID() })).resolves.toBeNull()
  await expect(read({ ...request, runId: randomUUID() })).resolves.toBeNull()
  const observe = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
  const delayed = vi.spyOn(ctx.sessionQuery, 'observeSession')
    .mockRejectedValueOnce(new Error('private Session diagnostic'))
    .mockImplementationOnce(async (id, options) => {
      const observation = await observe(id, options)
      await registry.removeMember(space.id, 'owner', request.actorId)
      return observation
    })
  try {
    await expect(read(request)).rejects.toMatchObject({ code: 'gateway/internal', message: 'Task run metrics could not be read. Try again.' })
    await expect(read(request)).resolves.toBeNull()
  } finally { delayed.mockRestore() }
})
