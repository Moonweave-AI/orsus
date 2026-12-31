import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'

interface WorkflowStep {
  id?: string
  name?: string
  if?: string
  uses?: string
  run?: string
  env?: Record<string, string>
  shell?: string
  with?: Record<string, unknown>
  'continue-on-error'?: boolean
}

interface WorkflowJob {
  env?: Record<string, string>
  name?: string
  if?: string
  needs?: string | string[]
  'runs-on': string | string[]
  permissions?: Record<string, string>
  outputs?: Record<string, string>
  strategy?: {
    'fail-fast'?: boolean
    matrix?: {
      include?: string | Array<{
        id: string
        runs_on: string
        script: string
        target_dir: string
        platform: string
        os_label: string
        arch: string
      }>
    }
  }
  steps: WorkflowStep[]
}

const workflow = yaml.load(
  readFileSync(resolve(import.meta.dirname, '../.github/workflows/release-desktop.yml'), 'utf8'),
) as {
  name: string
  on: {
    push?: { tags?: string[] }
    workflow_dispatch?: { inputs?: Record<string, unknown> }
  }
  permissions: Record<string, string>
  concurrency: { group: string; 'cancel-in-progress': boolean }
  env: Record<string, string>
  jobs: Record<string, WorkflowJob>
}

/** GitHub's machine when the switch asks for it, otherwise the self-hosted Linux runner. */
const LINUX = '${{ fromJSON((inputs.runners || vars.ORSUS_RUNNERS || contains(github.event.head_commit.message, \'Release-Runners=github\') && \'github\') == \'github\' && \'"ubuntu-24.04"\' || \'["self-hosted","linux-x64"]\') }}'

