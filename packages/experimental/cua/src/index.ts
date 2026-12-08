/** Shared CUA tool execution, application consent, and object-runtime integration. */
import { join } from 'node:path'
import { Buffer } from 'node:buffer'
import { homedir, tmpdir } from 'node:os'
import { withFileLock } from '@moonweaveai/orsus-atomic-write'
import type { Context, Volatile } from '@moonweaveai/cordis'
import Schema from '@moonweaveai/schemastery'
import type { Agent } from '@moonweaveai/orsus-agent'
import { ComputerUseProviderName } from '@moonweaveai/orsus-computer-use/brand'
import { admitEncodedImages } from '@moonweaveai/orsus-attachment'
import type { ImageAttachmentRef } from '@moonweaveai/orsus-attachment'
import type { ContentBlock } from '@moonweaveai/orsus-llm'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { NativeClient, NativeError, type NativeClientConfig, type NativeChannelFactory } from './native-client.ts'
import { ApplicationAuthorizationResult, ApplicationAccess } from './application-access.ts'
import type { CuaApplicationGrant, CuaApplicationId } from './application-types.ts'
import type { CuaAppHandle, CuaOperation } from './types.ts'
import { AppResult, cuaToolParameters, NativeScreenshotResult, Request, ScreenshotResult, StateResult, WindowsResult } from './protocol.ts'
import { CuaCoordinates } from './coordinates.ts'
import {
  ensureCuaRouter,
  type ActionTier,
  type L1AccessibilityAdapter,
  type L2VisualAdapter,
  type RouterActionKind,
  type RouterActionRequest,
} from './router.ts'
import {
  assignStableShortIds,
  computeTreeStateHash,
  parseAxTreeText,
  renderCompressedTree,
  verifyPostActionDiff,
  type CompressedUiNode,
} from './tree-diff.ts'
import {
  compileTraceToSkill,
  CuaTraceRecorder,
  registerCompiledSkill,
  replayCompiledSkill,
  type CompiledCuaSkill,
  type CuaTraceStep,
  type ReplayObservedState,
  type SkillReplayRuntime,
} from './skill-compiler.ts'
export { CuaCoordinates } from './coordinates.ts'
export * from './tree-diff.ts'
export * from './router.ts'
export * from './skill-compiler.ts'
export * from './mcp-server.ts'
export * from './drivers/windows-driver.ts'
export * from './drivers/linux-driver.ts'
import type {} from '@moonweaveai/orsus-system-prompt'
import type { ToolExecution } from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-subprocess'
import type { ComputerUseIsolation, ComputerUseScope } from '@moonweaveai/orsus-computer-use'
import type {} from '@moonweaveai/orsus-ptc-runtime'
import type {} from '@moonweaveai/orsus-settings'
import type {} from '@moonweaveai/cordis-plugin-loader'


/** Native executable and per-operation resource bounds. */
export interface CuaConfig {
  /** Signed applications explicitly approved for future tasks in this profile. */
  allowedApps: Volatile<Array<Omit<CuaApplicationGrant, 'id'> & {
    /** Unbranded digest at the profile configuration boundary; admitted by the Config schema. */
    id: string
  }>>
  /** Absolute native helper override; omission prepares the package-owned executable. */
  helperPath?: string
  /** Maximum time in milliseconds for native component preparation. */
  buildTimeoutMs: number
  /** Deadline for one native operation, including capture and AX traversal. */
  timeoutMs: number
  /** Maximum time to connect to or start the shared native helper. */
  connectTimeoutMs: number
  /** Screenshot deadline including time queued behind other native operations. */
  screenshotTimeoutMs: number
  /** Deadline for each individual Accessibility system call. */
  axTimeoutMs: number
  /** Maximum bytes retained for one helper response frame. */
  maxResponseBytes: number
  /** Maximum installed application matches returned for one discovery query. */
  maxAppMatches: number
  /** Maximum bytes preserved from the system clipboard during one paste. */
  maxClipboardBytes: number
  /** Maximum wait for clipboard data consumption after the Paste command returns. */
  pasteReadTimeoutMs: number
  /** Maximum UTF-8 bytes admitted for one helper request frame. */
  maxRequestBytes: number
  /** Duration in milliseconds of one same-window drag. */
  dragDurationMs: number
  /** Number of movement segments dispatched during a drag. */
  dragSteps: number
  /** Delay in milliseconds after each Unicode key-down or key-up event. */
  textEventIntervalMs: number
  /** Native connection cleanup, socket-write and launcher termination budget in milliseconds. */
  graceMs: number
  /** Maximum nodes admitted by a native accessibility snapshot. */
  maxElements: number
  /** Maximum depth traversed by a native accessibility snapshot. */
  maxDepth: number
}

