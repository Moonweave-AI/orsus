import { createHash } from 'node:crypto'
import { probationRunSchema, probationTaskSchema, type ProbationRun, type ProbationRunInput } from '../src/probation-schema.ts'
import { loadProbationTasks } from '../src/probation-loader.ts'

export const source = JSON.stringify({
  id: 'analyst-01-test', role: 'analyst', title: 'Write a report', tags: ['report'], setup: {},
  instruction: { kind: 'signal', origin: {}, trust: 'untrusted', dutyKind: 'watch', payload: 'Write a report.' },
  allowedTools: ['write'], budget: { tokens: 100, wallSeconds: 60 }, passThreshold: 0.8,
  graders: [{ id: 'report', kind: 'file-assert', must: true, checks: [{ check: 'exists', path: 'workspace/report.md' }] }],
})
export const path = 'analyst/analyst-01-test.yml'
export const files = { [path]: source }
export const tools = new Set(['write'])
export const loaded = loadProbationTasks(files, tools)[0]!
export const task = probationTaskSchema.parse(JSON.parse(source))
export const digest = createHash('sha256').update(source).digest('hex')

export function runRecord(patch: Partial<ProbationRunInput> = {}): ProbationRun {
  return probationRunSchema.parse({
    taskDigest: digest, self: 'self', mode: 'replay', outcome: 'completed', residentSessionId: 'resident-session',
    judgeSessionId: null, judgeRoute: null,
    usage: { inputTokens: 10, outputTokens: 5, wallSeconds: 1, toolCalls: 1 },
    files: { 'workspace/report.md': { digest: 'written', content: 'Report' } }, seedFiles: {}, pages: [], seedPages: [],
    tasks: [], seedTasks: [], bus: [], processes: [], gitRefs: {}, seedGitRefs: {}, hiddenTests: {},
    finalMessage: '', sources: {}, verdicts: {}, ...patch,
  })
}
