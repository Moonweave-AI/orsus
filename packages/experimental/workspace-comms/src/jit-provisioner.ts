/**
 * Runtime Just-in-Time (JIT) capability provisioner for Resident turns.
 * Admits core Space/research tools plus semantically matched Stage 2 and domain-pack tools
 * through `ctx.residentToolPolicy.admit(...)` for the duration of an active turn, releasing
 * all admission leases when the turn settles or the agent disposes.
 * @module @moonweaveai/cantilune-experimental-workspace-comms/jit-provisioner
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { residentBindingForSession } from '@moonweaveai/cantilune-experimental-resident'
import type { Session } from '@moonweaveai/cantilune-session'
import type { SessionEvent, SessionId } from '@moonweaveai/cantilune-session/types'
import type { ToolDefinition } from '@moonweaveai/cantilune-tools'

const ALWAYS_ON_PLUGINS: ReadonlySet<string> = new Set([
  '@moonweaveai/cantilune-experimental-workspace-domain',
  '@moonweaveai/cantilune-experimental-workspace-comms',
  '@moonweaveai/cantilune-feed-collector',
  '@moonweaveai/cantilune-experimental-scholar',
  '@moonweaveai/cantilune-experimental-evidence',
  '@moonweaveai/cantilune-experimental-capability-catalog',
  '@moonweaveai/cantilune-tool-web',
  '@moonweaveai/cantilune-tool-fs',
  '@moonweaveai/cantilune-tool-fs-search',
  '@moonweaveai/cantilune-tool-bash',
  '@moonweaveai/cantilune-tool-pwsh',
  '@moonweaveai/cantilune-tool-todo',
  '@moonweaveai/cantilune-tool-jobs',
  '@moonweaveai/cantilune-tool-schedule',
  '@moonweaveai/cantilune-tool-goal',
  '@moonweaveai/cantilune-tool-subagent',
  '@moonweaveai/cantilune-tool-subagent-control',
  '@moonweaveai/cantilune-tool-workflow',
  '@moonweaveai/cantilune-tool-skill',
])

const DEMAND_PAGED_PLUGINS: ReadonlySet<string> = new Set([
  '@moonweaveai/cantilune-cua',
  '@moonweaveai/cantilune-experimental-computer-use-env',
  '@moonweaveai/cantilune-experimental-deep-research',
  '@moonweaveai/cantilune-experimental-research-loop',
  '@moonweaveai/cantilune-experimental-evolve',
  '@moonweaveai/cantilune-experimental-verify',
  '@moonweaveai/cantilune-experimental-render',
  '@moonweaveai/cantilune-experimental-browser-use-env',
  '@moonweaveai/cantilune-experimental-tool-environment',
])

const DOMAIN_PACK_PREFIX = '@moonweaveai/cantilune-experimental-pack-'

interface CapabilityCatalogFace {
  find?(query: { readonly text?: string; readonly limit?: number }): readonly {
    readonly id?: string
    readonly plugin?: string
    readonly tools?: readonly string[]
  }[]
}

interface ResidentToolPolicyFace {
  admit(request: {
    readonly sessionId: SessionId
    readonly residentId: ResidentId
    readonly plugin: string
    readonly tools: readonly { readonly definition: Readonly<ToolDefinition>; readonly effect: 'read' | 'write' }[]
    readonly open: () => boolean
  }): () => void
}

/** Live handle for turn-scoped Resident JIT tool admission. */
export interface JitProvisioner {
  /**
   * Admit core and task-relevant tools for one Resident turn until released or the turn ends.
   * @param sessionId - active Session id.
   * @param residentId - bound Resident id.
   * @param hintText - optional user prompt or mission micro-directive for semantic capability matching.
   * @param capabilityHints - optional explicit plugin or capability hint strings.
   * @returns count of distinct tool definitions admitted for this turn.
   */
  admitForTurn(
    sessionId: SessionId,
    residentId: ResidentId,
    hintText?: string,
    capabilityHints?: readonly string[],
  ): number
  /**
   * Release any active turn-scoped admissions for `sessionId`.
   * @param sessionId - Session id to release.
   */
  releaseTurn(sessionId: string): void
  /** Dispose listeners and release every active admission. */
  dispose(): void
}