/** Validated host configuration; no driver is downloaded at runtime. */
export const CuaConfig = Schema.object({
  allowedApps: Schema.array(Schema.object({
    id: Schema.string().pattern(/^[a-f0-9]{64}$/).required(),
    name: Schema.string().required(), executablePath: Schema.string().min(1).required(),
  })).default([]).volatile(),
  helperPath: Schema.string(),
  buildTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(300_000),
  timeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(30_000),
  connectTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  screenshotTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  axTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxAppMatches: Schema.number().step(1).min(1).max(1000).default(20),
  maxClipboardBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  pasteReadTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(1000),
  maxRequestBytes: Schema.number().step(1).min(1024).default(1024 * 1024),
  dragDurationMs: Schema.number().step(1).min(1).max(5000).default(400),
  dragSteps: Schema.number().step(1).min(1).max(240).default(20),
  maxResponseBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  textEventIntervalMs: Schema.number().min(0).max(1000).default(0.25),
  graceMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxElements: Schema.number().step(1).min(1).max(10000).default(2000),
  maxDepth: Schema.number().step(1).min(1).max(100).default(25),
}) satisfies Schema<Record<string, unknown>, CuaConfig>


function executionAgent(execution: Readonly<ToolExecution>): Agent {
  if (!execution.agent) throw new Error('dsh-cua requires an agent-owned execution')
  return execution.agent
}

interface CuaExecution extends ToolExecution {
  agent: Agent
  nativeClient: NativeClient
  coordinates: CuaCoordinates
}


/** Stored-screenshot result as the tool returns it. */
export type ScreenshotValue = z.infer<typeof ScreenshotResult> & { attachment: { [K in keyof ImageAttachmentRef]: ImageAttachmentRef[K] } }

/**
 * Native values stay available to programs; only metadata and the stored image enter model content.
 * @param args - the tool call arguments.
 * @param value - the JSON result of the call.
 * @returns the model-visible content blocks.
 */
export function renderResult(args: unknown, value: JsonValue): ContentBlock[] {
  if ((args as CuaOperation).method !== 'screenshot') return [{ type: 'text', text: JSON.stringify(value) }]
  const { data: _data, mimeType: _mimeType, attachment, ...metadata } = value as ScreenshotValue
  return [{ type: 'text', text: JSON.stringify(metadata) }, { type: 'image', attachment }]
}

/** Resolve the exact calling model and attachment store before requesting a screenshot. */
async function screenshotStore(ctx: Context, execution: Readonly<CuaExecution>) {
  const attachments = ctx.get('attachments')
  if (!attachments) throw new Error('CUA screenshots require an attachment store')
  const agent = execution.agent
  const routed = agent.session.requestHeader()?.config
  const provider = routed?.provider ?? agent.options.provider
  const model = routed?.model ?? agent.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) throw new Error('CUA screenshot model route could not be resolved')
  const info = await llm.resolveModelInfo(provider, model, execution.signal)
  execution.signal.throwIfAborted()
  if (!info.inputModalities?.includes('image')) throw new Error(`CUA screenshots require model "${model}" to declare image input`)
  return { attachments, target: (image: ImageAttachmentRef) => llm.imageRequestTarget(provider, model, image) }
}

/** Prepared platform executable, transport, and platform-specific operating instructions. */
export interface CuaBackend {
  helperPath: string
  createChannel: NativeChannelFactory
  guidance: string
  description: string
  /** Target environment scope served by this native backend; defaults to `'host'`. */
  scope?: ComputerUseScope | undefined
}

function isolationOfAgent(ctx: Context, agent: Agent): ComputerUseIsolation {
  const bindings: unknown = ctx.get('environmentBindings' as string)
  if (typeof bindings !== 'object' || bindings === null || !('current' in bindings) || typeof bindings.current !== 'function') {
    return undefined
  }
  const current = (bindings.current as (target: Agent) => unknown)(agent)
  if (typeof current !== 'object' || current === null || !('data' in current)) return undefined
  const data = current.data
  if (typeof data !== 'object' || data === null || !('isolation' in data)) return undefined
  const isolation = data.isolation
  if (isolation === 'same-world' || isolation === 'isolated' || isolation === 'container' || isolation === 'vm' || isolation === 'remote') {
    return isolation
  }
  return undefined
}

/**
 * Install authorized CUA calls and Agent-owned native connections.
 * @param ctx - Provider context with computer-use, subprocess, tools, prompt, and Agent services.
 * @param config - Validated resource limits and live application grants.
 * @param backend - Platform-owned executable, connection factory, and instructions.
 */
