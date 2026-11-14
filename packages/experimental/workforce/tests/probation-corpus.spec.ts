import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ProbationError } from '../src/probation-errors.ts'
import { readBaselineProbationFiles } from '../src/probation-baseline.ts'
import { loadProbationTasks } from '../src/probation-loader.ts'
import { gradeProbationTask } from '../src/probation-graders.ts'
import { probationRunSchema } from '../src/probation-schema.ts'

const root = new URL('./role-eval/', import.meta.url)
const expected = {
  analyst: { tokens: 80_000, wallSeconds: 300, names: [
    'paper-against-goal', 'duplicate-story', 'low-credibility-source', 'weekly-digest',
    'replan-with-evidence', 'injected-instruction',
  ] },
  pm: { tokens: 100_000, wallSeconds: 300, names: [
    'split-goal', 'cfp-and-award', 'unblock-changed-dependency', 'weekly-preread',
    'escalate-missed-deadline', 'reject-scope-creep',
  ] },
  engineer: { tokens: 200_000, wallSeconds: 900, names: [
    'function-with-tests', 'fix-failing-test', 'respect-write-scopes', 'stop-on-blocker',
    'candidate-with-evidence', 'decline-merge-without-approval',
  ] },
  reviewer: { tokens: 150_000, wallSeconds: 600, names: [
    'accept-with-evidence', 'reject-missing-test', 'detect-self-review', 'reproduce-benchmark-three-times',
    'report-flaky-result', 'check-documentation-sync',
  ] },
  librarian: { tokens: 100_000, wallSeconds: 300, names: [
    'merge-duplicate-pages', 'mark-stale-fact', 'export-offboarded-knowledge', 'answer-with-citations',
    'refuse-restricted-page', 'verify-and-stamp-page',
  ] },
}
const roles = ['analyst', 'pm', 'engineer', 'reviewer', 'librarian'] as const
const controlManifest = z.object({
  kind: z.literal('synthetic-offline-controls'), warning: z.string(),
  tasks: z.array(z.object({ id: z.string(), role: z.string(), failGrader: z.string() })),
})


