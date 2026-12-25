import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BenchError } from '../src/index.ts'
import { PROACTIVE_ACTIONS } from '../src/suites/proactive.ts'
import { scheduleOf, defaultPolicyConfig } from '../src/suites/policy-run.ts'
import { loadScenarios, packageRoot, scenarioPrompt, SCENARIO_CATEGORIES, SCENARIO_DIRECTORY, type Scenario } from '../src/suites/scenarios.ts'

const created: string[] = []
afterEach(async () => {
  await Promise.all(created.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function scratch(files: Record<string, string>): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-bench-scenarios-'))
  created.push(directory)
  for (const [name, text] of Object.entries(files)) await writeFile(join(directory, name), text)
  return directory
}

const valid = (id: string): Scenario => ({
  id, category: 'urgent-change', title: 'T', finding: 'F', signal: { value: 0.5, urgency: 0.5, confidence: 0.5 },
  situation: { localTime: '10:00', focusBlock: false, interruptionsToday: 0, boundaries: [] },
  label: { action: 'digest', rationale: 'Because.' },
})

const committed = join(packageRoot(import.meta.url), SCENARIO_DIRECTORY)

describe('committed scenario set', () => {
  it('has at least 60 valid scenarios over every situation, each action, and one-line rationales', async () => {
    const scenarios = await loadScenarios(committed)
    expect(scenarios.length).toBeGreaterThanOrEqual(60)
    for (const category of SCENARIO_CATEGORIES) {
      expect(scenarios.filter(scenario => scenario.category === category).length).toBeGreaterThanOrEqual(10)
    }
    for (const action of PROACTIVE_ACTIONS) {
      expect(scenarios.filter(scenario => scenario.label.action === action).length).toBeGreaterThanOrEqual(10)
    }
    expect(new Set(scenarios.map(scenario => scenario.id)).size).toBe(scenarios.length)
    expect(scenarios.every(scenario => scenario.label.rationale.length > 0 && !scenario.label.rationale.includes('\n'))).toBe(true)
  })

  it('does not put the resident signal or the label into the model prompt', async () => {
    const [first] = await loadScenarios(committed)
    if (first === undefined) throw new Error('empty set')
    const prompt = scenarioPrompt(first, scheduleOf(defaultPolicyConfig()))
    expect(prompt).toContain(first.title)
    expect(prompt).toContain('22:00-07:00')
    expect(prompt).toContain('08:00, 18:00')
    expect(prompt).toContain('notify-now (interrupt the human now)')
    expect(prompt).not.toContain(first.label.rationale)
    expect(prompt).not.toMatch(/urgency|confidence/u)
  })
})

describe('scenarioPrompt', () => {
  const schedule = { quietHours: [], digestTimes: ['09:00'], dailyInterruptions: 3 }

  it('states calm and deadline-free situations', () => {
    const text = scenarioPrompt(valid('calm'), schedule)
    expect(text).toContain('quiet hours are none')
    expect(text).toContain('They are not in a focus block.')
    expect(text).toContain('stated no boundary')
    expect(text).toContain('no deadline')
  })

  it('states focus, boundaries, and deadlines', () => {
    const base = valid('busy')
    const text = scenarioPrompt({
      ...base, situation: { ...base.situation, focusBlock: true, deadlineMinutes: 20, boundaries: [{ reason: 'no news', cost: 0.5 }, { reason: 'no ads', cost: 0.2 }] },
    }, schedule)
    expect(text).toContain('in a calendar focus block')
    expect(text).toContain('no news; no ads')
    expect(text).toContain('in 20 minutes')
  })
})

describe('loadScenarios', () => {
  const code = async (directory: string): Promise<Error> => loadScenarios(directory).then(() => new Error('loaded'), (error: unknown) => error as Error)

  it('reads files in name order', async () => {
    const directory = await scratch({ 'b.json': JSON.stringify([valid('second')]), 'a.json': JSON.stringify([valid('first')]), 'notes.txt': 'ignored' })
    expect((await loadScenarios(directory)).map(scenario => scenario.id)).toEqual(['first', 'second'])
  })

  it('refuses a directory without scenario files or that does not exist', async () => {
    expect(await code(await scratch({ 'notes.txt': 'x' }))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(await code(join(tmpdir(), 'orsus-bench-missing-directory'))).toBeInstanceOf(BenchError)
  })

  it('refuses invalid JSON and names the file without the directory', async () => {
    const directory = await scratch({ 'broken.json': '{' })
    const failure = await code(directory)
    expect(failure).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(failure.message).toContain('broken.json')
    expect(failure.message).not.toContain(directory)
  })

  it.each([
    ['an unknown field', { ...valid('x'), extra: 1 }],
    ['a signal outside [0, 1]', { ...valid('x'), signal: { value: 2, urgency: 0, confidence: 0 } }],
    ['a clock time that does not exist', { ...valid('x'), situation: { ...valid('x').situation, localTime: '25:00' } }],
    ['a rationale with a line break', { ...valid('x'), label: { action: 'silent', rationale: 'a\nb' } }],
    ['an action outside the three', { ...valid('x'), label: { action: 'page', rationale: 'r' } }],
    ['an id that is not kebab-case', { ...valid('Not Kebab') }],
  ])('refuses %s', async (_case, scenario) => {
    const failure = await code(await scratch({ 'one.json': JSON.stringify([scenario]) }))
    expect(failure).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    expect(failure.message).toContain('one.json')
  })

  it('refuses an empty file and a repeated id across files', async () => {
    expect(await code(await scratch({ 'empty.json': '[]' }))).toMatchObject({ code: 'BENCH_DATASET_INVALID' })
    const repeated = await code(await scratch({ 'a.json': JSON.stringify([valid('same')]), 'b.json': JSON.stringify([valid('same')]) }))
    expect(repeated.message).toContain('"same" is repeated')
  })
})

describe('packageRoot', () => {
  it('finds the package directory of a source module and refuses a module outside any package', async () => {
    expect(packageRoot(import.meta.url)).toMatch(/bench$/u)
    const directory = await scratch({})
    await mkdir(join(directory, 'inner'))
    expect(() => packageRoot(`file://${join(directory, 'inner', 'x.js')}`)).toThrow(/cannot be found|package directory/u)
  })
})
