/**
 * `ctx.render` implementation: writes a source into the workspace of the caller's environment,
 * runs the configured renderer steps through the environment's process seam, and stores the output as an attachment.
 * @module @moonweaveai/cantilune-experimental-render/service
 */

import { posix, win32 } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import { AttachmentError } from '@moonweaveai/cantilune-attachment'
import type { FileAttachmentRef, ImageAttachmentRef } from '@moonweaveai/cantilune-attachment'
import { FsError } from '@moonweaveai/cantilune-fs'
import type { FileSystem, FsTarget, FsTargetKey } from '@moonweaveai/cantilune-fs'
import { SubprocessExecutableNotFoundError } from '@moonweaveai/cantilune-subprocess'
import type { SubprocessHandle, SubprocessOutputReader } from '@moonweaveai/cantilune-subprocess'
import { SOURCE_EXTENSIONS } from './defaults.ts'
import { parseRenderDiagnostic } from './diagnostics.ts'
import type { RenderDiagnostic } from './diagnostics.ts'
import { RenderError } from './errors.ts'
import { resolveRequest } from './request.ts'
import { sanitizeHtml, sanitizeSvg } from './sanitize.ts'
import { checkLookSourceSize, LookRunner, readLookSource, resolveLook } from './look.ts'
import type { LookSpec } from './look.ts'
import type { LookScope, RenderScope, RenderService, RenderWorld, RenderWorldProvider } from './service-types.ts'
import type {
  LookRequest, LookResult, RenderAttachment, RenderKind, RenderRequest, RenderResult, RenderSettings, RenderSpec, RenderedOutput,
  SanitizationReport,
} from './types.ts'

/** Replace each `{name}` token of `template` with its value. */
function substitute(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([A-Za-z]+)\}/gu, (_token, name: string) => values[name] as string)
}

interface StepOutcome {
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
}

type WriteWorld = NonNullable<RenderWorld['environmentId']> | FileSystem

/** Implementation of {@link RenderService}. */
export class RenderServiceImpl implements RenderService {
  private readonly worlds: RenderWorldProvider[] = []
  private readonly inflight = new Map<AbortController, Promise<unknown>>()
  private readonly writes = new Map<WriteWorld, Map<FsTargetKey, Promise<void>>>()
  private closed = false
  private readonly looks: LookRunner

  /**
   * @param ctx - Host context supplying `attachments`.
   * @param settings - settings from `resolveSettings()`.
   */
  constructor(private readonly ctx: Context, private readonly settings: RenderSettings) {
    this.looks = new LookRunner({
      ctx,
      settings,
      render: (request, scope) => this.render(request, scope),
      renderPdfPage: (path, page, scope, world) => this.renderRequest({ kind: 'pdf-page', source: path, options: { pages: [page] } }, scope, world),
      world: (kind, scope) => this.world(kind, scope),
    })
  }

  resolve(request: RenderRequest): RenderSpec {
    return resolveRequest(this.settings, request)
  }

  registerWorld(provider: RenderWorldProvider): () => void {
    this.worlds.push(provider)
    return () => {
      const index = this.worlds.indexOf(provider)
      if (index >= 0) this.worlds.splice(index, 1)
    }
  }

  async render(request: RenderRequest, scope: RenderScope): Promise<RenderResult> {
    return await this.renderRequest(request, scope)
  }

  private async renderRequest(request: RenderRequest, scope: RenderScope, lookWorld?: RenderWorld): Promise<RenderResult> {
    if (this.closed) throw new RenderError('the render service is closed', 'RENDER_CLOSED', { kind: request.kind })
    const spec = this.resolve(request)
    const { maxImagesPerMessage } = this.ctx.attachments.imageLimits
    if (spec.format === 'png' && spec.pages.length > maxImagesPerMessage) {
      throw new RenderError(`options.pages lists ${spec.pages.length} pages; one result can carry at most ${maxImagesPerMessage} images`, 'RENDER_INPUT_INVALID', { kind: spec.kind })
    }
    const control = new AbortController()
    const run = this.run(spec, scope, control, lookWorld)
    this.inflight.set(control, run)
    try {
      return await run
    } finally {
      this.inflight.delete(control)
    }
  }

  async look(request: LookRequest, scope: LookScope): Promise<LookResult> {
    if (this.closed) throw new RenderError('the render service is closed', 'RENDER_CLOSED')
    const spec = resolveLook(this.settings.look, request)
    const control = new AbortController()
    const run = this.runLook(spec, scope, control)
    this.inflight.set(control, run)
    try {
      return await run
    } finally {
      this.inflight.delete(control)
    }
  }

