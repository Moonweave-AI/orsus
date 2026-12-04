/**
 * Computer use inside the environment bound to an Agent. The display stack (Xvfb with XFCE and a VNC server, or a
 * headless Wayland compositor) starts in the environment on the first `cua` call and stops after a configured idle
 * time; screenshots, AT-SPI accessibility trees, and input run as commands in the environment through the
 * remote helper. The package registers as the computer-use provider and serves the shared `cua` object API.
 * @module @moonweaveai/dsh-experimental-computer-use-env
 */

import { Buffer } from 'node:buffer'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { admitEncodedImages, type ImageAttachmentRef } from '@moonweaveai/dsh-attachment'
import { ComputerUseProviderName } from '@moonweaveai/dsh-computer-use/brand'
import { Request, NativeScreenshotResult, ScreenshotResult } from '@moonweaveai/dsh-cua/protocol'
import type { CuaAppHandle, CuaOperation } from '@moonweaveai/dsh-cua/api'
import { NativeError } from '@moonweaveai/dsh-cua/native-client'
import { leasedWorldOpener } from '@moonweaveai/dsh-experimental-browser-use-env/src/world.ts'
import type { WorldOpener } from '@moonweaveai/dsh-experimental-browser-use-env'
import { SessionResources } from '@moonweaveai/dsh-experimental-browser-use-runtime'
import type { ContentBlock } from '@moonweaveai/dsh-llm'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import { z } from 'zod'
import { Config, resolveConfig } from './config.ts'
import { DesktopPool } from './desktop.ts'
import { ComputerEnvironmentError } from './errors.ts'
import { DESCRIPTION, GUIDANCE } from './guidance.ts'
import { AgentDesktopSession } from './session.ts'
import type {} from '@moonweaveai/dsh-computer-use'
import type {} from '@moonweaveai/dsh-experimental-environment'
import type {} from '@moonweaveai/dsh-remote-helper'
import type {} from '@moonweaveai/dsh-system-prompt'
import type {} from '@moonweaveai/dsh-tools'

export { ComputerEnvironmentError } from './errors.ts'
export type { ComputerEnvironmentErrorCode } from './errors.ts'
export { Config, resolveConfig } from './config.ts'
export type { ConfigInput, ResolvedConfig } from './config.ts'
export { planStack, desktopEnv } from './desktop.ts'
export type { StackPlan, StackProcess } from './desktop.ts'
export type { DesktopPlacement } from './session.ts'

/** Cordis plugin name. */
export const name = 'experimental-computer-use-env'

/** Services required before the provider registers. */
export const inject = ['agents', 'environments', 'environmentBindings', 'remoteHelper', 'computerUse', 'tools', 'systemPrompt']

/** Same-process dependencies accepted by {@link createComputerEnvironmentPlugin}. */
export interface ComputerEnvironmentPluginOptions {
  /** Clock owning readiness, idle, and command timers; defaults to the system clock. */
  readonly clock?: Clock | undefined
  /** Opens environment execution worlds; defaults to leasing the environment over its remote-helper connection. */
  readonly worlds?: WorldOpener | undefined
}

/** Cordis plugin object registering the environment desktop as the computer-use provider. */
export interface ComputerEnvironmentPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Register the provider and its `cua` tool.
   * @param ctx - Host Cordis context.
   * @param config - validated plugin configuration.
   * @throws Error when the configuration is invalid, before anything registers.
   */
  apply(ctx: Context, config: Config): void
}

/**
 * Build the plugin over explicit dependencies; the module itself is the plugin over the system clock.
 * @param options - clock and world opener.
 * @returns Cordis plugin object.
 */
export function createComputerEnvironmentPlugin(options: ComputerEnvironmentPluginOptions = {}): ComputerEnvironmentPlugin {
  return { name, inject, Config, apply: (ctx, config) => { start(ctx, config, options) } }
}

