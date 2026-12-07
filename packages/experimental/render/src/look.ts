/**
 * `look` implementation: resolves a target through the service that owns it (the environment filesystem and renderers,
 * the Agent's browser, or the desktop), shapes the image to the configured bounds, and stores it as an attachment.
 * @module @moonweaveai/cantilune-experimental-render/look
 */

import { posix, win32 } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import { AttachmentError } from '@moonweaveai/cantilune-attachment'
import type { ImageAttachmentRef } from '@moonweaveai/cantilune-attachment'
import { FsError } from '@moonweaveai/cantilune-fs'
import type { FileSystem, FsInfo, FsTarget } from '@moonweaveai/cantilune-fs'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { RenderError } from './errors.ts'
import { shapeImage } from './look-image.ts'
import { captureUrl } from './look-url.ts'
import { displayLookTarget, parseLookTarget } from './look-target.ts'
import type { ParsedLookTarget } from './look-target.ts'
import type { LookScope, RenderScope, RenderWorld } from './service-types.ts'
import type { LookCrop, LookRequest, LookResult, LookSettings, RenderFormat, RenderKind, RenderRequest, RenderResult } from './types.ts'

/** A validated `look` request. */
export interface LookSpec {
  /** Classified target. */
  readonly target: ParsedLookTarget
  /** The target as shown in results. */
  readonly display: string
  /** Largest edge in pixels of the result. */
  readonly edge: number
  /** Region to keep, when requested. */
  readonly crop: LookCrop | undefined
}

function invalid(message: string): RenderError {
  return new RenderError(message, 'LOOK_INPUT_INVALID')
}

function integer(field: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) throw invalid(`${field} must be an integer from ${min} to ${max}`)
  return value
}

/**
 * Validate a request against the configured bounds and fill the omitted size.
 * @param settings - `look` settings from `resolveSettings()`.
 * @param request - target, optional size, and optional crop.
 * @returns the fully specified request.
 * @throws RenderError `LOOK_TARGET_INVALID`, `LOOK_UNSUPPORTED_TYPE`, or `LOOK_INPUT_INVALID`.
 */
export function resolveLook(settings: LookSettings, request: LookRequest): LookSpec {
  const target = parseLookTarget(request.target)
  const edge = request.size === undefined ? settings.maxEdge : integer('size', request.size, 1, settings.maxEdge)
  const { crop } = request
  if (crop !== undefined) {
    integer('crop.x', crop.x, 0, Number.MAX_SAFE_INTEGER)
    integer('crop.y', crop.y, 0, Number.MAX_SAFE_INTEGER)
    integer('crop.width', crop.width, 1, Number.MAX_SAFE_INTEGER)
    integer('crop.height', crop.height, 1, Number.MAX_SAFE_INTEGER)
  }
  return { target, display: displayLookTarget(target, request.target), edge, crop }
}

/** What {@link LookRunner} needs from the render service. */
export interface LookHost {
  /** Host context: attachments, tools, and the optional browser and computer-use services. */
  readonly ctx: Context
  /** Settings from `resolveSettings()`. */
  readonly settings: { readonly outputDir: string; readonly look: LookSettings; readonly graceMs: number }
  /** Run one render of an SVG or HTML target. */
  render(request: RenderRequest, scope: RenderScope): Promise<RenderResult>
  /**
   * Rasterize a PDF page in the selected world, enforcing the look source limit once the render directory is acquired.
   * @param path - PDF path in the selected workspace.
   * @param page - 1-based page to rasterize.
   * @param scope - calling Agent and cancellation.
   * @param world - the filesystem and subprocess provider selected for this look.
   * @returns the rendered PNG output.
   */
  renderPdfPage(path: string, page: number, scope: RenderScope, world: RenderWorld): Promise<RenderResult>
  /** Resolve the environment seams of the caller. */
  world(kind: RenderKind | undefined, scope: RenderScope): Promise<RenderWorld>
}

/**
 * Reject a known file size above the look source limit with `LOOK_IMAGE_TOO_LARGE`.
 * @param size - the provider's reported size in bytes, if available.
 * @param maxSourceBytes - the configured source limit.
 */