function extractPromptText(data: unknown): string {
  if (typeof data !== 'object' || data === null) return ''
  const message = 'message' in data ? (data as { readonly message?: unknown }).message : data
  if (typeof message !== 'object' || message === null) return ''
  const content = (message as { readonly content?: unknown }).content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'object' && block !== null && (block as { readonly type?: unknown }).type === 'text') {
      const text = (block as { readonly text?: unknown }).text
      if (typeof text === 'string' && text.trim() !== '') parts.push(text.trim())
    }
  }
  return parts.join('\n')
}

function pluginMatchesHints(pluginId: string, hints: readonly string[]): boolean {
  if (hints.length === 0) return false
  const lower = pluginId.toLowerCase()
  for (const raw of hints) {
    const token = raw.trim().toLowerCase()
    if (token === '') continue
    if (lower === token || lower.includes(token)) return true
  }
  return false
}

/**
 * Create a turn-scoped JIT capability provisioner bound to `ctx`.
 * @param ctx - Host Cordis context supplying optional `tools`, `residentToolPolicy`, `capabilities`, and `residents`.
 * @param resolveResident - lookup resolving a Session id to its bound Resident id.
 * @returns live {@link JitProvisioner} handle.
 */
export function createJitProvisioner(
  ctx: Context,
  resolveResident: (sessionId: string) => ResidentId | undefined,
): JitProvisioner {
  const activeDisposers = new Map<string, readonly (() => void)[]>()
  const activeEpochs = new Map<string, number>()
  const latestHints = new Map<string, string>()
  let disposed = false

  const releaseTurn = (sessionId: string): void => {
    const disposers = activeDisposers.get(sessionId)
    activeDisposers.delete(sessionId)
    activeEpochs.set(sessionId, (activeEpochs.get(sessionId) ?? 0) + 1)
    if (disposers !== undefined) {
      for (const stop of disposers) {
        try {
          stop()
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-comms: failed releasing JIT tool admission for '${sessionId}': ${String(error)}`)
        }
      }
    }
  }

  const resolveResidentFor = (session: Session): ResidentId | undefined => {
    const direct = resolveResident(session.id)
    if (direct !== undefined) return direct
    const bindings = ctx.get('residentBindings')
    if (bindings === undefined) return undefined
    const found = residentBindingForSession(bindings, session, id => ctx.get('sessions')?.get(id))
    return found?.residentId
  }

  const admitForTurn = (
    sessionId: SessionId,
    residentId: ResidentId,
    hintText?: string,
    capabilityHints: readonly string[] = [],
  ): number => {
    if (disposed) return 0
    const rawPolicy: unknown = ctx.get('residentToolPolicy' as string)
    const rootTools = ctx.get('tools')
    const liveAgent = ctx.get('agents')?.get(sessionId)
    const agentCtx = liveAgent !== undefined && 'ctx' in liveAgent ? (liveAgent as { readonly ctx?: Context }).ctx : undefined
    const agentTools = agentCtx !== undefined && typeof agentCtx.get === 'function' ? agentCtx.get('tools') : undefined
    const registries = [agentTools, rootTools].filter((entry, index, all): entry is NonNullable<typeof rootTools> =>
      entry !== undefined && all.indexOf(entry) === index)
    if (registries.length === 0 || typeof rawPolicy !== 'object' || rawPolicy === null
      || !('admit' in rawPolicy) || typeof rawPolicy.admit !== 'function') {
      return 0
    }
    const resident = ctx.get('residents')?.get(residentId)
    if (resident !== undefined && resident.state !== 'active') return 0

    releaseTurn(sessionId)
    const epoch = (activeEpochs.get(sessionId) ?? 0) + 1
    activeEpochs.set(sessionId, epoch)

    const effectiveHint = (hintText?.trim() ?? latestHints.get(sessionId) ?? '').trim()
    const matchedCatalogPlugins = new Set<string>()
    const matchedCatalogTools = new Set<string>()
    if (effectiveHint !== '') {
      const rawCapabilities: unknown = ctx.get('capabilities' as string)
      if (typeof rawCapabilities === 'object' && rawCapabilities !== null
        && 'find' in rawCapabilities && typeof rawCapabilities.find === 'function') {
        try {
          const results = (rawCapabilities as CapabilityCatalogFace).find?.({ text: effectiveHint, limit: 12 }) ?? []
          for (const entry of results) {
            if (typeof entry.plugin === 'string' && entry.plugin !== '') matchedCatalogPlugins.add(entry.plugin)
            if (typeof entry.id === 'string' && entry.id !== '') matchedCatalogPlugins.add(entry.id)
            for (const toolName of entry.tools ?? []) matchedCatalogTools.add(toolName)
          }
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-comms: capability catalog lookup failed during JIT provisioning: ${String(error)}`)
        }
      }
    }

    const byPlugin = new Map<string, { readonly definition: Readonly<ToolDefinition>; readonly effect: 'read' | 'write' }[]>()
    const seenDefinitions = new Set<Readonly<ToolDefinition>>()
    const considerSchema = (registry: NonNullable<typeof rootTools>, name: string): void => {
      const definition = registry.get(name)
      if (definition === undefined || seenDefinitions.has(definition)) return
      const attestation = registry.attestedEffect(definition)
      if (attestation === undefined || attestation.intrinsic) return
      const pluginId = attestation.plugin
      const eligible = ALWAYS_ON_PLUGINS.has(pluginId)
        || DEMAND_PAGED_PLUGINS.has(pluginId)
        || pluginId.startsWith(DOMAIN_PACK_PREFIX)
        || matchedCatalogPlugins.has(pluginId)
        || matchedCatalogTools.has(name)
        || pluginMatchesHints(pluginId, capabilityHints)
      if (!eligible) return
      seenDefinitions.add(definition)
      const effect: 'read' | 'write' = attestation.effect === 'read' ? 'read' : 'write'
      const bucket = byPlugin.get(pluginId) ?? []
      bucket.push({ definition, effect })
      byPlugin.set(pluginId, bucket)
    }

    for (const registry of registries) {
      for (const schema of registry.schemas()) {
        considerSchema(registry, schema.name)
      }
    }

    if (byPlugin.size === 0) return 0

    const policy = rawPolicy as ResidentToolPolicyFace
    const disposers: (() => void)[] = []
    let count = 0
    for (const [plugin, entries] of byPlugin) {
      const dispose = policy.admit({
        sessionId,
        residentId,
        plugin,
        tools: entries,
        open: () => !disposed && activeEpochs.get(sessionId) === epoch,
      })
      disposers.push(dispose)
      count += entries.length
    }
    activeDisposers.set(sessionId, disposers)
    return count
  }

  const onSessionEvent = (session: Session, event: SessionEvent): void => {
    if (disposed) return
    const eventType = event.type as string
    if (eventType === 'user/message') {
      const text = extractPromptText(event.data)
      if (text !== '') latestHints.set(session.id, text)
      const residentId = resolveResidentFor(session)
      if (residentId !== undefined) admitForTurn(session.id, residentId, text)
      return
    }
    if (eventType === 'turn/start') {
      const residentId = resolveResidentFor(session)
      if (residentId !== undefined && !activeDisposers.has(session.id)) {
        admitForTurn(session.id, residentId, latestHints.get(session.id))
      }
      return
    }
    if (eventType === 'turn/end' || eventType === 'turn/error') {
      releaseTurn(session.id)
    }
  }

  const onAgentDisposed = ({ agent }: { readonly agent: Agent }): void => {
    releaseTurn(agent.id)
    latestHints.delete(agent.id)
  }

  const stops: readonly (() => void)[] = [
    ctx.on('session/event', onSessionEvent),
    ctx.on('agent/disposed', onAgentDisposed),
  ]

  return {
    admitForTurn,
    releaseTurn,
    dispose(): void {
      disposed = true
      for (const stop of stops) stop()
      for (const sessionId of [...activeDisposers.keys()]) releaseTurn(sessionId)
      activeEpochs.clear()
      latestHints.clear()
    },
  }
}