/**
 * Register the environment desktop as the computer-use provider over the system clock.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, {})
}

type ScreenshotValue = z.infer<typeof ScreenshotResult> & { attachment: { [K in keyof ImageAttachmentRef]: ImageAttachmentRef[K] } }

function renderResult(args: unknown, value: JsonValue): ContentBlock[] {
  if ((args as CuaOperation).method !== 'screenshot') return [{ type: 'text', text: JSON.stringify(value) }]
  const { data: _data, mimeType: _mimeType, attachment, ...metadata } = value as ScreenshotValue
  return [{ type: 'text', text: JSON.stringify(metadata) }, { type: 'image', attachment }]
}

function start(ctx: Context, input: Config, options: ComputerEnvironmentPluginOptions): void {
  const config = resolveConfig(input)
  const clock = options.clock ?? systemClock
  const warn = (message: string, error: unknown): void => { ctx.logger.warn(message, { error }) }
  const pool = new DesktopPool(options.worlds ?? leasedWorldOpener(ctx), config, clock, warn)
  const sessions = new Map<Agent, AgentDesktopSession>()
  const place = (agent: Agent) => {
    const binding = ctx.environmentBindings.current(agent)
    if (binding === undefined) {
      throw new ComputerEnvironmentError(
        `Agent ${agent.id} is not bound to an environment; bind it before it uses the desktop (the /environment command or a charter environment section).`,
        'COMPUTER_ENV_NOT_BOUND',
      )
    }
    if (binding.data.isolation === 'same-world') {
      throw new ComputerEnvironmentError('Computer use runs only inside an isolated environment; the Agent is bound to the Host environment.', 'COMPUTER_ENV_UNSUPPORTED')
    }
    return { environmentId: binding.data.environmentId, workspace: binding.data.workspacePath }
  }
  const resources = new SessionResources<AgentDesktopSession>(ctx, {
    label: name,
    exclusive: false,
    open(agent) {
      const session = new AgentDesktopSession({ place: () => place(agent), pool, config, clock })
      sessions.set(agent, session)
      return Promise.resolve({ value: session, close: () => { sessions.delete(agent); return Promise.resolve() } })
    },
  })
  const screenshot = async (
    agent: Agent, session: AgentDesktopSession, request: CuaOperation, native: JsonValue, signal: AbortSignal,
  ): Promise<JsonValue> => {
    const attachments = ctx.get('attachments')
    const llm = ctx.get('llm')
    const routed = agent.session.requestHeader()?.config
    const provider = routed?.provider ?? agent.options.provider
    const model = routed?.model ?? agent.options.model
    if (attachments === undefined || llm === undefined || provider === undefined || model === undefined) {
      throw new NativeError('SCREENSHOT_UNAVAILABLE', 'Screenshots need an attachment store and a resolvable model route')
    }
    const info = await llm.resolveModelInfo(provider, model, signal)
    if (!info.inputModalities?.includes('image')) throw new NativeError('SCREENSHOT_UNAVAILABLE', `Screenshots need model "${model}" to declare image input`)
    const shot = NativeScreenshotResult.parse(native)
    const [ref] = await admitEncodedImages(attachments, [{ data: shot.data, mediaType: shot.mimeType }])
    const attachment = ref as ImageAttachmentRef
    const original = attachment.originalDimensions ?? attachment
    if (original.width !== shot.pixelWidth || original.height !== shot.pixelHeight) {
      throw new NativeError('NATIVE_PROTOCOL', 'The screenshot dimensions disagree with its decoded image')
    }
    const image = await attachments.readImageRequest(attachment, llm.imageRequestTarget(provider, model, attachment), signal)
    signal.throwIfAborted()
    session.coordinates.screenshot((request.params as { appHandle: string }).appHandle as CuaAppHandle, shot.windowId, shot.bounds, image)
    return { ...shot, mimeType: image.mediaType, data: Buffer.from(image.data).toString('base64'), pixelWidth: image.width, pixelHeight: image.height,
      coordinateSpace: 'screenshot-pixels', attachment: { ...attachment } }
  }
  ctx.effect(function* () {
    yield ctx.computerUse.register(ComputerUseProviderName('dsh-computer-use-env'))
    yield ctx.on('environment/changed', (sessionId) => {
      for (const [agent, session] of sessions) if (agent.id === sessionId) session.reset()
    })
    yield async () => {
      await resources.dispose()
      await pool.dispose()
    }
    yield ctx.tools.register({
      name: 'cua', description: DESCRIPTION,
      parameters: { ...z.record(z.string(), z.json()).parse(z.toJSONSchema(Request)), type: 'object' },
      output: { schema: {}, render: renderResult },
      async execute(args, execution) {
        const request = Request.parse(args)
        const agent = execution.agent
        if (agent === undefined) throw new Error('computer-use-env requires an agent-owned execution')
        return await resources.run(agent, execution.signal, async (session, signal) => {
          const result = await session.operate(request, signal)
          return request.method === 'screenshot' ? await screenshot(agent, session, request, result, signal) : result
        })
      },
    })
    yield ctx.systemPrompt.section({
      name: 'computer-use:dsh-computer-use-env', order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
      text: () => ctx.get('ptcRuntime')?.programFormat !== 'repl' ? GUIDANCE : `${GUIDANCE}

Persistent PTC initialization:
var { connectCua } = await import(${JSON.stringify(import.meta.resolve('@moonweaveai/dsh-cua/bridge'))});
var cua = connectCua(() => tools.cua, text => console.log(text));`,
    })
  }, `${name}.runtime`)
}