export function checkLookSourceSize(size: number | undefined, maxSourceBytes: number): void {
  if (size !== undefined && size > maxSourceBytes) {
    throw new RenderError(`the source file is ${size} bytes; look reads at most ${maxSourceBytes}`, 'LOOK_IMAGE_TOO_LARGE')
  }
}

/**
 * Read a look source with a byte bound even when metadata lacks a size.
 * @param fs - the source filesystem.
 * @param target - the confined source file.
 * @param signal - cancellation for the read.
 * @param maxSourceBytes - the configured source limit.
 * @returns the file bytes.
 * @throws RenderError `LOOK_IMAGE_TOO_LARGE` when the read exceeds the limit.
 */
export async function readLookSource(fs: FileSystem, target: FsTarget, signal: AbortSignal, maxSourceBytes: number): Promise<Uint8Array> {
  try {
    return await fs.readBytes(target, signal, maxSourceBytes)
  } catch (error: unknown) {
    if (error instanceof FsError && error.code === 'FS_TOO_LARGE') {
      throw new RenderError(`the source file is larger than the ${maxSourceBytes} bytes look reads`, 'LOOK_IMAGE_TOO_LARGE', { cause: error })
    }
    throw error
  }
}

function isBrowserFailure(error: unknown): error is Error & { code: string } {
  return error instanceof Error && error.name === 'BrowserEnvironmentError' && typeof (error as { code?: unknown }).code === 'string'
}

function unavailable(what: string, plugin: string): RenderError {
  return new RenderError(`${what} needs ${plugin}, which is not mounted in this deployment; use a workspace file or a render result instead`, 'LOOK_SERVICE_UNAVAILABLE')
}

/** Resolves and shapes `look` targets. */
export class LookRunner {
  /** @param host - the render service the runner reads through. */
  constructor(private readonly host: LookHost) {}

  /**
   * Produce the image for a validated request.
   * @param spec - validated request.
   * @param scope - calling agent, execution, and cancellation.
   * @returns the stored image and the full-size dimensions.
   * @throws RenderError with a `LOOK_*` or `RENDER_*` code.
   */
  async run(spec: LookSpec, scope: LookScope): Promise<LookResult> {
    const { look } = this.host.settings
    const { name, data } = await this.acquire(spec.target, scope)
    scope.signal.throwIfAborted()
    const shaped = await shapeImage(data, {
      maxEdge: spec.edge,
      maxBytes: look.maxBytes,
      maxPixels: this.host.ctx.attachments.imageLimits.maxImagePixels,
      crop: spec.crop,
    })
    scope.signal.throwIfAborted()
    let image: ImageAttachmentRef
    try {
      image = await this.host.ctx.attachments.saveImage({ data: shaped.data, mediaType: 'image/png', name })
    } catch (error: unknown) {
      if (error instanceof AttachmentError && (error.code === 'IMAGE_DIMENSION_TOO_LARGE' || error.code === 'IMAGE_TOO_MANY_PIXELS' || error.code === 'IMAGE_TOO_LARGE')) {
        throw new RenderError('the image is larger than this deployment stores; pass a smaller size or crop', 'LOOK_IMAGE_TOO_LARGE', { cause: error })
      }
      throw error
    }
    return {
      kind: spec.target.kind,
      target: spec.display,
      fullWidth: shaped.fullWidth,
      fullHeight: shaped.fullHeight,
      cropped: spec.crop !== undefined,
      image,
    }
  }

  private acquire(target: ParsedLookTarget, scope: LookScope): Promise<{ name: string; data: Uint8Array }> {
    switch (target.kind) {
      case 'file': return this.file(target, scope)
      case 'pdf-page': return this.pdfPage(target, scope)
      case 'render': return this.renderResult(target, scope)
      case 'url': return this.url(target, scope)
      case 'window': return this.window(target, scope)
    }
  }

  private pngName(path: string): string {
    return `${win32.basename(path).replace(/\.[^.]*$/u, '')}.png`
  }

