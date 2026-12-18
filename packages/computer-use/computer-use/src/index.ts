/**
 * Target-aware multi-provider registry for the computer-use capability.
 * @module @moonweaveai/orsus-computer-use
 */

import { Context, Service } from '@moonweaveai/cordis'
import type { ComputerUseProviderName } from './brand.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    computerUse: ComputerUseRegistry
  }
}

/** Target environment scope a computer-use provider serves. */
export type ComputerUseScope = 'host' | 'isolated' | 'any'

/** Execution isolation targets resolved against registered computer-use providers. */
export type ComputerUseIsolation = 'same-world' | 'isolated' | 'container' | 'vm' | 'remote' | undefined

/**
 * The desktop an Agent with this environment isolation operates.
 * @param isolation - environment isolation mode of the Agent.
 * @returns `'host'` for `'same-world'` or no environment, otherwise `'isolated'`.
 */
export function computerUseTargetOf(isolation: ComputerUseIsolation): 'host' | 'isolated' {
  return isolation === 'same-world' || isolation === undefined ? 'host' : 'isolated'
}

/** Optional `cua` execution callback exposed by a provider for cross-scope routing. */
export type ComputerUseExecutor = (args: Record<string, unknown>, execution: unknown) => Promise<unknown>

/** Registration options accepted by {@link ComputerUseRegistry.register}. */
export interface ComputerUseProviderOptions {
  /** Target environment scope handled by this provider; defaults to `'any'`. */
  readonly scope?: ComputerUseScope | undefined
  /** Selection priority among providers matching the same target scope; higher wins, defaults to `0`. */
  readonly priority?: number | undefined
  /** Optional `cua` tool execution callback used when another provider delegates to this target scope. */
  readonly execute?: ComputerUseExecutor | undefined
}

/** Active provider registration record stored in {@link ComputerUseRegistry}. */
export interface ComputerUseProviderRecord {
  /** Provider-owned branded name used in diagnostics and routing. */
  readonly name: ComputerUseProviderName
  /** Target environment scope served by this provider. */
  readonly scope: ComputerUseScope
  /** Selection priority among matching providers; higher wins. */
  readonly priority: number
  /** Optional `cua` execution callback for cross-scope delegation. */
  readonly execute?: ComputerUseExecutor | undefined
}

interface ToolSlotClaim {
  readonly mount: () => () => void
  dispose: (() => void) | undefined
}

/** Target-aware multi-provider registry for the shared computer-use service. */
export class ComputerUseRegistry extends Service {
  private readonly registrations: ComputerUseProviderRecord[] = []
  private readonly toolClaims: ToolSlotClaim[] = []
  private activeToolClaim: ToolSlotClaim | undefined
  private disposing = false

  constructor(ctx: Context) {
    super(ctx, 'computerUse')
    ctx.effect(() => () => {
      this.disposing = true
    }, 'computerUse.lifecycle')
  }

  /** Name of the primary registered provider (highest priority, registration order on tie), or `undefined` when empty. */
  get providerName(): ComputerUseProviderName | undefined {
    let best: ComputerUseProviderRecord | undefined
    for (const candidate of this.registrations) {
      if (best === undefined || candidate.priority > best.priority) best = candidate
    }
    return best?.name
  }

  /**
   * Snapshot every currently registered computer-use provider.
   * @returns read-only list of active provider records in registration order.
   */
  providers(): readonly ComputerUseProviderRecord[] {
    return [...this.registrations]
  }

