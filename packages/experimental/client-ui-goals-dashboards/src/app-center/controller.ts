/**
 * Host owner of the app center. The Remote namespace is `appCenterPage`, which is not a Space-member route.
 * Reads and writes require the local Host owner. Writes go through the settings service after that check.
 */

import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-autonomy'
import type {} from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-settings'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import { ownerDenial, type OwnerDenial } from './authority.ts'
import { classifyMcpTool } from './classify.ts'
import { AppCenterConfigError } from './errors.ts'
import { appCenterGaps } from './gaps.ts'
import {
  parsePolicy, parseReplace, revisionOf, type AppCenterLimits, type AppCenterPolicy, type McpServerPolicy,
} from './policy.ts'
import type { AppCenterControllerConfig } from './schema.ts'
import type { AppCenterReplace, AppCenterView } from './types.ts'

/** No required service. Settings, autonomy, and space-peer-auth are read when they are mounted. */
export const inject: readonly string[] = []

/**
 * Serve the owner-only app center document. An invalid document in the plugin config fails startup.
 * Settings edits are hidden from the generic form so this service remains the write path.
 */
export class AppCenterController extends TypertRemoteService {
  static readonly inject = inject
  private pending = false

  /**
   * @param ctx - Host context. Settings and autonomy attach when present.
   * @param config - validated app center section.
   * @throws AppCenterConfigError when the stored lists fail the policy check.
   */
  constructor(ctx: Context, private readonly config: AppCenterControllerConfig) {
    super(ctx, 'appCenterPage')
    const loaded = parsePolicy(this.lists(), this.limits())
    if (!loaded.ok) throw new AppCenterConfigError(loaded.issue)
    const servers = (): readonly McpServerPolicy[] => this.servers()
    const owner = this.presentationFiber()
    ctx.inject(['settings'], scope => scope.effect(() => scope.settings.configure({ auto: false }, owner)))
    ctx.inject(['autonomy'], scope => scope.effect(function* () {
      const stop = scope.autonomy.registerClassifier(call => classifyMcpTool(call, servers()))
      yield () => { stop() }
    }))
  }

  /**
   * Read the owner document. Secrets are not part of it. An invalid stored document is withheld.
   * @param signal - cancels the call.
   * @returns the lists, the read-only gaps, and whether a replace can be stored.
   */
  @Remote
  read(signal: AbortSignal): AppCenterView {
    signal.throwIfAborted()
    this.authorize()
    return this.view()
  }

  /**
   * Replace both lists after checking the owner, the revision, and the policy. A refusal writes nothing.
   * @param request - the fence and the two lists. Unknown fields are rejected.
   * @param signal - cancels the call before the settings write.
   * @returns the document stored after the write.
   */
  @Remote
  async replace(request: AppCenterReplace, signal: AbortSignal): Promise<AppCenterView> {
    signal.throwIfAborted()
    this.authorize()
    const parsed = parseReplace(request, this.limits())
    if (!parsed.ok) throw invalid(parsed.issue)
    const current = this.view()
    if (parsed.revision !== current.revision || this.pending) throw conflict(parsed.revision, current.revision)
    signal.throwIfAborted()
    this.pending = true
    try {
      await this.store(parsed.value)
    } finally {
      this.pending = false
    }
    signal.throwIfAborted()
    return this.view()
  }

  private authorize(): void {
    const invocation = this.ctx.invocation
    const peer = invocation?.peer
    const verifier = this.ctx.get('verifiedSpaceMember')
    const member = peer === undefined || typeof verifier !== 'function' ? undefined : verifier(peer)
    const visible = peer === undefined ? undefined : { principal: peer.principal, signal: peer.signal }
    const denial = ownerDenial(visible, verifier, member)
    if (denial === undefined) return
    if (denial === 'missing-invocation' || denial === 'ended-peer') throw unauthenticated(denial)
    throw forbidden(denial)
  }

  private view(): AppCenterView {
    const limits = this.limits()
    const parsed = parsePolicy(this.lists(), limits)
    const writable = this.canStore()
    const gaps = appCenterGaps()
    if (!parsed.ok) {
      return { mcpServers: [], syncFields: [], gaps, limits, writable, revision: 'withheld', withheld: true }
    }
    return { ...parsed.value, gaps, limits, writable, revision: revisionOf(parsed.value), withheld: false }
  }

  private servers(): readonly McpServerPolicy[] {
    const parsed = parsePolicy(this.lists(), this.limits())
    return parsed.ok ? parsed.value.mcpServers : []
  }