  private runLook(spec: LookSpec, scope: LookScope, control: AbortController): Promise<LookResult> {
    const { timeoutMs } = this.settings.look
    return this.guarded(
      scope,
      control,
      timeoutMs,
      () => new RenderError(`look exceeded ${timeoutMs} ms and was stopped`, 'RENDER_TIMEOUT'),
      signal => this.looks.run(spec, { ...scope, signal }),
    )
  }

  /** Abort every running render and wait until each renderer process range is gone. */
  async dispose(): Promise<void> {
    this.closed = true
    const pending = [...this.inflight]
    for (const [control] of pending) control.abort(new RenderError('the render service closed during the render', 'RENDER_CLOSED'))
    await Promise.allSettled(pending.map(([, run]) => run))
  }

  private async world(kind: RenderKind | undefined, scope: RenderScope): Promise<RenderWorld> {
    for (const provider of [...this.worlds].reverse()) {
      scope.signal.throwIfAborted()
      const world = await provider.world(scope)
      if (world !== undefined) return world
    }
    throw new RenderError(
      'no environment is available: render and look work only inside the Session\'s environment and never on the Host; bind an environment to this Session',
      'RENDER_ENVIRONMENT_UNAVAILABLE',
      { kind },
    )
  }

  private async run(spec: RenderSpec, scope: RenderScope, control: AbortController, lookWorld?: RenderWorld): Promise<RenderResult> {
    return await this.guarded(
      scope,
      control,
      spec.renderer.timeoutMs,
      () => new RenderError(`${spec.kind} rendering exceeded ${spec.renderer.timeoutMs} ms and was terminated`, 'RENDER_TIMEOUT', { kind: spec.kind }),
      async (signal) => {
        const world = lookWorld ?? await this.world(spec.kind, { ...scope, signal })
        signal.throwIfAborted()
        return await this.execute(spec, world, signal, lookWorld === undefined ? undefined : this.settings.look.maxSourceBytes)
      },
    )
  }

  /** Run `body` under the caller's cancellation, one wall-clock limit, and the service's own abort control. */
  private async guarded<T>(
    scope: RenderScope,
    control: AbortController,
    timeoutMs: number,
    timeout: () => RenderError,
    body: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const forward = (): void => { control.abort(scope.signal.reason) }
    if (scope.signal.aborted) forward()
    else scope.signal.addEventListener('abort', forward, { once: true })
    const timer = setTimeout(() => { control.abort(timeout()) }, timeoutMs)
    try {
      control.signal.throwIfAborted()
      const result = await body(control.signal)
      control.signal.throwIfAborted()
      return result
    } catch (error: unknown) {
      control.signal.throwIfAborted()
      throw error
    } finally {
      clearTimeout(timer)
      scope.signal.removeEventListener('abort', forward)
    }
  }

  private async execute(spec: RenderSpec, world: RenderWorld, signal: AbortSignal, lookSourceLimit?: number): Promise<RenderResult> {
    const { fs } = world
    const resolveOptions = { ...world.workspace === undefined ? {} : { cwd: world.workspace }, signal }
    const root = await fs.resolve('.', resolveOptions)
    const rootPath = fs.processPath(root)
    const paths = posix.isAbsolute(rootPath) ? posix : win32
    const confine = async (path: string, access: 'read' | 'write' = 'read'): Promise<FsTarget> => {
      const target = await fs.resolve(path, resolveOptions)
      const foreignAbsolute = paths === posix && !posix.isAbsolute(path) && win32.isAbsolute(path)
      if (foreignAbsolute || !fs.contains(root, target)) throw new RenderError('render reads and writes only within the Session workspace', 'RENDER_INPUT_INVALID', { kind: spec.kind })
      if (access === 'write') {
        // A resolver can preserve a dangling symlink in the missing suffix of a canonical path.
        for (let entry = fs.processPath(target); entry !== rootPath; entry = paths.dirname(entry)) {
          const info = await fs.lstat(entry, undefined, signal).catch((cause: unknown) => {
            throw new RenderError('could not verify the render write path; check workspace access', 'RENDER_FAILED', { kind: spec.kind, cause })
          })
          if (info?.type === 'symlink') throw new RenderError('a render write path contains a dangling symbolic link; remove the link and retry', 'RENDER_INPUT_INVALID', { kind: spec.kind })
          if (info !== undefined) break
        }
      }
      return target
    }
    const outputDir = await confine(this.settings.outputDir)
    return await this.writeInOrder(world.environmentId ?? fs, outputDir.targetKey, signal, async () => {
      const current = await confine(this.settings.outputDir, 'write')
      if (current.targetKey !== outputDir.targetKey) {
        throw new RenderError('the render output directory changed while the call was waiting; retry the render', 'RENDER_FAILED', { kind: spec.kind })
      }
      return await this.executeInDirectory(spec, world, root, fs.processPath(current), confine, signal, lookSourceLimit)
    })
  }

