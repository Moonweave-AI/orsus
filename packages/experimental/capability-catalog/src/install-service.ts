/**
 * The install service: plans an install for approval, then installs the approved plan and logs it.
 * @module @moonweaveai/orsus-experimental-capability-catalog/install-service
 */

import type { Agent } from '@moonweaveai/orsus-agent'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { CapabilityError, installFailure } from './errors.ts'
import { CapabilityEntryId } from './ids.ts'
import type {
  CapabilityInstallService, CapabilityInstalledData, CapabilityInstaller, InstallApproval, InstallPlan, InstallRequest, InstallSettings,
  PlanRequest,
} from './install-types.ts'
import { planDigest } from './plan-digest.ts'
import type { CapabilityCatalogService, CapabilityKind } from './types.ts'

/** Reads of the Host the service plans against. */
export interface InstallHost {
  /**
   * Read the preset an Agent runs.
   * @param agent - the Agent.
   * @returns the preset id, or `undefined` for a preset-free composition.
   */
  presetOf(agent: Agent): string | undefined
  /**
   * Read the environment an Agent is bound to.
   * @param agent - the Agent.
   * @returns the environment id, or `undefined` in the Host world.
   */
  environmentOf(agent: Agent): string | undefined
  /**
   * Record an install in the append-only audit stream, when one is mounted.
   * @param data - the logged record.
   * @param approval - the approval that allowed it.
   * @returns a promise that settles when the record is stored; failures stay in the Host log.
   */
  audit(data: CapabilityInstalledData, approval: InstallApproval): Promise<void>
}

/** Committed install record paired with its non-cancellable post-activation audit write. */
export interface CommittedInstall {
  /** The `capability/installed` payload already appended to the Session log. */
  readonly data: CapabilityInstalledData
  /** Start (or join) the idempotent, non-cancellable Host audit write tracked until disposal. */
  readonly audit: () => Promise<void>
}

/** Install service over a catalog, its installers, and the Host reads. */
export class CapabilityInstallations implements CapabilityInstallService {
  readonly #catalog: CapabilityCatalogService
  readonly #settings: InstallSettings
  readonly #clock: Clock
  readonly #host: InstallHost
  readonly #installers = new Map<CapabilityKind, CapabilityInstaller>()
  readonly #defaults = new Map<CapabilityKind, CapabilityInstaller>()
  readonly #lifetime = new AbortController()
  readonly #running = new Set<Promise<unknown>>()
  readonly #audits = new Set<Promise<void>>()

  /**
   * @param catalog - the index the entries come from.
   * @param settings - validated install settings.
   * @param clock - time source of the install timeout.
   * @param host - Host reads and the audit port.
   */
  constructor(catalog: CapabilityCatalogService, settings: InstallSettings, clock: Clock, host: InstallHost) {
    this.#catalog = catalog
    this.#settings = settings
    this.#clock = clock
    this.#host = host
  }

