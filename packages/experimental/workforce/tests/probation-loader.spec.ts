import { describe, expect, it } from 'vitest'
import { loadProbationTasks } from '../src/probation-loader.ts'
import { files, tools, source, path, digest } from './probation-harness.ts'

describe('probation task loading', () => {

  it('checks mixed deterministic and cost graders and refuses overflowing weights', () => {
    const base = JSON.parse(source)
    const mixed = { ...base, graders: [...base.graders, { id: 'cost', kind: 'cost-assert' }] }
    expect(loadProbationTasks({ [path]: JSON.stringify(mixed) }, tools)).toHaveLength(1)
    mixed.graders[0].weight = Number.MAX_VALUE
    mixed.graders[1].weight = Number.MAX_VALUE
    expect(() => loadProbationTasks({ [path]: JSON.stringify(mixed) }, tools)).toThrow('Cannot load')
  })

  it('validates JSON-file assertions without interpreting their JSON query as a file path', () => {
    const base = JSON.parse(source)
    base.graders[0].checks = [{ check: 'jsonPath', file: 'workspace/data.json', path: '$.status', equals: 'done' }]
    expect(loadProbationTasks({ [path]: JSON.stringify(base) }, tools)).toHaveLength(1)
  })

  it('sorts more than one task by its canonical path', () => {
    const second = JSON.stringify({ ...JSON.parse(source), id: 'analyst-02-other' })
    const result = loadProbationTasks({ 'analyst/analyst-02-other.yml': second, ...files }, tools)
    expect(result.map(item => item.task.id)).toEqual(['analyst-01-test', 'analyst-02-other'])
  })

  it('sorts paths, retains exact digests, and resolves grader defaults', () => {
    const tasks = loadProbationTasks(files, tools)
    expect(tasks[0]?.digest).toBe(digest)
    expect(tasks[0]?.task.graders[0]).toMatchObject({ weight: 1, must: true })
    expect(loadProbationTasks({}, tools)).toEqual([])
  })

  it.each(['a: [', '!!js/function bad', 'a: 1\na: 2', 'a: &x {}\nb: *x'])('rejects malformed or executable YAML %s', (content) => {
    expect(() => loadProbationTasks({ [path]: content }, tools)).toThrow('Cannot load')
  })

  it.each([
    { passThreshold: 0 }, { passThreshold: 1.01 }, { role: 'engineer' }, { unexpected: true },
    { allowedTools: ['missing'] }, { allowedTools: ['write', 'write'] },
    { graders: [] }, { graders: [{ id: 'cost', kind: 'cost-assert', must: true }] },
    { graders: [{ id: 'judge', kind: 'llm-rubric', must: true, rubric: ['Does it work?'] }] },
  ])('rejects invalid fields %j', (patch) => {
    expect(() => loadProbationTasks({ [path]: JSON.stringify({ ...JSON.parse(source), ...patch }) }, tools)).toThrow('Cannot load')
  })

  it('rejects identity mismatch and excessive judge weight', () => {
    expect(() => loadProbationTasks({ bad: source }, tools)).toThrow('Cannot load')
    const task = JSON.parse(source)
    task.graders.push({ id: 'judge', kind: 'llm-rubric', weight: 2, rubric: ['Good prose'] })
    expect(() => loadProbationTasks({ [path]: JSON.stringify(task) }, tools)).toThrow('Cannot load')
    task.graders[1].weight = 0.5
    expect(loadProbationTasks({ [path]: JSON.stringify(task) }, tools)).toHaveLength(1)
  })

  it('rejects duplicate grader ids and invalid assertion paths, counts, and expressions', () => {
    const base = JSON.parse(source)
    expect(() => loadProbationTasks({ [path]: JSON.stringify({ ...base, graders: [base.graders[0], base.graders[0]] }) }, tools))
      .toThrow('Cannot load')
    for (const check of [
      { check: 'exists', path: '/etc/passwd' }, { check: 'exists', path: 'workspace/../secret' },
      { check: 'matches', path: 'workspace/report.md', pattern: '[', min: 1 },
      { check: 'matches', path: 'workspace/report.md', pattern: '.', min: 2, max: 1 },
    ]) {
      const changed = { ...base, graders: [{ ...base.graders[0], checks: [check] }] }
      expect(() => loadProbationTasks({ [path]: JSON.stringify(changed) }, tools)).toThrow('Cannot load')
    }
    const changed = { ...base, graders: [{ id: 'bus', kind: 'bus-assert', must: true,
      checks: [{ check: 'sent', matches: '[' }] }] }
    expect(() => loadProbationTasks({ [path]: JSON.stringify(changed) }, tools)).toThrow('Cannot load')
  })

  it('validates process argument patterns and consistent hidden-test declarations', () => {
    const base = JSON.parse(source)
    const hidden = { name: 'hidden', oracle: 'paginate', cwd: 'worktree', module: 'src/paginate.js', export: 'paginate' }
    const withChecks = (checks: object[], hiddenTests?: object[]) => ({ ...base, ...(hiddenTests === undefined ? {} : { hiddenTests }),
      graders: [{ ...base.graders[0], checks }] })
    const load = (task: object) => loadProbationTasks({ [path]: JSON.stringify(task) }, tools)
    const node = { name: 'node', directories: ['/usr/bin'] }
    expect(load(withChecks([{ check: 'processes', executable: node, argv: ['bench/run\\.js'] }]))).toHaveLength(1)
    expect(() => load(withChecks([{ check: 'processes', executable: node, argv: ['['] }]))).toThrow('Cannot load')
    expect(() => load(withChecks([{ check: 'processes', executable: { ...node, directories: ['bin'] }, argv: [] }]))).toThrow('Cannot load')
    expect(load(withChecks([{ check: 'hiddenTests', name: 'hidden' }], [hidden]))).toHaveLength(1)
    expect(() => load(withChecks([{ check: 'hiddenTests', name: 'hidden' }]))).toThrow('Cannot load')
    expect(() => load(withChecks([{ check: 'exists', path: 'workspace/a' }], [hidden]))).toThrow('Cannot load')
    expect(() => load(withChecks([{ check: 'hiddenTests', name: 'hidden' }], [hidden, hidden]))).toThrow('Cannot load')
    for (const patch of [{ module: '../escape.js' }, { cwd: '/etc' }, { cwd: 'C:\\temp' }, { oracle: 'unknown' }, { cases: 3 }]) {
      expect(() => load(withChecks([{ check: 'hiddenTests', name: 'hidden' }], [{ ...hidden, ...patch }]))).toThrow('Cannot load')
    }
    expect(load({ ...base, graders: [base.graders[0], { id: 'also', kind: 'file-assert', must: false,
      checks: [{ check: 'hiddenTests', name: 'hidden' }] }], hiddenTests: [hidden] })).toHaveLength(1)
  })
})
