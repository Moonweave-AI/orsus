import { expect, it, onTestFinished } from 'vitest'
import { createLatch, createMigratedTestEngine, createTestTenant } from './helpers/pg-test-env.ts'

const source = 'project:source'
const target = 'project:target'
const payload = {
  namespace: source,
  sessionId: 'source-session',
  ownerId: 'Mara',
  sourceId: 'inbox',
  sourceEventId: 'event-1',
  speakerId: 'Mara',
  speakerRole: 'user',
  sourceKind: 'direct_statement',
  content: 'The receipt has arrived.',
  enqueueSegmentation: false,
} as const

const conflict = {
  name: 'ObservationIdentityConflictError',
  code: 'CONFLICT',
  httpStatus: 409,
  message: 'Source event cannot be reused with different content, namespace, or session',
  details: {},
}

it('rejects observation identity reuse across visible and RLS-hidden namespaces and sessions', async () => {
  const engine = await createMigratedTestEngine()
  onTestFinished(() => engine.close())
  const ctx = createTestTenant('observation_scope')
  const targetCtx = { ...ctx, scopeSet: [target] }
  await engine.scopes.ensureScope(ctx, { scopeId: source, namespaceKind: 'project' })
  await engine.scopes.ensureScope(ctx, { scopeId: target, namespaceKind: 'project' })

  const original = await engine.observations.ingest(ctx, payload)
  const same = await engine.observations.ingest(ctx, payload)
  expect(same.deduplicated).toBe(true)
  expect(same.observation).toEqual(original.observation)
  await expect(engine.observations.ingest(ctx, {
    ...payload, sessionId: 'other-session',
  })).rejects.toMatchObject(conflict)
  const other = { ...payload, namespace: target, sessionId: 'target-session' }
  await expect(engine.observations.ingest(ctx, other)).rejects.toMatchObject(conflict)
  await expect(engine.observations.ingest(targetCtx, other)).rejects.toMatchObject(conflict)
  await expect(engine.observations.ingest(targetCtx, {
    ...payload, namespace: target,
  })).rejects.toMatchObject(conflict)
  expect(await engine.observations.listBySession(targetCtx, target, other.sessionId)).toEqual([])

  const fresh = await engine.observations.ingest(targetCtx, { ...other, sourceEventId: 'event-2' })
  expect(fresh.observation.seq).toBe(1)
  expect(await engine.observations.listBySession(ctx, source, payload.sessionId)).toEqual([original.observation])
})

it('rejects a concurrent cross-scope duplicate without advancing the losing session', async () => {
  const engine = await createMigratedTestEngine()
  onTestFinished(() => engine.close())
  const ctx = createTestTenant('observation_scope_race')
  const targetCtx = { ...ctx, scopeSet: [target] }
  await engine.scopes.ensureScope(ctx, { scopeId: source, namespaceKind: 'project' })
  await engine.scopes.ensureScope(ctx, { scopeId: target, namespaceKind: 'project' })

  const winnerHasLock = createLatch()
  const releaseWinner = createLatch()
  const loserHasScope = createLatch()
  const winner = engine.observations.ingest(ctx, payload, {
    afterAdvisoryLock: async () => {
      winnerHasLock.release()
      await releaseWinner.promise
    },
  })
  await winnerHasLock.promise
  const other = { ...payload, namespace: target, sessionId: 'target-session' }
  const loser = engine.observations.ingest(targetCtx, other, {
    afterScopeLock: async () => {
      loserHasScope.release()
    },
  })
  const rejected = expect(loser).rejects.toMatchObject(conflict)
  try {
    await loserHasScope.promise
  } finally {
    releaseWinner.release()
  }
  const [original] = await Promise.all([winner, rejected])
  expect(original.observation.seq).toBe(1)
  const fresh = await engine.observations.ingest(targetCtx, { ...other, sourceEventId: 'event-2' })
  expect(fresh.observation.seq).toBe(1)
})