  /** Sequence writes to one directory in one world, including overlapping page and intermediate names. */
  private async writeInOrder<T>(world: WriteWorld, key: FsTargetKey, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    let queue = this.writes.get(world)
    if (queue === undefined) {
      queue = new Map()
      this.writes.set(world, queue)
    }
    const previous = queue.get(key) ?? Promise.resolve()
    const done = Promise.withResolvers<void>()
    const tail = previous.then(() => done.promise)
    queue.set(key, tail)
    const cancelled = Promise.withResolvers<never>()
    const abort = (): void => { cancelled.reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      signal.throwIfAborted()
      await Promise.race([previous, cancelled.promise])
      signal.throwIfAborted()
      return await run()
    } finally {
      signal.removeEventListener('abort', abort)
      done.resolve()
      void tail.then(() => {
        if (queue.get(key) === tail) queue.delete(key)
        if (queue.size === 0 && this.writes.get(world) === queue) this.writes.delete(world)
      })
    }
  }

  private async executeInDirectory(
    spec: RenderSpec,
    world: RenderWorld,
    root: FsTarget,
    directory: string,
    confine: (path: string, access?: 'read' | 'write') => Promise<FsTarget>,
    signal: AbortSignal,
    lookSourceLimit?: number,
  ): Promise<RenderResult> {
    const { fs } = world
    const paths = posix.isAbsolute(directory) ? posix : win32
    const targetFor = (file: string): Promise<FsTarget> => confine(`${this.settings.outputDir}/${file}`, 'write')
    const steps = spec.renderer.commands[spec.format] as readonly (readonly string[])[]
    const args = steps.flat().join('\n')
    const usesPage = args.includes('{page}')
    const report = { removedElements: 0, removedAttributes: 0 }
    let sanitized = false

    let inputPath: string
    let sourcePath: string
    if (spec.kind === 'pdf-page') {
      const target = await confine(spec.source)
      const info = await fs.stat(target, signal)
      if (info?.type !== 'file') throw new RenderError('the source is not a PDF file in the workspace', 'RENDER_INPUT_INVALID', { kind: spec.kind })
      let size = info.size
      if (lookSourceLimit !== undefined) {
        checkLookSourceSize(size, lookSourceLimit)
        size ??= (await readLookSource(fs, target, signal, lookSourceLimit)).byteLength
      }
      if (size !== undefined && size > spec.renderer.maxSourceBytes) {
        throw new RenderError(`the PDF is ${size} bytes; pdf-page accepts at most ${spec.renderer.maxSourceBytes}`, 'RENDER_TOO_LARGE', { kind: spec.kind })
      }
      inputPath = fs.processPath(target)
      sourcePath = paths.relative(fs.processPath(root), inputPath).split(paths.sep).join('/')
      // The filesystem creates parent directories on write. PDF has no generated input file to write.
      if (await fs.stat(await confine(this.settings.outputDir), signal) === undefined) {
        await fs.writeText(await targetFor('.keep'), '', undefined, signal)
      }
    } else {
      const fileName = `${spec.stem}.${SOURCE_EXTENSIONS[spec.kind]}`
      sourcePath = `${this.settings.outputDir}/${fileName}`
      let content = spec.source
      if (spec.kind === 'svg' || spec.kind === 'html') {
        const result = spec.kind === 'svg' ? sanitizeSvg(spec.source) : sanitizeHtml(spec.source)
        content = result.text
        sanitized = true
        add(report, result.report)
      }
      const target = await confine(sourcePath, 'write')
      await fs.writeText(target, content, undefined, signal)
      inputPath = fs.processPath(target)
    }

    const outputs: RenderedOutput[] = []
    for (const page of spec.pages) {
      const stem = usesPage ? `${spec.stem}-p${page}` : spec.stem
      const outputRelative = `${this.settings.outputDir}/${stem}.${spec.format}`
      const outputTarget = await confine(outputRelative, 'write')
      const outputPath = fs.processPath(outputTarget)
      const before = await fs.stat(outputTarget, signal)
      const intermediate = args.includes('{intermediate}') ? fs.processPath(await targetFor(`${spec.stem}.pdf`)) : ''
      const values: Readonly<Record<string, string>> = {
        input: inputPath, output: outputPath, outputStem: paths.join(directory, stem), intermediate,
        dir: directory, format: spec.format, width: String(spec.width), height: String(spec.height), scale: String(spec.scale),
        dpi: String(spec.dpi), page: String(page), background: spec.background,
      }
      for (const template of steps) {
        await this.step(spec, world, template.map(arg => substitute(arg, values)), { ...spec.renderer.env, ...spec.kind === 'matplotlib' || spec.kind === 'plotly' ? { RENDER_OUTPUT: outputPath, RENDER_FORMAT: spec.format } : {} }, { signal, directory, sourceName: paths.basename(inputPath) })
      }
      const confinedOutput = await confine(outputRelative)
      const output = await this.collect(spec, world, confinedOutput, outputRelative, before?.version, signal, page, usesPage, report)
      outputs.push(output)
    }
    if (spec.format === 'svg') sanitized = true
    return { kind: spec.kind, sourcePath, outputs, ...sanitized ? { sanitization: report } : {} }
  }

