/** Keyless lifecycle through the shipped Web profile; failed temporary homes remain for diagnostics. */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

type Scenario = 'explicit' | 'automatic' | 'malformed-review' | 'no-decision-review' | 'blocked-review' | 'partial-stage' | 'changed-input' | 'fresh-start' | 'producer-max-tokens' | 'unchanged-plan' | 'scoped-planning' | 'task-planning'
async function scenario(mode: Scenario): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'cantilune-native-lifecycle-'))
  const workspace = join(home, 'chat-workspace')
  const hostWorkspace = join(home, 'host-workspace')
  let child: ReturnType<typeof spawn> | undefined
  let closed: Promise<void> | undefined
  let succeeded = false
  try {
    await Promise.all([mkdir(workspace), mkdir(hostWorkspace)])
    child = spawn(process.execPath, ['--import', import.meta.resolve('tsx/esm'),
      fileURLToPath(new URL('../../../../apps/cli/src/bin.ts', import.meta.url)), '--profile', 'web', '--patch',
      fileURLToPath(new URL('./fixtures/native-lifecycle.patch.yml', import.meta.url)), '--no-open', '--port', '0'], {
      cwd: hostWorkspace, env: { ...process.env, DSH_HOME: home, CANTILUNE_API_KEY: '',
        CANTILUNE_NATIVE_LIFECYCLE_CASE: mode,
        CANTILUNE_NATIVE_LIFECYCLE_WORKSPACE: workspace,
        TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url)) }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    closed = new Promise(resolve => child!.once('close', () => { resolve() }))
    let output = '', diagnostic = ''
    const summary = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error(`native lifecycle exceeded its deadline: ${diagnostic.slice(-2000)}`)) }, 75_000)
      child!.stdout!.on('data', (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-24_000)
        const failure = /NATIVE_LIFECYCLE_FAILURE (.+)\n/.exec(output)
        if (failure !== null) { clearTimeout(timer); reject(new Error(failure[1])); return }
        const result = /NATIVE_LIFECYCLE_RESULT (.+)\n/.exec(output)
        if (result !== null) {
          clearTimeout(timer)
          const value: unknown = JSON.parse(result[1]!)
          if (typeof value !== 'string') { reject(new Error('native lifecycle summary is not text')); return }
          resolve(value)
        }
      })
      child!.stderr!.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString()).slice(-4000) })
      child!.once('error', (error) => { clearTimeout(timer); reject(error) })
      child!.once('close', (code) => { clearTimeout(timer); reject(new Error(`native lifecycle exited ${String(code)}: ${diagnostic.slice(-2000)}`)) })
    })
    const expected = mode === 'explicit' ? 'native-lifecycle' : mode === 'automatic' ? 'native-auto-lifecycle' : `native-${mode}`
    await expect(summary).toMatchFileSnapshot(`./fixtures/${expected}.expected.md`)
    succeeded = true
  } finally {
    if (child !== undefined && closed !== undefined) {
      child.kill('SIGTERM')
      const force = setTimeout(() => child!.kill('SIGKILL'), 5000)
      await closed
      clearTimeout(force)
    }
    if (succeeded) await rm(home, { recursive: true, force: true })
    else process.stderr.write(`Native lifecycle diagnostic home (${mode}): ${home}\n`)
  }
}

it('retains independent review, rework, accepted prerequisites, and final project delivery through actual Sessions', {
  timeout: 90_000, retry: 0,
}, () => scenario('explicit'))

it('automatically reviews a submission and accepts milestones and final delivery without a GUI action or conversation start', {
  timeout: 90_000, retry: 0,
}, () => scenario('automatic'))

it('drafts a task through a confined native Session and applies only its human-selected steps', {
  timeout: 90_000, retry: 0,
}, () => scenario('task-planning'))

it.each(['malformed-review', 'no-decision-review'] as const)('recovers %s once in the exact admitted reviewer Session and commits a real decision', {
  timeout: 90_000, retry: 0,
}, mode => scenario(mode))

it('retains an already-admitted independent review when a sibling task exhausts the project attempt budget', {
  timeout: 90_000, retry: 0,
}, () => scenario('blocked-review'))

it('verifies an accepted mapped stage without executing other unfinished business tasks or declaring project delivery', {
  timeout: 90_000, retry: 0,
}, () => scenario('partial-stage'))

it('retains selected review inputs while the working project evolves and durably closes milestone and delivery', {
  timeout: 90_000, retry: 0,
}, () => scenario('changed-input'))

it('adopts a submitted candidate after historical attempts and permits bounded rework within a fresh project authorization', {
  timeout: 90_000, retry: 0,
}, () => scenario('fresh-start'))

it('continues a truncated producer in the same Session and attempt before independent project acceptance', {
  timeout: 90_000, retry: 0,
}, () => scenario('producer-max-tokens'))

it('retains the active formal plan when a Session submits and activates unchanged content', {
  timeout: 90_000, retry: 0,
}, () => scenario('unchanged-plan'))

it('persists scoped project planning tool results and waits for human adoption', {
  timeout: 90_000, retry: 0,
}, () => scenario('scoped-planning'))
