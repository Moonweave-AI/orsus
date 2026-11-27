/** Host owner checks, settings writes, and the MCP classifier for the app center. */
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { AppCenterController } from '../src/app-center/controller.ts'
import { AppCenterConfigError } from '../src/app-center/errors.ts'
import { revisionOf } from '../src/app-center/policy.ts'
import { Config, type AppCenterControllerConfig } from '../src/app-center/schema.ts'
import { APP_CENTER_NAMESPACE } from '../src/app-center/types.ts'

const roots: Context[] = []
const write = Symbol.for('cosmokit.volatile.write')
const signal = () => new AbortController().signal

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

function setLive(ref: object, value: unknown): void {
  const writer: unknown = Reflect.get(ref, write)
  if (typeof writer !== 'function') throw new Error('missing volatile writer')
  Reflect.apply(writer, ref, [value])
}

function owner(abort = new AbortController()) {
  return { principal: { kind: 'owner' }, signal: abort.signal }
}

interface Settings {
  configure: ReturnType<typeof vi.fn>
  describe: ReturnType<typeof vi.fn>
  mutate: Mock<(namespace: string, ops: { path: string[]; value: unknown }[]) => Promise<void>>
  dispose: ReturnType<typeof vi.fn>
}

function settings(revision = 4): Settings {
  const dispose = vi.fn()
  return {
    dispose,
    configure: vi.fn(() => dispose),
    describe: vi.fn(() => [{ ns: 'app-center', revision }]),
    mutate: vi.fn(async () => {}),
  }
}

/** The fields of the autonomy classifier call that the app center reads. */
interface ClassifierCallLike {
  readonly toolName: string
  readonly residentId: string
  readonly tool?: { readonly mcpServer?: string }
}

const call = (mcpServer: string | undefined, residentId = 'ada'): ClassifierCallLike => ({
  toolName: 'whatever', residentId, ...mcpServer === undefined ? {} : { tool: { mcpServer } },
})

function mount(options: {
  readonly appCenter?: Record<string, unknown>
  readonly invocation?: unknown
  readonly verifier?: unknown
  readonly settings?: Settings
  readonly autonomy?: {
    readonly registerClassifier: (classify: (call: ClassifierCallLike) => unknown) => unknown
  }
  readonly entry?: unknown
} = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const invocation = 'invocation' in options ? options.invocation : { peer: owner() }
  ctx.root.accessor('invocation', { get: () => invocation })
  if ('verifier' in options) ctx.provide('verifiedSpaceMember', options.verifier as never)
  else ctx.provide('verifiedSpaceMember', (() => undefined) as never)
  if (options.settings !== undefined) ctx.provide('settings', options.settings as never)
  if (options.autonomy !== undefined) ctx.provide('autonomy', options.autonomy as never)
  if ('entry' in options) Object.assign(ctx.fiber, { entry: options.entry })
  const config = Config({ appCenter: { settingsNamespace: 'app-center', ...options.appCenter } })
  const controller = new AppCenterController(ctx, config)
  return { ctx, controller, config }
}

const row = { serverName: 'files', actionClass: 'read' as const, allowedResidents: ['ada'] }

