/**
 * Google Colab through the official command line tool, against a stand-in that plays `uv`, `tar`, and `colab`. Nothing
 * here reaches Google, GitHub, or PyPI, and no program is started.
 */

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { brandString } from '@moonweaveai/orsus-brand'
import type { AppContext, AppDefinition, ConnectionId } from '@moonweaveai/orsus-experimental-integrations/types'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { colabLayout, ColabTool, classifyColabOutput, type ColabSubprocess, type ColabToolOptions } from '../src/apps/colab-tool.ts'
import {
  colabRuntimeName, createColabApp, parseColabSessions, parseColabUsage, stopColabRuntimes,
} from '../src/apps/colab.ts'
import { apply } from '../src/index.ts'
import { run } from './support/app-server.ts'

const PAGE = 'https://accounts.google.com/o/oauth2/auth?response_type=code&state=s'
const ARCHIVE = Buffer.from('uv-archive')
const ASSETS = {
  'linux-x64': { file: 'uv.tar.gz', sha256: createHash('sha256').update(ARCHIVE).digest('hex'), binary: 'uv-linux/uv' },
}

interface Spawned {
  readonly argv: readonly string[]
  readonly env: NodeJS.ProcessEnv
  readonly stdin: string | undefined
}

/** A stand-in for the programs and for what Colab keeps on Google's side. */
class Stand {
  readonly spawned: Spawned[] = []
  readonly runtimes = new Map<string, { name: string; hardware: string }>()
  balance = 12.5
  /** Sign-ins Google still accepts, by the code that made them. */
  revoked = false
  fail: { venv?: string; install?: string; colab?: Partial<Record<string, string>> } = {}
  /** `exec` never finishes, as a long training job. */
  busy = false

  readonly subprocess: ColabSubprocess = {
    spawn: (spec) => {
      const stdin = new PassThrough()
      const stderr = new PassThrough()
      const out = { stdout: '', stderr: '' }
      const done = Promise.withResolvers<{ exitCode: number | null }>()
      let over = false
      const end = (exitCode: number | null, stdout = '', errors = ''): void => {
        if (over) return
        over = true
        out.stdout += stdout
        out.stderr += errors
        stderr.end(errors)
        done.resolve({ exitCode })
      }
      const fed = typeof spec.stdio.stdin === 'object' ? spec.stdio.stdin.data : undefined
      this.spawned.push({ argv: spec.argv, env: spec.env ?? {}, stdin: fed })
      spec.signal?.addEventListener('abort', () => { end(null) }, { once: true })
      void this.play(spec, stdin, stderr, end, fed)
      return {
        stdin,
        stderr,
        collected: {
          stdout: { readFrom: () => ({ text: out.stdout }) },
          stderr: { readFrom: () => ({ text: out.stderr }) },
        },
        done: done.promise,
        terminate: () => { end(null) },
      }
    },
  }

  /** Arguments of every `colab` command so far. */
  commands(): string[] {
    return this.spawned.filter(item => item.argv[2] === 'colab_cli.cli').map(item => item.argv.slice(3).join(' '))
  }

  private usage(): string {
    return `Current balance: ${this.balance.toFixed(2)} compute units\nUsage rate: 1.96/hr\nActive assignments: ${this.runtimes.size}\n`
  }

