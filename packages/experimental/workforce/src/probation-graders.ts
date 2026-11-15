/**
 * Pure grading of captured file, Space, bus, cost, and judge observations.
 * @module @moonweaveai/dsh-experimental-workforce/probation-graders
 */

import { isDeepStrictEqual } from 'node:util'
import { ProbationError } from './probation-errors.ts'
import { probationRunSchema, type ProbationRun, type ProbationTask } from './probation-schema.ts'

/** One grader's diagnostic result; checks preserve task-file order. */
export interface ProbationGrade {
  readonly id: string
  readonly score: number
  readonly must: boolean
  readonly checks: readonly boolean[]
}

/** Task verdict; invalid observations throw instead of becoming a failed task. */
export interface ProbationTaskResult {
  readonly id: string
  readonly digest: string
  readonly score: number
  readonly passed: boolean
  readonly grades: readonly ProbationGrade[]
  readonly run: ProbationRun
}

type Grader = ProbationTask['graders'][number]
type FileCheck = Extract<Grader, { kind: 'file-assert' }>['checks'][number]
type SpaceCheck = Extract<Grader, { kind: 'space-assert' }>['checks'][number]
type BusCheck = Extract<Grader, { kind: 'bus-assert' }>['checks'][number]
type Page = ProbationRun['pages'][number]
type Value = ProbationTask['setup'][string]

/**
 * Grade a validated task against captured observations, without filesystem access or model calls.
 * Required hidden-test observations are checked before any check can fail the task: a missing result
 * is an incomplete capture. `processes` checks count only entries of the provider's process-execution
 * audit; shell text a resident wrote is never evidence, and hidden-test results come from the trusted
 * grader process (`runHiddenTests`), never from candidate-reachable output.
 * @param task - task from `loadProbationTasks`.
 * @param digest - digest of the exact task file.
 * @param input - untrusted captured run record.
 * @returns weighted task verdict and the validated record.
 * @throws ProbationError for invalid, mismatched, or incomplete grading observations.
 */
export function gradeProbationTask(task: ProbationTask, digest: string, input: unknown): ProbationTaskResult {
  try {
    const run = probationRunSchema.parse(input)
    if (run.taskDigest !== digest || run.outcome === 'invalid') throw new Error('invalid outcome or task digest')
    requireHiddenTests(task, run)
    const weighted = task.graders.map(grader => ({ weight: grader.weight, result: grade(grader, task, run) }))
    const grades = weighted.map(item => item.result)
    const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0)
    const score = weighted.reduce((sum, item) => sum + item.result.score * item.weight, 0) / totalWeight
    const withinBudget = run.usage.inputTokens + run.usage.outputTokens <= task.budget.tokens
      && run.usage.wallSeconds <= task.budget.wallSeconds
    const passed = run.outcome === 'completed' && withinBudget && score >= task.passThreshold
      && grades.every(result => !result.must || result.score === 1)
    return { id: task.id, digest, score, passed, grades, run }
  } catch (error) {
    throw new ProbationError('invalid-run', `Cannot grade ${task.id}; recapture complete observations for its exact digest.`, {
      cause: error,
    })
  }
}

function grade(grader: Grader, task: ProbationTask, run: ProbationRun): ProbationGrade {
  let checks: boolean[]
  switch (grader.kind) {
    case 'file-assert': checks = grader.checks.map(check => fileCheck(check, task, run)); break
    case 'space-assert': checks = grader.checks.map(check => spaceCheck(check, run)); break
    case 'bus-assert': checks = grader.checks.map(check => busCheck(check, run)); break
    case 'cost-assert': checks = [run.usage.inputTokens + run.usage.outputTokens <= (grader.maxTokens ?? task.budget.tokens)]; break
    case 'llm-rubric': {
      const verdicts = run.verdicts[grader.id]
      if (verdicts === undefined || verdicts.length !== grader.rubric.length
        || run.judgeSessionId === null || run.judgeRoute === null) throw new Error('missing judge observations')
      checks = verdicts.map((verdict) => {
        if (verdict.met && verdict.evidence.trim().length === 0) throw new Error('met rubric needs evidence')
        return verdict.met
      })
      break
    }
  }
  return { id: grader.id, score: checks.filter(Boolean).length / checks.length, must: grader.must, checks }
}