  private async step(
    spec: RenderSpec,
    world: RenderWorld,
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
    context: { signal: AbortSignal; directory: string; sourceName: string },
  ): Promise<void> {
    const { signal } = context
    const program = argv[0] as string
    try {
      await world.subprocess.resolveExecutable(program, undefined, signal)
    } catch (error: unknown) {
      if (error instanceof SubprocessExecutableNotFoundError) {
        throw new RenderError(`the ${spec.kind} renderer is not installed in the Session's environment; use an environment image that provides it`, 'RENDER_RENDERER_MISSING', { kind: spec.kind, cause: error })
      }
      throw new RenderError(`could not locate the ${spec.kind} renderer in the Session's environment`, 'RENDER_FAILED', { kind: spec.kind, cause: error })
    }
    signal.throwIfAborted()
    const cwd = world.workspace ?? context.directory
    let handle: SubprocessHandle | undefined
    let outcome: StepOutcome
    try {
      handle = world.subprocess.spawn({
        argv, cwd, signal, env,
        stdio: { stdin: 'ignore', stdout: { maxBytes: this.settings.diagnosticBytes }, stderr: { maxBytes: this.settings.diagnosticBytes } },
        graceMs: this.settings.graceMs,
      })
      const exit = await handle.done
      outcome = {
        exitCode: exit.exitCode,
        signal: exit.signal,
        // Both streams were requested in collect mode, so both readers exist.
        stdout: (handle.collected.stdout as SubprocessOutputReader).readFrom(0).text,
        stderr: (handle.collected.stderr as SubprocessOutputReader).readFrom(0).text,
      }
    } catch (error: unknown) {
      handle?.terminate()
      if (signal.aborted) throw signal.reason
      if (error instanceof SubprocessExecutableNotFoundError) {
        throw new RenderError(`the ${spec.kind} renderer is not installed in the Session's environment`, 'RENDER_RENDERER_MISSING', { kind: spec.kind, cause: error })
      }
      throw new RenderError(`the ${spec.kind} renderer could not run in the Session's environment`, 'RENDER_FAILED', { kind: spec.kind, cause: error })
    } finally {
      if (handle !== undefined) await this.release(handle)
    }
    if (signal.aborted) throw signal.reason
    if (outcome.exitCode === 0) return
    throw this.failure(spec, outcome, context.sourceName)
  }

  /** Wait for the whole process range to end; terminate survivors once the grace period passes. */
  private async release(handle: SubprocessHandle): Promise<void> {
    const bound = new AbortController()
    const timer = setTimeout(() => { bound.abort() }, this.settings.graceMs)
    try {
      if (await handle.waitForExit(bound.signal)) return
    } finally {
      clearTimeout(timer)
    }
    handle.terminate()
    await handle.waitForExit()
  }

  private failure(
    spec: RenderSpec,
    outcome: StepOutcome,
    sourceName: string,
  ): RenderError {
    const diagnostic = spec.kind === 'pdf-page' ? undefined : parseRenderDiagnostic(spec.kind, { stderr: outcome.stderr, stdout: outcome.stdout, source: spec.source, sourceName })
    if (diagnostic !== undefined) return syntaxError(spec, diagnostic)
    const how = outcome.exitCode === null ? `was stopped by ${outcome.signal ?? 'a signal'}` : `exited with code ${outcome.exitCode}`
    return new RenderError(`RENDER_FAILED: the ${spec.kind} renderer ${how}; check the source and the environment image`, 'RENDER_FAILED', { kind: spec.kind })
  }