describe('startup', () => {
  it('serves appCenterPage and refuses an invalid stored document', () => {
    const { controller } = mount()
    expect(controller.name).toBe(APP_CENTER_NAMESPACE)
    expect(AppCenterController.inject).toEqual([])
    const config = Config({ appCenter: { mcpServers: [row, row] } })
    const ctx = new Context()
    roots.push(ctx)
    let caught: unknown
    try {
      new AppCenterController(ctx, config)
    } catch (error: unknown) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AppCenterConfigError)
    expect(caught).toMatchObject({ reason: 'duplicate-server' })
  })

  it('hides the generic form on the loader entry and classifies MCP tools from the live list', async () => {
    const service = settings()
    const stop = vi.fn()
    const registerClassifier = vi.fn((_call: (call: ClassifierCallLike) => unknown) => stop)
    const autonomy = { registerClassifier }
    const { ctx, config } = mount({ settings: service, autonomy, entry: { options: { id: 'own-entry' } } })
    await vi.waitFor(() => { expect(service.configure).toHaveBeenCalledWith({ auto: false }, ctx.fiber) })
    await vi.waitFor(() => { expect(registerClassifier).toHaveBeenCalledOnce() })
    const classify = registerClassifier.mock.calls[0]?.[0]
    if (classify === undefined) throw new Error('classifier was not registered')
    expect(classify(call('files'))).toEqual({ kind: 'class', actionClass: 'external-send' })
    setLive(config.appCenter.mcpServers, [row])
    expect(classify(call('files'))).toEqual({ kind: 'class', actionClass: 'read' })
    expect(classify(call(undefined))).toBeUndefined()
    setLive(config.appCenter.mcpServers, 'bad')
    expect(classify(call('files'))).toEqual({ kind: 'class', actionClass: 'external-send' })
    await ctx.fiber.dispose()
    expect(stop).toHaveBeenCalledOnce()
    expect(service.dispose).toHaveBeenCalledOnce()
  })

  it('configures the parent loader entry when this controller is nested', async () => {
    const root = new Context()
    roots.push(root)
    const service = settings()
    root.provide('settings', service as never)
    root.provide('verifiedSpaceMember', (() => undefined) as never)
    let child: ReturnType<Context['plugin']> | undefined
    const fiber = root.plugin((ctx: Context, config: AppCenterControllerConfig) => {
      Object.assign(ctx.fiber, { entry: { options: { id: 'plugin-entry' } } })
      child = ctx.plugin(AppCenterController, config)
    }, Config({ appCenter: {} }))
    await fiber.await()
    await child?.await()
    await vi.waitFor(() => { expect(service.configure).toHaveBeenCalledWith({ auto: false }, fiber.ctx.fiber) })
    const bare = settings()
    const nested = new Context()
    roots.push(nested)
    nested.provide('settings', bare as never)
    let inner: ReturnType<Context['plugin']> | undefined
    const parent = nested.plugin((ctx: Context, config: AppCenterControllerConfig) => {
      inner = ctx.plugin(AppCenterController, config)
    }, Config({ appCenter: { settingsNamespace: 'named' } }))
    await parent.await()
    await inner?.await()
    await vi.waitFor(() => { expect(bare.configure).toHaveBeenCalledWith({ auto: false }, inner?.ctx.fiber) })
  })
})

describe('reads', () => {
  it('returns the lists, the gaps, and a revision for the Host owner', () => {
    const service = settings()
    const { controller, config } = mount({
      settings: service,
      appCenter: { mcpServers: [row], syncFields: [{ tool: 'linear', field: 'status', owner: 'external' }] },
    })
    const view = controller.read(signal())
    expect(view.writable).toBe(true)
    expect(view.withheld).toBe(false)
    expect(view.gaps.map(gap => gap.code)).toEqual(['webhook-unlisted', 'a2a-unlisted', 'sources-unlisted', 'connectors-unlisted'])
    expect(view.revision).toBe(revisionOf({ mcpServers: view.mcpServers, syncFields: view.syncFields }))
    expect(view.mcpServers).toEqual([row])
    setLive(config.appCenter.mcpServers, [{ ...row, token: 'secret' }])
    const withheld = controller.read(signal())
    expect(withheld).toMatchObject({ withheld: true, revision: 'withheld', mcpServers: [], syncFields: [], writable: true })
  })

  it('stays read-only when settings cannot describe the entry', () => {
    const broken = settings()
    broken.describe.mockImplementation(() => { throw new Error('boom') })
    const { ctx, controller } = mount({ settings: broken })
    const error = vi.spyOn(ctx.logger, 'error')
    expect(controller.read(signal()).writable).toBe(false)
    expect(error).toHaveBeenCalled()
    const missing = settings()
    missing.describe.mockReturnValue([])
    const unserved = mount({ settings: missing })
    expect(unserved.controller.read(signal()).writable).toBe(false)
    const unnamed = mount({ appCenter: { settingsNamespace: undefined }, settings: settings() })
    expect(unnamed.controller.read(signal()).writable).toBe(false)
  })

  it('reads a loader entry id from this fiber or its parent', () => {
    const shapes = [
      null, 1, {}, { options: null }, { options: { id: 1 } }, { options: { id: '' } }, { options: { id: 'plugin-entry' } },
    ]
    for (const entry of shapes) {
      const service = settings()
      service.describe.mockReturnValue([{ ns: 'plugin-entry', revision: 1 }])
      const { controller } = mount({ appCenter: { settingsNamespace: undefined }, settings: service, entry })
      expect(controller.read(signal()).writable).toBe(entry !== null && typeof entry === 'object' && entry.options?.id === 'plugin-entry')
    }
  })
})

