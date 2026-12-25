/** Host tests for the environment-aware Files and Terminal routes over a fake helper connection. */
import { Context, Service } from '@moonweaveai/cordis'
import { RemoteOperationError, type RemoteHelperConnection as HelperConnection } from '@moonweaveai/orsus-remote-helper'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  EnvironmentAccessError,
  EnvironmentWorkspace,
  executeEnvironmentFileOp,
  handleWorkbenchEnvironment,
  handleWorkbenchEnvironmentList,
  handleWorkbenchEnvironmentRead,
  handleWorkbenchFile,
  apply,
  resolveSessionWorld,
} from '../src/index.ts'

const WORKSPACE = '/workspace'
const signal = new AbortController().signal

type Dispatch = (method: string, params: unknown) => unknown

function fakeConnection(dispatch: Dispatch): HelperConnection {
  const connection: Partial<HelperConnection> = {
    request: async <T>(method: string, params: unknown, result: z.ZodType<T>): Promise<T> => result.parse(await dispatch(method, params)),
  }
  return connection as HelperConnection
}

/** A tiny in-memory helper: `/workspace` holds `a.txt`, `big.bin`, and the folder `src`. */
function memoryHelper(files: Map<string, string>): Dispatch {
  return (method, params) => {
    const record = params as { path?: string; target?: { targetKey: string }; content?: string; expected?: { kind: string } }
    switch (method) {
      case 'fs.resolve': return { targetKey: record.path, displayPath: record.path }
      case 'fs.list': {
        const prefix = `${record.target?.targetKey}/`
        const names = new Map<string, 'file' | 'directory'>()
        for (const path of files.keys()) {
          if (!path.startsWith(prefix)) continue
          const rest = path.slice(prefix.length)
          const slash = rest.indexOf('/')
          names.set(slash < 0 ? rest : rest.slice(0, slash), slash < 0 ? 'file' : 'directory')
        }
        return [...names].map(([name, type]) => ({ name, type, target: { targetKey: `${prefix}${name}`, displayPath: name } }))
      }
      case 'fs.stat': {
        const key = record.target?.targetKey ?? ''
        const text = files.get(key)
        if (text === undefined && [...files.keys()].some(path => path.startsWith(`${key}/`))) return { version: '1', type: 'directory' }
        if (record.target?.targetKey === '/workspace/big.bin') return { version: '1', type: 'file', size: 5 * 1024 * 1024 }
        return text === undefined ? null : { version: '1', type: 'file', size: text.length }
      }
      case 'fs.readText': return files.get(record.target?.targetKey ?? '')
      case 'fs.write': {
        const key = record.target?.targetKey ?? ''
        if (record.expected?.kind === 'createIfAbsent' && files.has(key)) throw new RemoteOperationError('exists /secret/path', 'FS_NOT_OBSERVED')
        files.set(key, record.content ?? '')
        return { operation: 'update', version: '2', before: null, after: record.content ?? '' }
      }
      default: throw new RemoteOperationError(`unknown ${method}`, 'FS_IO_ERROR')
    }
  }
}

class RemoteSub { readonly remote = true }

interface Setup {
  readonly ctx: Context
  readonly files: Map<string, string>
  readonly release: () => void
}

interface SetupOptions {
  bound?: 'remote' | 'host' | 'none'
  agentSubprocess?: boolean
  unmounted?: boolean
  leaseEnded?: boolean
  noSubprocess?: boolean
  /** Folded environment binding of the dormant Session `dormant`, from its log. */
  logged?: { current: { isolation: string } | null; failed: boolean }
  /** Charter `environment` section of the resident bound to the dormant Session. */
  charter?: { mode: string } | 'none'
}

