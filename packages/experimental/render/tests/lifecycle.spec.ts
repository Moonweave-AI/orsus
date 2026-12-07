/** Limits, timeouts, cancellation, disposal, stale outputs, and world resolution of `ctx.render`. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LocalAttachmentStore from '@moonweaveai/cantilune-attachment-local'
import type { Config as AttachmentConfig } from '@moonweaveai/cantilune-attachment-local'
import { AttachmentError } from '@moonweaveai/cantilune-attachment'
import { FsError } from '@moonweaveai/cantilune-fs'
import { SubprocessExecutableNotFoundError } from '@moonweaveai/cantilune-subprocess'
import { RenderError, RenderServiceImpl, resolveSettings } from '../src/index.ts'
import type { Config, RenderResult, RenderWorld } from '../src/index.ts'
import { createEnvironment, PNG_1X1, WORKSPACE } from './support.ts'
import type { RendererScript } from './support.ts'
import { solid } from './look-support.ts'

const DIR = `${WORKSPACE}/.cantilune/render`
const GRAPH = { kind: 'graphviz', source: 'digraph {}', options: { name: 'x' } } as const
const open = (): AbortSignal => new AbortController().signal

let home: string
let cleanup: (() => Promise<void>)[] = []

beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'dsh-render-lifecycle-')) })
afterEach(async () => {
  vi.useRealTimers()
  for (const close of cleanup.reverse()) await close()
  cleanup = []
  await rm(home, { recursive: true, force: true })
})

function boot(script: RendererScript, config: Config = {}, attachments: AttachmentConfig = {}) {
  const environment = createEnvironment(script)
  void new LocalAttachmentStore(environment.ctx, { dshHome: home, ...attachments })
  const service = new RenderServiceImpl(environment.ctx, resolveSettings(config))
  service.registerWorld({ world: () => Promise.resolve({ fs: environment.fs, subprocess: environment.processes, workspace: WORKSPACE }) })
  cleanup.push(async () => { await service.dispose(); await environment.ctx.fiber.dispose() })
  return { ...environment, service }
}

const writesPng: RendererScript = (spec, fs) => {
  fs.put(spec.argv[spec.argv.indexOf('-o') + 1] ?? '', PNG_1X1)
  return {}
}

async function reject(promise: Promise<RenderResult>): Promise<RenderError> {
  const error = await promise.then(() => undefined, (cause: unknown) => cause)
  expect(error).toBeInstanceOf(RenderError)
  return error as RenderError
}

describe('execution world', () => {
  it('never runs on the Host: with no world registered the render is refused before any process starts', async () => {
    const environment = createEnvironment(() => ({}))
    void new LocalAttachmentStore(environment.ctx, { dshHome: home })
    const service = new RenderServiceImpl(environment.ctx, resolveSettings({}))
    cleanup.push(async () => { await service.dispose(); await environment.ctx.fiber.dispose() })
    const error = await reject(service.render(GRAPH, { signal: open() }))
    expect(error.code).toBe('RENDER_ENVIRONMENT_UNAVAILABLE')
    expect(error.message).toContain('never on the Host')
    expect(environment.processes.spawns).toHaveLength(0)
  })

  it('uses the newest provider that answers, and falls back when a provider answers nothing', async () => {
    const { service, processes, fs, ctx } = boot(writesPng)
    const second = createEnvironment(writesPng)
    const unregister = service.registerWorld({
      world: () => Promise.resolve({ fs: second.fs, subprocess: second.processes, workspace: WORKSPACE }),
    })
    await service.render(GRAPH, { signal: open() })
    expect(second.processes.spawns).toHaveLength(1)
    expect(processes.spawns).toHaveLength(0)
    service.registerWorld({ world: () => Promise.resolve(undefined) })
    await service.render(GRAPH, { signal: open() })
    expect(second.processes.spawns).toHaveLength(2)
    unregister()
    unregister()
    await service.render(GRAPH, { signal: open() })
    expect(processes.spawns).toHaveLength(1)
    expect(fs.files.has(`${DIR}/x.png`)).toBe(true)
    await second.ctx.fiber.dispose()
    expect(ctx).toBeDefined()
  })

  it('passes the caller scope to the provider and resolves relative paths against the workspace the provider names', async () => {
    const environment = createEnvironment(writesPng)
    void new LocalAttachmentStore(environment.ctx, { dshHome: home })
    const service = new RenderServiceImpl(environment.ctx, resolveSettings({ outputDir: 'figs' }))
    const seen: AbortSignal[] = []
    service.registerWorld({ world: (scope) => { seen.push(scope.signal); return Promise.resolve({ fs: environment.fs, subprocess: environment.processes, workspace: '/elsewhere' }) } })
    cleanup.push(async () => { await service.dispose(); await environment.ctx.fiber.dispose() })
    const signal = open()
    await service.render(GRAPH, { signal })
    expect(seen).toEqual([environment.processes.spawns[0]?.signal])
    expect(seen[0]).not.toBe(signal)
    expect(environment.processes.spawns[0]?.cwd).toBe('/elsewhere')
    expect(environment.processes.spawns[0]?.argv.at(-1)).toBe('/elsewhere/figs/x.dot')
  })

  it.each(['timeout', 'disposal'] as const)('cancels a pending environment provider on %s', async (stop) => {
    vi.useFakeTimers()
    const { service, processes } = boot(writesPng, { renderers: { graphviz: { timeoutMs: 10 } } })
    const providerSignal = Promise.withResolvers<AbortSignal>()
    const caller = new AbortController()
    service.registerWorld({
      world: ({ signal }) => {
        const waiting = Promise.withResolvers<never>()
        signal.addEventListener('abort', () => { waiting.reject(signal.reason) }, { once: true })
        providerSignal.resolve(signal)
        return waiting.promise
      },
    })
    const running = reject(service.render(GRAPH, { signal: caller.signal }))
    const signal = await providerSignal.promise
    const disposing = stop === 'disposal' ? service.dispose() : undefined
    try {
      await vi.advanceTimersByTimeAsync(stop === 'timeout' ? 10 : 0)
      expect(signal.aborted).toBe(true)
      expect((await running).code).toBe(stop === 'timeout' ? 'RENDER_TIMEOUT' : 'RENDER_CLOSED')
      expect(processes.spawns).toHaveLength(0)
    } finally {
      caller.abort(new RenderError('test cleanup', 'RENDER_CLOSED'))
      await Promise.all([running, disposing])
    }
  })

  it('runs in the render directory when the world names no workspace', async () => {
    const environment = createEnvironment(writesPng)
    void new LocalAttachmentStore(environment.ctx, { dshHome: home })
    const service = new RenderServiceImpl(environment.ctx, resolveSettings({}))
    service.registerWorld({ world: () => Promise.resolve({ fs: environment.fs, subprocess: environment.processes }) })
    cleanup.push(async () => { await service.dispose(); await environment.ctx.fiber.dispose() })
    await service.render(GRAPH, { signal: open() })
    expect(environment.processes.spawns[0]?.cwd).toBe(DIR)
  })
})

it('keeps concurrent renders with the same name from reading each other’s source or output', async () => {
  const firstStarted = Promise.withResolvers<undefined>()
  const releaseFirst = Promise.withResolvers<undefined>()
  const secondPng = await solid(2, 1)
  let calls = 0
  const { service } = boot(async (spec, fs) => {
    if (calls++ === 0) {
      firstStarted.resolve(undefined)
      await releaseFirst.promise
    }
    const input = fs.text(spec.argv.at(-1) ?? '')
    fs.put(spec.argv[spec.argv.indexOf('-o') + 1] ?? '', input === GRAPH.source ? PNG_1X1 : secondPng)
    return {}
  })
  const first = service.render(GRAPH, { signal: open() })
  await firstStarted.promise
  const second = service.render({ ...GRAPH, source: 'digraph { a -> b }' }, { signal: open() })
  await setImmediate()
  releaseFirst.resolve(undefined)
  const results = await Promise.all([first, second])
  expect(results.map(result => result.outputs[0]?.attachment)).toMatchObject([
    { kind: 'image', ref: { width: 1 } },
    { kind: 'image', ref: { width: 2 } },
  ])
})

it.each([
  { name: 'runs renders independently in filesystems with the same output directory key', shared: false },
  { name: 'queues renders for agents sharing one environment through distinct filesystem providers', shared: true },
])('$name', async ({ shared }) => {
  const started = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const { service, fs, processes } = boot(async (spec, files) => {
    started.resolve(undefined)
    await release.promise
    return writesPng(spec, files)
  })
  const firstEnvironment = 'environment-a' as RenderWorld['environmentId']
  const secondEnvironment = shared ? firstEnvironment : 'environment-b' as RenderWorld['environmentId']
  service.registerWorld({
    world: () => Promise.resolve({ fs, subprocess: processes, workspace: WORKSPACE, environmentId: firstEnvironment }),
  })
  const second = createEnvironment(writesPng)
  const firstRender = service.render(GRAPH, { signal: open() })
  await started.promise
  service.registerWorld({
    world: () => Promise.resolve({
      fs: second.fs,
      subprocess: second.processes,
      workspace: WORKSPACE,
      environmentId: secondEnvironment,
    }),
  })
  const secondRender = service.render(GRAPH, { signal: open() })
  try {
    await setImmediate()
    expect(second.processes.spawns).toHaveLength(shared ? 0 : 1)
  } finally {
    release.resolve(undefined)
    await Promise.all([firstRender, secondRender])
    await second.ctx.fiber.dispose()
  }
  expect(second.processes.spawns).toHaveLength(1)
})

describe('limits', () => {
  it('refuses an oversized source before touching the environment', async () => {
    const { service, fs, processes } = boot(writesPng, { renderers: { graphviz: { maxSourceBytes: 5 } } })
    const error = await reject(service.render({ kind: 'graphviz', source: 'digraph {}' }, { signal: open() }))
    expect(error.code).toBe('RENDER_TOO_LARGE')
    expect(fs.files.size).toBe(0)
    expect(processes.spawns).toHaveLength(0)
  })

  it('refuses an output beyond the byte limit, by its reported size and by the read bound', async () => {
    const { service, fs } = boot(writesPng, { renderers: { graphviz: { maxOutputBytes: 10 } } })
    expect((await reject(service.render(GRAPH, { signal: open() }))).code).toBe('RENDER_TOO_LARGE')
    const unsized = boot(writesPng, { renderers: { graphviz: { maxOutputBytes: 10 } } })
    unsized.fs.stat = (target) => {
      const file = unsized.fs.files.get(target.targetKey)
      return Promise.resolve(file === undefined ? undefined : { version: `${file.version}` as never, type: 'file' })
    }
    const error = await reject(unsized.service.render(GRAPH, { signal: open() }))
    expect(error).toMatchObject({ code: 'RENDER_TOO_LARGE' })
    expect(error.cause).toBeInstanceOf(FsError)
    expect(fs).toBeDefined()
  })

  it('refuses a PDF beyond the source limit and a path that is not a file', async () => {
    const { service, fs } = boot(writesPng, { renderers: { 'pdf-page': { maxSourceBytes: 4 } } })
    fs.put(`${WORKSPACE}/big.pdf`, '%PDF-1.7 and more')
    expect((await reject(service.render({ kind: 'pdf-page', source: 'big.pdf' }, { signal: open() }))).code).toBe('RENDER_TOO_LARGE')
    const missing = await reject(service.render({ kind: 'pdf-page', source: 'absent.pdf' }, { signal: open() }))
    expect(missing).toMatchObject({ code: 'RENDER_INPUT_INVALID' })
    expect(missing.message).toContain('is not a PDF file')
  })

  it('refuses more pages than one result may carry as images', async () => {
    const { service, processes } = boot(writesPng, {}, { maxImagesPerMessage: 1 })
    const error = await reject(service.render({ kind: 'pdf-page', source: 'a.pdf', options: { pages: [1, 2] } }, { signal: open() }))
    expect(error).toMatchObject({ code: 'RENDER_INPUT_INVALID' })
    expect(error.message).toContain('at most 1 images')
    expect(processes.spawns).toHaveLength(0)
  })

  it('maps an image the attachment store refuses to RENDER_TOO_LARGE', async () => {
    const { service } = boot(writesPng, {}, { maxImageBytes: 10 })
    expect(await reject(service.render(GRAPH, { signal: open() }))).toMatchObject({ code: 'RENDER_TOO_LARGE' })
  })
})

describe('outputs', () => {
  it('reports a renderer that exits zero without writing, and one that leaves a stale file', async () => {
    const { service, fs } = boot(() => ({}))
    const missing = await reject(service.render(GRAPH, { signal: open() }))
    expect(missing).toMatchObject({ code: 'RENDER_OUTPUT_MISSING' })
    fs.put(`${DIR}/x.png`, PNG_1X1)
    expect((await reject(service.render(GRAPH, { signal: open() }))).code).toBe('RENDER_OUTPUT_MISSING')
  })

  it('reports an output that is not a PNG and an SVG output that is not an SVG', async () => {
    const { service } = boot((spec, fs) => {
      fs.put(spec.argv[spec.argv.indexOf('-o') + 1] ?? '', 'not an image')
      return {}
    })
    expect(await reject(service.render(GRAPH, { signal: open() }))).toMatchObject({ code: 'RENDER_FAILED', message: expect.stringContaining('not a valid PNG') as string })
    expect(await reject(service.render({ ...GRAPH, options: { name: 'x', format: 'svg' } }, { signal: open() }))).toMatchObject({ code: 'RENDER_FAILED', message: expect.stringContaining('not an SVG') as string })
  })

  it('overwrites the outputs of an identical request', async () => {
    const { service, processes } = boot(writesPng)
    const first = await service.render(GRAPH, { signal: open() })
    const second = await service.render(GRAPH, { signal: open() })
    expect(second.outputs[0]?.path).toBe(first.outputs[0]?.path)
    expect(processes.spawns).toHaveLength(2)
  })
})

describe('process ownership', () => {
  it('terminates a renderer that outlives the timeout and reports RENDER_TIMEOUT', async () => {
    vi.useFakeTimers()
    const { service, processes } = boot(() => ({ hang: true }), { renderers: { graphviz: { timeoutMs: 1000 } } })
    const pending = reject(service.render(GRAPH, { signal: open() }))
    await vi.advanceTimersByTimeAsync(1001)
    const error = await pending
    expect(error.code).toBe('RENDER_TIMEOUT')
    expect(error.message).toContain('exceeded 1000 ms')
    expect(processes.spawns[0]?.signal?.aborted).toBe(true)
  })

  it('stops the renderer when the caller cancels', async () => {
    const { service, processes } = boot(() => ({ hang: true }))
    const controller = new AbortController()
    const pending = service.render(GRAPH, { signal: controller.signal }).then(() => undefined, (cause: unknown) => cause)
    await vi.waitFor(() => { expect(processes.spawns).toHaveLength(1) })
    controller.abort(new Error('user cancelled'))
    expect(await pending).toEqual(new Error('user cancelled'))
    expect(processes.spawns[0]?.signal?.aborted).toBe(true)
  })

  it('refuses a pre-cancelled call without starting a process', async () => {
    const { service, processes } = boot(writesPng)
    const controller = new AbortController()
    controller.abort(new Error('already cancelled'))
    await expect(service.render(GRAPH, { signal: controller.signal })).rejects.toThrow('already cancelled')
    expect(processes.spawns).toHaveLength(0)
  })

  it('aborts running renders on disposal and refuses later calls', async () => {
    const { service, processes } = boot(() => ({ hang: true }))
    const running = reject(service.render(GRAPH, { signal: open() }))
    await vi.waitFor(() => { expect(processes.spawns).toHaveLength(1) })
    await service.dispose()
    expect((await running).code).toBe('RENDER_CLOSED')
    expect(processes.spawns[0]?.signal?.aborted).toBe(true)
    expect((await reject(service.render(GRAPH, { signal: open() }))).code).toBe('RENDER_CLOSED')
  })

  it('terminates survivors of the renderer process range after it exits', async () => {
    const { service, processes } = boot(writesPng)
    processes.survivors = 1
    await service.render(GRAPH, { signal: open() })
    expect(processes.terminated).toHaveLength(1)
  })

  it('terminates the process range once the grace period passes without it ending', async () => {
    vi.useFakeTimers()
    const { service, processes } = boot(writesPng)
    processes.stall = true
    const running = service.render(GRAPH, { signal: open() })
    await vi.advanceTimersByTimeAsync(2000)
    await running
    expect(processes.terminated).toHaveLength(1)
  })

  it('rethrows failures it does not own', async () => {
    const resolving = boot(writesPng)
    vi.spyOn(resolving.processes, 'resolveExecutable').mockRejectedValue(new Error('resolver down'))
    await expect(resolving.service.render(GRAPH, { signal: open() })).rejects.toMatchObject({ code: 'RENDER_FAILED', cause: new Error('resolver down') })

    const reading = boot(writesPng)
    vi.spyOn(reading.fs, 'readBytes').mockRejectedValue(new Error('disk gone'))
    await expect(reading.service.render(GRAPH, { signal: open() })).rejects.toThrow('disk gone')

    const storing = boot(writesPng)
    vi.spyOn(storing.ctx.attachments, 'saveImage').mockRejectedValue(new Error('store down'))
    await expect(storing.service.render(GRAPH, { signal: open() })).rejects.toThrow('store down')
    vi.spyOn(storing.ctx.attachments, 'saveImage').mockRejectedValue(new AttachmentError('quota', 'ATTACHMENT_WRITE_FAILED'))
    await expect(storing.service.render(GRAPH, { signal: open() })).rejects.toMatchObject({ code: 'ATTACHMENT_WRITE_FAILED' })
  })

  it('reports a spawn failure by cause', async () => {
    const missing = boot(() => ({ spawnError: new SubprocessExecutableNotFoundError('dot: not found') }))
    expect(await reject(missing.service.render(GRAPH, { signal: open() }))).toMatchObject({ code: 'RENDER_RENDERER_MISSING' })
    const broken = boot(() => ({ spawnError: new Error('fork failed at /Users/host/private.txt with session=cookie-secret') }))
    const error = await reject(broken.service.render(GRAPH, { signal: open() }))
    expect(error).toMatchObject({ code: 'RENDER_FAILED' })
    expect(error.message).toContain('could not run')
    expect(error.message).not.toMatch(/private\.txt|cookie-secret/u)
    const odd = boot(() => ({ spawnError: 'plain' as never }))
    expect(await reject(odd.service.render(GRAPH, { signal: open() }))).toMatchObject({ code: 'RENDER_FAILED', cause: 'plain' })
  })

  it('stops the renderer when it fails after the caller cancelled', async () => {
    const { service } = boot(() => ({ hang: true, spawnError: new Error('late') }))
    const controller = new AbortController()
    const pending = service.render(GRAPH, { signal: controller.signal }).then(() => undefined, (cause: unknown) => cause)
    controller.abort(new Error('stop'))
    expect(await pending).toEqual(new Error('stop'))
  })
})