  /**
   * Abort installs in flight and wait until every installer and committed audit write has stopped, so none changes
   * the profile or loses a committed audit record after teardown.
   * @returns a promise that settles once each running installer and audit write returned or rejected.
   */
  async dispose(): Promise<void> {
    this.#lifetime.abort(new CapabilityError('The capability catalog is closed.', 'CAPABILITY_CLOSED'))
    await Promise.allSettled([...this.#running, ...this.#audits])
  }

  registerInstaller(installer: CapabilityInstaller): () => void {
    if (this.#installers.has(installer.kind)) throw new Error(`capability-catalog: an installer for kind "${installer.kind}" is registered`)
    this.#installers.set(installer.kind, installer)
    return () => { if (this.#installers.get(installer.kind) === installer) this.#installers.delete(installer.kind) }
  }

  /**
   * Register a built-in default installer for one kind; explicit callers of {@link registerInstaller} take precedence.
   * @param installer - default installer to register.
   * @returns disposer that removes this default installer if still active.
   */
  registerDefaultInstaller(installer: CapabilityInstaller): () => void {
    this.#defaults.set(installer.kind, installer)
    return () => { if (this.#defaults.get(installer.kind) === installer) this.#defaults.delete(installer.kind) }
  }

  #installerFor(kind: CapabilityKind): CapabilityInstaller | undefined {
    return this.#installers.get(kind) ?? this.#defaults.get(kind)
  }

  plan(request: PlanRequest): InstallPlan {
    const entry = this.#catalog.get(CapabilityEntryId(request.entry))
    if (entry === undefined) {
      throw installFailure('CAPABILITY_NOT_FOUND', {
        en: `No capability has the id "${request.entry}". Use capability_find and pass an id it returned.`,
        zh: `没有 id 为“${request.entry}”的能力。请先用 capability_find 查找，并传入它返回的 id。`,
      })
    }
    if (request.scope === 'deployment' && !this.#settings.allowDeploymentScope) {
      throw installFailure('CAPABILITY_SCOPE_DENIED', {
        en: 'The deployment scope is not allowed. Request scope "agent", or ask the owner to set install.allowDeploymentScope.',
        zh: '不允许部署范围。请使用范围“agent”，或请所有者设置 install.allowDeploymentScope。',
      })
    }
    const installer = this.#installerFor(entry.kind)
    if (installer === undefined) {
      throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
        en: `Capabilities of kind "${entry.kind}" cannot be installed here. Tell the user what you need so they can set it up.`,
        zh: `此处无法安装“${entry.kind}”类能力。请告知用户你需要什么，由用户来配置。`,
      })
    }
    return this.#preview(installer, { entry, scope: request.scope, agent: request.agent }, request.reason)
  }

  #preview(installer: CapabilityInstaller, request: InstallRequest, reason: string): InstallPlan {
    const { entry, scope, agent } = request
    return {
      entry, scope, agentId: agent.id, preset: this.#host.presetOf(agent),
      environmentId: this.#host.environmentOf(agent), reason, changes: installer.preview(request).changes,
    }
  }

  async install(
    plan: InstallPlan, agent: Agent, approval: InstallApproval | undefined, signal: AbortSignal,
  ): Promise<CapabilityInstalledData> {
    const committed = await this.installCommitted(plan, agent, approval, signal)
    await committed.audit()
    return committed.data
  }

  /**
   * Install an approved plan and append `capability/installed`, returning the committed record and its idempotent,
   * non-cancellable Host audit writer so tool dispatch can finalize the installed outcome before awaiting Inbox I/O.
   * @param plan - the plan that was approved.
   * @param agent - the requesting Agent.
   * @param approval - the recorded human approval of this call and its exact plan; absent or stale fails closed.
   * @param signal - cancellation of the install phase; ignored once activation commits.
   * @returns the committed record and its non-cancellable audit trigger.
   */
  async installCommitted(
    plan: InstallPlan, agent: Agent, approval: InstallApproval | undefined, signal: AbortSignal,
  ): Promise<CommittedInstall> {
    if (approval === undefined) {
      throw installFailure('CAPABILITY_APPROVAL_REQUIRED', {
        en: 'No approval is recorded for this call, so nothing was installed.',
        zh: '此调用没有审批记录，因此未安装任何内容。',
      })
    }
    const current = this.#catalog.get(plan.entry.id)
    if (current === undefined) {
      throw installFailure('CAPABILITY_NOT_FOUND', {
        en: `Capability ${plan.entry.id} left the catalog after it was approved; nothing was installed.`,
        zh: `能力 ${plan.entry.id} 在获批后已从目录中消失，未安装任何内容。`,
      })
    }
    // An installer removed after `plan()` fails the same way as one that never existed.
    const installer = this.#installerFor(current.kind)
    if (installer === undefined) {
      throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
        en: `The installer for kind "${current.kind}" is no longer available; nothing was installed.`,
        zh: `“${current.kind}”类能力的安装器已不可用，未安装任何内容。`,
      })
    }
    const previewRequest = { entry: current, scope: plan.scope, agent }
    const requireApprovedDigest = (candidate: InstallPlan): void => {
      if (planDigest(candidate) !== approval.planDigest) {
        throw installFailure('CAPABILITY_APPROVAL_REQUIRED', {
          en: `The install plan for ${current.id} differs from the approved plan. Request it again for a new approval.`,
          zh: `${current.id} 的安装计划与获批的计划不同。请重新请求审批。`,
        })
      }
    }
    requireApprovedDigest({ ...plan, entry: current })
    const reviewed = this.#preview(installer, previewRequest, plan.reason)
    requireApprovedDigest(reviewed)
    // Snapshot the caller-owned approver before any await so external mutation cannot redirect drafts or records.
    const approver = Object.freeze({ kind: approval.approver.kind, id: approval.approver.id })
    const request: InstallRequest = { ...previewRequest, approver }
    const guard = new AbortController()
    const abort = (): void => { guard.abort(signal.aborted ? signal.reason : this.#lifetime.signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    this.#lifetime.signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted || this.#lifetime.signal.aborted) abort()
    const timer = this.#clock.setTimeout(() => {
      guard.abort(installFailure('CAPABILITY_INSTALL_FAILED', {
        en: 'The install timed out; nothing was installed.', zh: '安装超时，未安装任何内容。',
      }))
    }, this.#settings.timeoutMs)
    let installed
    try {
      guard.signal.throwIfAborted()
      const running = installer.install(request, guard.signal)
      this.#running.add(running)
      try {
        installed = await running
      } finally {
        this.#running.delete(running)
      }
    } catch (error: unknown) {
      if (error instanceof CapabilityError || guard.signal.aborted) throw error
      const unresolvedDetail = error instanceof Error && /rollback unresolved|unresolved/i.test(error.message)
        ? error.message
        : undefined
      throw installFailure('CAPABILITY_INSTALL_FAILED', unresolvedDetail !== undefined ? {
        en: `The installer for ${current.id} failed and rollback is unresolved (${unresolvedDetail}); inspect and clean up remaining items.`,
        zh: `${current.id} 的安装器失败且回滚尚未完成（${unresolvedDetail}）；请检查并清理剩余项。`,
      } : {
        en: `The installer for ${current.id} failed; nothing was installed.`, zh: `${current.id} 的安装器失败，未安装任何内容。`,
      }, error)
    } finally {
      this.#clock.clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      this.#lifetime.signal.removeEventListener('abort', abort)
    }
    if (installed.version !== current.version) {
      throw installFailure('CAPABILITY_DIGEST_MISMATCH', {
        en: `Installer reported version ${installed.version} for ${current.id}, not the approved ${current.version}; installation was not recorded.`,
        zh: `安装器为 ${current.id} 返回了版本 ${installed.version}，与获批的 ${current.version} 不一致，未记录安装。`,
      })
    }
    const data: CapabilityInstalledData = {
      entry: current.id, kind: current.kind, name: current.name, version: current.version, digest: current.digest ?? null,
      publisher: current.publisher, scope: reviewed.scope, preset: reviewed.preset ?? null, environment: reviewed.environmentId ?? null,
      packageName: installed.packageName, installedVersion: installed.version, approval: approval.requestId,
      approvedBy: approver.id, reason: plan.reason,
    }
    agent.session.append('capability/installed', data, { ignorable: true })
    const frozenApproval: InstallApproval = Object.freeze({ ...approval, approver })
    let writing: Promise<void> | undefined
    return {
      data,
      audit: () => (writing ??= this.#startAudit(data, frozenApproval)),
    }
  }

  #startAudit(data: CapabilityInstalledData, approval: InstallApproval): Promise<void> {
    let writing: Promise<void>
    try {
      writing = Promise.resolve(this.#host.audit(data, approval))
    } catch (_auditSyncFailure) {
      // Host audit failures are non-fatal after activation and capability/installed commit.
      return Promise.resolve()
    }
    const tracked = writing.catch(() => undefined).finally(() => { this.#audits.delete(tracked) })
    this.#audits.add(tracked)
    return tracked
  }
}
