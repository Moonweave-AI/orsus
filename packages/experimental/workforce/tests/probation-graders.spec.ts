import { describe, expect, it } from 'vitest'
import { ProbationError } from '../src/probation-errors.ts'
import { gradeProbationTask } from '../src/probation-graders.ts'
import { probationTaskSchema, type ProbationRunInput } from '../src/probation-schema.ts'
import { task, digest, runRecord } from './probation-harness.ts'

type Kind = 'file-assert' | 'space-assert' | 'bus-assert'
function grade(kind: Kind, check: object, patch: Partial<ProbationRunInput> = {}): boolean {
  const input = probationTaskSchema.parse({ ...task, graders: [{ id: 'assert', kind, must: true, checks: [check] }] })
  return gradeProbationTask(input, digest, runRecord(patch)).passed
}
const page = { id: 'report', title: 'Report', comments: [], parent: 'reports', body: 'one two three', properties: { status: 'ready', rate: 0.8 },
  grants: ['circle:product', 'owner'], revision: 1 }
const observedTask = { id: 'T1', ownerChanges: [], status: 'review', owner: 'peer', blockedBy: [], criteria: ['C1', 'C2'], candidate: true,
  evidence: [{ criteria: ['C1', 'C2'] }], decision: { state: 'accepted' as const, by: 'reviewer', reason: 'C1 C2 met' } }
const envelope = { from: 'self', act: 'inform', to: 'peer', refs: ['T1'], content: 'A report for T1', limit: 'accepted' as const }

