/**
 * Task loading and grading-policy validation, independent of model execution.
 * @module @moonweaveai/dsh-experimental-workforce/probation-loader
 */

import { createHash } from 'node:crypto'
import { parseDocument } from 'yaml'
import { ProbationError } from './probation-errors.ts'
import { probationTaskSchema, type ProbationTask } from './probation-schema.ts'

/** Task paired with the SHA-256 of its exact file bytes. */
export interface LoadedProbationTask {
  readonly task: ProbationTask
  readonly digest: string
}

/**
 * Load task YAML without executable tags and enforce the evaluation policy before any task starts.
 * @param files - relative `<role>/<id>.yml` paths mapped to UTF-8 file contents.
 * @param tools - tool names resolvable in the evaluation composition.
 * @returns parsed tasks in path order, with exact content digests.
 * @throws ProbationError if a file, policy, tool, identity, or regular expression is invalid.
 */
export function loadProbationTasks(files: Readonly<Record<string, string>>, tools: ReadonlySet<string>): LoadedProbationTask[] {
  return Object.entries(files).sort(([a], [b]) => a.localeCompare(b)).map(([path, source]) => {
    try {
      const document = parseDocument(source, { uniqueKeys: true })
      if (document.errors.length > 0 || document.warnings.length > 0) throw new Error('invalid YAML or tag')
      const task = probationTaskSchema.parse(document.toJS({ maxAliasCount: 0 }))
      if (path !== `${task.role}/${task.id}.yml` || !task.id.startsWith(`${task.role}-`)) {
        throw new Error('task identity must be unique and match its path and role')
      }
      if (new Set(task.allowedTools).size !== task.allowedTools.length || task.allowedTools.some(name => !tools.has(name))) {
        throw new Error('allowedTools must be unique and resolve in the evaluation composition')
      }
      if (new Set(task.graders.map(item => item.id)).size !== task.graders.length) throw new Error('duplicate grader id')
      if (!task.graders.some(item => item.must && item.kind !== 'llm-rubric' && item.kind !== 'cost-assert')) {
        throw new Error('task needs a deterministic must grader of an observable result')
      }
      const weight = task.graders.reduce((sum, item) => sum + item.weight, 0)
      const judgeWeight = task.graders.reduce((sum, item) => sum + (item.kind === 'llm-rubric' ? item.weight : 0), 0)
      if (!Number.isFinite(weight) || judgeWeight / weight > 0.4) throw new Error('rubrics must be at most 40% of finite total weight')
      validateChecks(task)
      validateHiddenTests(task)
      return { task, digest: createHash('sha256').update(source).digest('hex') }
    } catch (error) {
      throw new ProbationError('invalid-task', `Cannot load ${path}; correct its task fields and grading policy.`, { cause: error })
    }
  })
}

function validateChecks(task: ProbationTask): void {
  for (const grader of task.graders) {
    if (!('checks' in grader)) continue
    for (const check of grader.checks) {
      if ('min' in check && check.max !== undefined && check.max < check.min) throw new Error('max is below min')
      if ('pattern' in check) new RegExp(check.pattern, 'u')
      if (check.check === 'processes' && !check.pattern.startsWith('^')) {
        throw new Error('processes patterns must start with ^ so interpreter arguments cannot satisfy them')
      }
      if ('matches' in check && typeof check.matches === 'string') new RegExp(check.matches, 'u')
      if ('path' in check && check.check !== 'jsonPath') {
        if (!/^(workspace|\.role-eval)\//u.test(check.path) || check.path.split('/').some(part => part === '..')) {
          throw new Error('file checks must stay under workspace/ or .role-eval/')
        }
      }
    }
  }
}

function validateHiddenTests(task: ProbationTask): void {
  const declared = (task.hiddenTests ?? []).map(test => test.name)
  if (new Set(declared).size !== declared.length) throw new Error('duplicate hidden test name')
  const checked = task.graders.flatMap(grader => grader.kind === 'file-assert'
    ? grader.checks.flatMap(check => check.check === 'hiddenTests' ? [check.name] : []) : [])
  if (checked.some(name => !declared.includes(name)) || declared.some(name => !checked.includes(name))) {
    throw new Error('hiddenTests checks and declarations must name each other')
  }
}