describe('authorization', () => {
  it('refuses anyone who is not the live local owner', () => {
    const absent = mount({ invocation: undefined })
    expect(() => absent.controller.read(signal())).toThrow(RemoteError)
    expect(() => absent.controller.read(signal())).toThrow(expect.objectContaining({
      code: 'app-center/unauthenticated', details: { reason: 'missing-invocation' },
    }))
    const ended = new AbortController()
    ended.abort()
    const closed = mount({ invocation: { peer: owner(ended) } })
    expect(() => closed.controller.read(signal())).toThrow(expect.objectContaining({ details: { reason: 'ended-peer' } }))
    const agent = mount({ invocation: { peer: { principal: { kind: 'agent' }, signal: signal() } } })
    expect(() => agent.controller.read(signal())).toThrow(expect.objectContaining({
      code: 'app-center/forbidden', details: { reason: 'principal' },
    }))
    const noVerifier = mount({ verifier: undefined })
    expect(() => noVerifier.controller.read(signal())).toThrow(expect.objectContaining({ details: { reason: 'verifier-absent' } }))
    const member = mount({ verifier: () => ({ kind: 'space-member' }) })
    expect(() => member.controller.read(signal())).toThrow(expect.objectContaining({ details: { reason: 'space-member' } }))
    const active = new AbortController()
    active.abort()
    expect(() => mount().controller.read(active.signal)).toThrow(/aborted/i)
  })
})