  /**
   * Register a computer-use provider until its contribution is disposed.
   * Providers with disjoint explicit scopes (`'host'` and `'isolated'`) coexist in the same runtime.
   * A `'any'` registration remains exclusive with all other providers, and duplicate names or equal-priority
   * collisions within the same scope fail immediately.
   * @param name - provider-owned name used in registration diagnostics.
   * @param options - optional target scope (`'host' | 'isolated' | 'any'`), priority, and delegation executor.
   * @returns the effect disposer for this exact registration.
   */
  register(name: ComputerUseProviderName, options: ComputerUseProviderOptions = {}): () => Promise<void> {
    const scope: ComputerUseScope = options.scope ?? 'any'
    const priority = options.priority ?? 0
    if (this.registrations.some(entry => entry.name === name)) {
      throw new Error(`computer use provider "${name}" is already registered`)
    }
    const firstExisting = this.registrations[0]
    if (scope === 'any' && firstExisting !== undefined) {
      throw new Error(`computer use provider "${firstExisting.name}" is already registered`)
    }
    const existingAny = this.registrations.find(entry => entry.scope === 'any')
    if (existingAny !== undefined) {
      throw new Error(`computer use provider "${existingAny.name}" is already registered`)
    }
    const sameScopeTie = this.registrations.find(entry => entry.scope === scope && entry.priority === priority)
    if (sameScopeTie !== undefined) {
      throw new Error(`computer use provider "${sameScopeTie.name}" is already registered for scope "${scope}"`)
    }
    const record: ComputerUseProviderRecord = {
      name,
      scope,
      priority,
      ...(options.execute === undefined ? {} : { execute: options.execute }),
    }
    return this.ctx.effect(() => {
      this.registrations.push(record)
      return () => {
        const index = this.registrations.indexOf(record)
        if (index >= 0) this.registrations.splice(index, 1)
      }
    }, 'computerUse.register()')
  }

  /**
   * Resolve the best registered provider for an Agent's environment isolation level.
   * `'same-world'` and `undefined` resolve to `'host'` (or `'any'`); `'isolated'`, `'container'`, `'vm'`, and `'remote'`
   * resolve to `'isolated'` (or `'any'`).
   * @param isolation - environment isolation mode of the calling Agent.
   * @returns the highest-priority matching provider record, or `undefined` when no provider serves this target.
   */
  resolveFor(isolation: ComputerUseIsolation): ComputerUseProviderRecord | undefined {
    const desired = computerUseTargetOf(isolation)
    let best: ComputerUseProviderRecord | undefined
    for (const candidate of this.registrations) {
      if (candidate.scope !== desired && candidate.scope !== 'any') continue
      if (best === undefined) {
        best = candidate
        continue
      }
      const bestExact = best.scope === desired ? 1 : 0
      const candidateExact = candidate.scope === desired ? 1 : 0
      if (candidate.priority > best.priority || (candidate.priority === best.priority && candidateExact > bestExact)) {
        best = candidate
      }
    }
    return best
  }

  /**
   * Check whether a provider capable of operating the local Host desktop (`scope: 'host' | 'any'`) is registered.
   * @returns `true` when a Host-capable computer-use provider is registered.
   */
  hasHostProvider(): boolean {
    return this.registrations.some(entry => entry.scope === 'host' || entry.scope === 'any')
  }

  /**
   * Check whether a provider capable of operating an isolated environment (`scope: 'isolated' | 'any'`) is registered.
   * @returns `true` when an isolated-capable computer-use provider is registered.
   */
  hasIsolatedProvider(): boolean {
    return this.registrations.some(entry => entry.scope === 'isolated' || entry.scope === 'any')
  }

  /**
   * Coordinate exclusive ownership of the shared `cua` tool registration across coexisting providers.
   * The first claimant mounts immediately; subsequent claimants wait and take over automatically if the active
   * claimant unloads.
   * @param mount - callback that registers the `cua` tool and returns its synchronous disposer.
   * @returns the effect disposer withdrawing this claim.
   */
  claimToolSlot(mount: () => () => void): () => Promise<void> {
    const claim: ToolSlotClaim = { mount, dispose: undefined }
    return this.ctx.effect(() => {
      this.toolClaims.push(claim)
      if (this.activeToolClaim === undefined) {
        this.activeToolClaim = claim
        claim.dispose = claim.mount()
      }
      return () => {
        const index = this.toolClaims.indexOf(claim)
        if (index >= 0) this.toolClaims.splice(index, 1)
        if (this.activeToolClaim !== claim) return
        this.activeToolClaim = undefined
        const disposeActive = claim.dispose
        claim.dispose = undefined
        disposeActive?.()
        if (this.disposing) return
        const next = this.toolClaims[0]
        if (next !== undefined) {
          this.activeToolClaim = next
          next.dispose = next.mount()
        }
      }
    }, 'computerUse.claimToolSlot()')
  }
}

export default ComputerUseRegistry