  private async play(
    spec: Parameters<ColabSubprocess['spawn']>[0], stdin: PassThrough, stderr: PassThrough,
    end: (exitCode: number, stdout?: string, errors?: string) => void, fed: string | undefined,
  ): Promise<void> {
    const [program = '', first = '', ...rest] = spec.argv
    if (program === 'tar') {
      await mkdir(join(spec.cwd, 'uv-linux'), { recursive: true })
      await writeFile(join(spec.cwd, 'uv-linux', 'uv'), '')
      end(0)
      return
    }
    if (program.endsWith('uv')) {
      if (first === 'venv') {
        if (this.fail.venv !== undefined) { end(1, '', this.fail.venv); return }
        await mkdir(rest.at(-1) ?? '', { recursive: true })
        end(0)
        return
      }
      if (this.fail.install !== undefined) { end(1, '', this.fail.install); return }
      end(0)
      return
    }
    const [command = '', ...args] = rest.slice(1)
    const home = spec.env?.['HOME'] ?? ''
    const failure = this.fail.colab?.[command]
    if (failure !== undefined) { end(1, '', failure); return }
    if (!existsSync(join(home, 'data')) || this.revoked) {
      const asks = `\nTo authorize colab-cli, visit this URL in any browser:\n\n  ${PAGE}\n\n`
      if (spec.stdio.stdin !== 'pipe') { end(1, '', `${asks}EOF when reading a line`); return }
      stderr.write(asks)
      const code = await new Promise<string>((resolve) => { stdin.once('data', (chunk: Buffer) => { resolve(chunk.toString().trim()) }) })
      if (code === 'refused') { end(1, '', 'failed to fetch compute-unit info: 403 Client Error: Forbidden'); return }
      if (code !== 'good') { end(1, '', 'failed to fetch compute-unit info: (invalid_grant) Bad Request'); return }
      this.revoked = false
      await mkdir(join(home, 'data'), { recursive: true })
      await writeFile(join(home, 'data', 'token'), 'secret-refresh-token')
      if (command === 'usage') {
        end(0, `Enter the authorization code: ${this.usage()}`)
        return
      }
    }
    const flag = (name: string): string | undefined => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
    const session = flag('-s') ?? ''
    const records = join(home, '.config', 'colab-cli', 'sessions.json')
    const known = async (): Promise<Record<string, unknown>> => existsSync(records)
      ? JSON.parse(await readFile(records, 'utf8')) as Record<string, unknown>
      : {}
    if (command === 'usage') {
      end(0, this.usage())
    } else if (command === 'new') {
      const hardware = flag('--gpu') ?? flag('--tpu') ?? 'CPU'
      if (hardware !== 'CPU' && this.balance <= 0) { end(1, '', '[colab] Allocation refused (precondition failed).'); return }
      this.runtimes.set(session, { name: session, hardware })
      await writeFile(records, JSON.stringify({ ...await known(), [session]: {} }))
      end(0, `[colab] Creating session '${session}'...\n[colab] Session READY.\n`)
    } else if (command === 'sessions') {
      const lines = [...this.runtimes.values()].map(item =>
        `[${item.name}] gpu-${item.name} | Hardware: ${item.hardware} | Shape: Standard | Variant: GPU`)
      end(0, lines.length === 0 ? '[colab] No active sessions found on server.\n' : `${lines.join('\n')}\n`)
    } else if (command === 'stop') {
      if (!this.runtimes.delete(session)) { end(1, '', `[colab] Session '${session}' not found.`); return }
      const left = Object.entries(await known()).filter(([name]) => name !== session)
      await writeFile(records, JSON.stringify(Object.fromEntries(left)))
      end(0, '[colab] Session terminated.\n')
    } else if (command === 'exec') {
      if (this.busy) return
      end(0, `ran ${fed ?? ''}\n`)
    } else {
      end(2, '', 'No such command')
    }
  }
}

async function scratch(name = 'Orsus 数据 目录 '): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), name))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  return home
}

function toolFor(stand: Stand, home: string, options: Partial<ColabToolOptions> = {}): ColabTool {
  const tool = new ColabTool({
    subprocess: () => stand.subprocess,
    home,
    platform: 'linux',
    arch: 'x64',
    uvAssets: ASSETS,
    fetch: () => Promise.resolve(new Response(ARCHIVE)),
    ...options,
  })
  onTestFinished(() => { tool.dispose() })
  return tool
}

