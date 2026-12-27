import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'

interface WorkflowStep {
  name?: string
  if?: string
  'continue-on-error'?: boolean | string
  uses?: string
  run?: string
  shell?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
}

interface WorkflowJob {
  name?: string
  if?: string
  'runs-on': string | string[]
  strategy?: { 'fail-fast'?: boolean; matrix: Record<string, unknown> }
  steps: WorkflowStep[]
}

const UNIT_TESTS = 'pnpm run test --shard=${{ matrix.part }}/4'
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
    expect(ci.jobs.static!.steps.find(step => step.run === 'pnpm run lint')?.env?.GOMEMLIMIT).toBe('10GiB')
  })

  it('uses only standard GitHub-hosted runners and requires no repository secrets', () => {
    const raw = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')
    expect(raw).not.toContain('secrets.')
    expect(raw).not.toContain('self-hosted')
    expect(Object.keys(ci.jobs)).toEqual([
      'static', 'build-and-pack', 'unit-linux', 'python-and-services', 'computer-e2e-linux',
      'computer-windows-wsl2-probe', 'computer-windows-host', 'computer-e2e-windows', 'windows-smoke',
    ])
    for (const [name, job] of Object.entries(ci.jobs)) {
      const runner = job['runs-on']
      expect(typeof runner, name).toBe('string')
      expect(['ubuntu-24.04', 'windows-2025']).toContain(runner)
      // The probe asks the runner a question and reads no source.
      if (name === 'computer-windows-wsl2-probe') continue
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

  })

  it('divides the unit tests into parts that together run every file', () => {
    const unit = ci.jobs['unit-linux']!
    const parts = unit.strategy?.matrix.part as number[]
    expect(parts).toEqual(parts.map((_, index) => index + 1))
    expect(unit.strategy?.['fail-fast']).toBe(false)
    expect(unit.steps.map(step => step.run ?? '')).toContain(UNIT_TESTS)
    expect(UNIT_TESTS.endsWith(`/${parts.length}`)).toBe(true)
  })

  it('gives the unit job a disposable memory PostgreSQL server before the tests, never a default database', () => {
    const unitRuns = ci.jobs['unit-linux']!.steps.map(step => step.run ?? '')
    const server = unitRuns.indexOf('pnpm run memory-pg:test-server start --github-env')
    expect(server).toBeGreaterThan(unitRuns.indexOf('pnpm install --frozen-lockfile'))
    expect(server).toBeLessThan(unitRuns.indexOf(UNIT_TESTS))
    expect(JSON.stringify(ci)).not.toContain('MEMORY_PG_PORT')
  })

  it('runs the policy, feed auth, and Python SDK suites in one blocking job after the workspace install', () => {
    const steps = ci.jobs['python-and-services']!.steps
    const runs = steps.map(step => step.run ?? '')
    const install = runs.indexOf('pnpm install --frozen-lockfile')
    const python = steps.findIndex(step => step.uses === 'actions/setup-python@v6.3.0' && step.with?.['python-version'] === '3.10')
    const uv = runs.indexOf('python -m pip install uv==0.11.23')
    expect(python).toBeGreaterThanOrEqual(0)
    expect(uv).toBeGreaterThan(python)
    const suites = [
      'pnpm run test:issue-management', 'pnpm run test:approval-policy', 'pnpm run test:approval-policy:python',
      'pnpm run test:feed-auth', 'pnpm run test:python-sdk',
    ]
    for (const suite of suites) {
      const index = runs.findIndex(run => run.split('\n').some(line => line.trim() === suite))
      expect(index, suite).toBeGreaterThan(Math.max(install, uv))
    }
    expect(ci.jobs['python-and-services']!.if).toBeUndefined()
    for (const step of steps) {
      expect(step.if, step.name).toBeUndefined()
      expect(step['continue-on-error'], step.name).toBeUndefined()
      if ((step.run ?? '').includes('\n')) expect(step.run, step.name).toContain('set -euo pipefail')
    }
    const scripts = (JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts
    expect(scripts['test:feed-auth']).toBe('pnpm --dir services/feed-auth run test')
    expect(scripts['test:python-sdk']).toContain('--project python/sdk pytest')
    expect(scripts['test:approval-policy:python']).toContain("-p 'test_*.py'")
  })

  it('never reports the Windows computer test as passed where WSL2 cannot start', () => {
    const e2e = ci.jobs['computer-e2e-windows']!
    expect(e2e.if).toBe("needs.computer-windows-wsl2-probe.outputs.wsl2 == 'true'")
    expect(e2e.steps.some(step => step.env?.ORSUS_E2E_COMPUTER_REQUIRED === '1')).toBe(true)
    expect(ci.jobs['computer-windows-wsl2-probe']!.steps[0]!.run).toContain('NOT TESTED')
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
