/**
 * Computer use inside the environment bound to an Agent. The display stack (Xvfb with XFCE and a VNC server, or a
 * headless Wayland compositor) starts in the environment on the first `cua` call and stops after a configured idle
 * time; screenshots, AT-SPI accessibility trees, and input run as commands in the environment through the
 * remote helper. The package registers as the computer-use provider and serves the shared `cua` object API.
 * @module @moonweaveai/orsus-experimental-computer-use-env
 */

import { Buffer } from 'node:buffer'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { admitEncodedImages, type ImageAttachmentRef } from '@moonweaveai/orsus-attachment'
import { ComputerUseProviderName } from '@moonweaveai/orsus-computer-use/brand'
import { cuaToolParameters, Request, NativeScreenshotResult } from '@moonweaveai/orsus-cua/protocol'
import type { CuaAppHandle, CuaOperation } from '@moonweaveai/orsus-cua/api'
import {
  renderResult,
  ensureCuaRouter,
  type ActionTier,
  type L1AccessibilityAdapter,
  type L2VisualAdapter,
  type RouterActionKind,
  type RouterActionRequest,
} from '@moonweaveai/orsus-cua'
import { NativeError } from '@moonweaveai/orsus-cua/native-client'
import { leasedWorldOpener } from '@moonweaveai/orsus-experimental-browser-use-env'
import type { WorldOpener } from '@moonweaveai/orsus-experimental-browser-use-env'
import { SessionResources } from '@moonweaveai/orsus-experimental-browser-use-runtime'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { Config, resolveConfig, type ResolvedConfig } from './config.ts'
import { DesktopPool, type OwnedDisplay, type SupervisedBrowserAccess } from './desktop.ts'
import { ComputerEnvironmentError } from './errors.ts'
import { DESCRIPTION, GUIDANCE } from './guidance.ts'
import { AgentDesktopSession, placementOf } from './session.ts'
import type {} from '@moonweaveai/orsus-computer-use'
import type {} from '@moonweaveai/orsus-llm'
import type {} from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-remote-helper'
import type {} from '@moonweaveai/orsus-system-prompt'
import type {} from '@moonweaveai/orsus-tools'

export { ComputerEnvironmentError } from './errors.ts'
export type { ComputerEnvironmentErrorCode } from './errors.ts'
export { Config, resolveConfig } from './config.ts'
export type { ConfigInput, ResolvedConfig } from './config.ts'
export { planStack, desktopEnv } from './desktop.ts'
export type { OwnedDisplay, SharedDisplay, StackPlan, StackProcess, SupervisedBrowserAccess } from './desktop.ts'
export { isBrowserSelector } from './operations.ts'
export type { SupervisedBrowserResolver } from './operations.ts'
export { buildContainerDaemonScript, CONTAINER_DAEMON_SCRIPT, ContainerDaemonClient } from './container-daemon.ts'
export type { ContainerDaemonMetrics, ContainerDaemonOptions, ContainerTreeDiff } from './container-daemon.ts'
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
  /** The environment's own on-demand display; defaults to the `ctx.environments` services (`ensureGui`, `touchGui`, `guiStatus`). */
  readonly display?: OwnedDisplay | undefined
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
  return { name, inject, Config, apply: (ctx, config) => { mount(ctx, resolveConfig(config), options) } }
}

/**
 * Register the environment desktop as the computer-use provider over the system clock.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  mount(ctx, resolveConfig(config), {})
}

/** Adapts `ctx.environments` to {@link OwnedDisplay}; an image without on-demand services has no environment display. */
function environmentDisplayOf(ctx: Context): OwnedDisplay {
  return {
    async ensure(environmentId, signal) {
      try {
        return (await ctx.environments.ensureGui(environmentId, signal)).services
      } catch (error) {
        if ((error as { code?: unknown }).code === 'ENVIRONMENT_GUI_UNAVAILABLE') return undefined
        throw error
      }
    },
    running: environmentId => ctx.environments.guiStatus(environmentId).running,
    touch: (environmentId) => { ctx.environments.touchGui(environmentId) },
  }
}