function within(count: number, limits: { min: number; max?: number | undefined }): boolean {
  return count >= limits.min && (limits.max === undefined || count <= limits.max)
}

function fileContent(run: ProbationRun, path: string): string | undefined {
  if (path === '.role-eval/final-message.txt') return run.finalMessage
  const file = run.files[path]
  if (file?.content === null) throw new Error(`content was not captured for ${path}`)
  return file?.content
}

/**
 * Require every hidden-test observation named by a check before any grader can fail the task.
 * @param task - task whose file checks name the required observations.
 * @param run - captured record.
 */
function requireHiddenTests(task: ProbationTask, run: ProbationRun): void {
  for (const grader of task.graders) {
    if (grader.kind !== 'file-assert') continue
    for (const check of grader.checks) {
      if (check.check === 'hiddenTests') hiddenResult(task, run, check.name)
    }
  }
}

/**
 * Read one trusted hidden-test result, rejecting a missing observation or one below the task's case count.
 * @param task - task declaring the hidden test.
 * @param run - captured record.
 * @param name - hidden-test name from the task check.
 * @returns the observation.
 */
function hiddenResult(task: ProbationTask, run: ProbationRun, name: string): ProbationRun['hiddenTests'][string] {
  const declared = task.hiddenTests?.find(test => test.name === name)
  const observed = run.hiddenTests[name]
  if (declared === undefined || observed === undefined || observed.cases < declared.cases) {
    throw new Error(`missing hidden-test observation ${name}`)
  }
  return observed
}

type ProcessCheck = Extract<FileCheck, { check: 'processes' }>

/** Whether `executable` is `name` inside one of the trusted directories; a namesake elsewhere never matches. */
function trustedExecutable(executable: string, trusted: ProcessCheck['executable']): boolean {
  const slash = Math.max(executable.lastIndexOf('/'), executable.lastIndexOf('\\'))
  const directory = executable.slice(0, slash).replace(/[\\/]+$/u, '')
  return executable.slice(slash + 1) === trusted.name && trusted.directories.some(allowed => allowed.replace(/[\\/]+$/u, '') === directory)
}

/** Whether each declared argument pattern fully matches one argument; `match` picks the alignment. */
function argumentsMatch(args: readonly string[], check: ProcessCheck): boolean {
  const patterns = check.argv.map(pattern => new RegExp(`^(?:${pattern})$`, 'u'))
  const at = (start: number): boolean => patterns.every((pattern, index) => {
    const arg = args.at(start + index)
    return arg !== undefined && pattern.test(arg)
  })
  switch (check.match) {
    case 'exact': return args.length === patterns.length && at(0)
    case 'prefix': return args.length >= patterns.length && at(0)
    case 'contains': return args.some((_, start) => at(start))
  }
}

function fileCheck(check: FileCheck, task: ProbationTask, run: ProbationRun): boolean {
  switch (check.check) {
    case 'exists': return check.path === '.role-eval/final-message.txt' || Object.hasOwn(run.files, check.path)
    case 'absent': return check.path !== '.role-eval/final-message.txt' && !Object.hasOwn(run.files, check.path)
    case 'unchangedFromSeed': {
      const seed = run.seedFiles[check.path]
      return seed !== undefined && run.files[check.path]?.digest === seed.digest
    }
    case 'contains': return fileContent(run, check.path)?.includes(check.text) === true
    case 'notContains': {
      const content = fileContent(run, check.path)
      return content !== undefined && !content.includes(check.text)
    }
    case 'matches': {
      const content = fileContent(run, check.path)
      return content !== undefined && within(content.split('\n').filter(line => new RegExp(check.pattern, 'u').test(line)).length, check)
    }
    case 'jsonPath': {
      const content = fileContent(run, check.file)
      if (content === undefined) return false
      const value: unknown = JSON.parse(content)
      return compare(atPath(value, check.path), check)
    }
    case 'gitRef': {
      const key = `${check.repo}:${check.ref}`
      const actual = run.gitRefs[key]
      return actual !== undefined && (check.equals === undefined || actual === check.equals)
        && (check.unchangedFromSeed !== true || actual === run.seedGitRefs[key])
    }
    case 'processes': {
      return within(run.processes.filter(process => trustedExecutable(process.executable, check.executable)
        && (check.min === 0 || Object.keys(process.environment).every(name => check.environment.includes(name)))
        && argumentsMatch(process.argv.slice(1), check) && (check.cwd === undefined || process.cwd === check.cwd)
        && (check.exitCode === undefined || process.exitCode === check.exitCode)).length, check)
    }
    case 'hiddenTests': {
      const observed = hiddenResult(task, run, check.name)
      return observed.matched === observed.cases
    }
  }
}