async function setup(options: SetupOptions = {}): Promise<Setup> {
  const files = new Map([['/workspace/a.txt', 'alpha'], ['/workspace/src/b.ts', 'beta'], ['/workspace/big.bin', 'x']])
  const connection = fakeConnection(memoryHelper(files))
  const ctx = new Context()
  const root = ctx
  const agent = { ctx: root }
  const lease = {
    active: options.leaseEnded !== true,
    connection: options.bound === 'host'
      ? { kind: 'host' }
      : { kind: 'remote-helper', transport: 'exec-stdio', connection, close: async () => {} },
  }
  const binding = {
    mounted: options.unmounted !== true,
    lease,
    data: { environmentId: 'env-1', provider: 'docker', os: 'linux', workspacePath: WORKSPACE },
  }
  class Agents extends Service {
    constructor(ctx: Context) { super(ctx, 'agents') }
    get(id: string) { return id === 'live' ? agent : undefined }
  }
  class Bindings extends Service {
    constructor(ctx: Context) { super(ctx, 'environmentBindings') }
    current() { return options.bound === 'none' ? undefined : binding }
  }
  class AgentPresets extends Service {
    constructor(ctx: Context) { super(ctx, 'agentPresets') }
    serviceFor(_agent: unknown, name: string) { return name === 'subprocess' && options.agentSubprocess === true ? new RemoteSub() : undefined }
  }
  class Sessions extends Service {
    constructor(ctx: Context) { super(ctx, 'sessions') }
    get(id: string) { return id === 'dormant' ? { id } : undefined }
  }
  class Projections extends Service {
    constructor(ctx: Context) { super(ctx, 'sessionProjections') }
    stateOf() { return options.logged ?? { current: null, failed: false } }
  }
  class ResidentBindings extends Service {
    constructor(ctx: Context) { super(ctx, 'residentBindings') }
    boundResidentId(id: string) { return id === 'dormant' && options.charter !== undefined ? 'resident-1' : undefined }
  }
  class Residents extends Service {
    constructor(ctx: Context) { super(ctx, 'residents') }
    get() { return { charter: { environment: options.charter === 'none' ? undefined : options.charter } } }
  }
  class Sub extends Service {
    constructor(ctx: Context) { super(ctx, 'subprocess') }
  }
  const fibers = [
    await ctx.plugin(Agents),
    await ctx.plugin(Bindings),
    await ctx.plugin(AgentPresets),
    await ctx.plugin(Sessions),
    await ctx.plugin(Projections),
    await ctx.plugin(ResidentBindings),
    await ctx.plugin(Residents),
    ...(options.noSubprocess === true ? [] : [await ctx.plugin(Sub)]),
  ]
  return { ctx, files, release: () => { for (const fiber of fibers.reverse()) void fiber.dispose() } }
}

const live: Setup[] = []
afterEach(() => { while (live.length > 0) live.pop()?.release() })
async function open(options?: SetupOptions): Promise<Setup> {
  const made = await setup(options)
  live.push(made)
  return made
}
const get = (path: string, query: string): Request => new Request(`http://h${path}?${query}`)