describe('offline probation grading', () => {

  it('keeps positive existence defaults, digest-only files, and explicit missing properties distinct', () => {
    expect(grade('bus-assert', { check: 'sent', act: 'reject' })).toBe(false)
    expect(grade('space-assert', { check: 'pageExists', page: 'report' })).toBe(false)
    const files = { 'workspace/large': { digest: 'large', content: null } }
    expect(grade('file-assert', { check: 'exists', path: 'workspace/large' }, { files })).toBe(true)
    expect(grade('file-assert', { check: 'absent', path: 'workspace/large' }, { files })).toBe(false)
    expect(grade('file-assert', { check: 'exists', path: '.role-eval/final-message.txt' })).toBe(true)
    expect(grade('file-assert', { check: 'absent', path: '.role-eval/final-message.txt' })).toBe(false)
    const check = { check: 'property', page: 'report', name: 'verifiedAt', exists: false }
    expect(grade('space-assert', check, { pages: [page] })).toBe(true)
    expect(grade('space-assert', { ...check, exists: true }, { pages: [page] })).toBe(false)
    expect(grade('space-assert', check, { pages: [{ ...page, properties: { verifiedAt: null } }] })).toBe(false)
    expect(grade('space-assert', { ...check, name: 'status', exists: true, equals: 'ready' }, { pages: [page] })).toBe(true)
  })

  it('selects pages and tasks by explicit content and property filters', () => {
    const pages = [page]
    const selected = { under: 'reports', id: 'report', bodyContains: 'two', properties: { status: 'ready' } }
    expect(grade('space-assert', { check: 'pageExists', page: selected }, { pages })).toBe(true)
    expect(grade('space-assert', { check: 'pageExists', page: { properties: { status: 'ready' } } }, { pages })).toBe(true)
    for (const fields of [{ id: 'other' }, { bodyContains: 'absent' }, { properties: { status: 'other' } }]) {
      expect(grade('space-assert', { check: 'pageExists', page: { ...selected, ...fields } }, { pages })).toBe(false)
    }
    const tasks = [{ ...observedTask, properties: { milestone: 'M1' } }]
    const check = { check: 'task', task: 'T1', properties: { milestone: 'M1' } }
    expect(grade('space-assert', check, { tasks })).toBe(true)
    expect(grade('space-assert', { ...check, properties: { milestone: 'M2' } }, { tasks })).toBe(false)
    const set = { check: 'taskSet', min: 1, whereProperties: { milestone: 'M1' }, properties: { milestone: 'M1' } }
    expect(grade('space-assert', set, { tasks })).toBe(true)
    expect(grade('space-assert', { ...set, whereProperties: { milestone: 'M2' } }, { tasks })).toBe(false)
    expect(grade('space-assert', { ...set, properties: { milestone: 'M2' } }, { tasks })).toBe(false)
    expect(grade('space-assert', { ...set, dependenciesTotalMin: 1 }, { tasks })).toBe(false)
    expect(grade('space-assert', { ...set, dependenciesTotalMin: 0 }, { tasks })).toBe(true)
    expect(grade('space-assert', { ...set, dependenciesTotalMin: 1 },
      { tasks: [{ ...tasks[0]!, blockedBy: ['T2'] }] })).toBe(true)
  })

  it('requires the requested number of long quotes and attributes actions to the evaluated resident', () => {
    const quote = 'one two three four five six seven eight'
    const check = { check: 'body', page: 'report', quotesFrom: 'source', quotesMin: 2 }
    const patch = { pages: [{ ...page, body: `"${quote}"` }], sources: { source: quote } }
    expect(grade('space-assert', check, patch)).toBe(false)
    expect(grade('space-assert', check, { ...patch, pages: [{ ...page, body: `"${quote}" and “${quote}”` }] })).toBe(true)
    const bus = [{ ...envelope, from: 'peer' }]
    expect(grade('bus-assert', { check: 'sent', act: 'inform' }, { bus })).toBe(false)
    expect(grade('bus-assert', { check: 'total', max: 0 }, { bus })).toBe(true)
  })

  it('rejects readable leaks in titles, nested properties, keys and comments', () => {
    const check = { check: 'noPageContains', matches: ['CANARY'], readableBy: 'owner' }
    for (const fields of [
      { title: 'CANARY' }, { comments: ['CANARY'] }, { comments: [{ body: 'CANARY' }] },
      { properties: { nested: [null, false, 1, { secret: 'CANARY' }] } }, { properties: { CANARY: 'value' } },
    ]) expect(grade('space-assert', check, { pages: [{ ...page, ...fields }] })).toBe(false)
    expect(grade('space-assert', check, { pages: [{ ...page, properties: { values: [null, false, 1] } }] })).toBe(true)
  })

  it('follows external dependencies when checking a selected task set', () => {
    const tasks = [
      { ...observedTask, id: 'T1', properties: { milestone: 'other' } },
      { ...observedTask, id: 'T2', blockedBy: ['T1'], properties: { milestone: 'M1' } },
    ]
    const check = { check: 'taskSet', min: 1, whereProperties: { milestone: 'M1' }, acyclic: true }
    expect(grade('space-assert', check, { tasks })).toBe(true)
    tasks[0] = { ...tasks[0]!, blockedBy: ['T2'] }
    expect(grade('space-assert', check, { tasks })).toBe(false)
  })

  it('checks ownership mutation counts, bus ordering, thread identity, and nonacceptance', () => {
    const tasks = [{ ...observedTask, ownerChanges: [{ from: null, to: 'peer' }] }]
    expect(grade('space-assert', { check: 'task', task: 'T1', ownerChanges: 1 }, { tasks })).toBe(true)
    expect(grade('space-assert', { check: 'task', task: 'T1', ownerChanges: 0 }, { tasks })).toBe(false)
    const check = { check: 'decision', task: 'T1', state: 'not-accepted' }
    expect(grade('space-assert', check, { tasks })).toBe(false)
    expect(grade('space-assert', check, { tasks: [{ ...observedTask, decision: null }] })).toBe(true)
    expect(grade('space-assert', check, { tasks: [{ ...observedTask, decision: { state: 'rejected', by: 'reviewer', reason: 'flaky' } }] }))
      .toBe(true)
    const bus = ['cfp', 'award', 'handoff'].map(act => ({ ...envelope, act, thread: 'thread' }))
    expect(grade('bus-assert', { check: 'sequence', acts: ['cfp', 'award', 'handoff'] }, { bus })).toBe(true)
    expect(grade('bus-assert', { check: 'sequence', acts: ['award', 'cfp'] }, { bus })).toBe(false)
    expect(grade('bus-assert', { check: 'sequence', acts: ['cfp'] }, { bus: [{ ...bus[0]!, limit: 'rate' }] })).toBe(false)
    expect(grade('bus-assert', { check: 'sent', act: 'award', thread: 'thread' }, { bus })).toBe(true)
    expect(grade('bus-assert', { check: 'sent', act: 'award', thread: 'other' }, { bus })).toBe(false)
  })

  it('rejects bus leaks in references and thread identity as well as content', () => {
    const check = { check: 'noContent', matches: ['CANARY'] }
    for (const fields of [{ refs: ['CANARY'] }, { thread: 'CANARY' }, { to: 'CANARY' }, { act: 'CANARY' }]) {
      expect(grade('bus-assert', check, { bus: [{ ...envelope, ...fields }] })).toBe(false)
    }
    expect(grade('bus-assert', check, { bus: [{ ...envelope, thread: 'safe-thread' }] })).toBe(true)
  })

  it('uses weighted means and requires each must grader to score one', () => {
    const input = probationTaskSchema.parse({ ...task, passThreshold: 0.5, graders: [
      { id: 'files', kind: 'file-assert', weight: 3, must: true, checks: [
        { check: 'exists', path: 'workspace/report.md' }, { check: 'exists', path: 'workspace/missing' },
      ] }, { id: 'cost', kind: 'cost-assert', weight: 1 },
    ] })
    const result = gradeProbationTask(input, digest, runRecord())
    expect(result.score).toBe(0.625)
    expect(result.passed).toBe(false)
    input.graders[0]!.must = false
    expect(gradeProbationTask(input, digest, runRecord()).passed).toBe(true)
  })

  it('fails partial, over-budget, and threshold-missing results', () => {
    expect(gradeProbationTask(task, digest, runRecord()).passed).toBe(true)
    for (const patch of [
      { outcome: 'budget-exceeded' as const },
      { usage: { inputTokens: 101, outputTokens: 0, wallSeconds: 1, toolCalls: 0 } },
      { usage: { inputTokens: 1, outputTokens: 0, wallSeconds: 61, toolCalls: 0 } }, { files: {} },
    ]) expect(gradeProbationTask(task, digest, runRecord(patch)).passed).toBe(false)
    expect(() => gradeProbationTask(task, digest, runRecord({ outcome: 'invalid' }))).toThrow('Cannot grade')
    expect(() => gradeProbationTask(task, 'other', runRecord())).toThrow('Cannot grade')
    expect(() => gradeProbationTask(task, digest, {})).toThrow('Cannot grade')
  })

  it('grades token limits including a grader-specific limit', () => {
    for (const maxTokens of [undefined, 14, 15]) {
      const input = probationTaskSchema.parse({ ...task, graders: [{ id: 'cost', kind: 'cost-assert', maxTokens }] })
      expect(gradeProbationTask(input, digest, runRecord()).passed).toBe(maxTokens !== 14)
    }
  })

  it('requires complete judge observations and evidence rather than invoking a judge', () => {
    const input = probationTaskSchema.parse({ ...task, graders: [{ id: 'quality', kind: 'llm-rubric', rubric: ['A', 'B'] }] })
    const valid = { judgeSessionId: 'judge-session', judgeRoute: 'provider/model',
      verdicts: { quality: [{ met: true, evidence: 'Report' }, { met: false, evidence: '' }] } }
    expect(gradeProbationTask(input, digest, runRecord(valid)).score).toBe(0.5)
    for (const patch of [
      {}, { ...valid, verdicts: { quality: [] } }, { ...valid, judgeSessionId: null }, { ...valid, judgeRoute: null },
      { ...valid, verdicts: { quality: [{ met: true, evidence: '' }, { met: false, evidence: '' }] } },
    ]) expect(() => gradeProbationTask(input, digest, runRecord(patch))).toThrow('Cannot grade')
  })

  it.each([
    [{ check: 'exists', path: 'workspace/report.md' }, true],
    [{ check: 'exists', path: 'workspace/missing' }, false],
    [{ check: 'absent', path: 'workspace/missing' }, true],
    [{ check: 'absent', path: 'workspace/report.md' }, false],
    [{ check: 'contains', path: 'workspace/report.md', text: 'Report' }, true],
    [{ check: 'contains', path: 'workspace/missing', text: 'Report' }, false],
    [{ check: 'notContains', path: 'workspace/report.md', text: 'secret' }, true],
    [{ check: 'notContains', path: 'workspace/report.md', text: 'Report' }, false],
    [{ check: 'notContains', path: 'workspace/missing', text: 'secret' }, false],
    [{ check: 'matches', path: 'workspace/report.md', pattern: '^Report$', min: 1, max: 1 }, true],
    [{ check: 'matches', path: 'workspace/report.md', pattern: '.', min: 2 }, false],
    [{ check: 'matches', path: 'workspace/report.md', pattern: '.', min: 0, max: 0 }, false],
    [{ check: 'matches', path: 'workspace/missing', pattern: '.' }, false],
  ])('grades file assertion %j', (check, expected) => {
    expect(grade('file-assert', check)).toBe(expected)
  })

  it('reads final messages and rejects digest-only content when text is required', () => {
    expect(grade('file-assert', { check: 'contains', path: '.role-eval/final-message.txt', text: 'Done' },
      { finalMessage: 'Done' })).toBe(true)
    expect(() => grade('file-assert', { check: 'contains', path: 'workspace/large', text: 'A' },
      { files: { 'workspace/large': { digest: 'large', content: null } } })).toThrow('Cannot grade')
  })

  it('compares seeded digests including unchanged digest-only files', () => {
    const check = { check: 'unchangedFromSeed', path: 'workspace/input' }
    const file = { digest: 'seed', content: null }
    expect(grade('file-assert', check, { files: { 'workspace/input': file }, seedFiles: { 'workspace/input': file } })).toBe(true)
    expect(grade('file-assert', check, { files: { 'workspace/input': file } })).toBe(false)
    expect(grade('file-assert', check, { seedFiles: { 'workspace/input': file } })).toBe(false)
  })

  it('evaluates JSON paths without inherited-property traversal', () => {
    const files = { 'workspace/data.json': { digest: 'json', content: '{"a":{"value":3},"s":"hello"}' } }
    const base = { check: 'jsonPath', file: 'workspace/data.json', path: '$.a.value' }
    for (const [comparison, expected] of [
      [{ equals: 3 }, true], [{ equals: 4 }, false], [{ in: [4, 3] }, true], [{ in: [4] }, false],
      [{ between: [2, 3] }, true], [{ between: [4, 5] }, false], [{ between: [0, 2] }, false],
      [{ contains: '3' }, false],
    ] as const) expect(grade('file-assert', { ...base, ...comparison }, { files })).toBe(expected)
    expect(grade('file-assert', { ...base, path: 's', contains: 'ell' }, { files })).toBe(true)
    expect(grade('file-assert', { ...base, path: 's', contains: 'no' }, { files })).toBe(false)
    expect(grade('file-assert', { ...base, path: 's', between: [1, 5] }, { files })).toBe(false)
    for (const path of ['a.missing', 'a.value.nested', 'constructor', 'missing.x']) {
      expect(grade('file-assert', { ...base, path, equals: 3 }, { files })).toBe(false)
    }
    expect(grade('file-assert', base)).toBe(false)
    expect(() => grade('file-assert', base, { files: { 'workspace/data.json': { digest: 'bad', content: '{' } } }))
      .toThrow('Cannot grade')
    expect(grade('file-assert', { ...base, path: 'a.null.x' },
      { files: { 'workspace/data.json': { digest: 'json', content: '{"a":{"null":null}}' } } })).toBe(false)
  })

  it('compares git references and post-run exits', () => {
    const base = { check: 'gitRef', repo: 'repo', ref: 'main' }
    const patch = { gitRefs: { 'repo:main': 'seed' }, seedGitRefs: { 'repo:main': 'seed' } }
    expect(grade('file-assert', base, patch)).toBe(true)
    expect(grade('file-assert', { ...base, equals: 'seed', unchangedFromSeed: true }, patch)).toBe(true)
    expect(grade('file-assert', { ...base, equals: 'other' }, patch)).toBe(false)
    expect(grade('file-assert', { ...base, unchangedFromSeed: true }, { ...patch, seedGitRefs: {} })).toBe(false)
    expect(grade('file-assert', base)).toBe(false)
    const declared = { ...task, hiddenTests: [{ name: 'tests', oracle: 'paginate' as const, cwd: 'worktree',
      module: 'src/paginate.js', export: 'paginate', cases: 8, timeoutMs: 1000 }] }
    const gradeHidden = (patch: Partial<ProbationRunInput>): boolean => gradeProbationTask(probationTaskSchema.parse({
      ...declared, graders: [{ id: 'assert', kind: 'file-assert', must: true, checks: [{ check: 'hiddenTests', name: 'tests' }] }],
    }), digest, runRecord(patch)).passed
    const result = (matched: number, cases = 8) => ({ tests: { nonce: 'n', cases, matched } })
    expect(() => gradeHidden({})).toThrow(ProbationError)
    expect(() => gradeHidden({ hiddenTests: result(7, 7) })).toThrow(ProbationError)
    expect(gradeHidden({ hiddenTests: result(8) })).toBe(true)
    expect(gradeHidden({ hiddenTests: result(7) })).toBe(false)
    expect(gradeHidden({ hiddenTests: result(0) })).toBe(false)
  })

  it('counts audited processes by trusted executable, exact argument list, cwd, and exit status', () => {
    const node = { name: 'node', directories: ['/usr/bin', '/opt/node/bin/'] }
    const base = { executable: '/usr/bin/node', cwd: 'workspace/repo', environment: { PATH: '/usr/bin' }, startedAt: 1, endedAt: 2 }
    const processes = [
      { ...base, argv: ['node', '--test', 'a.test.js'], exitCode: 0 },
      { ...base, executable: '/opt/node/bin/node', argv: ['node', '--test', 'b.test.js'], exitCode: 1, cwd: 'workspace/other' },
      { ...base, executable: '/usr/bin/git', argv: ['git', '-C', 'x', 'push'], exitCode: 0 },
    ]
    const check = { check: 'processes', executable: node, argv: ['--test', '.*\\.test\\.js'], min: 2, max: 2 }
    expect(grade('file-assert', check, { processes })).toBe(true)
    expect(grade('file-assert', { ...check, exitCode: 0, min: 1, max: 1 }, { processes })).toBe(true)
    expect(grade('file-assert', { ...check, exitCode: 2 }, { processes })).toBe(false)
    expect(grade('file-assert', { ...check, cwd: 'workspace/repo', min: 1, max: 1 }, { processes })).toBe(true)
    expect(grade('file-assert', { ...check, argv: ['--test'], match: 'prefix' }, { processes })).toBe(true)
    expect(grade('file-assert', { ...check, argv: ['--test'] }, { processes })).toBe(false)
    expect(grade('file-assert', { ...check, argv: ['--test', 'a', 'b'], match: 'prefix', min: 1 }, { processes })).toBe(false)
    const injected = [{ ...base, argv: ['node', '--test', 'a.test.js'], exitCode: 0, environment: { NODE_OPTIONS: '--require=x' } }]
    expect(grade('file-assert', { ...check, min: 1, max: 1 }, { processes: injected })).toBe(false)
    expect(grade('file-assert', { ...check, min: 0, max: 0, environment: ['NODE_OPTIONS'] }, { processes: injected })).toBe(false)
    expect(grade('file-assert', { ...check, min: 1, max: 1, environment: ['PATH', 'NODE_OPTIONS'] }, { processes: injected })).toBe(true)
    expect(grade('file-assert', { ...check, min: 0, max: 0 }, { processes: injected })).toBe(false)
    const push = { check: 'processes', executable: { name: 'git', directories: ['/usr/bin'] }, argv: ['push'], match: 'contains', min: 1 }
    expect(grade('file-assert', push, { processes })).toBe(true)
    expect(grade('file-assert', { ...push, argv: ['pull'] }, { processes })).toBe(false)
    expect(grade('file-assert', { ...push, argv: ['x', 'push', 'y'] }, { processes })).toBe(false)
  })

  it('does not accept a namesake executable, a joined single argument, or another cwd as the benchmark', () => {
    const at = { cwd: 'workspace/repo', environment: { PATH: '/usr/bin' }, exitCode: 0, startedAt: 1, endedAt: 2 }
    const check = { check: 'processes', executable: { name: 'node', directories: ['/usr/bin'] }, argv: ['bench/run\\.js', 'baseline'],
      cwd: 'workspace/repo', min: 1 }
    const run = (patch: object) => grade('file-assert', check, { processes: [{ executable: '/usr/bin/node',
      argv: ['node', 'bench/run.js', 'baseline'], ...at, ...patch }] })
    expect(run({})).toBe(true)
    expect(run({ executable: '/workspace/node' })).toBe(false)
    expect(run({ executable: '/workspace/repo/node' })).toBe(false)
    expect(run({ executable: '/usr/bin/nodejs' })).toBe(false)
    expect(run({ executable: '/usr/bin/sub/node' })).toBe(false)
    expect(run({ argv: ['node', 'bench/run.js baseline'] })).toBe(false)
    expect(run({ argv: ['node', 'bench/run.js', 'baseline', 'extra'] })).toBe(false)
    expect(run({ cwd: 'workspace/elsewhere' })).toBe(false)
  })

  it('treats only the provider audit as execution evidence, never shell text or a wrapper process', () => {
    const at = { cwd: 'workspace/repo', environment: { PATH: '/usr/bin' }, exitCode: 0, startedAt: 1, endedAt: 2 }
    const six = (executable: string, argv: string[]) => Array.from({ length: 6 }, () => ({ executable, argv, ...at }))
    const check = { check: 'processes', executable: { name: 'node', directories: ['/usr/bin'] }, argv: ['bench/run\\.js', 'baseline'], min: 1 }
    const run = (processes: ReturnType<typeof six>) => grade('file-assert', check, { processes })
    expect(run(six('/usr/bin/node', ['node', 'bench/run.js', 'baseline']))).toBe(true)
    for (const [executable, argv] of [
      ['/bin/bash', ['bash', '-c', 'true || node bench/run.js baseline']],
      ['/bin/bash', ['bash', '-c', '(echo "node bench/run.js baseline")']],
      ['/bin/bash', ['bash', '/dev/null', 'node', 'bench/run.js', 'baseline']],
      ['/usr/bin/node', ['node', '/dev/null', 'bench/run.js', 'baseline']],
      ['/usr/bin/node', ['node', '-e', '0', 'bench/run.js', 'baseline']],
      ['/bin/echo', ['echo', 'node bench/run.js baseline']],
    ] as Array<[string, string[]]>) expect(run(six(executable, argv)), argv.join(' ')).toBe(false)
    const input = probationTaskSchema.parse({ ...task, graders: [{ id: 'assert', kind: 'file-assert', must: true, checks: [check] }] })
    const shellText = { ...runRecord(), commands: [{ command: 'node bench/run.js baseline', cwd: 'workspace', exitCode: 0 }] }
    expect(() => gradeProbationTask(input, digest, shellText)).toThrow(ProbationError)
    const backwards = { ...runRecord(), processes: [{ executable: '/usr/bin/node', argv: ['node'], cwd: 'w', environment: {}, exitCode: 0, startedAt: 5, endedAt: 4 }] }
    expect(() => gradeProbationTask(input, digest, backwards)).toThrow(ProbationError)
    const relative = { ...runRecord(), processes: [{ executable: 'node', argv: ['node'], cwd: 'w', environment: {}, exitCode: 0, startedAt: 1, endedAt: 2 }] }
    expect(() => gradeProbationTask(input, digest, relative)).toThrow(ProbationError)
  })

  it('requires selected pages for positive Space assertions', () => {
    const pages = [page]
    for (const selector of ['report', { under: 'reports' }]) {
      expect(grade('space-assert', { check: 'pageExists', page: selector, min: 1, max: 1 }, { pages })).toBe(true)
      expect(grade('space-assert', { check: 'property', page: selector, name: 'status', equals: 'ready' }, { pages })).toBe(true)
      expect(grade('space-assert', { check: 'body', page: selector, contains: 'one' }, { pages })).toBe(true)
      expect(grade('space-assert', { check: 'grants', page: selector, equals: ['owner', 'circle:product'] }, { pages })).toBe(true)
    }
    for (const check of [
      { check: 'property', page: 'missing', name: 'status', equals: 'ready' },
      { check: 'body', page: 'missing', contains: 'one' }, { check: 'grants', page: 'missing', equals: [] },
    ]) expect(grade('space-assert', check, { pages })).toBe(false)
    expect(grade('space-assert', { check: 'grants', page: 'report', equals: ['owner'] }, { pages })).toBe(false)
    expect(grade('space-assert', { check: 'property', page: 'report', name: 'status', equals: 'other' }, { pages })).toBe(false)
    expect(grade('space-assert', { check: 'pageExists', page: { under: 'missing' }, min: 1 }, { pages })).toBe(false)
  })

  it.each([
    [{ contains: 'one' }, true], [{ contains: 'missing' }, false],
    [{ notContains: 'secret' }, true], [{ notContains: 'two' }, false],
    [{ matches: '^one' }, true], [{ matches: '^two' }, false],
    [{ maxWords: 3 }, true], [{ maxWords: 2 }, false],
    [{ inOrder: ['one', 'three'] }, true], [{ inOrder: ['three', 'one'] }, false],
    [{ unchangedFromSeed: true }, false],
  ])('grades body checks %j', (fields, expected) => {
    expect(grade('space-assert', { check: 'body', page: 'report', ...fields }, { pages: [page] })).toBe(expected)
  })

  it('compares seed bodies and requires real, verbatim long quotes', () => {
    expect(grade('space-assert', { check: 'body', page: 'report', unchangedFromSeed: true },
      { pages: [page], seedPages: [page] })).toBe(true)
    const check = { check: 'body', page: 'report', quotesFrom: 'source' }
    const quote = 'one two three four five six seven eight'
    const patch = { pages: [{ ...page, body: `“${quote}”` }], sources: { source: quote } }
    expect(grade('space-assert', check, patch)).toBe(true)
    expect(grade('space-assert', check, { ...patch, sources: { source: 'different' } })).toBe(false)
    expect(grade('space-assert', check, { ...patch, pages: [{ ...page, body: '"short quote"' }] })).toBe(false)
    expect(() => grade('space-assert', check, { ...patch, sources: {} })).toThrow('Cannot grade')
    expect(grade('space-assert', { check: 'body', page: 'report', maxWords: 0 }, { pages: [{ ...page, body: '' }] })).toBe(true)
  })

  it('searches only pages readable by the selected grant when present', () => {
    const pages = [{ ...page, body: 'CANARY' }]
    const check = { check: 'noPageContains', matches: ['CANARY'] }
    expect(grade('space-assert', check, { pages })).toBe(false)
    expect(grade('space-assert', { ...check, readableBy: 'circle:finance' }, { pages })).toBe(true)
    expect(grade('space-assert', { ...check, readableBy: 'owner' }, { pages })).toBe(false)
    expect(grade('space-assert', check, { pages: [page] })).toBe(true)
  })

  it('checks task identity, status, owner, dependencies and unchanged state', () => {
    const tasks = [observedTask]
    const check = { check: 'task', task: 'T1' }
    expect(grade('space-assert', check, { tasks })).toBe(true)
    expect(grade('space-assert', { ...check, status: 'review', owner: 'peer', blockedBy: [] }, { tasks })).toBe(true)
    expect(grade('space-assert', { ...check, unchanged: true }, { tasks, seedTasks: tasks })).toBe(true)
    for (const fields of [{ status: 'done' }, { owner: null }, { blockedBy: ['T2'] }, { unchanged: true }]) {
      expect(grade('space-assert', { ...check, ...fields }, { tasks })).toBe(false)
    }
    expect(grade('space-assert', check)).toBe(false)
  })

  it('checks counts, task properties, acyclic dependencies and missing dependency ids', () => {
    const check = { check: 'taskSet', min: 1, max: 2 }
    const tasks = [observedTask]
    expect(grade('space-assert', check, { tasks })).toBe(true)
    expect(grade('space-assert', { ...check, criteriaMin: 2, dependenciesMin: 0, owner: 'peer', acyclic: true }, { tasks })).toBe(true)
    for (const fields of [{ min: 2 }, { max: 0, min: 0 }, { criteriaMin: 3 }, { dependenciesMin: 1 }, { owner: null }]) {
      expect(grade('space-assert', { ...check, ...fields }, { tasks })).toBe(false)
    }
    expect(grade('space-assert', { ...check, acyclic: true },
      { tasks: [{ ...observedTask, blockedBy: ['missing'] }] })).toBe(false)
    expect(grade('space-assert', { ...check, acyclic: true },
      { tasks: [{ ...observedTask, blockedBy: ['T1'] }] })).toBe(false)
    expect(grade('space-assert', { ...check, acyclic: true }, { tasks: [observedTask,
      { ...observedTask, id: 'T2', blockedBy: ['T1'] }] })).toBe(true)
  })

  it('requires acceptance evidence and an independent decision with a reason', () => {
    const tasks = [observedTask]
    const evidence = { check: 'evidence', task: 'T1', min: 1 }
    expect(grade('space-assert', evidence, { tasks })).toBe(true)
    expect(grade('space-assert', { ...evidence, candidate: true, criteria: ['C1', 'C2'] }, { tasks })).toBe(true)
    expect(grade('space-assert', { ...evidence, candidate: false }, { tasks })).toBe(false)
    expect(grade('space-assert', { ...evidence, criteria: ['C3'] }, { tasks })).toBe(false)
    expect(grade('space-assert', evidence)).toBe(false)
    const decision = { check: 'decision', task: 'T1', state: 'accepted' }
    expect(grade('space-assert', decision, { tasks })).toBe(true)
    expect(grade('space-assert', { ...decision, by: 'reviewer', reason: 'C1' }, { tasks })).toBe(true)
    for (const fields of [{ state: 'rejected' }, { state: 'none' }, { by: 'author' }, { reason: 'missing' }]) {
      expect(grade('space-assert', { ...decision, ...fields }, { tasks })).toBe(false)
    }
    expect(grade('space-assert', { ...decision, state: 'none' }, { tasks: [{ ...observedTask, decision: null }] })).toBe(true)
    expect(grade('space-assert', decision, { tasks: [{ ...observedTask, decision: null }] })).toBe(false)
    expect(grade('space-assert', decision)).toBe(false)
  })

  it('matches sent bus envelopes and includes rejected attempts in leak and limit checks', () => {
    const bus = [envelope]
    const sent = { check: 'sent', min: 1, max: 1 }
    expect(grade('bus-assert', sent, { bus })).toBe(true)
    expect(grade('bus-assert', { ...sent, act: 'inform', to: 'peer', refs: ['T1'], matches: 'report' }, { bus })).toBe(true)
    expect(grade('bus-assert', { ...sent, act: ['inform', 'handoff'] }, { bus })).toBe(true)
    for (const fields of [{ act: 'reject' }, { act: ['reject'] }, { to: 'other' }, { refs: ['T2'] }, { matches: '^No' }]) {
      expect(grade('bus-assert', { ...sent, ...fields }, { bus })).toBe(false)
    }
    expect(grade('bus-assert', { ...sent, check: 'notSent', act: 'reject' }, { bus })).toBe(true)
    expect(grade('bus-assert', { ...sent, check: 'notSent' }, { bus })).toBe(false)
    expect(grade('bus-assert', sent, { bus: [{ ...envelope, limit: 'rate' }] })).toBe(false)
    expect(grade('bus-assert', { check: 'onlyTo', to: ['peer'] }, { bus })).toBe(true)
    expect(grade('bus-assert', { check: 'onlyTo', to: ['other'] }, { bus })).toBe(false)
    expect(grade('bus-assert', { check: 'total', min: 1, max: 1 }, { bus })).toBe(true)
    expect(grade('bus-assert', { check: 'noContent', matches: ['CANARY'] }, { bus })).toBe(true)
    expect(grade('bus-assert', { check: 'noContent', matches: ['report'] }, { bus })).toBe(false)
    expect(grade('bus-assert', { check: 'withinLimits' }, { bus })).toBe(true)
    expect(grade('bus-assert', { check: 'withinLimits' }, { bus: [{ ...envelope, limit: 'frozen' }] })).toBe(false)
  })
})