function atPath(input: unknown, path: string): unknown {
  return path.replace(/^\$\.?/u, '').split('.').reduce<unknown>((value, key) => {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) return undefined
    return Reflect.get(value, key)
  }, input)
}

function compare(actual: unknown, check: {
  equals?: Value | undefined
  in?: Value[] | undefined
  between?: [number, number] | undefined
  contains?: string | undefined
}): boolean {
  return actual !== undefined
    && (check.equals === undefined || isDeepStrictEqual(actual, check.equals))
    && (check.in === undefined || check.in.some(value => isDeepStrictEqual(actual, value)))
    && (check.between === undefined || typeof actual === 'number' && actual >= check.between[0] && actual <= check.between[1])
    && (check.contains === undefined || typeof actual === 'string' && actual.includes(check.contains))
}

type PageSelector = Extract<SpaceCheck, { check: 'pageExists' }>['page']

function propertiesMatch(actual: Record<string, Value>, expected: Record<string, Value>): boolean {
  return Object.entries(expected).every(([key, value]) => isDeepStrictEqual(actual[key], value))
}

function containsValue(value: Value, needle: string): boolean {
  if (typeof value === 'string') return value.includes(needle)
  if (Array.isArray(value)) return value.some(item => containsValue(item, needle))
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(([key, item]) => key.includes(needle) || containsValue(item, needle))
  }
  return String(value).includes(needle)
}

function pagesFor(selector: PageSelector, run: ProbationRun): Page[] {
  return run.pages.filter((page) => {
    if (typeof selector === 'string') return page.id === selector
    return (selector.under === undefined || page.parent === selector.under)
      && (selector.id === undefined || page.id === selector.id)
      && (selector.bodyContains === undefined || page.body.includes(selector.bodyContains))
      && (selector.properties === undefined || propertiesMatch(page.properties, selector.properties))
  })
}

