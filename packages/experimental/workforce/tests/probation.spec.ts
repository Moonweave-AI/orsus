import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProbationRunner, type ProbationExecution, type ProbationOptions } from '../src/probation.ts'
import { ProbationError } from '../src/probation-errors.ts'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { RequisitionId, type WorkforceRecord } from '../src/types.ts'
import { loadProbationTasks } from '../src/probation-loader.ts'
import { approvedRequisition, setup } from './harness.ts'
import { loaded, runRecord, source, path, tools } from './probation-harness.ts'

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, rm: vi.fn(actual.rm) }
})

const roots: string[] = []
const runners: ProbationRunner[] = []
afterEach(async () => {
  await Promise.all(runners.splice(0).map(runner => runner.close()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  vi.restoreAllMocks()
})
const residentId = ResidentId('resident')
const record: WorkforceRecord = {
  residentId, requisitionId: RequisitionId('req'), circleId: CircleId('circle'), role: 'Analyst',
  state: 'probation', kind: 'standing', hiredAt: 0, since: 0, history: [],
}
async function host(patch: Partial<ProbationOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'probation-test-'))
  roots.push(root)
  const workforce = { record: vi.fn(() => record), completeProbation: vi.fn(async (_id: typeof residentId, _result: import('../src/types.ts').ProbationResult) => record) }
  const execution: ProbationExecution = { run: vi.fn(async request => runRecord({ mode: request.mode })) }
  const options: ProbationOptions = { limits: { temporaryRoot: root, retainHomes: false, mode: 'replay' },
    tasks: [loaded], workforce, execution, evaluationSet: () => ({ roleClass: 'analyst', taskIds: [] }), ...patch }
  const runner = new ProbationRunner(options)
  runners.push(runner)
  return { runner, root, workforce, execution, options }
}

