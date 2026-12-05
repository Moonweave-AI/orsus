/**
 * The install service: plans an install for approval, then installs the approved plan and logs it.
 * @module @moonweaveai/dsh-experimental-capability-catalog/install-service
 */

import type { Agent } from '@moonweaveai/dsh-agent'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { CapabilityError, installFailure } from './errors.ts'
import { CapabilityEntryId } from './ids.ts'
import type {
  CapabilityInstallService, CapabilityInstalledData, CapabilityInstaller, InstallApproval, InstallPlan, InstallSettings, PlanRequest,
} from './install-types.ts'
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

/** Install service over a catalog, its installers, and the Host reads. */
export class CapabilityInstallations implements CapabilityInstallService {
  readonly #catalog: CapabilityCatalogService
  readonly #settings: InstallSettings
  readonly #clock: Clock
  readonly #host: InstallHost
  readonly #installers = new Map<CapabilityKind, CapabilityInstaller>()
  readonly #lifetime = new AbortController()
  readonly #running = new Set<Promise<unknown>>()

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
   * Abort installs in flight and wait until every installer has stopped, so none changes the profile after teardown.
   * @returns a promise that settles once each running installer returned or rejected.
   */
  async dispose(): Promise<void> {
    this.#lifetime.abort(new CapabilityError('The capability catalog is closed.', 'CAPABILITY_CLOSED'))
    await Promise.allSettled([...this.#running])
  }

  registerInstaller(installer: CapabilityInstaller): () => void {
    if (this.#installers.has(installer.kind)) throw new Error(`capability-catalog: an installer for kind "${installer.kind}" is registered`)
    this.#installers.set(installer.kind, installer)
    return () => { if (this.#installers.get(installer.kind) === installer) this.#installers.delete(installer.kind) }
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
    const installer = this.#installers.get(entry.kind)
    if (installer === undefined) {
      throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
        en: `Capabilities of kind "${entry.kind}" cannot be installed here. Tell the user what you need so they can set it up.`,
        zh: `此处无法安装“${entry.kind}”类能力。请告知用户你需要什么，由用户来配置。`,
      })
    }
    const { changes } = installer.preview({ entry, scope: request.scope, agent: request.agent })
    return {
      entry, scope: request.scope, agentId: request.agent.id, preset: this.#host.presetOf(request.agent),
      environmentId: this.#host.environmentOf(request.agent), reason: request.reason, changes,
    }
  }

  async install(
    plan: InstallPlan, agent: Agent, approval: InstallApproval | undefined, signal: AbortSignal,
  ): Promise<CapabilityInstalledData> {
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
    if (current.digest !== plan.entry.digest || current.installTarget?.spec !== plan.entry.installTarget?.spec
      || current.installTarget?.registry !== plan.entry.installTarget?.registry) {
      throw installFailure('CAPABILITY_DIGEST_MISMATCH', {
        en: `The content of ${plan.entry.id} changed after it was approved; nothing was installed. Request it again to review the change.`,
        zh: `${plan.entry.id} 的内容在获批后发生了变化，未安装任何内容。请重新请求以审阅变更。`,
      })
    }
    // An installer removed after `plan()` fails the same way as one that never existed.
    const installer = this.#installers.get(current.kind)
    if (installer === undefined) {
      throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
        en: `The installer for kind "${current.kind}" is no longer available; nothing was installed.`,
        zh: `“${current.kind}”类能力的安装器已不可用，未安装任何内容。`,
      })
    }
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
    const stopped = Promise.withResolvers<never>()
    const onGuard = (): void => { stopped.reject(guard.signal.reason) }
    try {
      guard.signal.throwIfAborted()
      const running = installer.install({ entry: current, scope: plan.scope, agent }, guard.signal)
      this.#running.add(running)
      void running.then(() => undefined, () => undefined).finally(() => { this.#running.delete(running) })
      // An installer that ignores the signal still cannot hold the call past a timeout, a cancellation, or teardown.
      guard.signal.addEventListener('abort', onGuard, { once: true })
      installed = await Promise.race([running, stopped.promise])
    } catch (error: unknown) {
      if (error instanceof CapabilityError || guard.signal.aborted) throw error
      throw installFailure('CAPABILITY_INSTALL_FAILED', {
        en: `The installer for ${current.id} failed; nothing was installed.`, zh: `${current.id} 的安装器失败，未安装任何内容。`,
      }, error)
    } finally {
      this.#clock.clearTimeout(timer)
      guard.signal.removeEventListener('abort', onGuard)
      signal.removeEventListener('abort', abort)
      this.#lifetime.signal.removeEventListener('abort', abort)
    }
    const data: CapabilityInstalledData = {
      entry: current.id, kind: current.kind, name: current.name, version: current.version, digest: current.digest ?? null,
      publisher: current.publisher, scope: plan.scope, preset: plan.preset ?? null, environment: plan.environmentId ?? null,
      packageName: installed.packageName, installedVersion: installed.version, approval: approval.requestId,
      approvedBy: approval.approver.id, reason: plan.reason,
    }
    agent.session.append('capability/installed', data, { ignorable: true })
    await this.#host.audit(data, approval)
    return data
  }
}