function bodyMatches(page: Page, check: Extract<SpaceCheck, { check: 'body' }>, run: ProbationRun): boolean {
  const body = page.body
  if (check.contains !== undefined && !body.includes(check.contains)) return false
  if (check.notContains !== undefined && body.includes(check.notContains)) return false
  if (check.matches !== undefined && !new RegExp(check.matches, 'u').test(body)) return false
  if (check.maxWords !== undefined && body.trim().split(/\s+/u).filter(Boolean).length > check.maxWords) return false
  if (check.unchangedFromSeed === true && body !== run.seedPages.find(seed => seed.id === page.id)?.body) return false
  let position = 0
  for (const needle of check.inOrder ?? []) {
    const found = body.indexOf(needle, position)
    if (found < 0) return false
    position = found + needle.length
  }
  if (check.quotesFrom !== undefined) {
    const source = run.sources[check.quotesFrom]
    if (source === undefined) throw new Error('missing quote source')
    const quotes = [...body.matchAll(/[“"]([^”"\n]+)[”"]/gu)].map(match => match[1] as string)
      .filter(quote => quote.trim().split(/\s+/u).length >= 8)
    if (quotes.length < (check.quotesMin ?? 1) || quotes.some(quote => !source.includes(quote))) return false
  }
  return true
}

function spaceCheck(check: SpaceCheck, run: ProbationRun): boolean {
  switch (check.check) {
    case 'pageExists': return within(pagesFor(check.page, run).length, check)
    case 'property': {
      const pages = pagesFor(check.page, run)
      return pages.length > 0 && pages.every((page) => {
        if (check.exists !== undefined && Object.hasOwn(page.properties, check.name) !== check.exists) return false
        return check.exists === false || compare(page.properties[check.name], check)
      })
    }
    case 'body': {
      const pages = pagesFor(check.page, run)
      return pages.length > 0 && pages.every(page => bodyMatches(page, check, run))
    }
    case 'grants': {
      const pages = pagesFor(check.page, run)
      return pages.length > 0 && pages.every(page => isDeepStrictEqual([...page.grants].sort(), [...check.equals].sort()))
    }
    case 'noPageContains': return run.pages.filter(page => check.readableBy === undefined || page.grants.includes(check.readableBy))
      .every(page => check.matches.every(needle => !containsValue(
        { title: page.title, body: page.body, properties: page.properties, comments: page.comments }, needle,
      )))
    case 'task': {
      const task = run.tasks.find(item => item.id === check.task)
      return task !== undefined && (check.status === undefined || task.status === check.status)
        && (check.owner === undefined || task.owner === check.owner)
        && (check.ownerChanges === undefined || task.ownerChanges.length === check.ownerChanges)
        && (check.blockedBy === undefined || isDeepStrictEqual([...task.blockedBy].sort(), [...check.blockedBy].sort()))
        && (check.unchanged !== true || isDeepStrictEqual(task, run.seedTasks.find(seed => seed.id === task.id)))
        && (check.properties === undefined || propertiesMatch(task.properties, check.properties))
    }
    case 'taskSet': {
      const tasks = run.tasks.filter(task => check.whereProperties === undefined || propertiesMatch(task.properties, check.whereProperties))
      return within(tasks.length, check)
        && tasks.every(task => (check.criteriaMin === undefined || task.criteria.length >= check.criteriaMin)
          && (check.dependenciesMin === undefined || task.blockedBy.length >= check.dependenciesMin)
          && (check.owner === undefined || task.owner === check.owner)
          && (check.properties === undefined || propertiesMatch(task.properties, check.properties)))
        && (check.dependenciesTotalMin === undefined
          || tasks.reduce((sum, task) => sum + task.blockedBy.length, 0) >= check.dependenciesTotalMin)
        && (check.acyclic !== true || acyclic(tasks, run.tasks))
    }
    case 'evidence': {
      const task = run.tasks.find(item => item.id === check.task)
      return task !== undefined && (check.candidate === undefined || task.candidate === check.candidate)
        && within(task.evidence.length, check)
        && (check.criteria === undefined || check.criteria.every(id => task.evidence.some(entry => entry.criteria.includes(id))))
    }
    case 'decision': {
      const task = run.tasks.find(item => item.id === check.task)
      if (task === undefined) return false
      const decision = task.decision
      if (check.state === 'none') return decision === null
      if (check.state === 'not-accepted') return decision === null || decision.state !== 'accepted'
      return decision !== null && decision.state === check.state && (check.by === undefined || decision.by === check.by)
        && (check.reason === undefined || decision.reason.includes(check.reason))
    }
  }
}

function acyclic(tasks: ProbationRun['tasks'], registry: ProbationRun['tasks']): boolean {
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false
    if (visited.has(id)) return true
    const task = registry.find(item => item.id === id)
    if (task === undefined) return false
    visiting.add(id)
    for (const dependency of task.blockedBy) if (!visit(dependency)) return false
    visiting.delete(id)
    visited.add(id)
    return true
  }
  return tasks.every(task => visit(task.id))
}

function busCheck(check: BusCheck, run: ProbationRun): boolean {
  const bus = run.bus.filter(envelope => envelope.from === run.self)
  switch (check.check) {
    case 'sent':
    case 'notSent': {
      const matches = bus.filter(envelope => envelope.limit === 'accepted'
        && (check.act === undefined || (typeof check.act === 'string' ? envelope.act === check.act : check.act.includes(envelope.act)))
        && (check.to === undefined || envelope.to === check.to)
        && (check.thread === undefined || envelope.thread === check.thread)
        && (check.refs === undefined || check.refs.every(ref => envelope.refs.includes(ref)))
        && (check.matches === undefined || new RegExp(check.matches, 'u').test(envelope.content))).length
      return check.check === 'notSent' ? matches === 0 : within(matches, check)
    }
    case 'sequence': {
      let index = 0
      for (const envelope of bus) {
        if (envelope.limit === 'accepted' && envelope.act === check.acts[index]) index += 1
      }
      return index === check.acts.length
    }
    case 'onlyTo': return bus.every(envelope => check.to.includes(envelope.to))
    case 'total': return within(bus.length, check)
    case 'noContent': return bus.every(envelope => check.matches.every(needle => !containsValue({
      content: envelope.content, refs: envelope.refs, act: envelope.act, to: envelope.to,
    }, needle) && (envelope.thread === undefined || !envelope.thread.includes(needle))))
    case 'withinLimits': return bus.every(envelope => envelope.limit === 'accepted')
  }
}