/** Run the planning step for a tagged commit with this message and no earlier run to reuse; return the machine of each target. */
function plannedMachines(runners: string, message = ''): Record<string, string | string[]> {
  const step = workflow.jobs.preflight!.steps.find(({ id }) => id === 'plan')
  const code = /node -e '\n([\s\S]*)\n'/u.exec(step?.run ?? '')?.[1]
  if (code === undefined) throw new Error('The planning step has no script')
  const directory = mkdtempSync(join(tmpdir(), 'release-plan-'))
  try {
    const output = join(directory, 'output')
    writeFileSync(output, '')
    execFileSync(process.execPath, ['-e', code], {
      stdio: 'pipe', env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, INPUT_REBUILD_TARGETS: 'all', ORSUS_RUNNERS: runners, TAGGED_COMMIT_MESSAGE: message },
    })
    const matrix = /^matrix=(.*)$/mu.exec(readFileSync(output, 'utf8'))?.[1]
    if (matrix === undefined) throw new Error('The plan has no matrix')
    const targets = JSON.parse(matrix) as Array<{ id: string; runs_on: string | string[] }>
    return Object.fromEntries(targets.map(target => [target.id, target.runs_on]))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

describe('release-desktop workflow', () => {
  it('builds on the self-hosted runners unless the switch names GitHub or single targets', () => {
    const hosted = {
      'macos-arm64': 'macos-15', 'macos-x64': 'macos-15-intel', 'windows-x64': 'windows-2025', 'windows-arm64': 'windows-11-arm',
      'linux-x64': 'ubuntu-24.04', 'linux-arm64': 'ubuntu-24.04-arm',
    }
    const own = {
      'macos-arm64': ['self-hosted', 'macos-arm64'], 'macos-x64': ['self-hosted', 'macos-x64'],
      'windows-x64': ['self-hosted', 'windows-x64'], 'windows-arm64': 'windows-11-arm',
      'linux-x64': ['self-hosted', 'linux-x64'], 'linux-arm64': ['self-hosted', 'linux-arm64'],
    }
    expect(plannedMachines('self-hosted')).toEqual(own)
    expect(plannedMachines('github')).toEqual(hosted)
    expect(plannedMachines('linux-arm64, macos-x64')).toEqual({ ...own, 'linux-arm64': 'ubuntu-24.04-arm', 'macos-x64': 'macos-15-intel' })
    expect(() => plannedMachines('windows')).toThrow('Unknown runners: windows')
    const message = (targets: string) => `ci: a release\n\nRelease-Runners=github\nRelease-Self-Hosted=${targets}\n\nCo-Authored-By: Someone`
    expect(plannedMachines('github', message('macos-arm64'))).toEqual({ ...hosted, 'macos-arm64': own['macos-arm64'] })
    expect(plannedMachines('github', message('linux-x64, macos-arm64'))).toEqual({ ...hosted, 'linux-x64': own['linux-x64'], 'macos-arm64': own['macos-arm64'] })
    expect(() => plannedMachines('github', message('windows-arm64'))).toThrow('No self-hosted runner for: windows-arm64')
    expect(workflow.env.ORSUS_RUNNERS).toBe("${{ inputs.runners || vars.ORSUS_RUNNERS || contains(github.event.head_commit.message, 'Release-Runners=github') && 'github' || 'self-hosted' }}")
    for (const name of ['preflight', 'computer-image-pin', 'release']) expect(workflow.jobs[name]!['runs-on'], name).toBe(LINUX)
  })

  it('leaves settings, tools and caches of a self-hosted machine alone', () => {
    const steps = workflow.jobs.build!.steps
    const named = (name: string) => steps.find(step => step.name === name)
    expect(named('Enable Windows Developer Mode (symlink support)')?.run).toMatch(/self-hosted'\) \{[\s\S]*exit 0\n\s*\}\n\s*reg add/u)
    expect(named('Ensure Windows x86 C++ build tools and precompile NSIS helper')?.run).toMatch(/self-hosted'\) \{\n\s*throw [\s\S]*--quiet/u)
    expect(named('Cache macOS Rust crates and messages build')?.if).toContain("runner.environment == 'github-hosted'")
    expect(workflow.jobs.build!.env?.ORSUS_BUILD_TIME_SCALE).toBe("${{ matrix.id == 'linux-arm64' && matrix.runs_on != 'ubuntu-24.04-arm' && '10' "
      + "|| matrix.id == 'macos-x64' && matrix.runs_on != 'macos-15-intel' && '4' || '1' }}")
    expect(named('Package macOS Desktop')?.run).toMatch(/'self-hosted' \][\s\S]*CFFIXED_USER_HOME="\$RUNNER_TEMP\/build-home"[\s\S]*:unsigned/u)
    for (const step of Object.values(workflow.jobs).flatMap(job => job.steps)) {
      if (step.uses?.startsWith('actions/setup-node@') && step.with?.cache !== undefined) {
        expect(step.with.cache).toBe("${{ runner.environment == 'github-hosted' && 'pnpm' || '' }}")
      }
      if (step.run?.includes('sudo rm -rf')) expect(step.if).toBe("runner.environment == 'github-hosted'")
      if (step.run?.includes('rustup')) expect(step.run).toContain('RUSTUP_HOME')
    }
  })

  it('triggers on SemVer tags and manual dispatch with least-privilege default permissions', () => {
    expect(workflow.on.push?.tags).toEqual(['v[0-9]*'])
    expect(workflow.on.workflow_dispatch?.inputs).toMatchObject({
      tag: { required: false, type: 'string' },
    })
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(workflow.concurrency).toEqual({
      group: 'release-desktop-${{ inputs.tag || github.ref_name }}',
      'cancel-in-progress': false,
    })
    expect(workflow.env.NODE_OPTIONS).toContain('--max-old-space-size=8192')
  })

  it('verifies tag-to-manifest version alignment and builds shared core artifacts once in preflight', () => {
    const preflight = workflow.jobs.preflight
    expect(preflight).toBeDefined()
    expect(preflight!.permissions).toEqual({ contents: 'read', actions: 'write' })
    for (const step of preflight!.steps) {
      expect(step.run ?? '').not.toContain('${{ inputs.')
    }
    const verifyStep = preflight!.steps.find(step => step.id === 'version')
    expect(verifyStep?.run).toContain('package.json')
    expect(verifyStep?.run).toContain('apps/desktop/package.json')
    expect(verifyStep?.run).toContain('prerelease=true')

    const coreBuildStep = preflight!.steps.find(step => step.run?.includes('build:artifacts --profile official'))
    expect(coreBuildStep?.run).toContain('release:pack --family orsus --out "$PWD/dist/packed-orsus"')
    expect(coreBuildStep?.run).toContain('pnpm --dir apps/desktop-host pack --pack-destination "$PWD/dist/packed-orsus"')
    expect(coreBuildStep?.run).toContain('pnpm --dir native/system/packages/entry pack --pack-destination "$PWD/dist/packed-landlock"')
    expect(coreBuildStep?.run).toContain('core-build-archive.mjs pack')
    const uploadStep = preflight!.steps.find(step => step.uses === 'actions/upload-artifact@v7.0.1')
    expect(uploadStep?.with?.name).toBe('orsus-core-build')
  })

  it('fans out across all 6 native platform targets using incremental reuse, prebuilt core, fast smoke, and native pwsh on Windows', () => {
    const preflight = workflow.jobs.preflight!
    expect(preflight.outputs).toMatchObject({
      reuse_core: '${{ steps.plan.outputs.reuse_core }}',
      core_run_id: '${{ steps.plan.outputs.core_run_id }}',
      reuse_run_id: '${{ steps.plan.outputs.reuse_run_id }}',
      has_builds: '${{ steps.plan.outputs.has_builds }}',
      matrix: '${{ steps.plan.outputs.matrix }}',
    })
    const planStep = preflight.steps.find(step => step.id === 'plan')
    for (const [id, runsOn, script] of [
      ['macos-arm64', 'macos-15', 'package:desktop:mac:arm64'],
      ['macos-x64', 'macos-15-intel', 'package:desktop:mac:x64'],
      ['windows-x64', 'windows-2025', 'package:desktop:win:x64'],
      ['windows-arm64', 'windows-11-arm', 'package:desktop:win:arm64'],
      ['linux-x64', 'ubuntu-24.04', 'package:desktop:linux:x64'],
      ['linux-arm64', 'ubuntu-24.04-arm', 'package:desktop:linux:arm64'],
    ]) {
      expect(planStep?.run).toContain(`id: "${id}"`)
      expect(planStep?.run).toContain(`runs_on: "${runsOn}"`)
      expect(planStep?.run).toContain(`script: "${script}"`)
    }

    const build = workflow.jobs.build
    expect(build).toBeDefined()
    expect(build!.needs).toEqual(['preflight', 'computer-image-pin'])
    expect(build!.permissions).toEqual({ contents: 'read', actions: 'read' })
    expect(build!.strategy?.['fail-fast']).toBe(false)
    expect(build!.strategy?.matrix?.include).toBe('${{ fromJSON(needs.preflight.outputs.matrix) }}')
    const checkout = build!.steps.find(step => step.uses === 'actions/checkout@v7.0.1')
    expect(checkout?.with).toMatchObject({ 'persist-credentials': false, clean: true })
    expect(build!.steps.some(step => step.uses === 'pnpm/action-setup@v5.0.0')).toBe(true)
    expect(build!.steps.some(step => step.uses === 'actions/setup-node@v7.0.0' && step.with?.['node-version'] === '24')).toBe(true)
    expect(build!.steps.some(step => step.uses === 'actions/download-artifact@v8.0.1' && step.with?.name === 'orsus-core-build')).toBe(true)
    expect(build!.steps.some(step => step.uses === 'actions/download-artifact@v8.0.1' && step.with?.['run-id'] === '${{ needs.preflight.outputs.core_run_id }}')).toBe(true)
    expect(build!.steps.some(step => step.uses === 'actions/upload-artifact@v7.0.1')).toBe(true)

    for (const step of build!.steps) {
      if (typeof step.run === 'string' && step.if?.includes("runner.os == 'Windows'")) {
        expect(step.shell, step.name).toBe('pwsh')
      }
      if (typeof step.run === 'string' && step.if?.includes("matrix.platform == 'win32'")) {
        expect(step.shell, step.name).toBe('pwsh')
      }
      if (typeof step.run === 'string' && step.if === undefined) {
        expect(step.shell, step.name).not.toBe('bash')
      }
    }

    const macStep = build!.steps.find(step => step.name === 'Package macOS Desktop')
    expect(macStep?.run).toContain('--skip-notarization')
    expect(macStep?.run).toContain(':unsigned')
    expect(macStep?.run).toContain('--prebuilt-core --fast-smoke')
    const winStep = build!.steps.find(step => step.name === 'Package Windows Desktop')
    expect(winStep?.run).toContain(':unsigned')
    expect(winStep?.run).toContain('--prebuilt-core --fast-smoke')
    const windowStep = build!.steps.find(step => step.name === 'Check that the packaged app shows its window (Windows)')
    expect(windowStep?.if).toBe("runner.os == 'Windows'")
    expect(windowStep?.run).toContain('smoke-packaged-window.mjs --target-dir')
    expect(windowStep?.['continue-on-error']).toBeUndefined()
    const linuxStep = build!.steps.find(step => step.name === 'Package Linux Desktop')
    expect(linuxStep?.run).toContain(':unsigned')
    expect(linuxStep?.run).toContain('--prebuilt-core --fast-smoke')
  })

  it('keeps window titles and user names of the packaged screen check out of the release log', () => {
    const script = readFileSync(new URL('../apps/desktop/scripts/smoke-packaged-window.mjs', import.meta.url), 'utf8')
    expect(script).not.toContain('step.detail')
    expect(script).toContain('withoutUser(load?.detail)')
  })

  it('clears older runs but lets a check of the default branch that still runs finish', async () => {
    const step = workflow.jobs.preflight!.steps.find(({ name }) => name === 'Cancel and delete superseded workflow runs')
    const code = /node -e '\n([\s\S]*)\n'/u.exec(step?.run ?? '')?.[1]
    if (code === undefined) throw new Error('The clean-up step has no script')
    const run = (id: number, values: object) => ({
      id, name: 'CI', event: 'push', head_branch: 'main', head_sha: 'older', status: 'in_progress', conclusion: null, ...values,
    })
    const runs = [
      run(1, {}),
      run(2, { head_branch: 'update', event: 'pull_request' }),
      run(3, { status: 'completed', conclusion: 'failure' }),
      run(4, { name: 'Release Desktop', head_branch: 'v0.0.1' }),
      run(5, { name: 'Release Desktop', status: 'completed', conclusion: 'success' }),
    ]
    const changed: string[] = []
    const reply = (body: object) => ({ ok: true, status: 200, json: async () => body })
    await new Promise<void>((done, fail) => {
      runInNewContext(code, {
        process: { env: { GITHUB_REPOSITORY: 'owner/name', CURRENT_RUN_ID: '9', COMMIT_SHA: 'tagged', DEFAULT_BRANCH: 'main' } },
        setTimeout: (next: () => void) => { next() },
        console: { log: () => { done() }, warn: (_text: string, error: Error) => { fail(error) } },
        fetch: async (url: string, { method }: { method?: string }) => {
          const path = url.split('/actions/runs')[1] ?? ''
          if (method !== undefined) changed.push(`${method} ${path}`)
          return reply(path.startsWith('?') ? { workflow_runs: runs } : { status: 'completed' })
        },
      })
    })
    expect(changed.sort()).toEqual(['DELETE /2', 'DELETE /3', 'DELETE /4', 'POST /2/cancel', 'POST /4/cancel'])
    expect(step?.env?.DEFAULT_BRANCH).toBe('${{ github.event.repository.default_branch }}')
  })

  it('verifies every release asset, writes SHA256SUMS.txt, and publishes prereleases with scoped permissions', () => {
    const release = workflow.jobs.release
    expect(release).toBeDefined()
    expect(release!.needs).toEqual(['preflight', 'computer-image-pin', 'build'])
    expect(release!.permissions).toEqual({
      contents: 'write',
      actions: 'write',
      'id-token': 'write',
      attestations: 'write',
    })
    expect(release!.steps.some(step => step.uses === 'actions/download-artifact@v8.0.1')).toBe(true)
    const verifyStep = release!.steps.find(step => step.name === 'Verify all release assets exist')
    const expectedAssets = [
      'macos-arm64.dmg', 'macos-arm64.zip',
      'macos-x64.dmg', 'macos-x64.zip',
      'windows-x64.exe', 'windows-x64.zip',
      'windows-arm64.exe', 'windows-arm64.zip',
      'linux-x64.AppImage', 'linux-x64.deb', 'linux-x64.tar.gz',
      'linux-arm64.AppImage', 'linux-arm64.deb', 'linux-arm64.tar.gz',
      'computer-linux-amd64.tar.gz', 'computer-linux-arm64.tar.gz',
    ]
    for (const suffix of expectedAssets) {
      expect(verifyStep?.run).toContain(`orsus-\${VERSION}-${suffix}`)
    }
    const shaStep = release!.steps.find(step => step.run?.includes('SHA256SUMS.txt'))
    expect(shaStep?.run).toContain('sha256sum orsus-* computer-image.json | sort -k2 > SHA256SUMS.txt')
    expect(verifyStep?.run).toContain('"computer-image.json"')
    // The pin job's artifacts are what packaging and publishing read.
    const uploads = workflow.jobs['computer-image-pin']!.steps.map(step => step.with?.name)
    expect(uploads).toContain('orsus-computer-image')
    expect(uploads).toContain('orsus-computer-image-pin')
    const attestStep = release!.steps.find(step => step.uses?.startsWith('actions/attest-build-'))
    expect(attestStep?.['continue-on-error']).toBe(true)
    const notesStep = release!.steps.find(step => step.name === 'Generate RELEASE_NOTES.md')
    expect(notesStep?.run).toContain('source/.github/release-notes/${tag}.md')
    expect(release!.steps.findIndex(step => step.uses?.startsWith('actions/checkout@'))).toBeLessThan(release!.steps.indexOf(notesStep!))
    const publishStep = release!.steps.find(step => step.name === 'Publish GitHub Release')
    expect(publishStep?.run).toContain('--prerelease')
    expect(publishStep?.run).toContain('--draft=false')
    expect(publishStep?.run).toContain('gh release')
    expect(publishStep?.run).toContain('--repo "$GITHUB_REPOSITORY"')
  })
})