function context(values: Readonly<Record<string, string>> = {}, signal = new AbortController().signal): AppContext {
  const refuse = (): never => { throw new Error('Colab has no web address for requests') }
  return {
    connection: { id: brandString<ConnectionId>('c-1'), baseUrl: 'https://colab.research.google.com', account: '' },
    http: { send: refuse, json: refuse, list: refuse },
    signal,
    maxItems: 50,
    secret: key => values[key],
  }
}

async function failureOf(work: Promise<unknown>): Promise<string> {
  return work.then(() => 'no failure', (error: unknown) => error instanceof Error ? error.message : String(error))
}

/** Press Connect Colab, then give the code of the page. */
async function signIn(app: AppDefinition, code = 'good'): Promise<string> {
  const asked = await failureOf(app.check(context()))
  const flow = /^\[ORSUS_COLAB_SIGN_IN\] flow=(\S+) url=(\S+)$/.exec(asked)?.[1] ?? ''
  expect(asked).toContain(PAGE)
  return flow === '' ? asked : failureOf(app.check(context({ flow, code })))
}

afterEach(() => { vi.useRealTimers() })

describe('Google Colab sign-in', () => {
  it('installs the hash-pinned tool once, shows Google\'s page, and stores the sign-in in a private folder', async () => {
    const stand = new Stand()
    const home = await scratch()
    const app = createColabApp(toolFor(stand, home))
    expect(await signIn(app)).toBe('no failure')
    const folder = join(home, 'colab', 'connections', 'c-1')
    expect(await readFile(join(folder, 'data', 'token'), 'utf8')).toBe('secret-refresh-token')
    expect(JSON.parse(await readFile(join(folder, '.config', 'colab-cli', 'settings.json'), 'utf8'))).toEqual({ enable_update_check: false })
    const install = stand.spawned.find(item => item.argv[1] === 'pip')
    expect(install?.argv).toContain('--require-hashes')
    const login = stand.spawned.find(item => item.argv[2] === 'colab_cli.cli')
    expect(login?.env['HOME']).toContain(join('colab', 'pending'))
    expect(login?.env['USERPROFILE']).toBe(login?.env['HOME'])
    expect(login?.env['PYTHON_KEYRING_BACKEND']).toBe('keyrings.alt.file.PlaintextKeyring')
    // The proxy variables of the Host's subprocess seam stay: the overlay never names them.
    expect(Object.keys(login?.env ?? {}).filter(name => /proxy/i.test(name))).toEqual([])
    const checked = await app.check(context())
    expect(checked.detail?.en).toBe('12.5 compute units · 0 running')
    expect(stand.spawned.filter(item => item.argv[1] === 'pip')).toHaveLength(1)
  })

  it('names a refused code and a refused permission, and keeps nothing', async () => {
    const stand = new Stand()
    const home = await scratch()
    const app = createColabApp(toolFor(stand, home))
    expect(await signIn(app, 'mistyped')).toContain('[ORSUS_COLAB_BAD_CODE]')
    expect(await signIn(app, 'refused')).toContain('[ORSUS_COLAB_DENIED]')
    expect(existsSync(join(home, 'colab', 'connections', 'c-1'))).toBe(false)
  })

  it('asks for the sign-in again after Google ended it, and after the page waited too long', async () => {
    const stand = new Stand()
    const home = await scratch()
    const app = createColabApp(toolFor(stand, home, { signInMs: 20 }))
    const asked = await failureOf(app.check(context()))
    const flow = /flow=(\S+)/.exec(asked)?.[1] ?? ''
    await new Promise(resolve => setTimeout(resolve, 60))
    // The page is too old: the code is not used, and a new page is offered.
    const again = await failureOf(app.check(context({ flow, code: 'good' })))
    expect(again).toContain('[ORSUS_COLAB_SIGN_IN]')
    expect(again).not.toContain(flow)

    const lasting = createColabApp(toolFor(stand, home))
    expect(await signIn(lasting)).toBe('no failure')
    stand.revoked = true
    expect(await failureOf(run(lasting, 'usage.read', {}, context()))).toContain('[ORSUS_COLAB_SIGNED_OUT]')
    expect(await failureOf(lasting.check(context()))).toContain('[ORSUS_COLAB_SIGN_IN]')
  })

  it('lets two people sign in at the same time and removes the folders of old sign-ins', async () => {
    const stand = new Stand()
    const home = await scratch()
    const left = join(home, 'colab', 'pending', 'left-by-an-earlier-run')
    await mkdir(left, { recursive: true })
    const app = createColabApp(toolFor(stand, home))
    const flowOf = async (): Promise<string> => /flow=(\S+)/.exec(await failureOf(app.check(context())))?.[1] ?? ''
    const first = await flowOf()
    const second = await flowOf()
    expect(second).not.toBe(first)
    expect(existsSync(left)).toBe(false)
    expect(await failureOf(app.check(context({ flow: first, code: 'good' })))).toBe('no failure')
    expect(await failureOf(app.check(context({ flow: second, code: 'good' })))).toBe('no failure')
  })

  it('says that uv, Python, the packages, or the network is missing', async () => {
    const stand = new Stand()
    const offline = createColabApp(toolFor(stand, await scratch(), { fetch: () => Promise.reject(new Error('fetch failed')) }))
    expect(await failureOf(offline.check(context()))).toContain('[ORSUS_COLAB_DOWNLOAD]')
    const blocked = createColabApp(toolFor(stand, await scratch(), { fetch: () => Promise.resolve(new Response('', { status: 503 })) }))
    expect(await failureOf(blocked.check(context()))).toContain('[ORSUS_COLAB_DOWNLOAD]')
    const tampered = createColabApp(toolFor(stand, await scratch(), { fetch: () => Promise.resolve(new Response('other')) }))
    expect(await failureOf(tampered.check(context()))).toContain('[ORSUS_COLAB_DOWNLOAD]')
    expect(stand.spawned).toEqual([])
    const unknown = createColabApp(toolFor(stand, await scratch(), { arch: 'ia32' }))
    expect(await failureOf(unknown.check(context()))).toContain('[ORSUS_COLAB_UNSUPPORTED]')

    const app = createColabApp(toolFor(stand, await scratch()))
    stand.fail = { venv: 'error: No interpreter found for Python 3.12' }
    expect(await failureOf(app.check(context()))).toContain('[ORSUS_COLAB_NO_PYTHON]')
    stand.fail = { venv: 'error sending request for url (python-build-standalone)' }
    expect(await failureOf(app.check(context()))).toContain('[ORSUS_COLAB_DOWNLOAD]')
    stand.fail = { install: 'Hash mismatch' }
    expect(await failureOf(app.check(context()))).toContain('[ORSUS_COLAB_DOWNLOAD]')
    stand.fail = { colab: { usage: 'requests.exceptions.ProxyError: Max retries exceeded' } }
    expect(await failureOf(app.check(context()))).toContain('[ORSUS_COLAB_NETWORK]')
  })

  it('stops waiting when the person cancels', async () => {
    const stand = new Stand()
    const app = createColabApp(toolFor(stand, await scratch()))
    const cancelled = new AbortController()
    cancelled.abort(new Error('closed'))
    expect(await failureOf(app.check(context({}, cancelled.signal)))).toBe('closed')
    expect(stand.spawned).toEqual([])
  })

  it('keeps Windows paths with spaces and Chinese letters as whole arguments', () => {
    const layout = colabLayout('C:\\Users\\张 伟\\.orsus', 'win32')
    expect(layout.python).toMatch(/^C:\\Users\\张 伟\\\.orsus\\colab\\cli-[0-9a-f]{12}\\Scripts\\python\.exe$/)
    expect(layout.connection('c-1')).toBe('C:\\Users\\张 伟\\.orsus\\colab\\connections\\c-1')
    expect(() => layout.connection('..\\x')).toThrow(/UNREADABLE/)
  })
})

