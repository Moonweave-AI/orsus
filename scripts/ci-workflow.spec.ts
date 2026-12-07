import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'

interface WorkflowStep {
  name?: string
  uses?: string
  run?: string
  shell?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
}

interface WorkflowJob {
  name?: string
  'runs-on': string | string[]
  steps: WorkflowStep[]
}

const root = resolve(import.meta.dirname, '..')
const ci = yaml.load(readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')) as {
  name: string
  on: {
    pull_request?: unknown
    push?: { branches?: string[] }
    workflow_dispatch?: unknown
  }
  permissions: Record<string, string>
  concurrency: { group: string; 'cancel-in-progress': boolean }
  env: Record<string, string>
  jobs: Record<string, WorkflowJob>
}

describe('CI workflow', () => {
  it('runs on PRs, main pushes, and manual dispatch with least-privilege permissions and concurrency cancellation', () => {
    expect(ci.on).toHaveProperty('pull_request')
    expect(ci.on.push?.branches).toEqual(['main'])
    expect(ci.on).toHaveProperty('workflow_dispatch')
    expect(ci.permissions).toEqual({ contents: 'read' })
    expect(ci.concurrency).toEqual({
      group: '${{ github.workflow }}-${{ github.ref }}',
      'cancel-in-progress': true,
    })
    expect(ci.env.ORSUS_TELEMETRY_DISABLED).toBe('1')
    expect(ci.env.NODE_OPTIONS).toBeUndefined()
    const typecheckStep = ci.jobs.static!.steps.find(step => step.run === 'pnpm run typecheck')
    expect(typecheckStep?.env?.NODE_OPTIONS).toContain('--max-old-space-size=8192')
  })

  it('uses only standard GitHub-hosted runners and requires no repository secrets', () => {
    const raw = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')
    expect(raw).not.toContain('secrets.')
    expect(raw).not.toContain('self-hosted')
    expect(Object.keys(ci.jobs)).toEqual(['static', 'build-and-pack', 'unit-linux', 'windows-smoke'])
    for (const [name, job] of Object.entries(ci.jobs)) {
      const runner = job['runs-on']
      expect(typeof runner, name).toBe('string')
      expect(['ubuntu-24.04', 'windows-2025']).toContain(runner)
      expect(job.steps.some(step => step.uses === 'actions/checkout@v7.0.1')).toBe(true)
      expect(job.steps.some(step => step.uses === 'pnpm/action-setup@v5.0.0')).toBe(true)
      expect(job.steps.some(step => step.uses === 'actions/setup-node@v7.0.0' && step.with?.['node-version'] === '24')).toBe(true)
    }
  })

  it('covers typecheck, lint, docs, official artifact build, release verification, hygiene, and unit tests', () => {
    const staticRuns = ci.jobs.static!.steps.map(step => step.run ?? '')
    expect(staticRuns).toContain('pnpm run typecheck')
    expect(staticRuns).toContain('pnpm run lint')
    expect(staticRuns).toContain('pnpm run test:docs')

    const buildRuns = ci.jobs['build-and-pack']!.steps.map(step => step.run ?? '')
    expect(buildRuns).toContain('pnpm run build:artifacts --profile official')
    expect(buildRuns).toContain('pnpm run build:check')
    expect(buildRuns.some(run => run.includes('pnpm run release:verify --family orsus'))).toBe(true)
    expect(buildRuns.some(run => run.includes('pnpm run verify-package-dependencies'))).toBe(true)
    expect(buildRuns.some(run => run.includes('pnpm run verify-cordis-config'))).toBe(true)

    const unitRuns = ci.jobs['unit-linux']!.steps.map(step => step.run ?? '')
    expect(unitRuns).toContain('pnpm run test')
  })

  it('runs every Windows step under native pwsh', () => {
    const windows = ci.jobs['windows-smoke']!
    expect(windows['runs-on']).toBe('windows-2025')
    const runSteps = windows.steps.filter(step => typeof step.run === 'string')
    expect(runSteps.length).toBeGreaterThan(0)
    for (const step of runSteps) {
      expect(step.shell, step.name).toBe('pwsh')
    }
  })
})