describe('resolveSessionWorld', () => {
  it('reads the environment of a live bound Agent and reports where terminals run', async () => {
    const { ctx } = await open()
    const world = resolveSessionWorld(ctx, 'live')
    expect(world).toMatchObject({ kind: 'environment', facts: { provider: 'docker', workspacePath: WORKSPACE, terminal: 'host', capabilities: { write: true, mkdir: false, delete: false } } })
    const mounted = await open({ agentSubprocess: true })
    expect(resolveSessionWorld(mounted.ctx, 'live')).toMatchObject({ facts: { terminal: 'environment' } })
  })

  it('reports a binding whose providers are not mounted as running terminals on the Host', async () => {
    const { ctx } = await open({ agentSubprocess: true, unmounted: true })
    expect(resolveSessionWorld(ctx, 'live')).toMatchObject({ facts: { terminal: 'host' } })
  })

  it('treats a missing subprocess provider on both sides as the Host world for terminals', async () => {
    const { ctx } = await open({ noSubprocess: true })
    expect(resolveSessionWorld(ctx, 'live')).toMatchObject({ facts: { terminal: 'host' } })
  })

  it('keeps Host-world Sessions on the Host routes', async () => {
    const { ctx } = await open({ bound: 'host' })
    expect(resolveSessionWorld(ctx, 'live')).toEqual({ kind: 'host' })
    expect(resolveSessionWorld((await open({ bound: 'none' })).ctx, 'live')).toEqual({ kind: 'host' })
    expect(resolveSessionWorld(ctx, 'dormant')).toEqual({ kind: 'host' })
  })

  it.each([
    ['a logged isolated binding', { logged: { current: { isolation: 'container' }, failed: false } }],
    ['a logged failed binding', { logged: { current: null, failed: true } }],
    ['a resident charter with an isolated environment', { charter: { mode: 'own' } }],
  ] satisfies Array<[string, SetupOptions]>)('never resolves a Session without a live Agent to the Host for %s', async (_name, options) => {
    const { ctx } = await open(options)
    expect(resolveSessionWorld(ctx, 'dormant')).toEqual({ kind: 'unavailable', reason: 'the Session environment is not running' })
  })

  it('never resolves a Session with a live Agent but no live binding to the Host when its log is isolated', async () => {
    const { ctx } = await open({ bound: 'none', logged: { current: { isolation: 'container' }, failed: false } })
    expect(resolveSessionWorld(ctx, 'live')).toMatchObject({ kind: 'host' })
    expect(resolveSessionWorld(ctx, 'dormant')).toMatchObject({ kind: 'unavailable' })
  })

  it.each([
    ['a logged Host binding', { logged: { current: { isolation: 'same-world' }, failed: false } }],
    ['a released log', { logged: { current: null, failed: false } }],
    ['a Host charter', { charter: { mode: 'host' } }],
    ['a charter without an environment', { charter: 'none' }],
  ] satisfies Array<[string, SetupOptions]>)('keeps a Session with %s on the Host', async (_name, options) => {
    const { ctx } = await open(options)
    expect(resolveSessionWorld(ctx, 'dormant')).toEqual({ kind: 'host' })
  })

  it('fails closed when the bound lease has ended', async () => {
    const { ctx } = await open({ leaseEnded: true })
    expect(resolveSessionWorld(ctx, 'live')).toMatchObject({ kind: 'unavailable' })
  })
})

describe('environment routes', () => {
  it('names the environment, or null for the Host world', async () => {
    const { ctx } = await open()
    expect(await handleWorkbenchEnvironment(get('/e', 'sessionId=live'), ctx).json()).toMatchObject({ ok: true, environment: { environmentId: 'env-1' } })
    expect(await handleWorkbenchEnvironment(get('/e', 'sessionId=dormant'), ctx).json()).toEqual({ ok: true, environment: null })
    expect(handleWorkbenchEnvironment(get('/e', ''), ctx).status).toBe(400)
    const ended = await open({ leaseEnded: true })
    expect(handleWorkbenchEnvironment(get('/e', 'sessionId=live'), ended.ctx).status).toBe(503)
    const stopped = await open({ charter: { mode: 'own' } })
    const answer = handleWorkbenchEnvironment(get('/e', 'sessionId=dormant'), stopped.ctx)
    expect(answer.status).toBe(503)
    expect(await answer.json()).toEqual({ ok: false, error: 'the Session environment is not running', code: 'environment-not-running' })
  })

  it('lists and reads files inside the workspace', async () => {
    const { ctx } = await open()
    expect(await (await handleWorkbenchEnvironmentList(get('/l', 'sessionId=live&path=.'), ctx)).json()).toEqual({
      ok: true,
      entries: [{ name: 'a.txt', type: 'file' }, { name: 'src', type: 'directory' }, { name: 'big.bin', type: 'file' }],
    })
    expect(await (await handleWorkbenchEnvironmentList(get('/l', 'sessionId=live'), ctx)).json()).toMatchObject({ ok: true })
    expect(await (await handleWorkbenchEnvironmentRead(get('/r', 'sessionId=live&path=src/b.ts'), ctx)).json()).toEqual({ ok: true, text: 'beta' })
  })

  it('refuses missing sessions, Host-world sessions, ended leases, escapes, oversize and missing files', async () => {
    const { ctx } = await open()
    expect((await handleWorkbenchEnvironmentList(get('/l', ''), ctx)).status).toBe(400)
    expect((await handleWorkbenchEnvironmentList(get('/l', 'sessionId=dormant'), ctx)).status).toBe(409)
    expect((await handleWorkbenchEnvironmentRead(get('/r', 'sessionId=live&path=../etc/passwd'), ctx)).status).toBe(403)
    expect((await handleWorkbenchEnvironmentRead(get('/r', 'sessionId=live&path=%2Fetc%2Fpasswd'), ctx)).status).toBe(403)
    const oversize = await handleWorkbenchEnvironmentRead(get('/r', 'sessionId=live&path=big.bin'), ctx)
    expect(oversize.status).toBe(413)
    expect(await oversize.json()).toMatchObject({ ok: false, code: 'file-too-large' })
    expect((await handleWorkbenchEnvironmentRead(get('/r', 'sessionId=live&path=nope.txt'), ctx)).status).toBe(404)
    expect((await handleWorkbenchEnvironmentRead(get('/r', 'sessionId=live'), ctx)).status).toBe(400)
    expect((await handleWorkbenchEnvironmentRead(get('/r', 'sessionId=live&path=src'), ctx)).status).toBe(400)
    const ended = await open({ leaseEnded: true })
    expect((await handleWorkbenchEnvironmentList(get('/l', 'sessionId=live'), ended.ctx)).status).toBe(503)
  })
})