function mount(ctx: Context, config: ResolvedConfig, options: ComputerEnvironmentPluginOptions): void {
  const clock = options.clock ?? systemClock
  const router = ensureCuaRouter(ctx)
  const routedActionMethods = new Set<RouterActionKind>(['click', 'setValue', 'hover', 'scroll', 'pressKey', 'typeText'])
  const warn = (message: string, error: unknown): void => { ctx.logger.warn(message, { error }) }
  const browserLookup: SupervisedBrowserAccess = {
    get: (environmentId, owner) => ctx.environments.getSupervisedBrowser(environmentId, owner),
  }
  const pool = new DesktopPool(
    options.worlds ?? leasedWorldOpener(ctx, 'computer'),
    config,
    clock,
    warn,
    options.display ?? environmentDisplayOf(ctx),
    browserLookup,
  )
  const sessions = new Map<Agent, AgentDesktopSession>()
  const resources = new SessionResources<AgentDesktopSession>(ctx, {
    label: name,
    exclusive: false,
    open(agent) {
      const supervisedBrowser: SupervisedBrowserAccess = {
        get: (environmentId, owner) => ctx.environments.getSupervisedBrowser(environmentId, owner),
        ensure: async (signal) => {
          const browserEnv = ctx.get('browserEnvironment')
          if (browserEnv === undefined) return undefined
          const endpoint = await browserEnv.open(agent, signal)
          await endpoint.ready()
          const { environmentId, owner } = placementOf(ctx.environmentBindings, agent)
          return ctx.environments.getSupervisedBrowser(environmentId, owner)
        },
      }
      const session = new AgentDesktopSession({
        place: () => placementOf(ctx.environmentBindings, agent),
        pool,
        config,
        clock,
        supervisedBrowser,
      })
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
    const providerName = ComputerUseProviderName('dsh-computer-use-env')
    const executeIsolated = async (
      args: Record<string, unknown>,
      execution: Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1],
    ): Promise<JsonValue> => {
      const request = Request.parse(args)
      const agent = execution.agent
      if (agent === undefined) throw new Error('computer-use-env requires an agent-owned execution')
      const { environmentId } = placementOf(ctx.environmentBindings, agent)
      const guard = ctx.environments.acquireInputLease(environmentId, {
        provider: 'computer',
        holderId: agent.id,
      })
      try {
        return await resources.run(agent, execution.signal, async (session, signal) => {
          const params = request.params as Record<string, unknown>
          const appHandle = typeof params.appHandle === 'string' ? params.appHandle : undefined
          const targetInfo = appHandle === undefined ? {} : session.lookupActivityTarget(appHandle, params)
          const matchedNode = targetInfo.node
          let result: JsonValue
          let winningTier: ActionTier = typeof params.elementIndex === 'number' || typeof params.targetId === 'string' ? 'L1' : 'L2'

          if (routedActionMethods.has(request.method as RouterActionKind)) {
            const actionKind = request.method as RouterActionKind
            let capturedResult: JsonValue | undefined
            let capturedError: Error | undefined
            let dispatched = false
            const invoke = async (): Promise<void> => {
              dispatched = true
              try {
                capturedResult = await session.operate(request, signal)
              } catch (error) {
                const err = error instanceof Error
                  ? error
                  : new Error(typeof error === 'string' ? error : 'Container CUA action failed', { cause: error })
                capturedError = err
                throw err
              }
            }
            const cachedNodes = appHandle === undefined ? [] : session.latestCompressedNodes(appHandle)
            const fallbackCoords: readonly [number, number] | undefined =
              typeof params.x === 'number' && typeof params.y === 'number'
                ? [params.x, params.y]
                : matchedNode?.bounds !== undefined
                  ? [
                    Math.round(matchedNode.bounds.x + matchedNode.bounds.width / 2),
                    Math.round(matchedNode.bounds.y + matchedNode.bounds.height / 2),
                  ]
                  : undefined
            const l1Adapter: L1AccessibilityAdapter | undefined =
              typeof params.elementIndex === 'number' || typeof params.targetId === 'string' || actionKind === 'pressKey' || actionKind === 'typeText'
                ? {
                  getTree: () => Promise.resolve(cachedNodes),
                  clickNode: async () => { await invoke() },
                  setValue: async () => { await invoke() },
                  hoverNode: async () => { await invoke() },
                  pressKey: async () => { await invoke() },
                  typeText: async () => { await invoke() },
                }
                : undefined
            const l2Adapter: L2VisualAdapter = {
              groundAndExecute: async () => {
                if (dispatched && capturedError !== undefined) {
                  return { handled: false, reason: capturedError.message }
                }
                await invoke()
                return { handled: true, coords: fallbackCoords ?? [0, 0] }
              },
            }
            const routerRequest: RouterActionRequest = {
              kind: actionKind,
              intent: `${actionKind} ${matchedNode?.name || matchedNode?.shortId || appHandle || 'container-target'}`,
              ...(matchedNode === undefined ? {} : {
                shortId: matchedNode.shortId,
                semanticAnchor: { role: matchedNode.role, name: matchedNode.name, semanticPath: matchedNode.semanticPath },
              }),
              ...(typeof params.value === 'string' ? { value: params.value } : {}),
              ...(typeof params.text === 'string' ? { value: params.text } : {}),
              ...(typeof params.key === 'string' ? { key: params.key } : {}),
              ...(typeof params.deltaLinesX === 'number' ? { deltaX: params.deltaLinesX } : {}),
              ...(typeof params.deltaLinesY === 'number' ? { deltaY: params.deltaLinesY } : {}),
              ...(fallbackCoords === undefined ? {} : { fallbackCoords }),
              minTier: l1Adapter === undefined && typeof params.x === 'number' ? 'L2' : 'L0',
              verify: false,
            }
            const routed = await router.executeWithAdapters(routerRequest, { l1Adapter, l2Adapter }, signal)
            if (capturedError !== undefined) throw capturedError
            if (!routed.ok) {
              throw new NativeError('ACTION_FAILED', routed.error ?? `Container CUA action ${request.method} failed`)
            }
            winningTier = routed.tier
            result = capturedResult ?? { dispatched: true, verified: routed.verified }
          } else {
            result = await session.operate(request, signal)
          }

          const activityEmitter = ctx.root as Context & { emit(name: string, payload: unknown): void }
          const cursorX = typeof params.x === 'number'
            ? params.x
            : targetInfo.bounds !== undefined ? Math.round(targetInfo.bounds.x + targetInfo.bounds.width / 2) : undefined
          const cursorY = typeof params.y === 'number'
            ? params.y
            : targetInfo.bounds !== undefined ? Math.round(targetInfo.bounds.y + targetInfo.bounds.height / 2) : undefined
          const maybeOptions = (agent as { readonly options?: { readonly name?: string } }).options
          activityEmitter.emit('cua/activity', {
            sessionId: agent.id,
            agentName: maybeOptions?.name ?? 'Orsus',
            method: request.method,
            ...(cursorX === undefined ? {} : { x: cursorX }),
            ...(cursorY === undefined ? {} : { y: cursorY }),
            ...(targetInfo.bounds === undefined ? {} : { targetBounds: targetInfo.bounds }),
            tier: winningTier,
            viewportWidth: config.width,
            viewportHeight: config.height,
            at: Date.now(),
          })
          return request.method === 'screenshot' ? await screenshot(agent, session, request, result, signal) : result
        })
      } finally {
        guard.release()
      }
    }
    yield ctx.computerUse.register(providerName, {
      scope: 'isolated',
      execute: (args, execution) => executeIsolated(
        args,
        execution as Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1],
      ),
    })
    yield ctx.on('environment/changed', (sessionId) => {
      for (const [agent, session] of sessions) if (agent.id === sessionId) session.reset()
    })
    yield async () => {
      await resources.dispose()
      await pool.dispose()
    }
    const cuaReadMethods = new Set(['getCapabilities', 'listApps', 'findApps', 'getState', 'listWindows', 'screenshot', 'getApp'])
    const cuaTool = {
      name: 'cua', description: DESCRIPTION,
      parameters: cuaToolParameters(),
      output: { schema: {}, render: renderResult },
      async execute(args: Record<string, unknown>, execution: Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1]) {
        const agent = execution.agent
        if (agent === undefined) throw new Error('computer-use-env requires an agent-owned execution')
        const binding = ctx.environmentBindings.current(agent)
        if (binding?.data.isolation === 'same-world') {
          const hostProvider = ctx.computerUse.resolveFor('same-world')
          if (hostProvider !== undefined && hostProvider.name !== providerName && hostProvider.execute !== undefined) {
            return await hostProvider.execute(args, execution) as JsonValue
          }
          throw new ComputerEnvironmentError(
            'No Host computer-use provider is registered for this Host-bound Agent. Enable or build a Host CUA driver (for example `@moonweaveai/orsus-experimental-cua-macos` via `pnpm --filter @moonweaveai/orsus-experimental-cua-macos run build:native` on macOS), or bind the Agent to an isolated desktop container environment.',
            'COMPUTER_ENV_UNSUPPORTED',
          )
        }
        return await executeIsolated(args, execution)
      },
    }
    yield ctx.computerUse.claimToolSlot(() => {
      const disposeTool = ctx.tools.register(cuaTool)
      const disposeAttest = ctx.tools.attestEffect(cuaTool, {
        plugin: '@moonweaveai/orsus-experimental-computer-use-env',
        effect: args => typeof args === 'object' && args !== null && 'method' in args && typeof args.method === 'string' && cuaReadMethods.has(args.method) ? 'read' : 'write',
      })
      return () => {
        disposeAttest()
        disposeTool()
      }
    })
    yield ctx.systemPrompt.section({
      name: 'computer-use:dsh-computer-use-env', order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
      text: () => ctx.get('ptcRuntime')?.programFormat !== 'repl' ? GUIDANCE : `${GUIDANCE}

Persistent PTC initialization:
var { connectCua } = await import(${JSON.stringify(import.meta.resolve('@moonweaveai/orsus-cua/bridge'))});
var cua = connectCua(() => tools.cua, text => console.log(text));`,
    })
  }, `${name}.runtime`)
}