export function installCua(ctx: Context, config: CuaConfig, backend: CuaBackend): void {
  const { helperPath } = backend
  const native: NativeClientConfig = {
    helperPath, cwd: process.cwd(), timeoutMs: config.timeoutMs, axTimeoutMs: config.axTimeoutMs,
    connectTimeoutMs: config.connectTimeoutMs, screenshotTimeoutMs: config.screenshotTimeoutMs,
    maxRequestBytes: config.maxRequestBytes, maxResponseBytes: config.maxResponseBytes, graceMs: config.graceMs,
    textEventIntervalMs: config.textEventIntervalMs,
  }
  const entryId = ctx.fiber.entry?.options.id
  ctx.inject(['settings'], scope => scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber)))
  const access = new ApplicationAccess(ctx, {
    grants: () => config.allowedApps.get().map(grant => ({ ...grant, id: grant.id as CuaApplicationId })),
    get save() {
      const settings = ctx.get('settings')
      if (entryId === undefined || settings === undefined) return undefined
      const descriptor = settings.describe().find(entry => entry.ns === entryId)
      if (!descriptor) return undefined
      return async (grants: readonly CuaApplicationGrant[]) => {
        await settings.mutate(entryId, [{ op: 'set', path: ['allowedApps'], value: grants }], descriptor.revision)
      }
    },
  })
  interface CachedAppTree {
    readonly snapshotId: string
    readonly nodes: readonly CompressedUiNode[]
    readonly stateHash: string
  }
  const clients = new Map<Agent, NativeClient>()
  const lastTrees = new WeakMap<Agent, Map<string, CachedAppTree>>()
  const lastAppHandles = new WeakMap<Agent, string>()
  const traceRecorder = new CuaTraceRecorder()
  const activeTraces = new WeakMap<Agent, string>()
  const compiledSkills = new Map<string, CompiledCuaSkill>()
  const compiledSkillDisposers = new Map<string, () => void>()
  const lifetime = new AbortController()
  const router = ensureCuaRouter(ctx)
  const pending = new Map<Promise<unknown>, Agent>()
  const ownerCleanups = new Map<Agent, {
    close: () => Promise<void>
    release: () => Promise<void>
    signal: AbortSignal
    coordinates: CuaCoordinates
  }>()
  const closedOwners = new WeakSet<Agent>()
  function ownerFor(agent: Agent) {
    if (closedOwners.has(agent) || ctx.agents.get(agent.id) !== agent) throw new Error('dsh-cua agent has been disposed')
    const existing = ownerCleanups.get(agent)
    if (existing) return existing
    const controller = new AbortController()
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => {
      closedOwners.add(agent)
      controller.abort()
      return closing ??= Promise.resolve().then(async () => {
        try {
          await clients.get(agent)?.dispose()
        } finally {
          await Promise.allSettled([...pending].filter(([, owner]) => owner === agent).map(([task]) => task))
          clients.delete(agent)
          access.forget(agent)
          ownerCleanups.delete(agent)
        }
      })
    }
    const release = agent.ctx.effect(() => close, 'dsh-cua.agent')
    const owner = { close, release, signal: controller.signal, coordinates: new CuaCoordinates() }
    ownerCleanups.set(agent, owner)
    return owner
  }
  ctx.effect(function* () {
    const providerScope = backend.scope ?? 'host'
    const providerName = ComputerUseProviderName('dsh-cua')
    const routedActionMethods = new Set<RouterActionKind>(['click', 'setValue', 'hover', 'scroll', 'pressKey', 'typeText'])
    const resolveShortTarget = (
      agent: Agent,
      request: CuaOperation,
    ): { readonly resolved: CuaOperation; readonly targetNode?: CompressedUiNode | undefined } => {
      const raw = request.params as Record<string, unknown>
      if (typeof raw.targetId !== 'string' || typeof raw.appHandle !== 'string') {
        return { resolved: request }
      }
      const cached = lastTrees.get(agent)?.get(raw.appHandle)
      const matched = cached?.nodes.find(node => node.shortId === raw.targetId)
      if (cached === undefined || matched === undefined || matched.elementIndex === undefined) {
        throw new NativeError('STALE_SNAPSHOT', `Unknown or stale short ID "${raw.targetId}"; call getState before targeting it`)
      }
      const { targetId: _targetId, snapshotId, ...rest } = raw
      const nextParams = {
        ...rest,
        snapshotId: typeof snapshotId === 'string' && snapshotId.length > 0 ? snapshotId : cached.snapshotId,
        elementIndex: matched.elementIndex,
      }
      return {
        resolved: Request.parse({ method: request.method, params: nextParams }),
        targetNode: matched,
      }
    }
    const callNative = async (rawRequest: CuaOperation, execution: Readonly<CuaExecution>) => {
      const agent = execution.agent
      const signal = execution.signal
      signal.throwIfAborted()
      const { resolved: request, targetNode } = resolveShortTarget(agent, rawRequest)
      const { method, params: parsedParams } = request
      const params = execution.coordinates.parameters(request)
      const client = execution.nativeClient
      const nativeParams = method === 'findApps'
        ? { ...params, maxAppMatches: config.maxAppMatches }
        : method === 'paste'
          ? { ...params, maxClipboardBytes: config.maxClipboardBytes, pasteReadTimeoutMs: config.pasteReadTimeoutMs,
            maxElements: config.maxElements, maxDepth: config.maxDepth }
          : method === 'getState'
            ? (() => {
              const { compressed: _compressed, ...rest } = params
              return { ...rest, maxElements: config.maxElements, maxDepth: config.maxDepth }
            })()
            : method === 'drag' ? { ...params, durationMs: config.dragDurationMs, steps: config.dragSteps }
              : params
      const requestNative = () => client.request(method, nativeParams, signal, execution.callId)
      if (method === 'screenshot') {
        const { attachments, target } = await screenshotStore(ctx, execution)
        const screenshot = NativeScreenshotResult.parse(await requestNative())
        signal.throwIfAborted()
        const refs = await admitEncodedImages(attachments, [{ data: screenshot.data, mediaType: screenshot.mimeType }])
        signal.throwIfAborted()
        const attachment = refs[0] as ImageAttachmentRef
        const original = attachment.originalDimensions ?? attachment
        if (original.width !== screenshot.pixelWidth || original.height !== screenshot.pixelHeight) {
          throw new NativeError('NATIVE_PROTOCOL', 'Native screenshot dimensions disagree with its decoded image')
        }
        const image = await attachments.readImageRequest(attachment, target(attachment), signal)
        signal.throwIfAborted()
        execution.coordinates.screenshot(parsedParams.appHandle as CuaAppHandle, screenshot.windowId, screenshot.bounds, image)
        const base64Data = Buffer.from(image.data).toString('base64')
        const previewEmitter = ctx.root as Context & { emit(name: string, payload: unknown): void }
        previewEmitter.emit('cua/preview-frame', {
          sessionId: agent.id,
          mimeType: image.mediaType,
          data: base64Data,
          width: image.width,
          height: image.height,
        })
        return { ...screenshot, mimeType: image.mediaType, data: base64Data,
          pixelWidth: image.width, pixelHeight: image.height, coordinateSpace: 'screenshot-pixels', attachment }
      }
      const rawParams = parsedParams as Record<string, unknown>
      const appKey = typeof rawParams.appHandle === 'string' ? rawParams.appHandle : undefined
      if (appKey !== undefined) lastAppHandles.set(agent, appKey)
      const cachedBefore = appKey !== undefined ? lastTrees.get(agent)?.get(appKey) : undefined
      const matchedNode = targetNode ?? (
        typeof rawParams.elementIndex === 'number'
          ? cachedBefore?.nodes.find(node => node.elementIndex === rawParams.elementIndex)
          : undefined
      )

      let result: JsonValue
      let winningTier: ActionTier = typeof rawParams.elementIndex === 'number' ? 'L1' : 'L2'
      let actionLatencyMs = 0

      if (routedActionMethods.has(method as RouterActionKind)) {
        const actionKind = method as RouterActionKind
        const startedAt = performance.now()
        let capturedResult: JsonValue | undefined
        let capturedError: Error | undefined
        let dispatchedNative = false
        const invokeNative = async (): Promise<void> => {
          dispatchedNative = true
          try {
            capturedResult = await requestNative()
          } catch (error) {
            const err = error instanceof Error
              ? error
              : new Error(typeof error === 'string' ? error : 'CUA action failed', { cause: error })
            capturedError = err
            throw err
          }
        }
        const fallbackCoords: readonly [number, number] | undefined =
          typeof rawParams.x === 'number' && typeof rawParams.y === 'number'
            ? [rawParams.x, rawParams.y]
            : matchedNode?.bounds !== undefined
              ? [
                Math.round(matchedNode.bounds.x + matchedNode.bounds.width / 2),
                Math.round(matchedNode.bounds.y + matchedNode.bounds.height / 2),
              ]
              : undefined
        const l1Adapter: L1AccessibilityAdapter | undefined =
          typeof rawParams.elementIndex === 'number' || actionKind === 'pressKey' || actionKind === 'typeText'
            ? {
              getTree: () => Promise.resolve(cachedBefore?.nodes ?? []),
              clickNode: async () => { await invokeNative() },
              setValue: async () => { await invokeNative() },
              hoverNode: async () => { await invokeNative() },
              pressKey: async () => { await invokeNative() },
              typeText: async () => { await invokeNative() },
            }
            : undefined
        const l2Adapter: L2VisualAdapter = {
          groundAndExecute: async () => {
            if (dispatchedNative && capturedError !== undefined) {
              return { handled: false, reason: capturedError.message }
            }
            await invokeNative()
            return { handled: true, coords: fallbackCoords ?? [0, 0] }
          },
        }
        const routerRequest: RouterActionRequest = {
          kind: actionKind,
          intent: `${actionKind} ${matchedNode?.name || matchedNode?.shortId || appKey || 'target'}`,
          ...(matchedNode === undefined ? {} : {
            shortId: matchedNode.shortId,
            semanticAnchor: { role: matchedNode.role, name: matchedNode.name, semanticPath: matchedNode.semanticPath },
          }),
          ...(typeof rawParams.value === 'string' ? { value: rawParams.value } : {}),
          ...(typeof rawParams.text === 'string' ? { value: rawParams.text } : {}),
          ...(typeof rawParams.key === 'string' ? { key: rawParams.key } : {}),
          ...(typeof rawParams.deltaLinesX === 'number' ? { deltaX: rawParams.deltaLinesX } : {}),
          ...(typeof rawParams.deltaLinesY === 'number' ? { deltaY: rawParams.deltaLinesY } : {}),
          ...(fallbackCoords === undefined ? {} : { fallbackCoords }),
          minTier: l1Adapter === undefined && typeof rawParams.x === 'number' ? 'L2' : 'L0',
          verify: false,
        }
        const routed = await router.executeWithAdapters(routerRequest, { l1Adapter, l2Adapter }, signal)
        actionLatencyMs = Math.max(0, Math.round(performance.now() - startedAt))
        if (capturedError !== undefined) throw capturedError
        if (!routed.ok) {
          throw new NativeError('ACTION_FAILED', routed.error ?? `Action ${method} failed across L0/L1/L2`)
        }
        winningTier = routed.tier
        result = capturedResult ?? {
          dispatched: true,
          verified: routed.verified,
          ...(routed.verified
            ? {
              stateChanged: routed.stateChanged,
              diffSummary: routed.diffSummary,
              ...(routed.postStateHash === undefined ? {} : { stateHash: routed.postStateHash }),
            }
            : {}),
        }
        // Record trajectory step for L5 deterministic skill compilation.
        let traceId = activeTraces.get(agent)
        if (traceId === undefined) {
          traceId = traceRecorder.startTrace({
            name: `cua-session-${agent.id}`,
            description: `Recorded GUI workflow for agent ${agent.id}`,
            ...(appKey === undefined ? {} : { appSelector: appKey }),
          })
          activeTraces.set(agent, traceId)
        }
        const preStateHash = cachedBefore?.stateHash ?? 'unobserved'
        const postHash = typeof result === 'object' && !Array.isArray(result) && typeof result.stateHash === 'string'
          ? result.stateHash
          : preStateHash
        traceRecorder.recordStep(traceId, {
          preStateHash,
          postStateHash: postHash,
          intent: routerRequest.intent ?? actionKind,
          action: actionKind,
          tier: winningTier,
          semanticAnchor: {
            ...(matchedNode === undefined ? {} : {
              shortId: matchedNode.shortId,
              role: matchedNode.role,
              name: matchedNode.name,
              semanticPath: matchedNode.semanticPath,
            }),
          },
          ...(fallbackCoords === undefined ? {} : { fallbackCoords }),
          ...(typeof rawParams.value === 'string' ? { inputValue: rawParams.value } : {}),
          ...(typeof rawParams.text === 'string' ? { inputValue: rawParams.text } : {}),
          ...(typeof rawParams.key === 'string' ? { key: rawParams.key } : {}),
          postAssertion: { requireStateChange: false },
          latencyMs: actionLatencyMs,
          verified: true,
        })
      } else {
        result = method === 'paste'
          ? await withFileLock(join(tmpdir(), 'dsh-cua-system-clipboard'), requestNative, { waitMs: config.timeoutMs, signal })
          : await requestNative()
      }
      if (method === 'getApp') {
        const prepared = AppResult.extend({ pid: AppResult.shape.pid.nullable() }).parse(result)
        const { authorization } = z.object({ authorization: ApplicationAuthorizationResult }).parse(result)
        await access.select(agent, client, prepared.appHandle, authorization, signal)
        signal.throwIfAborted()
        const selected = prepared.pid === null
          ? AppResult.parse(await access.run(client, prepared.appHandle, signal,
            signal => client.request('launchApp', { appHandle: prepared.appHandle }, signal, execution.callId)))
          : AppResult.parse(prepared)
        if (selected.appHandle !== prepared.appHandle) throw new NativeError('NATIVE_PROTOCOL', 'Launched application has another handle')
        lastAppHandles.set(agent, selected.appHandle)
        return selected
      }
      signal.throwIfAborted()
      if (method === 'getCapabilities') return { ...z.record(z.string(), z.json()).parse(result), coordinateSpace: 'screenshot-pixels' }
      if (method === 'getState') {
        const state = StateResult.parse(result)
        execution.coordinates.observe(state.appHandle, state.windows, state.windowId ?? undefined)
        const compressed = assignStableShortIds(parseAxTreeText(state.tree))
        const stateHash = computeTreeStateHash(compressed)
        let byApp = lastTrees.get(agent)
        if (byApp === undefined) {
          byApp = new Map()
          lastTrees.set(agent, byApp)
        }
        const prior = byApp.get(state.appHandle)
        if (prior !== undefined && prior.nodes.length > 0 && compressed.length > 0) {
          verifyPostActionDiff(prior.nodes, compressed)
        }
        byApp.set(state.appHandle, { snapshotId: state.snapshotId, nodes: compressed, stateHash })
        if (compressed.length > 0) {
          const compressedTree = renderCompressedTree(compressed)
          const wantCompressed = (parsedParams as { readonly compressed?: boolean }).compressed === true
          return {
            ...state,
            ...(wantCompressed ? { tree: compressedTree } : {}),
            compressedTree,
            stateHash,
          }
        }
        return state
      }
      if (method === 'listWindows') execution.coordinates.observe(parsedParams.appHandle as CuaAppHandle, WindowsResult.parse(result))
      const activityEmitter = ctx.root as Context & { emit(name: string, payload: unknown): void }
      const cursorX = typeof rawParams.x === 'number'
        ? rawParams.x
        : matchedNode?.bounds !== undefined ? Math.round(matchedNode.bounds.x + matchedNode.bounds.width / 2) : undefined
      const cursorY = typeof rawParams.y === 'number'
        ? rawParams.y
        : matchedNode?.bounds !== undefined ? Math.round(matchedNode.bounds.y + matchedNode.bounds.height / 2) : undefined
      const maybeOptions = (agent as { readonly options?: { readonly name?: string } }).options
      activityEmitter.emit('cua/activity', {
        sessionId: agent.id,
        agentName: maybeOptions?.name ?? 'Orsus',
        method,
        ...(cursorX === undefined ? {} : { x: cursorX }),
        ...(cursorY === undefined ? {} : { y: cursorY }),
        ...(matchedNode?.bounds === undefined ? {} : { targetBounds: matchedNode.bounds }),
        tier: winningTier,
        at: Date.now(),
      })
      return result
    }
    const cuaReadMethods = new Set(['getCapabilities', 'listApps', 'findApps', 'getState', 'listWindows', 'screenshot', 'getApp'])
    const executeNative = async (
      args: Record<string, unknown>,
      execution: Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1],
    ) => {
      const request = Request.parse(args)
      const agent = executionAgent(execution)
      execution.signal.throwIfAborted()
      lifetime.signal.throwIfAborted()
      const owner = ownerFor(agent)
      const signal = AbortSignal.any([execution.signal, lifetime.signal, owner.signal])
      signal.throwIfAborted()
      const operation = (async () => {
        const previous = clients.get(agent)
        if (previous?.disposed) await previous.dispose()
        signal.throwIfAborted()
        let client = clients.get(agent)
        if ('appHandle' in request.params && !client) {
          throw new NativeError('APP_ACCESS_REQUIRED', 'Select the application with getApp before reading or controlling it')
        }
        if (!client || (client.disposed && !('appHandle' in request.params))) {
          client = new NativeClient(ctx, native, backend.createChannel, (message) => { ctx.logger.debug(message) })
          clients.set(agent, client)
          owner.coordinates = new CuaCoordinates()
        }
        const nativeClient = client
        const dispatch = async (signal: AbortSignal) => {
          const scoped = { ...execution, agent, signal, nativeClient, coordinates: owner.coordinates }
          const result = await callNative(request, scoped)
          signal.throwIfAborted()
          return result
        }
        return 'appHandle' in request.params
          ? access.run(nativeClient, request.params.appHandle as CuaAppHandle, signal, dispatch)
          : dispatch(signal)
      })()
      pending.set(operation, agent)
      try {
        return await operation
      } finally {
        pending.delete(operation)
      }
    }
    yield ctx.computerUse.register(providerName, {
      scope: providerScope,
      execute: (args, execution) => executeNative(
        args,
        execution as Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1],
      ),
    })
    yield async () => {
      lifetime.abort()
      for (const disposeSkill of compiledSkillDisposers.values()) {
        try { disposeSkill() } catch (_disposeError) { /* keep teardown draining remaining resources */ }
      }
      compiledSkillDisposers.clear()
      compiledSkills.clear()
      const permissions = Promise.allSettled([access.dispose()])
      await Promise.allSettled(pending.keys())
      const owners = [...ownerCleanups.values()]
      const results = await Promise.allSettled(owners.map(owner => owner.close()))
      const releases = await Promise.allSettled(owners.map(owner => owner.release()))
      const errors: unknown[] = []
      for (const result of [...await permissions, ...results, ...releases]) if (result.status === 'rejected') errors.push(result.reason)
      if (errors.length > 0) throw new AggregateError(errors, 'dsh-cua helper cleanup failed')
    }
    const cuaTool = {
      name: 'cua', description: backend.description,
      parameters: cuaToolParameters(),
      output: { schema: {}, render: renderResult },
      async execute(args: Record<string, unknown>, execution: Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1]) {
        const agent = execution.agent
        if (agent !== undefined) {
          const isolation = isolationOfAgent(ctx, agent)
          if (isolation !== undefined && isolation !== 'same-world') {
            const target = ctx.computerUse.resolveFor(isolation)
            if (target !== undefined && target.name !== providerName && target.execute !== undefined) {
              return await target.execute(args, execution) as JsonValue
            }
          }
        }
        return await executeNative(args, execution)
      },
    }
    const compileSkillTool = {
      name: 'cua_compile_skill',
      description: 'Compile the Agent’s recorded verified CUA GUI trajectory into a parameterized zero-token deterministic verify_and_retry skill persisted to ~/.orsus/skills and registered in ctx.skills.',
      parameters: {
        type: 'object',
        properties: {
          traceId: { type: 'string', description: 'Optional trace identifier; defaults to the active or latest recorded CUA trace.' },
          skillName: { type: 'string', description: 'Optional kebab-case skill name override.' },
          description: { type: 'string', description: 'Optional workflow description override.' },
          maxRetries: { type: 'integer', minimum: 0, maximum: 10, description: 'Retry budget per step on assertion drift.' },
          persistDir: { type: 'string', description: 'Optional persistence directory; defaults to ~/.orsus/skills.' },
        },
        additionalProperties: false,
      } satisfies Record<string, JsonValue>,
      output: { schema: {}, render: (_args: unknown, value: JsonValue): ContentBlock[] => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args: Record<string, unknown>, execution: Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1]): Promise<JsonValue> {
        const agent = executionAgent(execution)
        const requestedTraceId = typeof args.traceId === 'string' && args.traceId.length > 0
          ? args.traceId
          : activeTraces.get(agent) ?? traceRecorder.listTraces().at(-1)?.id
        if (requestedTraceId === undefined) {
          throw new Error('No recorded CUA trajectory is available to compile; execute CUA actions first')
        }
        const trace = traceRecorder.finishTrace(requestedTraceId)
        if (activeTraces.get(agent) === requestedTraceId) activeTraces.delete(agent)
        const skill = compileTraceToSkill(trace, {
          skillName: typeof args.skillName === 'string' ? args.skillName : undefined,
          description: typeof args.description === 'string' ? args.description : undefined,
          maxRetries: typeof args.maxRetries === 'number' ? args.maxRetries : undefined,
        })
        const persistDir = typeof args.persistDir === 'string' && args.persistDir.length > 0
          ? args.persistDir
          : join(homedir(), '.orsus', 'skills')
        compiledSkillDisposers.get(skill.name)?.()
        const registered = await registerCompiledSkill(ctx, skill, { persistDir })
        compiledSkills.set(skill.name, skill)
        compiledSkillDisposers.set(skill.name, registered.dispose)
        return {
          name: skill.name,
          description: skill.description,
          traceId: skill.traceId,
          steps: skill.steps.length,
          parameters: skill.parameters.map(param => ({
            name: param.name,
            description: param.description,
            ...(param.defaultValue === undefined ? {} : { defaultValue: param.defaultValue }),
            required: param.required,
          })),
          registeredInCatalog: registered.registeredInCatalog,
          ...(registered.persistedSkillPath === undefined ? {} : { persistedSkillPath: registered.persistedSkillPath }),
          ...(registered.persistedSourcePath === undefined ? {} : { persistedSourcePath: registered.persistedSourcePath }),
        }
      },
    }
    const replaySkillTool = {
      name: 'cua_replay_skill',
      description: 'Deterministically replay a compiled CUA skill at 0 reasoning tokens with L0 -> L1 -> L2 anchor fallback and verify_and_retry assertions.',
      parameters: {
        type: 'object',
        properties: {
          skillName: { type: 'string', description: 'Name of the compiled CUA skill.' },
          appHandle: { type: 'string', description: 'Optional target application handle; defaults to the Agent’s last selected app.' },
          params: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description: 'Optional parameter values overriding recorded defaults.',
          },
        },
        required: ['skillName'],
        additionalProperties: false,
      } satisfies Record<string, JsonValue>,
      output: { schema: {}, render: (_args: unknown, value: JsonValue): ContentBlock[] => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args: Record<string, unknown>, execution: Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1]): Promise<JsonValue> {
        const agent = executionAgent(execution)
        const skillName = typeof args.skillName === 'string' ? args.skillName : ''
        const skill = compiledSkills.get(skillName)
        if (skill === undefined) {
          throw new Error(`Unknown compiled CUA skill "${skillName}"`)
        }
        const appHandle = typeof args.appHandle === 'string' && args.appHandle.length > 0
          ? args.appHandle
          : lastAppHandles.get(agent)
        if (appHandle === undefined) {
          throw new NativeError('APP_ACCESS_REQUIRED', 'Select an application with getApp or pass appHandle before replaying a CUA skill')
        }
        const rawParams = typeof args.params === 'object' && args.params !== null && !Array.isArray(args.params)
          ? Object.fromEntries(Object.entries(args.params).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
          : {}
        let latestWindowId: number | undefined
        const runtime: SkillReplayRuntime = {
          async observeState(signal): Promise<ReplayObservedState> {
            const stateResult = await executeNative(
              { method: 'getState', params: { appHandle } },
              { ...execution, signal: signal ?? execution.signal },
            )
            const parsed = StateResult.parse(stateResult)
            latestWindowId = parsed.focusedWindowId ?? parsed.windowId ?? parsed.windows[0]?.windowId
            const cached = lastTrees.get(agent)?.get(appHandle)
            const nodes = cached?.nodes ?? assignStableShortIds(parseAxTreeText(parsed.tree))
            return {
              nodes,
              stateHash: cached?.stateHash ?? computeTreeStateHash(nodes),
              windowTitle: parsed.windows.find(win => win.windowId === latestWindowId)?.title,
            }
          },
          async executeStep(step: CuaTraceStep, tier: ActionTier, resolvedValue: string | undefined, signal): Promise<void> {
            const scopedExec = { ...execution, signal: signal ?? execution.signal }
            if (step.action === 'pressKey' && step.key !== undefined) {
              await executeNative({ method: 'pressKey', params: { appHandle, key: step.key } }, scopedExec)
              return
            }
            if (step.action === 'typeText' && resolvedValue !== undefined) {
              await executeNative({ method: 'typeText', params: { appHandle, text: resolvedValue } }, scopedExec)
              return
            }
            if (step.action === 'waitForNode') {
              await runtime.observeState(signal)
              return
            }
            if (tier !== 'L2' && step.semanticAnchor.shortId !== undefined) {
              if (step.action === 'click') {
                await executeNative({ method: 'click', params: { appHandle, targetId: step.semanticAnchor.shortId } }, scopedExec)
                return
              }
              if (step.action === 'setValue' && resolvedValue !== undefined) {
                await executeNative({ method: 'setValue', params: { appHandle, targetId: step.semanticAnchor.shortId, value: resolvedValue } }, scopedExec)
                return
              }
              if (step.action === 'hover') {
                await executeNative({ method: 'hover', params: { appHandle, targetId: step.semanticAnchor.shortId } }, scopedExec)
                return
              }
            }
            if (step.fallbackCoords !== undefined && latestWindowId !== undefined) {
              const [x, y] = step.fallbackCoords
              if (step.action === 'click') {
                await executeNative({ method: 'click', params: { appHandle, windowId: latestWindowId, x, y } }, scopedExec)
                return
              }
              if (step.action === 'hover') {
                await executeNative({ method: 'hover', params: { appHandle, windowId: latestWindowId, x, y } }, scopedExec)
                return
              }
              if (step.action === 'scroll') {
                await executeNative({ method: 'scroll', params: { appHandle, windowId: latestWindowId, x, y, deltaLinesX: 0, deltaLinesY: -3 } }, scopedExec)
                return
              }
            }
            throw new Error(`No executable anchor or coordinates available for replay step ${step.index} (${step.intent})`)
          },
        }
        const replay = await replayCompiledSkill(skill, runtime, rawParams, { signal: execution.signal })
        return JSON.parse(JSON.stringify(replay)) as JsonValue
      },
    }
    yield ctx.computerUse.claimToolSlot(() => {
      const disposeTool = ctx.tools.register(cuaTool)
      const disposeCompile = ctx.tools.register(compileSkillTool)
      const disposeReplay = ctx.tools.register(replaySkillTool)
      const disposeAttest = ctx.tools.attestEffect(cuaTool, {
        plugin: '@moonweaveai/orsus-cua',
        effect: args => typeof args === 'object' && args !== null && 'method' in args && typeof args.method === 'string' && cuaReadMethods.has(args.method) ? 'read' : 'write',
      })
      const disposeCompileAttest = ctx.tools.attestEffect(compileSkillTool, {
        plugin: '@moonweaveai/orsus-cua',
        effect: () => 'write',
      })
      const disposeReplayAttest = ctx.tools.attestEffect(replaySkillTool, {
        plugin: '@moonweaveai/orsus-cua',
        effect: () => 'write',
      })
      return () => {
        disposeReplayAttest()
        disposeCompileAttest()
        disposeAttest()
        disposeReplay()
        disposeCompile()
        disposeTool()
      }
    })
    ctx.inject(['autonomy' as never], (scope: Context) => {
      const raw: unknown = scope.get('autonomy' as string)
      if (typeof raw !== 'object' || raw === null || !('registerClassifier' in raw) || typeof raw.registerClassifier !== 'function') {
        return
      }
      const registerClassifier = raw.registerClassifier as (
        fn: (call: { readonly toolName: string; readonly input: unknown }) =>
          { readonly kind: 'class'; readonly actionClass: 'read' | 'write-domain' } | undefined,
      ) => () => void
      scope.effect(() => registerClassifier((call) => {
        if (call.toolName !== 'cua') return undefined
        const method = typeof call.input === 'object' && call.input !== null && 'method' in call.input
          && typeof call.input.method === 'string' ? call.input.method : undefined
        if (method !== undefined && cuaReadMethods.has(method)) return { kind: 'class', actionClass: 'read' }
        return { kind: 'class', actionClass: 'write-domain' }
      }), 'dsh-cua.autonomy')
    })
    yield ctx.systemPrompt.section({
      name: 'computer-use:dsh-cua', order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
      text: () => ctx.get('ptcRuntime')?.programFormat !== 'repl' ? backend.guidance : `${backend.guidance}

Persistent PTC initialization:
var { connectCua } = await import(${JSON.stringify(new URL('../lib/bridge.js', import.meta.url).href)});
var cua = connectCua(() => tools.cua, text => console.log(text));`,
    })
  }, 'dsh-cua.runtime')
}