describe('environment writes through /api/workbench.file', () => {
  const post = (body: unknown): Request => new Request('http://h/f', { method: 'POST', body: JSON.stringify(body) })

  it('writes and creates inside the environment and never touches the Host', async () => {
    const { ctx, files } = await open()
    const wrote = await handleWorkbenchFile(post({ sessionId: 'live', op: 'write', path: 'a.txt', content: 'new' }), ctx)
    expect(await wrote.json()).toEqual({ ok: true, path: 'a.txt' })
    expect(files.get('/workspace/a.txt')).toBe('new')
    expect((await handleWorkbenchFile(post({ sessionId: 'live', op: 'create', path: 'c.txt', content: '' }), ctx)).status).toBe(200)
    const direct = await executeEnvironmentFileOp(new EnvironmentWorkspace(fakeConnection(memoryHelper(files)), WORKSPACE), 'create', 'd.txt', undefined, signal)
    expect(direct).toEqual({ body: { ok: true, path: 'd.txt' }, status: 200 })
    const again = await handleWorkbenchFile(post({ sessionId: 'live', op: 'create', path: 'c.txt', content: '' }), ctx)
    expect(again.status).toBe(409)
    expect(JSON.stringify(await again.json())).not.toContain('/secret')
  })

  it.each(['write', 'create', 'mkdir', 'delete'] as const)('refuses %s for a Session whose environment is not running without reaching Host files', async (op) => {
    const { ctx } = await open({ charter: { mode: 'own' } })
    const response = await handleWorkbenchFile(post({ sessionId: 'dormant', op, path: 'a.txt', content: 'z' }), ctx)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ok: false, error: 'the Session environment is not running' })
  })

  it('sends a Host-world Session to the Host route, which has no workspace here', async () => {
    const { ctx } = await open({ bound: 'none' })
    expect((await handleWorkbenchFile(post({ sessionId: 'live', op: 'write', path: 'a.txt', content: 'z' }), ctx)).status).toBe(404)
  })

  it('refuses folder operations, escapes, oversize content, helper failure and ended leases', async () => {
    const { ctx } = await open()
    expect((await handleWorkbenchFile(post({ sessionId: 'live', op: 'mkdir', path: 'd' }), ctx)).status).toBe(501)
    expect((await handleWorkbenchFile(post({ sessionId: 'live', op: 'delete', path: 'a.txt' }), ctx)).status).toBe(501)
    expect((await handleWorkbenchFile(post({ sessionId: 'live', op: 'write', path: '../x', content: 'y' }), ctx)).status).toBe(403)
    expect((await handleWorkbenchFile(post({ sessionId: 'live', op: 'write', path: '.', content: 'y' }), ctx)).status).toBe(400)
    expect((await handleWorkbenchFile(post({ sessionId: 'live', op: 'write', path: 'a\0b', content: 'y' }), ctx)).status).toBe(400)
    const huge = 'x'.repeat(4 * 1024 * 1024 + 1)
    expect((await handleWorkbenchFile(post({ sessionId: 'live', op: 'write', path: 'h.txt', content: huge }), ctx)).status).toBe(400)
    const ended = await open({ leaseEnded: true })
    expect((await handleWorkbenchFile(post({ sessionId: 'live', op: 'write', path: 'a.txt', content: 'z' }), ended.ctx)).status).toBe(503)
  })
})