describe('Google Colab runtimes', () => {
  it('asks before every start and names the hardware', async () => {
    const stand = new Stand()
    const app = createColabApp(toolFor(stand, await scratch()))
    await signIn(app)
    const start = app.operations.find(item => item.id === 'runtimes.start')
    expect(start?.requireApproval).toBe(true)
    expect(start?.preview?.({ accelerator: 'A100', highRam: true })).toContain('A100 GPU runtime with high RAM')
    expect(start?.preview?.({ accelerator: 'V5E1', highRam: false })).toContain('V5E1 TPU runtime')
    const started = await run(app, 'runtimes.start', { accelerator: 'T4' }, context())
    expect(stand.commands().at(-1)).toMatch(/^new -s orsus-[0-9a-z]+-[0-9a-f]{6} --gpu T4$/)
    await run(app, 'runtimes.start', { accelerator: 'V6E1', highRam: true }, context())
    expect(stand.commands().at(-1)).toMatch(/--tpu V6E1 --high-mem$/)
    expect(started.data).toMatchObject({ hardware: 'T4' })
    stand.balance = 0
    expect(await failureOf(run(app, 'runtimes.start', { accelerator: 'T4' }, context()))).toContain('[ORSUS_COLAB_NO_CCU]')
  })

  it('finds runtimes again after a restart, never stops one by itself, and stops it on request', async () => {
    const stand = new Stand()
    const home = await scratch()
    const before = createColabApp(toolFor(stand, home))
    await signIn(before)
    await run(before, 'runtimes.start', { accelerator: 'T4' }, context())
    const [name = ''] = stand.runtimes.keys()

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * 86_400_000 })
    const app = createColabApp(toolFor(stand, home))
    const listed = await run(app, 'runtimes.list', {}, context())
    expect(listed.data).toEqual([{ id: name, hardware: 'T4', shape: 'Standard', source: 'orsus', runningFor: '72 h 0 min' }])
    expect(stand.commands().filter(command => command.startsWith('stop'))).toEqual([])

    await run(app, 'runtimes.stop', { runtime: name }, context())
    expect(stand.runtimes.size).toBe(0)
    expect(await failureOf(run(app, 'runtimes.stop', { runtime: name }, context()))).toContain('[ORSUS_COLAB_GONE]')
  })

  it('shows a runtime Colab took back', async () => {
    const stand = new Stand()
    const app = createColabApp(toolFor(stand, await scratch()))
    await signIn(app)
    await run(app, 'runtimes.start', {}, context())
    const [name = ''] = stand.runtimes.keys()
    stand.runtimes.clear()
    expect((await run(app, 'runtimes.list', {}, context())).data).toMatchObject([{ id: name, source: 'gone' }])
  })

  it('returns what code prints, and leaves a busy runtime running when it stops waiting', async () => {
    const stand = new Stand()
    const app = createColabApp(toolFor(stand, await scratch()))
    await signIn(app)
    await run(app, 'runtimes.start', {}, context())
    const [name = ''] = stand.runtimes.keys()
    const code = 'print("你好 world")'
    expect((await run(app, 'runtimes.run', { runtime: name, code }, context())).data).toMatchObject({ output: `ran ${code}\n` })
    expect(stand.spawned.at(-1)?.stdin).toBe(code)
    expect(stand.commands().at(-1)).toBe(`exec -s ${name} --timeout 0`)

    stand.busy = true
    const cancel = new AbortController()
    const training = failureOf(run(app, 'runtimes.run', { runtime: name, code }, context({}, cancel.signal)))
    await vi.waitFor(() => { expect(stand.commands().filter(command => command.startsWith('exec'))).toHaveLength(2) })
    cancel.abort()
    expect(await training).toContain('[ORSUS_COLAB_STILL_RUNNING]')
    expect(stand.runtimes.size).toBe(1)
    expect(app.operations.find(item => item.id === 'runtimes.run')?.input.safeParse({ runtime: '--all', code }).success).toBe(false)
  })

  it('stops the runtimes it started, and only those, as removing the account does', async () => {
    const stand = new Stand()
    const home = await scratch()
    const tool = toolFor(stand, home)
    const app = createColabApp(tool)
    await signIn(app)
    await run(app, 'runtimes.start', {}, context())
    stand.runtimes.set('mine', { name: 'mine', hardware: 'CPU' })
    await stopColabRuntimes(tool, 'c-1', new AbortController().signal)
    expect([...stand.runtimes.keys()]).toEqual(['mine'])
  })

  it('deletes every sign-in file when the account is removed', async () => {
    const home = await scratch()
    const folder = join(home, 'colab', 'connections', 'c-1')
    await mkdir(join(folder, 'data'), { recursive: true })
    await writeFile(join(folder, 'data', 'token'), 'secret-refresh-token')
    let listener: ((change: { id: string; op: 'put' | 'drop' }) => void) | undefined
    const disposers: (() => void)[] = []
    vi.stubEnv('ORSUS_HOME', home)
    apply({
      get: () => undefined,
      effect: (start: () => () => void) => { disposers.push(start()) },
      logger: { error: vi.fn() },
      integrations: {
        registerApp: () => () => {},
        onConnectionChange: (next: typeof listener) => { listener = next; return () => {} },
      },
    } as never)
    onTestFinished(() => { for (const dispose of disposers) dispose(); vi.unstubAllEnvs() })
    listener?.({ id: 'c-1', op: 'put' })
    listener?.({ id: 'other', op: 'drop' })
    expect(existsSync(folder)).toBe(true)
    listener?.({ id: 'c-1', op: 'drop' })
    await vi.waitFor(() => { expect(existsSync(folder)).toBe(false) })
  })
})

