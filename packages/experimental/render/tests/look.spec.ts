/**
 * `ctx.render.look()` for workspace targets: files, SVG and HTML sources, PDF pages, and render results, through a test-owned
 * environment, with the size, crop, byte, and confinement bounds that apply to every target kind.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LocalAttachmentStore from '@moonweaveai/cantilune-attachment-local'
import type { Config as AttachmentConfig } from '@moonweaveai/cantilune-attachment-local'
import { AttachmentError } from '@moonweaveai/cantilune-attachment'
import { FsVersion } from '@moonweaveai/cantilune-fs'
import { RenderError, RenderServiceImpl, resolveSettings } from '../src/index.ts'
import type { Config, LookRequest, LookResult } from '../src/index.ts'
import { halves, noise, sample, solid } from './look-support.ts'
import { createEnvironment, PNG_1X1, WORKSPACE } from './support.ts'
import type { RendererScript } from './support.ts'
import * as shaping from '../src/look-image.ts'

const DIR = `${WORKSPACE}/.cantilune/render`
const open = (): AbortSignal => new AbortController().signal

let home: string
let cleanup: (() => Promise<void>)[] = []

beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'dsh-look-')) })
afterEach(async () => {
  vi.useRealTimers()
  for (const close of cleanup.reverse()) await close()
  cleanup = []
  await rm(home, { recursive: true, force: true })
})

function boot(script: RendererScript = () => ({}), config: Config = {}, attachments: AttachmentConfig = {}) {
  const environment = createEnvironment(script)
  const store = new LocalAttachmentStore(environment.ctx, { dshHome: home, ...attachments })
  const service = new RenderServiceImpl(environment.ctx, resolveSettings(config))
  service.registerWorld({ world: () => Promise.resolve({ fs: environment.fs, subprocess: environment.processes, workspace: WORKSPACE }) })
  cleanup.push(async () => { await service.dispose(); await environment.ctx.fiber.dispose() })
  const look = (request: LookRequest, signal: AbortSignal = open()): Promise<LookResult> => service.look(request, { signal })
  const failure = async (request: LookRequest): Promise<RenderError> => {
    const error = await look(request).then(() => undefined, (cause: unknown) => cause)
    expect(error).toBeInstanceOf(RenderError)
    return error as RenderError
  }
  const rejection = async (request: LookRequest): Promise<unknown> => await look(request).then(() => undefined, (cause: unknown) => cause)
  const bytes = async (result: LookResult): Promise<Uint8Array> => (await environment.ctx.attachments.readImage(result.image)).data
  return { ...environment, service, store, look, failure, rejection, bytes }
}

describe('request validation', () => {
  it('resolves the default size from configuration and refuses sizes and crops outside the bounds', async () => {
    const { failure } = boot(() => ({}), { look: { maxEdge: 800 } })
    for (const request of [
      { target: 'a.png', size: 0 }, { target: 'a.png', size: 801 }, { target: 'a.png', size: 1.5 },
      { target: 'a.png', crop: { x: -1, y: 0, width: 1, height: 1 } },
      { target: 'a.png', crop: { x: 0, y: 0.5, width: 1, height: 1 } },
      { target: 'a.png', crop: { x: 0, y: 0, width: 0, height: 1 } },
      { target: 'a.png', crop: { x: 0, y: 0, width: 1, height: Number.NaN } },
    ] satisfies LookRequest[]) {
      expect((await failure(request)).code, JSON.stringify(request)).toBe('LOOK_INPUT_INVALID')
    }
    expect((await failure({ target: 'notes.txt' })).code).toBe('LOOK_UNSUPPORTED_TYPE')
  })
})

describe('workspace files', () => {
  it('returns a PNG the model can see, stores it as an attachment, and reports the full-size dimensions', async () => {
    const { fs, look, bytes } = boot()
    fs.put(`${WORKSPACE}/shots/chart.png`, await solid(40, 20))
    const result = await look({ target: 'shots/chart.png' })
    expect(result).toMatchObject({ kind: 'file', target: 'shots/chart.png', fullWidth: 40, fullHeight: 20, cropped: false })
    expect(result.image).toMatchObject({ mediaType: 'image/png', width: 40, height: 20, name: 'chart.png' })
    expect((await bytes(result)).byteLength).toBe(result.image.bytes)
  })

  it('decodes JPEG, WebP, and GIF files to PNG', async () => {
    const { fs, look } = boot()
    const sharp = (await import('sharp')).default
    const base = await solid(16, 8)
    fs.put(`${WORKSPACE}/a.jpg`, await sharp(base).jpeg().toBuffer())
    fs.put(`${WORKSPACE}/a.webp`, await sharp(base).webp().toBuffer())
    fs.put(`${WORKSPACE}/a.gif`, await sharp(base).gif().toBuffer())
    for (const name of ['a.jpg', 'a.webp', 'a.gif']) {
      const result = await look({ target: name })
      expect(result.image.mediaType, name).toBe('image/png')
      expect(result.image.width, name).toBe(16)
    }
  })

  it('applies the EXIF orientation before cropping', async () => {
    const { fs, look } = boot()
    const sharp = (await import('sharp')).default
    fs.put(`${WORKSPACE}/turned.jpg`, await sharp(await solid(30, 10)).withMetadata({ orientation: 6 }).jpeg().toBuffer())
    const result = await look({ target: 'turned.jpg' })
    expect([result.fullWidth, result.fullHeight]).toEqual([10, 30])
  })

  it('scales down to size and never enlarges', async () => {
    const { fs, look } = boot()
    fs.put(`${WORKSPACE}/big.png`, await solid(400, 200))
    expect(await look({ target: 'big.png', size: 100 })).toMatchObject({ fullWidth: 400, image: { width: 100, height: 50 } })
    expect(await look({ target: 'big.png', size: 1000 })).toMatchObject({ image: { width: 400, height: 200 } })
  })

  it('caps an unrequested size at the configured maximum edge', async () => {
    const { fs, look } = boot(() => ({}), { look: { maxEdge: 64 } })
    fs.put(`${WORKSPACE}/big.png`, await solid(400, 200))
    expect(await look({ target: 'big.png' })).toMatchObject({ image: { width: 64, height: 32 } })
  })

  it('keeps the cropped region at its own resolution and reports the full-size image it came from', async () => {
    const { fs, look, bytes } = boot()
    fs.put(`${WORKSPACE}/split.png`, await halves(40, 20))
    const right = await look({ target: 'split.png', crop: { x: 20, y: 0, width: 20, height: 20 } })
    expect(right).toMatchObject({ cropped: true, fullWidth: 40, fullHeight: 20, image: { width: 20, height: 20 } })
    expect(await sample(await bytes(right), 'left')).toBe('0000ff')
    const left = await look({ target: 'split.png', crop: { x: 0, y: 0, width: 20, height: 10 }, size: 10 })
    expect(left.image).toMatchObject({ width: 10, height: 5 })
    expect(await sample(await bytes(left), 'right')).toBe('ff0000')
  })

  it('refuses a crop that leaves the image and says how large the image is', async () => {
    const { fs, failure } = boot()
    fs.put(`${WORKSPACE}/small.png`, await solid(40, 20))
    const error = await failure({ target: 'small.png', crop: { x: 30, y: 0, width: 20, height: 10 } })
    expect(error.code).toBe('LOOK_CROP_INVALID')
    expect(error.message).toContain('40x20 px')
    expect((await failure({ target: 'small.png', crop: { x: 0, y: 15, width: 10, height: 10 } })).code).toBe('LOOK_CROP_INVALID')
  })

  it('scales an image that exceeds the byte bound until it fits', async () => {
    const { fs, look } = boot(() => ({}), { look: { maxBytes: 20_000 } })
    fs.put(`${WORKSPACE}/noise.png`, await noise(128, 128))
    const result = await look({ target: 'noise.png' })
    expect(result.image.bytes).toBeLessThanOrEqual(20_000)
    expect(result.image.width).toBeLessThan(128)
    expect(result.fullWidth).toBe(128)
  })

  it('refuses an image that no scale fits into the byte bound', async () => {
    const { fs, failure } = boot(() => ({}), { look: { maxBytes: 100 } })
    fs.put(`${WORKSPACE}/noise.png`, await noise(256, 256))
    const error = await failure({ target: 'noise.png' })
    expect(error.code).toBe('LOOK_IMAGE_TOO_LARGE')
    expect(error.message).toContain('100 byte')
  })

  it('refuses a file larger than the read bound, by stat and by the read itself', async () => {
    const { fs, failure } = boot(() => ({}), { look: { maxSourceBytes: 50 } })
    fs.put(`${WORKSPACE}/big.png`, await solid(64, 64))
    expect((await failure({ target: 'big.png' })).code).toBe('LOOK_IMAGE_TOO_LARGE')
    vi.spyOn(fs, 'stat').mockResolvedValue({ version: FsVersion('1'), type: 'file' })
    const error = await failure({ target: 'big.png' })
    expect(error.code).toBe('LOOK_IMAGE_TOO_LARGE')
    expect(error.message).toContain('larger than the 50 bytes')
  })

  it('passes a read failure that is not a size failure through', async () => {
    const { fs, rejection } = boot()
    fs.put(`${WORKSPACE}/a.png`, await solid(8, 8))
    vi.spyOn(fs, 'readBytes').mockRejectedValue(new Error('disk failure'))
    expect(await rejection({ target: 'a.png' })).toMatchObject({ message: 'disk failure' })
  })

  it('reports bytes that are not an image, and an image above the pixel bound', async () => {
    const { fs, failure } = boot(() => ({}), {}, { maxImagePixels: 100 })
    fs.put(`${WORKSPACE}/broken.png`, 'not an image')
    expect((await failure({ target: 'broken.png' })).code).toBe('LOOK_CAPTURE_FAILED')
    fs.put(`${WORKSPACE}/wide.png`, await solid(64, 64))
    expect((await failure({ target: 'wide.png' })).code).toBe('LOOK_CAPTURE_FAILED')
  })

  it('reports an image the attachment store will not keep, and passes other storage failures through', async () => {
    const { fs, failure, rejection, store } = boot()
    fs.put(`${WORKSPACE}/a.png`, await solid(8, 8))
    const save = vi.spyOn(store, 'saveImage').mockRejectedValueOnce(new AttachmentError('too many pixels', 'IMAGE_TOO_MANY_PIXELS'))
    expect((await failure({ target: 'a.png' })).code).toBe('LOOK_IMAGE_TOO_LARGE')
    save.mockRejectedValueOnce(new AttachmentError('disk', 'ATTACHMENT_WRITE_FAILED'))
    expect(await rejection({ target: 'a.png' })).toMatchObject({ code: 'ATTACHMENT_WRITE_FAILED' })
  })

  it('reports a missing file and a directory as not found without naming a Host path', async () => {
    const { failure } = boot()
    const error = await failure({ target: 'missing/a.png' })
    expect(error.code).toBe('LOOK_TARGET_NOT_FOUND')
    expect(error.message).toBe('"missing/a.png" is not a file in the workspace')
  })
})

describe('a world without a workspace directory', () => {
  it('resolves paths against the filesystem default', async () => {
    const { fs, service } = boot()
    service.registerWorld({ world: () => Promise.resolve({ fs, subprocess: boot().processes }) })
    fs.put(`${WORKSPACE}/a.png`, await solid(8, 8))
    expect(await service.look({ target: 'a.png' }, { signal: open() })).toMatchObject({ fullWidth: 8 })
  })
})

describe('confinement', () => {
  it('refuses paths that resolve outside the workspace, relative or absolute', async () => {
    const { fs, failure } = boot()
    fs.put('/etc/secret.png', await solid(8, 8))
    fs.put('/work-other/a.png', await solid(8, 8))
    for (const target of ['../etc/secret.png', '/etc/secret.png', 'a/../../etc/secret.png', '/work-other/a.png', 'C:\\Users\\host\\private.png']) {
      const error = await failure({ target })
      expect(error.code, target).toBe('LOOK_TARGET_OUTSIDE_WORKSPACE')
      expect(error.message).toContain('outside the Session workspace')
      expect(error.message).not.toContain(target)
    }
  })

  it('accepts an absolute path that is inside the workspace', async () => {
    const { fs, look } = boot()
    fs.put(`${WORKSPACE}/in/a.png`, await solid(8, 8))
    expect(await look({ target: `${WORKSPACE}/in/a.png` })).toMatchObject({ kind: 'file', fullWidth: 8 })
  })

  it('refuses a PDF page outside the workspace before rendering', async () => {
    const { fs, failure, processes } = boot()
    fs.put('/etc/x.pdf', '%PDF')
    expect((await failure({ target: '../etc/x.pdf#page=1' })).code).toBe('LOOK_TARGET_OUTSIDE_WORKSPACE')
    expect(processes.spawns).toHaveLength(0)
  })
})

describe('SVG and HTML sources', () => {
  const rasterize: RendererScript = (spec, fs) => {
    const screenshot = spec.argv.find(arg => arg.startsWith('--screenshot='))
    fs.put(screenshot === undefined ? spec.argv[spec.argv.indexOf('-o') + 1] ?? '' : screenshot.slice('--screenshot='.length), PNG_1X1)
    return {}
  }

  it('renders an SVG file through the render service and looks at the PNG', async () => {
    const { fs, look, processes } = boot(rasterize)
    fs.put(`${WORKSPACE}/figure.svg`, '<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script><circle r="5"/></svg>')
    const result = await look({ target: 'figure.svg' })
    expect(result).toMatchObject({ kind: 'file', target: 'figure.svg', fullWidth: 1, image: { name: 'figure.png' } })
    expect(processes.spawns.map(spawn => spawn.argv[0])).toEqual(['rsvg-convert'])
    expect(fs.text(`${DIR}/svg-${[...fs.files.keys()].find(key => key.endsWith('.svg') && key.includes('/render/'))?.match(/svg-([0-9a-f]+)\.svg$/u)?.[1] ?? ''}.svg`)).not.toContain('script')
  })

  it('renders an HTML file in the environment browser', async () => {
    const { fs, look, processes } = boot(rasterize)
    fs.put(`${WORKSPACE}/page.html`, '<h1>Report</h1>')
    expect(await look({ target: 'page.html' })).toMatchObject({ kind: 'file', image: { name: 'page.png' } })
    expect(processes.spawns.map(spawn => spawn.argv[0])).toEqual(['chromium'])
  })

  it('reports the renderer failure when the source is rejected', async () => {
    const { fs, failure } = boot(() => ({ exitCode: 1, stderr: 'boom' }))
    fs.put(`${WORKSPACE}/figure.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>')
    expect((await failure({ target: 'figure.svg' })).code).toMatch(/^RENDER_/u)
  })
})

describe('PDF pages', () => {
  const rasterize: RendererScript = (spec, fs) => {
    fs.put(`${spec.argv.at(-1)}.png`, PNG_1X1)
    return {}
  }

  it('rasterizes the named page and looks at it', async () => {
    const { fs, look, processes } = boot(rasterize)
    fs.put(`${WORKSPACE}/papers/p.pdf`, '%PDF-1.7')
    const result = await look({ target: 'papers/p.pdf#page=3' })
    expect(result).toMatchObject({ kind: 'pdf-page', target: 'papers/p.pdf#page=3', image: { name: 'p-p3.png' } })
    expect(processes.spawns[0]?.argv.slice(0, 9)).toEqual(['pdftoppm', '-png', '-r', '144', '-f', '3', '-l', '3', '-singlefile'])
  })

  it('takes page 1 when the target names no page', async () => {
    const { fs, look, processes } = boot(rasterize)
    fs.put(`${WORKSPACE}/p.pdf`, '%PDF-1.7')
    await look({ target: 'p.pdf' })
    expect(processes.spawns[0]?.argv.slice(5, 8)).toEqual(['1', '-l', '1'])
  })

  it('reports a PDF that is not in the workspace', async () => {
    const { failure } = boot(rasterize)
    expect((await failure({ target: 'absent.pdf' })).code).toBe('RENDER_INPUT_INVALID')
  })

  it('refuses an oversized PDF before running a rasterizer even if the output would fit', async () => {
    const { failure, fs, processes } = boot(rasterize, { look: { maxSourceBytes: 128 } })
    fs.put(`${WORKSPACE}/large.pdf`, '%PDF-1.7'.padEnd(129, ' '))
    expect((await failure({ target: 'large.pdf#page=2' })).code).toBe('LOOK_IMAGE_TOO_LARGE')
    expect(processes.spawns).toHaveLength(0)
  })

  it('refuses a PDF that grows past the look limit while waiting for the render directory', async () => {
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const { failure, fs, processes, service } = boot(async (spec, files) => {
      if (spec.argv[0] === 'pdftoppm') return rasterize(spec, files)
      started.resolve(undefined)
      await release.promise
      files.put(spec.argv[spec.argv.indexOf('-o') + 1] ?? '', PNG_1X1)
      return {}
    }, { look: { maxSourceBytes: 128 }, renderers: { 'pdf-page': { maxSourceBytes: 256 } } })
    const path = `${WORKSPACE}/growing.pdf`
    fs.put(path, '%PDF-1.7')
    const first = service.render({ kind: 'graphviz', source: 'digraph {}' }, { signal: open() })
    await started.promise
    const queued = failure({ target: 'growing.pdf' })
    try {
      await setImmediate()
      expect(processes.spawns).toHaveLength(1)
      fs.put(path, '%PDF-1.7'.padEnd(129, ' '))
    } finally {
      release.resolve(undefined)
      await first
    }
    expect((await queued).code).toBe('LOOK_IMAGE_TOO_LARGE')
    expect(processes.spawns.map(spec => spec.argv[0])).toEqual(['dot'])
  })
})

describe('render results', () => {
  it('looks at a PNG a render wrote, by its file name stem', async () => {
    const { fs, look } = boot()
    fs.put(`${DIR}/mermaid-0123456789ab.png`, await solid(30, 10))
    expect(await look({ target: 'render:mermaid-0123456789ab' })).toMatchObject({
      kind: 'render', target: 'render:mermaid-0123456789ab', fullWidth: 30, image: { name: 'mermaid-0123456789ab.png' },
    })
  })

  it('looks at one page of a multi-page render', async () => {
    const { fs, look } = boot()
    fs.put(`${DIR}/paper-p2.png`, await solid(12, 12))
    expect(await look({ target: 'render:paper#page=2' })).toMatchObject({ kind: 'render', fullWidth: 12 })
  })

  it('inspects a sanitized SVG render by stem and distinguishes formats sharing that stem', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><script>doNotRun()</script><rect width="20" height="10"/></svg>'
    const { fs, look, service } = boot(async (spec, files) => {
      const out = spec.argv[spec.argv.indexOf('-o') + 1] ?? ''
      if (spec.argv[0] === 'dot') files.put(out, svg)
      else {
        expect(files.text(spec.argv.at(-1) ?? '')).not.toContain('doNotRun')
        files.put(out, await solid(20, 10))
      }
      return {}
    })
    await service.render({ kind: 'graphviz', source: 'digraph {}', options: { format: 'svg', name: 'chart' } }, { signal: open() })
    expect(await look({ target: 'render:chart' })).toMatchObject({ kind: 'render', fullWidth: 20 })
    fs.put(`${DIR}/chart.png`, PNG_1X1)
    expect(await look({ target: 'render:chart' })).toMatchObject({ fullWidth: 1 })
    expect(await look({ target: 'render:chart.svg' })).toMatchObject({ fullWidth: 20 })
    expect(await look({ target: 'render:chart.png' })).toMatchObject({ fullWidth: 1 })
  })

  it.each(['svg', 'png'] as const)('prefers a render stem ending in .%s over a matching filename', async (extension) => {
    const diagram = await solid(24, 12)
    const { fs, look, service } = boot((spec, files) => {
      files.put(spec.argv[spec.argv.indexOf('-o') + 1] ?? '', spec.argv[0] === 'dot' ? diagram : PNG_1X1)
      return {}
    })
    const name = `chart.${extension}`
    fs.put(`${DIR}/${name}`, extension === 'png' ? PNG_1X1 : '<svg xmlns="http://www.w3.org/2000/svg"/>')
    await service.render({ kind: 'graphviz', source: 'digraph {}', options: { name } }, { signal: open() })
    expect(await look({ target: `render:${name}` })).toMatchObject({ fullWidth: 24, image: { name: `${name}.png` } })
  })

  it('names the missing result and the page that was asked for', async () => {
    const { failure } = boot()
    expect((await failure({ target: 'render:nothing' })).message).toContain('"nothing"')
    const paged = await failure({ target: 'render:nothing#page=4' })
    expect(paged.code).toBe('LOOK_TARGET_NOT_FOUND')
    expect(paged.message).toContain('for page 4')
  })
})

describe('execution world and lifecycle', () => {
  it('never reads on the Host: with no world registered the look is refused', async () => {
    const environment = createEnvironment(() => ({}))
    void new LocalAttachmentStore(environment.ctx, { dshHome: home })
    const service = new RenderServiceImpl(environment.ctx, resolveSettings({}))
    cleanup.push(async () => { await service.dispose(); await environment.ctx.fiber.dispose() })
    await expect(service.look({ target: 'a.png' }, { signal: open() })).rejects.toMatchObject({ code: 'RENDER_ENVIRONMENT_UNAVAILABLE' })
  })

  it('stops a look that outlives its time limit', async () => {
    vi.useFakeTimers()
    const { fs, failure } = boot(() => ({ hang: true }), { look: { timeoutMs: 1000 } })
    fs.put(`${WORKSPACE}/figure.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>')
    const pending = failure({ target: 'figure.svg' })
    await vi.advanceTimersByTimeAsync(1001)
    expect((await pending).code).toBe('RENDER_TIMEOUT')
  })

  it('skips the attachment write when the look deadline expires during shaping', async () => {
    vi.useFakeTimers()
    const { ctx, fs, failure } = boot(() => ({}), { look: { timeoutMs: 10 } })
    fs.put(`${WORKSPACE}/a.png`, PNG_1X1)
    const started = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<Awaited<ReturnType<typeof shaping.shapeImage>>>()
    const shape = vi.spyOn(shaping, 'shapeImage').mockImplementation(() => { started.resolve(undefined); return finish.promise })
    const save = vi.spyOn(ctx.attachments, 'saveImage')
    const result = failure({ target: 'a.png' })
    try {
      await started.promise
      await vi.advanceTimersByTimeAsync(10)
      finish.resolve({ data: PNG_1X1, width: 1, height: 1, fullWidth: 1, fullHeight: 1 })
      expect((await result).code).toBe('RENDER_TIMEOUT')
      expect(save).not.toHaveBeenCalled()
    } finally {
      shape.mockRestore()
    }
  })

  it('rejects a cancelled look even if an already-started attachment write completes', async () => {
    const { ctx, fs, look } = boot()
    fs.put(`${WORKSPACE}/a.png`, PNG_1X1)
    const ref = await ctx.attachments.saveImage({ data: PNG_1X1, mediaType: 'image/png' })
    const started = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<typeof ref>()
    vi.spyOn(ctx.attachments, 'saveImage').mockImplementationOnce(() => { started.resolve(undefined); return finish.promise })
    const control = new AbortController()
    const result = look({ target: 'a.png' }, control.signal)
    await started.promise
    const reason = new Error('caller cancelled')
    control.abort(reason)
    finish.resolve(ref)
    await expect(result).rejects.toBe(reason)
  })

  it('stops when the caller aborts', async () => {
    const { fs, look } = boot(() => ({ hang: true }))
    fs.put(`${WORKSPACE}/figure.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>')
    const control = new AbortController()
    const pending = look({ target: 'figure.svg' }, control.signal)
    const outcome = expect(pending).rejects.toBe(control.signal.reason)
    await vi.waitFor(() => { expect(control.signal.aborted).toBe(false) })
    control.abort(new Error('stop'))
    await expect(pending).rejects.toThrow('stop')
    await outcome.catch(() => undefined)
  })

  it('aborts running looks on dispose and refuses new ones', async () => {
    const { fs, look, service } = boot(() => ({ hang: true }))
    fs.put(`${WORKSPACE}/figure.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>')
    const pending = look({ target: 'figure.svg' })
    await vi.waitFor(() => { expect(fs.files.size).toBeGreaterThan(1) })
    await service.dispose()
    await expect(pending).rejects.toMatchObject({ code: 'RENDER_CLOSED' })
    await expect(look({ target: 'figure.svg' })).rejects.toMatchObject({ code: 'RENDER_CLOSED' })
  })
})