describe('EnvironmentWorkspace failures', () => {
  const failing = (error: Error): EnvironmentWorkspace => new EnvironmentWorkspace(fakeConnection(() => { throw error }), WORKSPACE)

  it.each([
    ['FS_NOT_FOUND', 404], ['FS_NOT_DIRECTORY', 400], ['FS_NOT_TEXT', 400], ['FS_PERMISSION_DENIED', 403], ['FS_SANDBOX_DENIED', 403],
  ])('maps %s without helper detail', async (code, status) => {
    const error = await failing(new RemoteOperationError('/host/secret detail', code)).list('.', signal).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(EnvironmentAccessError)
    expect(error).toMatchObject({ status })
    expect((error as Error).message).not.toContain('secret')
  })

  it('reports an unanswering helper as 502 and an aborted request as 499', async () => {
    expect(await failing(new Error('socket closed')).list('.', signal).catch((e: unknown) => e)).toMatchObject({ status: 502 })
    const aborted = AbortSignal.abort()
    expect(await failing(new Error('socket closed')).list('.', aborted).catch((e: unknown) => e)).toMatchObject({ status: 499 })
    expect(await failing(new RemoteOperationError('x', 'OTHER')).list('.', signal).catch((e: unknown) => e)).toMatchObject({ status: 502 })
    expect(await failing(new RemoteOperationError('x')).list('.', signal).catch((e: unknown) => e)).toMatchObject({ status: 502 })
  })

  it('reports an unexpected write failure as 500', async () => {
    const workspace = new EnvironmentWorkspace(fakeConnection(() => { throw new Error('boom') }), WORKSPACE)
    expect((await executeEnvironmentFileOp(workspace, 'write', 'a', 'b', signal)).status).toBe(502)
    const broken: Partial<EnvironmentWorkspace> = { write: () => Promise.reject(new Error('boom')) }
    expect((await executeEnvironmentFileOp(broken as EnvironmentWorkspace, 'write', 'a', 'b', signal)).status).toBe(500)
  })
})

describe('route registration', () => {
  it('registers the three environment routes, which answer for the Host world', async () => {
    const registered = new Map<string, (request: Request) => Promise<Response>>()
    const ctx = new Context()
    await ctx.plugin(class Connection extends Service {
      readonly fetch = {
        register: (spec: { path: string; fetch: (request: Request) => Promise<Response> }) => {
          registered.set(spec.path, spec.fetch)
          return () => {}
        },
      }
      constructor(parent: Context) { super(parent, 'connection') }
    })
    apply(ctx)
    const environment = await registered.get('/api/workbench.environment')!(get('/e', 'sessionId=x'))
    expect(await environment.json()).toEqual({ ok: true, environment: null })
    expect((await registered.get('/api/workbench.environment.list')!(get('/l', 'sessionId=x'))).status).toBe(409)
    expect((await registered.get('/api/workbench.environment.read')!(get('/r', 'sessionId=x'))).status).toBe(409)
  })
})
