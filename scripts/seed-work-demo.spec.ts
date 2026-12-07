/** The work demo seed refuses the default home and fills an isolated one through the real actions. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { homeFromArgs, seed, seedSteps } from './seed-work-demo.ts'

let home: string | undefined
afterEach(async () => { if (home !== undefined) await rm(home, { recursive: true, force: true }); home = undefined })

describe('seed-work-demo', () => {
  it('requires an isolated --home and refuses the default home', () => {
    expect(() => homeFromArgs([])).toThrow('--home')
    expect(() => homeFromArgs(['--home', ''])).toThrow('--home')
    expect(() => homeFromArgs(['--home', '/tmp/default/.cantilune'], '/tmp/default/.cantilune')).toThrow('default home')
    expect(homeFromArgs(['--home', '/tmp/work-demo'], '/tmp/default/.cantilune')).toBe('/tmp/work-demo')
  })

  it('orders projects before their tasks and shifts days from today', () => {
    const steps = seedSteps(100)
    expect(steps[0]?.name).toBe('label.create')
    expect(steps.findIndex(step => step.name === 'createProject')).toBeGreaterThan(steps.findLastIndex(step => step.name === 'label.create'))
    expect(steps.findIndex(step => step.name === 'createTask')).toBeGreaterThan(steps.findIndex(step => step.name === 'createProject'))
    expect(steps.some(step => step.name === 'createTask' && step.input.due === null)).toBe(true)
    expect(steps.find(step => step.name === 'createMilestone')?.input.at).toBeGreaterThan(100 - 60)
    expect(steps.at(-1)?.name).toBe('createBlock')
  })

  it('writes the rows into the home', async () => {
    home = await mkdtemp(join(tmpdir(), 'seed-work-'))
    const count = seedSteps(1).length
    expect(await seed(home, 86_400_000)).toBe(count)
    expect(await readFile(join(home, 'storages', 'workspace_work.json'), 'utf8')).toContain('Fix login timeout after idle')
  })
})
