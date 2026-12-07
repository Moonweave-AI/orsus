/**
 * Host-facing render interfaces: the execution world a render runs in and the `ctx.render` service contract.
 * These reference filesystem, subprocess, and agent types, so Client programs import `./types.ts` instead.
 * @module @moonweaveai/cantilune-experimental-render/service-types
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { FileSystem } from '@moonweaveai/cantilune-fs'
import type { SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import type { ToolExecution } from '@moonweaveai/cantilune-tools'
import type { LookRequest, LookResult, RenderRequest, RenderResult, RenderSpec } from './types.ts'

type EnvironmentBinding = NonNullable<ReturnType<Context['environmentBindings']['current']>>

/** Caller facts for one render. */
export interface RenderScope {
  /** Agent whose Session owns the render; selects its workspace and environment. */
  readonly agent?: Agent | undefined
  /** Cancels the render; the renderer process range terminates and the call rejects with the abort reason. */
  readonly signal: AbortSignal
}

/** Caller facts for one `look`. */
export interface LookScope extends RenderScope {
  /** Tool execution of the calling `look` call; window targets dispatch the desktop capture as its nested call. */
  readonly execution?: Pick<ToolExecution, 'callId' | 'rootCallId' | 'token'> | undefined
}

/**
 * The execution world of one Session: the process and filesystem seams of its environment.
 * A render writes its source, starts the renderer, and reads its output only through these seams.
 */
export interface RenderWorld {
  /** Filesystem of the environment; the source and outputs live here. */
  readonly fs: FileSystem
  /** Process runtime of the environment; renderers start here and never on the Host. */
  readonly subprocess: SubprocessRuntime
  /** Absolute workspace directory in the environment that relative paths resolve against; the filesystem default when absent. */
  readonly workspace?: string | undefined
  /** Identity shared by Agents mounted in the same isolated environment. Omit when the filesystem instance identifies the world. */
  readonly environmentId?: EnvironmentBinding['data']['environmentId'] | undefined
}

/** Supplies the execution world for a Session, typically the environment binding of its agent. */
export interface RenderWorldProvider {
  /**
   * Resolve the world for one render.
   * @param scope - the calling agent and cancellation.
   * @returns the agent's environment seams, or `undefined` when this provider has none for the caller.
   */
  world(scope: RenderScope): Promise<RenderWorld | undefined>
}

/** Service contract mounted on `ctx.render`. */
export interface RenderService {
  /**
   * Resolve a caller request into a fully specified {@link RenderSpec}: validates the source size and options
   * against the kind's command lines and limits, and fills every omitted option from configuration.
   * @param request - kind, source, and optional options.
   * @returns the specification a render executes.
   * @throws RenderError `RENDER_INPUT_INVALID` or `RENDER_TOO_LARGE`.
   */
  resolve(request: RenderRequest): RenderSpec
  /**
   * Render one request inside the caller's environment.
   * Writes the source into the workspace, runs the configured steps through the environment's process seam,
   * reads the output, and stores it as an attachment. SVG outputs are sanitized in the attachment.
   * Write paths with dangling symbolic links are rejected before use.
   * @param request - kind, source, and optional options.
   * @param scope - calling agent and cancellation.
   * @returns the workspace paths and attachments of every output.
   * @throws RenderError with a `RENDER_*` code; `RENDER_SYNTAX_ERROR` carries the line and column the renderer reported.
   */
  render(request: RenderRequest, scope: RenderScope): Promise<RenderResult>
  /**
   * Produce the image of one target for the model: a workspace file, a PDF page, a render result, a URL, or a window.
   * Files, PDF pages, and render results are read through the caller's environment world; a URL goes through the
   * Agent's environment browser and a window through the desktop of the mounted computer-use provider.
   * The PDF source limit is checked after acquiring the render directory.
   * The image is cropped and scaled to the configured bounds and stored as an attachment.
   * @param request - target, optional size, and optional crop.
   * @param scope - calling agent, calling tool execution, and cancellation.
   * @returns the stored image with the full-size dimensions.
   * @throws RenderError `LOOK_*` for an invalid target, size, or crop, an unmounted service, or a failed capture;
   *   `RENDER_*` for a failed render step.
   */
  look(request: LookRequest, scope: LookScope): Promise<LookResult>
  /**
   * Register a world provider; the most recently registered provider that answers wins.
   * @param provider - supplies environment seams per caller.
   * @returns a disposer that unregisters the provider; calling it again has no effect.
   */
  registerWorld(provider: RenderWorldProvider): () => void
}