describe('answers of the official tool', () => {
  it('reads only the lines it knows', () => {
    expect(parseColabUsage('Current balance: 0.00 compute units\r\nUsage rate: 0.00/hr\r\nActive assignments: 0\r\n'))
      .toEqual({ balance: 0, ratePerHour: 0, active: 0 })
    expect(() => parseColabUsage('Current balance: many')).toThrow(/UNREADABLE/)
    expect(parseColabSessions('[colab] Pruned 1 stale local session(s).\r\n[?] m-1 | Hardware: CPU | Shape: High-RAM | Variant: DEFAULT\r\n', 0))
      .toEqual([{ id: 'm-1', hardware: 'CPU', shape: 'High-RAM', source: 'other', runningFor: '' }])
    expect(() => parseColabSessions('<html>sign in</html>', 0)).toThrow(/UNREADABLE/)
    expect(colabRuntimeName(0)).toMatch(/^orsus-0-[0-9a-f]{6}$/)
  })

  it('names each failure the tool prints', () => {
    expect(classifyColabOutput('[colab] Backend rejected accelerator \'H100\'.')).toBe('ACCELERATOR')
    expect(classifyColabOutput('[colab] Backend returned HTTP 503 while allocating T4.')).toBe('CAPACITY')
    expect(classifyColabOutput('[colab] Session \'x\' appears to be lost (404/401).')).toBe('SIGNED_OUT')
    expect(classifyColabOutput('Traceback: KeyError')).toBe('UNREADABLE')
  })

  it('has no stored sign-in before the first one', async () => {
    const home = await scratch()
    const tool = toolFor(new Stand(), home)
    expect(await tool.signedIn('c-1')).toBe(false)
    expect(await tool.recorded('c-1')).toEqual([])
    expect(await tool.finishSignIn('nothing', 'c-1', 'good')).toBeUndefined()
    await mkdir(dirname(join(home, 'colab', 'connections', 'c-1', '.config', 'colab-cli', 'sessions.json')), { recursive: true })
    await writeFile(join(home, 'colab', 'connections', 'c-1', '.config', 'colab-cli', 'sessions.json'), '')
    expect(await tool.recorded('c-1')).toEqual([])
  })
})