  private lists(): { readonly mcpServers: unknown; readonly syncFields: unknown } {
    return {
      mcpServers: this.config.appCenter.mcpServers.get(),
      syncFields: this.config.appCenter.syncFields.get(),
    }
  }

  private limits(): AppCenterLimits {
    const { maxServers, maxResidents, maxSyncFields } = this.config.appCenter
    return { maxServers, maxResidents, maxSyncFields }
  }

  private namespace(): string | undefined {
    const configured = this.config.appCenter.settingsNamespace
    if (configured !== undefined) return configured
    return loaderEntryId(this.ctx.fiber) ?? loaderEntryId(this.ctx.fiber.parent.fiber)
  }

  /** Fiber whose loader entry owns this config. A nested controller uses its parent entry. */
  private presentationFiber() {
    if (loaderEntryId(this.ctx.fiber) !== undefined) return this.ctx.fiber
    const parent = this.ctx.fiber.parent.fiber
    if (parent !== this.ctx.fiber && loaderEntryId(parent) !== undefined) return parent
    return this.ctx.fiber
  }

  private canStore(): boolean {
    try {
      return this.descriptor() !== undefined
    } catch (error: unknown) {
      this.ctx.logger.error(error)
      return false
    }
  }

  private descriptor(): { readonly revision: number } | undefined {
    const settings = this.ctx.get('settings')
    const namespace = this.namespace()
    if (settings === undefined || namespace === undefined) return undefined
    return settings.describe().find(row => row.ns === namespace)
  }

  private async store(policy: AppCenterPolicy): Promise<void> {
    const settings = this.ctx.get('settings')
    const namespace = this.namespace()
    let descriptor: { readonly revision: number } | undefined
    try {
      descriptor = this.descriptor()
    } catch (error: unknown) {
      this.ctx.logger.error(error)
      throw readOnly('settings-rejected')
    }
    if (settings === undefined || namespace === undefined || descriptor === undefined) {
      throw readOnly(settings === undefined ? 'settings-absent' : namespace === undefined ? 'namespace-absent' : 'namespace-unserved')
    }
    const mcpServers = policy.mcpServers.map(row => ({
      serverName: row.serverName, actionClass: row.actionClass, allowedResidents: [...row.allowedResidents],
    }))
    const syncFields = policy.syncFields.map(row => ({ tool: row.tool, field: row.field, owner: row.owner }))
    try {
      await settings.mutate(namespace, [
        { op: 'set', path: ['appCenter', 'mcpServers'], value: mcpServers },
        { op: 'set', path: ['appCenter', 'syncFields'], value: syncFields },
      ], descriptor.revision)
    } catch (error: unknown) {
      const stale = settingsConflict(error)
      if (stale !== undefined) throw conflict(String(stale.expected), String(stale.actual))
      throw readOnly('settings-rejected')
    }
  }
}

/** Read the loader entry id when the loader attached one. Absent on fibers created with `ctx.plugin()`. */
function loaderEntryId(fiber: object): string | undefined {
  const entry: unknown = Reflect.get(fiber, 'entry')
  if (typeof entry !== 'object' || entry === null) return undefined
  const options: unknown = Reflect.get(entry, 'options')
  if (typeof options !== 'object' || options === null) return undefined
  const id: unknown = Reflect.get(options, 'id')
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

function unauthenticated(reason: OwnerDenial): RemoteError<'app-center/unauthenticated'> {
  return new RemoteError('app-center/unauthenticated', 'App center requires the Host owner.', { reason })
}

function forbidden(reason: OwnerDenial): RemoteError<'app-center/forbidden'> {
  return new RemoteError('app-center/forbidden', 'Only the Host owner can use the app center.', { reason })
}

function invalid(reason: string): RemoteError<'app-center/invalid'> {
  return new RemoteError('app-center/invalid', `App center policy was rejected: ${reason}.`, { reason })
}

function conflict(expected: string, actual: string): RemoteError<'app-center/conflict'> {
  return new RemoteError('app-center/conflict', 'App center policy changed since it was read.', { expected, actual })
}

function readOnly(reason: string): RemoteError<'app-center/read-only'> {
  return new RemoteError('app-center/read-only', 'App center policy cannot be stored.', { reason })
}

function settingsConflict(error: unknown): { readonly expected: number; readonly actual: number } | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  if (Reflect.get(error, 'code') !== 'SETTINGS_CONFLICT') return undefined
  const expected: unknown = Reflect.get(error, 'expected')
  const actual: unknown = Reflect.get(error, 'actual')
  if (typeof expected !== 'number' || typeof actual !== 'number') return undefined
  return { expected, actual }
}