describe('writes', () => {
  it('stores both lists through settings and returns the new document', async () => {
    const service = settings()
    const { controller, config } = mount({ settings: service, appCenter: { mcpServers: [row] } })
    const current = controller.read(signal())
    service.mutate.mockImplementation(async (_namespace: string, ops: { path: string[]; value: unknown }[]) => {
      for (const op of ops) {
        if (op.path[1] === 'mcpServers') setLive(config.appCenter.mcpServers, op.value)
        if (op.path[1] === 'syncFields') setLive(config.appCenter.syncFields, op.value)
      }
    })
    const next = { serverName: 'search', actionClass: 'external-send' as const, allowedResidents: [] }
    const saved = await controller.replace({
      expectedRevision: current.revision, mcpServers: [next], syncFields: [{ tool: 'linear', field: 'title', owner: 'space' }],
    }, signal())
    expect(service.mutate).toHaveBeenCalledWith('app-center', [
      { op: 'set', path: ['appCenter', 'mcpServers'], value: [next] },
      { op: 'set', path: ['appCenter', 'syncFields'], value: [{ tool: 'linear', field: 'title', owner: 'space' }] },
    ], 4)
    expect(saved.mcpServers).toEqual([next])
    expect(saved.syncFields).toEqual([{ tool: 'linear', field: 'title', owner: 'space' }])
    expect(saved.revision).toBe(revisionOf({ mcpServers: saved.mcpServers, syncFields: saved.syncFields }))
  })

  it('writes nothing when the body, the fence, or the caller is refused', async () => {
    const service = settings()
    const { controller } = mount({ settings: service })
    const current = controller.read(signal())
    const extra = { expectedRevision: current.revision, mcpServers: [], syncFields: [], token: 'x' }
    await expect(controller.replace(extra, signal()))
      .rejects.toMatchObject({ code: 'app-center/invalid', details: { reason: 'unknown-field' } })
    await expect(controller.replace({ expectedRevision: '0:0', mcpServers: [], syncFields: [] }, signal()))
      .rejects.toMatchObject({ code: 'app-center/conflict' })
    expect(service.mutate).not.toHaveBeenCalled()
    const active = new AbortController()
    const aborting = mount({
      settings: settings(),
      verifier: () => { active.abort(); return undefined },
    })
    const body = { expectedRevision: aborting.controller.read(signal()).revision, mcpServers: [], syncFields: [] }
    await expect(aborting.controller.replace(body, active.signal)).rejects.toThrow(/aborted/i)
    await expect(controller.replace(body, AbortSignal.abort())).rejects.toThrow(/aborted/i)
  })

  it('rejects a second replace while the first settings write is still running', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const service = settings()
    service.mutate.mockImplementation(() => gate)
    const { controller } = mount({ settings: service })
    const body = { expectedRevision: controller.read(signal()).revision, mcpServers: [], syncFields: [] }
    const first = controller.replace(body, signal())
    await vi.waitFor(() => { expect(service.mutate).toHaveBeenCalledTimes(1) })
    await expect(controller.replace(body, signal())).rejects.toMatchObject({ code: 'app-center/conflict' })
    release?.()
    await first
  })

  it('maps settings failures and aborts after a write', async () => {
    const cases = [
      {
        error: { code: 'SETTINGS_CONFLICT', expected: 4, actual: 9 },
        code: 'app-center/conflict', details: { expected: '4', actual: '9' },
      },
      {
        error: { code: 'SETTINGS_CONFLICT', expected: '4', actual: 9 },
        code: 'app-center/read-only', details: { reason: 'settings-rejected' },
      },
      { error: { code: 'OTHER' }, code: 'app-center/read-only', details: { reason: 'settings-rejected' } },
      { error: null, code: 'app-center/read-only', details: { reason: 'settings-rejected' } },
      { error: 'down', code: 'app-center/read-only', details: { reason: 'settings-rejected' } },
    ]
    for (const row of cases) {
      const service = settings()
      service.mutate.mockRejectedValue(row.error)
      const { controller } = mount({ settings: service })
      const body = { expectedRevision: controller.read(signal()).revision, mcpServers: [], syncFields: [] }
      await expect(controller.replace(body, signal())).rejects.toMatchObject({ code: row.code, details: row.details })
    }
    const service = settings()
    const active = new AbortController()
    service.mutate.mockImplementation(async () => { active.abort() })
    const { controller } = mount({ settings: service })
    const body = { expectedRevision: controller.read(signal()).revision, mcpServers: [], syncFields: [] }
    await expect(controller.replace(body, active.signal)).rejects.toThrow(/aborted/i)
    const again = controller.read(signal())
    expect(again.writable).toBe(true)
  })

  it('reports which settings prerequisite is missing', async () => {
    const absent = mount()
    const absentBody = { expectedRevision: absent.controller.read(signal()).revision, mcpServers: [], syncFields: [] }
    await expect(absent.controller.replace(absentBody, signal()))
      .rejects.toMatchObject({ code: 'app-center/read-only', details: { reason: 'settings-absent' } })
    const unnamed = mount({ appCenter: { settingsNamespace: undefined }, settings: settings() })
    const current = unnamed.controller.read(signal())
    await expect(unnamed.controller.replace({ expectedRevision: current.revision, mcpServers: [], syncFields: [] }, signal()))
      .rejects.toMatchObject({ details: { reason: 'namespace-absent' } })
    const unserved = settings()
    unserved.describe.mockReturnValue([{ ns: 'other', revision: 1 }])
    const missed = mount({ settings: unserved })
    const missedBody = { expectedRevision: missed.controller.read(signal()).revision, mcpServers: [], syncFields: [] }
    await expect(missed.controller.replace(missedBody, signal()))
      .rejects.toMatchObject({ details: { reason: 'namespace-unserved' } })
    const broken = settings()
    broken.describe.mockImplementation(() => { throw new Error('boom') })
    const failing = mount({ settings: broken })
    const body = { expectedRevision: failing.controller.read(signal()).revision, mcpServers: [], syncFields: [] }
    await expect(failing.controller.replace(body, signal()))
      .rejects.toMatchObject({ code: 'app-center/read-only', details: { reason: 'settings-rejected' } })
  })

  it('accepts withheld as the fence that overwrites an invalid document', async () => {
    const service = settings()
    const { controller, config } = mount({ settings: service })
    setLive(config.appCenter.syncFields, [{ tool: 'linear', field: 'status', owner: 'nope' }])
    expect(controller.read(signal()).revision).toBe('withheld')
    service.mutate.mockImplementation(async (_namespace: string, ops: { path: string[]; value: unknown }[]) => {
      for (const op of ops) {
        if (op.path[1] === 'mcpServers') setLive(config.appCenter.mcpServers, op.value)
        if (op.path[1] === 'syncFields') setLive(config.appCenter.syncFields, op.value)
      }
    })
    const saved = await controller.replace({ expectedRevision: 'withheld', mcpServers: [], syncFields: [] }, signal())
    expect(saved.withheld).toBe(false)
    expect(saved.syncFields).toEqual([])
  })
})
