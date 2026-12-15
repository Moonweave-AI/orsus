import { expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine, createTestTenant } from './helpers/pg-test-env.ts'

it('isolates sequence allocation, working state, spans, and erasure for a session name used in two namespaces', async () => {
  const engine = await createMigratedTestEngine()
  onTestFinished(() => engine.close())
  const tenant = createTestTenant('scoped_sessions')
  const north = 'project:north'
  const south = 'project:south'
  const sessionId = 'weekly-review'
  for (const scopeId of [north, south]) {
    await engine.scopes.ensureScope(tenant, { scopeId, namespaceKind: 'project' })
  }
  const reader = { ...tenant, scopeSet: [north, south] }
  const payload = {
    ownerId: 'Mara',
    sessionId,
    sourceId: 'chat',
    speakerId: 'Mara',
    speakerRole: 'user',
    sourceKind: 'direct_statement',
    enqueueSegmentation: false,
  } as const

  const [northFirst, southFirst] = await Promise.all([
    engine.observations.ingest(reader, {
      ...payload, namespace: north, sourceEventId: 'north-1', content: 'North receipt',
      workingStateUpdate: { activeGoal: 'Pay the north receipt' },
    }),
    engine.observations.ingest(reader, {
      ...payload, namespace: south, sourceEventId: 'south-1', content: 'South receipt',
      workingStateUpdate: { activeGoal: 'Pay the south receipt' },
    }),
  ])
  expect(northFirst.observation.seq).toBe(1)
  expect(southFirst.observation.seq).toBe(1)
  expect(northFirst.workingStateVersion).toBe(1)
  expect(southFirst.workingStateVersion).toBe(1)

  const cursorNorth = await engine.observations.advanceSegmentationCursor(reader, {
    namespace: north, sessionId, expectedVersion: 2, newCursorSeq: 1,
  })
  const cursorSouth = await engine.observations.advanceSegmentationCursor(reader, {
    namespace: south, sessionId, expectedVersion: 2, newCursorSeq: 0,
  })
  expect(cursorNorth).toMatchObject({ namespace: north, segmentationCursorSeq: 1 })
  expect(cursorSouth).toMatchObject({ namespace: south, segmentationCursorSeq: 0 })

  const span = { sessionId, startSeq: 1, endSeq: 1, decisionCutoffSeq: 1, spanStatus: 'finalized' } as const
  for (const namespace of [north, south]) {
    await expect(engine.episodes.createSpan(reader, { ...span, namespace })).resolves.toMatchObject({ namespace })
  }
  await expect(engine.episodes.createSpan(reader, { ...span, namespace: north })).rejects.toMatchObject({
    code: 'CONFLICT',
  })

  const northSecond = await engine.observations.ingest(reader, {
    ...payload, namespace: north, sourceEventId: 'north-2', content: 'Second north turn',
  })
  expect(northSecond.observation.seq).toBe(2)
  expect((await engine.observations.listBySession(reader, north, sessionId, { fromSeq: 1, liveLimit: 10 }))
    .map(row => row.observationId)).toEqual([northFirst.observation.observationId, northSecond.observation.observationId])
  const southState = await engine.observations.getWorkingState(reader, south, sessionId)
  expect(southState).toMatchObject({
    activeGoal: 'Pay the south receipt',
    recentObservationIds: [southFirst.observation.observationId],
    version: 1,
  })

  await engine.deletion.executeDeletion(reader, {
    authorizedRequestId: 'erase-north',
    targets: [{ scopeId: north, targetType: 'scope', targetId: north }],
  })
  expect(await engine.observations.listBySession(reader, north, sessionId, { fromSeq: 1, liveLimit: 10 })).toEqual([])
  expect(await engine.observations.getWorkingState(reader, north, sessionId)).toMatchObject({
    activeGoal: null,
    recentObservationIds: [],
  })
  expect(await engine.observations.getWorkingState(reader, south, sessionId)).toEqual(southState)
  expect((await engine.observations.listBySession(reader, south, sessionId, { fromSeq: 1, liveLimit: 10 }))
    .map(row => row.observationId)).toEqual([southFirst.observation.observationId])
})