  private async collect(
    spec: RenderSpec,
    world: RenderWorld,
    target: FsTarget,
    relative: string,
    previous: unknown,
    signal: AbortSignal,
    page: number,
    usesPage: boolean,
    report: { removedElements: number; removedAttributes: number },
  ): Promise<RenderedOutput> {
    const { fs } = world
    const info = await fs.stat(target, signal)
    if (info === undefined || info.version === previous || info.type !== 'file') {
      throw new RenderError(`the ${spec.kind} renderer finished without writing ${relative}; check the source and the renderer's output options`, 'RENDER_OUTPUT_MISSING', { kind: spec.kind })
    }
    if (info.size !== undefined && info.size > spec.renderer.maxOutputBytes) {
      throw new RenderError(`the output is ${info.size} bytes; the ${spec.kind} renderer allows at most ${spec.renderer.maxOutputBytes}; lower width, height, scale, or dpi`, 'RENDER_TOO_LARGE', { kind: spec.kind })
    }
    let data: Uint8Array
    try {
      data = await fs.readBytes(target, signal, spec.renderer.maxOutputBytes)
    } catch (error: unknown) {
      if (error instanceof FsError && error.code === 'FS_TOO_LARGE') {
        throw new RenderError(`the output exceeds ${spec.renderer.maxOutputBytes} bytes; lower width, height, scale, or dpi`, 'RENDER_TOO_LARGE', { kind: spec.kind, cause: error })
      }
      throw error
    }
    signal.throwIfAborted()
    const name = posix.basename(relative)
    const attachment = spec.format === 'png' ? await this.saveImage(spec, data, name) : await this.saveSvg(spec, data, name, report)
    return { path: relative, format: spec.format, bytes: data.byteLength, ...usesPage ? { page } : {}, attachment }
  }

  private async saveImage(spec: RenderSpec, data: Uint8Array, name: string): Promise<RenderAttachment> {
    let ref: ImageAttachmentRef
    try {
      ref = await this.ctx.attachments.saveImage({ data, mediaType: 'image/png', name })
    } catch (error: unknown) {
      if (!(error instanceof AttachmentError)) throw error
      if (error.code === 'INVALID_IMAGE' || error.code === 'IMAGE_TYPE_MISMATCH') {
        throw new RenderError(`the ${spec.kind} renderer wrote a file that is not a valid PNG`, 'RENDER_FAILED', { kind: spec.kind, cause: error })
      }
      if (error.code === 'IMAGE_DIMENSION_TOO_LARGE' || error.code === 'IMAGE_TOO_MANY_PIXELS' || error.code === 'IMAGE_TOO_LARGE') {
        throw new RenderError('the image is larger than this deployment stores; lower width, height, scale, or dpi', 'RENDER_TOO_LARGE', { kind: spec.kind, cause: error })
      }
      throw error
    }
    return { kind: 'image', ref }
  }

  private async saveSvg(
    spec: RenderSpec,
    data: Uint8Array,
    name: string,
    report: { removedElements: number; removedAttributes: number },
  ): Promise<RenderAttachment> {
    let clean: string
    try {
      const result = sanitizeSvg(new TextDecoder().decode(data))
      clean = result.text
      add(report, result.report)
    } catch (error: unknown) {
      throw new RenderError(`the ${spec.kind} renderer wrote a file that is not an SVG document`, 'RENDER_FAILED', { kind: spec.kind, cause: error })
    }
    const ref: FileAttachmentRef = await this.ctx.attachments.saveFile({ data: new TextEncoder().encode(clean), name })
    return { kind: 'file', ref }
  }
}

function add(total: { removedElements: number; removedAttributes: number }, part: SanitizationReport): void {
  total.removedElements += part.removedElements
  total.removedAttributes += part.removedAttributes
}

/** Report a source location without disclosing renderer output or source text. */
function syntaxError(spec: RenderSpec, diagnostic: RenderDiagnostic): RenderError {
  const { line, column } = diagnostic
  const where = line === undefined ? '' : ` at line ${line}${column === undefined ? '' : `, column ${column}`}`
  return new RenderError(
    `RENDER_SYNTAX_ERROR in ${spec.kind} source${where}. Fix the source and call render again.`,
    'RENDER_SYNTAX_ERROR',
    { kind: spec.kind, line, column },
  )
}