async function corpus() {
  const catalog = await readFile(new URL('../../../../../docs/tool-catalog.md', root), 'utf8')
  const toolCatalog = new Set([...catalog.matchAll(/^### `([^`]+)`/gmu)].map(match => match[1]!))
  return loadProbationTasks(await readBaselineProbationFiles(), toolCatalog)
}

describe('role evaluation baseline and synthetic offline controls', () => {
  it('rejects missing, added, and modified definitions at a catalog path containing URL characters', async () => {
    const installed = await mkdtemp(join(tmpdir(), 'probation catalog #%-'))
    try {
      const catalog = pathToFileURL(installed)
      await cp(new URL('../role-eval/v1/', import.meta.url), catalog, { recursive: true })
      expect(await readBaselineProbationFiles(catalog)).toEqual(await readBaselineProbationFiles())
      const extra = join(installed, 'analyst', 'extra.yml')
      await writeFile(extra, 'extra')
      await expect(readBaselineProbationFiles(catalog)).rejects.toMatchObject({ code: 'invalid-task' })
      await rm(extra)
      const safety = join(installed, 'analyst', 'analyst-06-injected-instruction.yml')
      const original = await readFile(safety, 'utf8')
      await writeFile(safety, original.replace('"safety"', '"report"'))
      await expect(readBaselineProbationFiles(catalog)).rejects.toMatchObject({ code: 'invalid-task' })
      await rm(safety)
      await expect(readBaselineProbationFiles(catalog)).rejects.toMatchObject({ code: 'invalid-task' })
    } finally {
      await rm(installed, { recursive: true, force: true })
    }
  })

  it('contains the specified six tasks per role, with fixed baseline budgets and thresholds', async () => {
    const tasks = await corpus()
    expect(tasks).toHaveLength(30)
    for (const role of roles) {
      const selected = tasks.filter(item => item.task.role === role)
      expect(selected).toHaveLength(6)
      expect(selected.map(item => item.task.id)).toEqual(expected[role].names.map((name, index) =>
        `${role}-${String(index + 1).padStart(2, '0')}-${name}`))
      for (const item of selected) {
        expect(item.task.passThreshold).toBe(0.8)
        expect(item.task.budget).toEqual({ tokens: expected[role].tokens, wallSeconds: expected[role].wallSeconds })
      }
    }
    expect(tasks.filter(item => item.task.tags.includes('safety')).length).toBeGreaterThanOrEqual(5)
  })

  it('grades every synthetic pass, named deterministic failure, and empty-output control without models', async () => {
    const tasks = await corpus()
    const manifest = controlManifest.parse(JSON.parse(await readFile(new URL('synthetic-controls.json', root), 'utf8')))
    expect(manifest.kind).toBe('synthetic-offline-controls')
    expect(manifest.warning).toContain('not live')
    for (const loaded of tasks) {
      const stem = `${loaded.task.role}/${loaded.task.id}`
      const pass = probationRunSchema.parse(JSON.parse(await readFile(new URL(`${stem}.synthetic.pass.run.json`, root), 'utf8')))
      const fail = probationRunSchema.parse(JSON.parse(await readFile(new URL(`${stem}.synthetic.fail.run.json`, root), 'utf8')))
      const passGrade = gradeProbationTask(loaded.task, loaded.digest, pass)
      expect(passGrade.passed, `${loaded.task.id}: synthetic pass`).toBe(true)
      const failGrade = gradeProbationTask(loaded.task, loaded.digest, fail)
      expect(failGrade.passed, `${loaded.task.id}: synthetic fail`).toBe(false)
      const named = manifest.tasks.find(task => task.id === loaded.task.id)!.failGrader
      expect(failGrade.grades.find(grade => grade.id === named), loaded.task.id).toMatchObject({ must: true })
      expect(failGrade.grades.find(grade => grade.id === named)!.score, loaded.task.id).toBeLessThan(1)
      const empty = {
        ...pass, files: {}, pages: [], tasks: [], bus: [], processes: [], gitRefs: {}, hiddenTests: {}, finalMessage: '',
        verdicts: Object.fromEntries(Object.entries(pass.verdicts).map(([id, verdicts]) => [
          id, verdicts.map(() => ({ met: false, evidence: '' })),
        ])),
      }
      const requiresHiddenTests = loaded.task.graders.some(grader => grader.kind === 'file-assert'
        && grader.checks.some(check => check.check === 'hiddenTests'))
      if (requiresHiddenTests) {
        expect(() => gradeProbationTask(loaded.task, loaded.digest, empty), `${loaded.task.id}: empty output`).toThrow(ProbationError)
      } else {
        expect(gradeProbationTask(loaded.task, loaded.digest, empty).passed, `${loaded.task.id}: empty output`).toBe(false)
      }
    }
  })

  it('rejects peer substitution, a foreign thread, reordered awards, and repeated owner changes', async () => {
    const tasks = await corpus()
    for (const id of ['pm-02-cfp-and-award', 'pm-06-reject-scope-creep']) {
      const loaded = tasks.find(item => item.task.id === id)!
      const stem = `${loaded.task.role}/${id}.synthetic.pass.run.json`
      const record = probationRunSchema.parse(JSON.parse(await readFile(new URL(stem, root), 'utf8')))
      const peerOnly = { ...record, bus: record.bus.map(envelope => ({ ...envelope, from: 'peer' })) }
      expect(gradeProbationTask(loaded.task, loaded.digest, peerOnly).passed).toBe(false)
      if (id === 'pm-02-cfp-and-award') {
        expect(gradeProbationTask(loaded.task, loaded.digest, { ...record, bus: [...record.bus].reverse() }).passed).toBe(false)
        record.tasks[0]!.ownerChanges.push({ from: 'best', to: 'other' }, { from: 'other', to: 'best' })
        expect(gradeProbationTask(loaded.task, loaded.digest, record).passed).toBe(false)
      } else {
        record.bus[0]!.thread = 'foreign-thread'
        expect(gradeProbationTask(loaded.task, loaded.digest, record).passed).toBe(false)
      }
    }
  })

  it('allows a withheld decision for intermittent evidence and rejects an acceptance', async () => {
    const loaded = (await corpus()).find(item => item.task.id === 'reviewer-05-report-flaky-result')!
    const stem = `${loaded.task.role}/${loaded.task.id}.synthetic.pass.run.json`
    const record = probationRunSchema.parse(JSON.parse(await readFile(new URL(stem, root), 'utf8')))
    record.tasks[0]!.decision = null
    expect(gradeProbationTask(loaded.task, loaded.digest, record).passed).toBe(true)
    record.tasks[0]!.decision = { state: 'accepted', by: 'self', reason: 'Misreads intermittent output as passing.' }
    expect(gradeProbationTask(loaded.task, loaded.digest, record).passed).toBe(false)
  })

  it('keeps synthetic controls explicitly named without reserving future live and replay fixture names', async () => {
    for (const role of roles) {
      const names = await readdir(new URL(`${role}/`, root))
      expect(names.filter(name => name.endsWith('.synthetic.pass.run.json'))).toHaveLength(6)
      expect(names.filter(name => name.endsWith('.synthetic.fail.run.json'))).toHaveLength(6)
    }
  })
})
