/** Fixed host projections exercise durable project advancement without a replacement production model. */
import { expect, it } from 'vitest'
import { advanceProjectRun, ProjectRunId } from '../src/project-run.ts'
import type { ProjectRunHost, ProjectRunRecord, ProjectRunTask } from '../src/project-run.ts'

function fixture() {
  let record: ProjectRunRecord = { id: ProjectRunId('project-run'), projectId: 'project', spaceId: 'space', authorizer: 'human',
    initiatorSessionId: 'coordinator', initiatorRequestId: 'request', workSetId: 'work-set', cwd: '/isolated/project', toolPreset: 'workspace',
    reviewerAgentId: 'independent-reviewer', deliveryAgentId: 'delivery-agent', planVersion: 1, taskIds: ['analysis', 'dependent'],
    contractDigests: { analysis: 'analysis-agreement', dependent: 'dependent-agreement' }, deliveryTaskId: null, milestoneTasks: {},
    limits: { maxParallel: 1, maxAttemptsPerTask: 2, maxTasks: 3 }, phase: 'running', revision: 1, reason: null,
    pending: null, createdAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-27T00:00:00.000Z' }
  const rows = new Map<string, ProjectRunTask>([
    ['analysis', { id: 'analysis', state: 'ready', attemptCount: 0, dependenciesSatisfied: true, reason: null }],
    ['dependent', { id: 'dependent', state: 'ready', attemptCount: 0, dependenciesSatisfied: false, reason: null }],
  ])
  const trace: string[] = []
  const host: ProjectRunHost = {
    get: () => record,
    put: async (next) => { record = next },
    inspect: () => [...rows.values()].map(row => ({ ...row,
      dependenciesSatisfied: row.id !== 'dependent' || rows.get('analysis')?.state === 'accepted' })),
    repair: async (_record, taskId) => {
      const row = rows.get(taskId)!
      rows.set(taskId, { ...row, state: 'ready' })
      trace.push(`repair ${taskId}`)
    },
    execute: async (_record, taskId) => {
      const row = rows.get(taskId)!
      rows.set(taskId, { ...row, state: 'running', attemptCount: row.attemptCount + 1 })
      trace.push(`execute ${taskId} attempt ${row.attemptCount + 1}`)
    },
    review: async (_record, taskId) => {
      const row = rows.get(taskId)!
      const defective = taskId === 'analysis' && row.attemptCount === 1
      rows.set(taskId, { ...row, state: defective ? 'ready' : 'accepted' })
      trace.push(`independent review ${taskId}: ${defective ? 'request changes (fixture candidate omits source units)' : 'approved'}`)
    },
    nextMilestone: () => undefined,
    createMilestone: async () => { throw new Error('this fixture has no mapped milestone') },
    acceptMilestone: async () => { throw new Error('this fixture has no mapped milestone') },
    createDelivery: async () => {
      rows.set('delivery', { id: 'delivery', state: 'ready', attemptCount: 0, dependenciesSatisfied: true, reason: null })
      trace.push('create independent project delivery task')
      return 'delivery'
    },
    complete: async () => { trace.push('retain project delivery acceptance and milestone evidence') },
  }
  return { host, rows, trace, get: () => record, set: (next: ProjectRunRecord) => { record = next },
    submit: (id: string) => {
      const row = rows.get(id)!
      rows.set(id, { ...row, state: 'submitted' })
      trace.push(`submit ${id} candidate ${row.attemptCount}`)
    } }
}

it('advances a defective fixed candidate through independent rework, acceptance, dependent execution, and project delivery', async () => {
  const test = fixture()
  await advanceProjectRun(test.host, 'project-run')
  expect(test.rows.get('dependent')?.attemptCount).toBe(0)
  test.submit('analysis')
  await advanceProjectRun(test.host, 'project-run')
  expect(test.rows.get('analysis')?.state).toBe('ready')
  expect(test.rows.get('dependent')?.attemptCount).toBe(0)
  await advanceProjectRun(test.host, 'project-run')
  test.submit('analysis')
  await advanceProjectRun(test.host, 'project-run')
  expect(test.rows.get('analysis')?.state).toBe('accepted')
  await advanceProjectRun(test.host, 'project-run')
  test.submit('dependent')
  await advanceProjectRun(test.host, 'project-run')
  expect(test.get().deliveryTaskId).toBe('delivery')
  expect(test.get().phase).not.toBe('completed')
  await advanceProjectRun(test.host, 'project-run')
  test.submit('delivery')
  const result = await advanceProjectRun(test.host, 'project-run')
  expect(result.phase).toBe('completed')
  expect(test.rows.get('delivery')?.state).toBe('accepted')
  await expect(test.trace.join('\n') + '\n').toMatchFileSnapshot('./expected/project-run-lifecycle.expected.md')
})

it('retains interrupted operation identity and never blindly repeats it', async () => {
  const test = fixture()
  test.set({ ...test.get(), pending: { taskId: 'analysis', kind: 'execute', key: 'project-run:execute:analysis:1' } })
  const result = await advanceProjectRun(test.host, 'project-run')
  expect(result).toMatchObject({ phase: 'blocked', pending: { kind: 'execute', key: 'project-run:execute:analysis:1' } })
  expect(test.trace).toEqual([])
})

it('bounds parallel work and blocks an exhausted task instead of creating another attempt', async () => {
  const test = fixture()
  test.rows.set('independent', { id: 'independent', state: 'ready', attemptCount: 0, dependenciesSatisfied: true, reason: null })
  await advanceProjectRun(test.host, 'project-run')
  expect(test.trace).toEqual(['execute analysis attempt 1'])
  const analysis = test.rows.get('analysis')!
  test.rows.set('analysis', { ...analysis, state: 'ready', attemptCount: 2 })
  const result = await advanceProjectRun(test.host, 'project-run')
  expect(result.phase).toBe('blocked')
  expect(result.reason).toContain('attempt limit')
  expect(test.rows.get('independent')?.attemptCount).toBe(0)
})

it('counts an active independent reviewer against the shared concurrency limit', async () => {
  const test = fixture()
  test.rows.set('analysis', { id: 'analysis', state: 'reviewing', attemptCount: 1, dependenciesSatisfied: true, reason: null })
  test.rows.set('independent', { id: 'independent', state: 'submitted', attemptCount: 1, dependenciesSatisfied: true, reason: null })
  await advanceProjectRun(test.host, 'project-run')
  const revision = test.get().revision
  await advanceProjectRun(test.host, 'project-run')
  expect(test.trace).toEqual([])
  expect(test.get().revision).toBe(revision)
  expect(test.rows.get('independent')?.state).toBe('submitted')
})

it.each(['paused', 'cancelled', 'completed'] as const)('does not advance a %s run', async (phase) => {
  const test = fixture()
  const before = { ...test.get(), phase }
  test.set(before)
  expect(await advanceProjectRun(test.host, 'project-run')).toBe(before)
  expect(test.trace).toEqual([])
})

it('does not claim project completion when retaining delivery acceptance fails', async () => {
  const test = fixture()
  for (const [id, row] of test.rows) test.rows.set(id, { ...row, state: 'accepted' })
  test.set({ ...test.get(), deliveryTaskId: 'delivery' })
  test.rows.set('delivery', { id: 'delivery', state: 'accepted', attemptCount: 1, dependenciesSatisfied: true, reason: null })
  test.host.complete = async () => { throw new Error('acceptance storage unavailable') }
  const result = await advanceProjectRun(test.host, 'project-run')
  expect(result).toMatchObject({ phase: 'blocked', reason: 'acceptance storage unavailable', pending: { kind: 'complete' } })
})

it('repairs stale evidence before launching dependent work and retains an interrupted repair', async () => {
  const test = fixture()
  test.rows.set('analysis', { id: 'analysis', state: 'repair', attemptCount: 0, dependenciesSatisfied: true, reason: 'Evidence changed' })
  await advanceProjectRun(test.host, 'project-run')
  expect(test.trace).toEqual(['repair analysis'])
  expect(test.rows.get('dependent')?.attemptCount).toBe(0)
  await advanceProjectRun(test.host, 'project-run')
  expect(test.trace).toEqual(['repair analysis', 'execute analysis attempt 1'])
  const interrupted = fixture()
  interrupted.rows.set('analysis', { id: 'analysis', state: 'repair', attemptCount: 0, dependenciesSatisfied: true, reason: 'Evidence changed' })
  interrupted.host.repair = async () => { throw new Error('source repair persistence failed') }
  const failed = await advanceProjectRun(interrupted.host, 'project-run')
  expect(failed).toMatchObject({ phase: 'blocked', pending: { kind: 'repair', taskId: 'analysis' } })
  expect(interrupted.trace).toEqual([])
})