  /** Resolve a workspace path and refuse anything outside the workspace. */
  private async confine(world: RenderWorld, path: string, signal: AbortSignal): Promise<FsTarget> {
    const options = { ...world.workspace === undefined ? {} : { cwd: world.workspace }, signal }
    const root = await world.fs.resolve('.', options)
    const target = await world.fs.resolve(path, options)
    const foreignAbsolute = posix.isAbsolute(world.fs.processPath(root)) && !posix.isAbsolute(path) && win32.isAbsolute(path)
    if (foreignAbsolute || !world.fs.contains(root, target)) throw new RenderError('the target is outside the Session workspace; use a workspace file', 'LOOK_TARGET_OUTSIDE_WORKSPACE')
    return target
  }

  private async read(world: RenderWorld, path: string, signal: AbortSignal, missing: string): Promise<Uint8Array> {
    const target = await this.confine(world, path, signal)
    const info = await world.fs.stat(target, signal)
    if (info?.type !== 'file') throw new RenderError(missing, 'LOOK_TARGET_NOT_FOUND')
    return await this.readSource(world, target, info, signal)
  }

  private async readSource(world: RenderWorld, target: FsTarget, info: FsInfo, signal: AbortSignal): Promise<Uint8Array> {
    const { maxSourceBytes } = this.host.settings.look
    checkLookSourceSize(info.size, maxSourceBytes)
    return await readLookSource(world.fs, target, signal, maxSourceBytes)
  }

  private async file(target: Extract<ParsedLookTarget, { kind: 'file' }>, scope: LookScope): Promise<{ name: string; data: Uint8Array }> {
    const world = await this.host.world(undefined, scope)
    const data = await this.read(world, target.path, scope.signal, `"${target.path}" is not a file in the workspace`)
    if (target.format === 'raster') return { name: this.pngName(target.path), data }
    const kind = target.format
    const source = new TextDecoder().decode(data)
    const result = await this.host.render({ kind, source, options: { format: 'png' } }, scope)
    return this.output(world, result, scope.signal, this.pngName(target.path))
  }

  private async pdfPage(target: Extract<ParsedLookTarget, { kind: 'pdf-page' }>, scope: LookScope): Promise<{ name: string; data: Uint8Array }> {
    const world = await this.host.world('pdf-page', scope)
    await this.confine(world, target.path, scope.signal)
    const result = await this.host.renderPdfPage(target.path, target.page, scope, world)
    return this.output(world, result, scope.signal, `${win32.basename(target.path).replace(/\.pdf$/iu, '')}-p${target.page}.png`)
  }

  private async output(
    world: RenderWorld,
    result: RenderResult,
    signal: AbortSignal,
    name: string,
  ): Promise<{ name: string; data: Uint8Array }> {
    // Every look render requests PNG, so the first output is the raster the model looks at.
    const [first] = result.outputs
    if (first === undefined || first.attachment.kind !== 'image') throw new RenderError('the renderer produced no image', 'RENDER_OUTPUT_MISSING')
    const data = await this.read(world, first.path, signal, 'the rendered image is no longer in the workspace')
    return { name, data }
  }

  private async renderResult(target: Extract<ParsedLookTarget, { kind: 'render' }>, scope: LookScope): Promise<{ name: string; data: Uint8Array }> {
    const world = await this.host.world(undefined, scope)
    const pageSuffix = target.page === undefined ? '' : `-p${target.page}`
    const candidates: { stem: string; format: RenderFormat }[] = []
    if (target.literalStem !== undefined) {
      candidates.push({ stem: target.literalStem, format: 'png' })
      if (target.page === undefined) candidates.push({ stem: target.literalStem, format: 'svg' })
    }
    candidates.push({ stem: target.stem, format: target.format ?? 'png' })
    if (target.format === undefined && target.page === undefined) candidates.push({ stem: target.stem, format: 'svg' })
    for (const { stem, format } of candidates) {
      const path = `${this.host.settings.outputDir}/${stem}${pageSuffix}.${format}`
      const file = await this.confine(world, path, scope.signal)
      const info = await world.fs.stat(file, scope.signal)
      if (info === undefined) continue
      if (info.type !== 'file') throw new RenderError('the render result is not a file', 'LOOK_TARGET_NOT_FOUND')
      const data = await this.readSource(world, file, info, scope.signal)
      const name = this.pngName(path)
      if (format === 'png') return { name, data }
      const result = await this.host.render({ kind: 'svg', source: new TextDecoder().decode(data), options: { format: 'png' } }, scope)
      return this.output(world, result, scope.signal, name)
    }
    const page = target.page === undefined ? '' : ` for page ${target.page}`
    throw new RenderError(`no render result named "${target.literalStem ?? target.stem}"${page}; use the output name render reported`, 'LOOK_TARGET_NOT_FOUND')
  }