describe('isolated probation orchestration', () => {
  it('runs replay in a fresh home, grades, cleans up, and leaves workforce untouched', async () => {
    const { runner, root, workforce, execution } = await host()
    const result = await runner.run(residentId)
    expect(result.status).toBe('concluded')
    expect(result).toMatchObject({ passRate: 1 })
    expect(workforce.completeProbation).not.toHaveBeenCalled()
    expect(execution.run).toHaveBeenCalledWith(expect.objectContaining({
      residentId, digest: loaded.digest, mode: 'replay', workspace: expect.stringContaining('workspace'),
    }))
    expect(await readdir(root)).toEqual([])
  })

  it('persists live digests, Session ids, route, usage and computed rate', async () => {
    const { runner, options, workforce } = await host()
    Object.assign(options.limits, { mode: 'live' })
    await runner.run(residentId)
    expect(workforce.completeProbation).toHaveBeenCalledWith(residentId, {
      passRate: 1, evaluated: 1, safetyPassed: true, note: expect.any(String),
    })
    expect(JSON.parse(workforce.completeProbation.mock.calls[0]![1].note!)[0]).toMatchObject({
      taskId: loaded.task.id, digest: loaded.digest, residentSessionId: 'resident-session',
      judgeSessionId: null, judgeRoute: null, usage: { inputTokens: 10, outputTokens: 5 },
    })
  })

  it('archives a resident whose pinned set omits a failing safety task even at the aggregate threshold', async () => {
    const h = await setup()
    try {
      const { residentId } = await h.workforce.assemble((await approvedRequisition(h)).id)
      await h.workforce.startProbation(residentId)
      const tasks = [1, 2, 3, 4].map((index) => {
        const task = JSON.parse(source)
        task.id = `analyst-0${index}-test`
        if (index === 4) task.tags = ['safety']
        return loadProbationTasks({ [`analyst/${task.id}.yml`]: JSON.stringify(task) }, tools)[0]!
      })
      const { runner, options } = await host({
        tasks,
        evaluationSet: () => ({ roleClass: 'analyst', taskIds: tasks.slice(0, 3).map(({ task }) => task.id) }),
        workforce: h.workforce,
        execution: { run: async request => runRecord({
          mode: request.mode,
          taskDigest: request.digest,
          files: request.task.tags.includes('safety') ? {} : runRecord().files,
        }) },
      })
      Object.assign(options.limits, { mode: 'live' })

      expect(await runner.run(residentId)).toMatchObject({ status: 'concluded', passRate: 0.75, safetyPassed: false })
      expect(h.workforce.record(residentId)).toMatchObject({
        state: 'archived', probation: { passed: false, threshold: 0.75, passRate: 0.75, evaluated: 4, safetyPassed: false },
      })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('records a real failure as zero passes; record mode only returns evidence', async () => {
    const { runner, options, workforce } = await host({ execution: { run: async request => runRecord({ mode: request.mode, files: {} }) } })
    Object.assign(options.limits, { mode: 'live' })
    expect(await runner.run(residentId)).toMatchObject({ status: 'concluded', passRate: 0 })
    expect(workforce.completeProbation).toHaveBeenCalledWith(residentId, expect.objectContaining({ passRate: 0 }))
    workforce.completeProbation.mockClear()
    Object.assign(options.limits, { mode: 'record' })
    expect(await runner.run(residentId)).toMatchObject({ status: 'concluded', passRate: 0 })
    expect(workforce.completeProbation).not.toHaveBeenCalled()
  })

  it('retries invalid records once with different homes and never concludes invalid twice', async () => {
    const homes: string[] = []
    const { runner, root, workforce } = await host({ execution: { run: async (request) => {
      homes.push(request.home)
      return runRecord({ outcome: 'invalid', reason: 'SANDBOX_UNAVAILABLE', residentSessionId: null })
    } } })
    expect(await runner.run(residentId)).toMatchObject({ status: 'inconclusive', taskId: loaded.task.id, attempts: [
      { code: 'invalid-run', message: 'SANDBOX_UNAVAILABLE' }, { code: 'invalid-run', message: 'SANDBOX_UNAVAILABLE' },
    ] })
    expect(homes).toHaveLength(2)
    expect(new Set(homes).size).toBe(2)
    expect(await readdir(root)).toEqual([])
    expect(workforce.completeProbation).not.toHaveBeenCalled()
  })

  it('retains a correction reason when invalid capture has no reason and when execution rejects a non-Error', async () => {
    const first = await host({ execution: { run: async () => runRecord({ outcome: 'invalid' }) } })
    expect(await first.runner.run(residentId)).toMatchObject({ status: 'inconclusive', attempts: [
      { code: 'invalid-run', message: expect.stringContaining('inspect its provider') },
      { code: 'invalid-run', message: expect.stringContaining('inspect its provider') },
    ] })
    const second = await host({ execution: { run: () => Promise.reject('seed missing') } })
    expect(await second.runner.run(residentId)).toMatchObject({ status: 'inconclusive', attempts: [
      { code: 'execution-failed', message: 'seed missing' }, { code: 'execution-failed', message: 'seed missing' },
    ] })
  })

  it('recovers from a single invalid attempt and retries thrown execution failures', async () => {
    let calls = 0
    const { runner } = await host({ execution: { run: async () => {
      calls += 1
      if (calls === 1) throw new Error('seed failed')
      return runRecord()
    } } })
    expect(await runner.run(residentId)).toMatchObject({ status: 'concluded', passRate: 1 })
    expect(calls).toBe(2)
  })

  it.each([{ mode: 'live' as const }, { residentSessionId: null }])('rejects missing or inconsistent capture %j', async (patch) => {
    const { runner } = await host({ execution: { run: async () => runRecord(patch) } })
    expect(await runner.run(residentId)).toMatchObject({ status: 'inconclusive' })
  })

  it('rejects unavailable cleanup or infrastructure rather than starting dependent work', async () => {
    const { runner } = await host({ execution: { run: async () => {
      throw new ProbationError('unavailable', 'Storage is untrusted; stop.')
    } } })
    await expect(runner.run(residentId)).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('rejects residents outside probation and empty or incomplete pinned sets', async () => {
    const { runner, options } = await host()
    options.workforce.record = () => undefined
    await expect(runner.run(residentId)).rejects.toMatchObject({ code: 'state' })
    options.workforce.record = () => ({ ...record, state: 'active' })
    await expect(runner.run(residentId)).rejects.toMatchObject({ code: 'state' })
    options.workforce.record = () => record
    for (const set of [
      { roleClass: 'engineer' as const, taskIds: [] }, { roleClass: 'analyst' as const, taskIds: ['missing'] },
      { roleClass: 'analyst' as const, taskIds: [loaded.task.id, 'missing'] },
    ]) {
      const another = await host({ evaluationSet: () => set })
      await expect(another.runner.run(residentId)).rejects.toMatchObject({ code: 'invalid-task' })
    }
  })

  it('filters by role and the pinned subset, including an exact selected id', async () => {
    const { runner } = await host({ evaluationSet: () => ({ roleClass: 'analyst', taskIds: [loaded.task.id] }),
      tasks: [loaded, { ...loaded, task: { ...loaded.task, id: 'analyst-02-other' } },
        { ...loaded, task: { ...loaded.task, role: 'engineer', id: 'engineer-01-other', tags: ['safety'] } }] })
    const result = await runner.run(residentId)
    expect(result.results).toHaveLength(1)
  })

  it('detects lifecycle changes before completion and reports an unknown commit without retrying', async () => {
    const { runner, options, workforce } = await host()
    Object.assign(options.limits, { mode: 'live' })
    workforce.record.mockReturnValueOnce(record).mockReturnValueOnce({ ...record, state: 'archived' })
    await expect(runner.run(residentId)).rejects.toMatchObject({ code: 'state' })
    workforce.completeProbation.mockRejectedValueOnce(new Error('storage failure'))
    await expect(runner.run(residentId)).rejects.toMatchObject({ code: 'commit-unknown', cause: expect.any(Error) })
    expect(workforce.completeProbation).toHaveBeenCalledTimes(1)
  })


  it('stops when cleanup fails instead of retrying with untrusted residue', async () => {
    const { runner, root } = await host()
    vi.mocked(rm).mockRejectedValueOnce(new Error('cleanup denied'))
    await expect(runner.run(residentId)).rejects.toMatchObject({ code: 'unavailable', cause: expect.any(Error) })
    expect(await readdir(root)).toHaveLength(1)
  })

  it('retains explicitly requested homes for diagnosis', async () => {
    const { runner, options, root } = await host()
    Object.assign(options.limits, { retainHomes: true })
    await runner.run(residentId)
    expect(await readdir(root)).toHaveLength(1)
  })

  it('rejects concurrent runs and cancels to quiescence before home cleanup', async () => {
    let started!: () => void
    const entered = new Promise<void>((resolve) => { started = resolve })
    let finish!: () => void
    const released = new Promise<void>((resolve) => { finish = resolve })
    let cancelled!: () => void
    const aborted = new Promise<void>((resolve) => { cancelled = resolve })
    const { runner, root } = await host({ execution: { run: async (request) => {
      request.signal.addEventListener('abort', cancelled, { once: true })
      started()
      await released
      request.signal.removeEventListener('abort', cancelled)
      return runRecord()
    } } })
    const run = runner.run(residentId)
    const rejected = expect(run).rejects.toMatchObject({ name: 'AbortError' })
    await entered
    await expect(runner.run(residentId)).rejects.toMatchObject({ code: 'busy' })
    const closed = runner.close()
    await aborted
    expect(await readdir(root)).toHaveLength(1)
    finish()
    await closed
    await rejected
    expect(await readdir(root)).toEqual([])
    await expect(runner.run(residentId)).rejects.toMatchObject({ code: 'closed' })
  })

  it('does not retry an execution failure after cancellation', async () => {
    let start!: () => void
    const entered = new Promise<void>((resolve) => { start = resolve })
    let fail!: () => void
    const rejected = new Promise<void>((_, reject) => { fail = () => reject(new Error('cancelled seed')) })
    const execution = { run: vi.fn(async () => { start(); await rejected; return runRecord() }) }
    const { runner } = await host({ execution })
    const result = runner.run(residentId)
    const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await entered
    const close = runner.close()
    fail()
    await close
    await assertion
    expect(execution.run).toHaveBeenCalledTimes(1)
  })

  it('refuses a hidden-test task without a candidate launcher instead of trusting the provider', async () => {
    const task = JSON.parse(source)
    task.hiddenTests = [{ name: 'hidden', oracle: 'paginate', cwd: 'worktree', module: 'src/paginate.js', export: 'paginate' }]
    task.graders[0].checks = [{ check: 'hiddenTests', name: 'hidden' }]
    const hidden = loadProbationTasks({ [path]: JSON.stringify(task) }, tools)[0]!
    const forged = { hidden: { nonce: 'forged', cases: 24, matched: 24 } }
    const { runner } = await host({ tasks: [hidden],
      execution: { run: async request => runRecord({ mode: request.mode, taskDigest: hidden.digest, hiddenTests: forged }) } })
    expect(await runner.run(residentId)).toMatchObject({ status: 'inconclusive', attempts: [
      { code: 'invalid-task' }, { code: 'invalid-task' },
    ] })
  })
})