  private async url(target: Extract<ParsedLookTarget, { kind: 'url' }>, scope: LookScope): Promise<{ name: string; data: Uint8Array }> {
    const browser = this.host.ctx.get('browserEnvironment')
    if (browser === undefined) throw unavailable('a URL target', 'the browser runtime of the Session\'s environment (@moonweaveai/cantilune-experimental-browser-use-env)')
    if (scope.agent === undefined) throw new RenderError('a URL target needs the calling Agent\'s browser, and this call has no Agent', 'LOOK_SERVICE_UNAVAILABLE')
    const { look, graceMs } = this.host.settings
    try {
      const data = await browser.run(scope.agent, scope.signal, async (endpoint, signal) => {
        await endpoint.ready()
        return await captureUrl({
          endpoint: endpoint.endpoint,
          url: target.url.href,
          width: look.viewport.width,
          height: look.viewport.height,
          settleMs: look.settleMs,
          closeMs: graceMs,
          signal,
        })
      })
      return { name: `${target.url.hostname.replace(/[^A-Za-z0-9.-]/gu, '-')}.png`, data }
    } catch (error: unknown) {
      if (!isBrowserFailure(error)) throw error
      if (error.code === 'BROWSER_ENV_NOT_BOUND' || error.code === 'BROWSER_ENV_UNSUPPORTED') {
        throw new RenderError('a URL target needs an isolated environment bound to this Session; bind one before looking at a page', 'LOOK_SERVICE_UNAVAILABLE', { cause: error })
      }
      throw new RenderError(`the environment browser is not available (${error.code})`, 'LOOK_CAPTURE_FAILED', { cause: error })
    }
  }

  private async window(target: Extract<ParsedLookTarget, { kind: 'window' }>, scope: LookScope): Promise<{ name: string; data: Uint8Array }> {
    const { ctx } = this.host
    const { agent, execution } = scope
    if (agent === undefined || execution === undefined) throw new RenderError('a window target must be looked at from a tool call of an Agent', 'LOOK_SERVICE_UNAVAILABLE')
    if (ctx.get('computerUse')?.providerName !== 'dsh-computer-use-env' || ctx.tools.get('cua', agent) === undefined) {
      throw unavailable('a window target', 'the environment computer-use provider (@moonweaveai/cantilune-experimental-computer-use-env)')
    }
    const binding = ctx.get('environmentBindings')?.current(agent)
    if (binding?.mounted !== true || binding.data.isolation === 'same-world') {
      throw new RenderError('a window target needs an isolated environment bound to this Session', 'LOOK_SERVICE_UNAVAILABLE')
    }
    const result = await ctx.tools.execute({
      name: 'cua',
      callId: ToolCallId(`${execution.callId}:look`),
      rootCallId: execution.rootCallId,
      parent: execution.token,
      agent,
      arguments: { method: 'screenshot', params: { appHandle: target.appHandle, windowId: target.windowId } },
      signal: scope.signal,
    })
    const image = result.content.find(block => block.type === 'image')
    if (result.isError || image === undefined) {
      throw new RenderError('the desktop could not capture the window; list the windows again with cua and use a current window handle', 'LOOK_CAPTURE_FAILED')
    }
    const ref = image.attachment
    let request
    try {
      const target = { width: ref.width, height: ref.height, maxBytes: ctx.attachments.imageLimits.maxImageBytes }
      request = await ctx.attachments.readImageRequest(ref, target, scope.signal)
    } catch (error: unknown) {
      throw new RenderError('the window capture could not be read back from the attachment store', 'LOOK_CAPTURE_FAILED', { cause: error })
    }
    return { name: `window-${target.windowId}.png`, data: request.data }
  }
}
