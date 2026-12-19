/**
 * Install requests, plans, installers, and the installed-capability record of the capability catalog.
 * @module @moonweaveai/orsus-experimental-capability-catalog/install-types
 */

import type { Agent } from '@moonweaveai/orsus-agent'
import type { CapabilityEntryId } from './ids.ts'
import type { CapabilityEntry, CapabilityKind } from './types.ts'

/** Where an install takes effect. */
export const CAPABILITY_SCOPES = ['agent', 'deployment'] as const

/**
 * Reach of one install. `agent` mounts the capability in the requesting Agent's own composition (its preset rows, and
 * its environment's rows when it is bound to one) and nowhere else. `deployment` enables it for every Session of the
 * profile and needs the owner's `install.allowDeploymentScope` setting.
 */
export type CapabilityScope = (typeof CAPABILITY_SCOPES)[number]

/** One install request after the catalog entry and the requesting Agent were resolved. */
export interface InstallRequest {
  /** The entry as the catalog holds it now. */
  readonly entry: CapabilityEntry
  /** Where the install takes effect. */
  readonly scope: CapabilityScope
  /** The requesting Agent. */
  readonly agent: Agent
  /** Authenticated human principal recorded on the approved install call; absent during preview. */
  readonly approver?: { readonly kind: 'human'; readonly id: string }
}

/** What an installer will change, written for the person who approves it. */
export interface InstallPreview {
  /** One sentence per change, in the order the installer applies them. */
  readonly changes: readonly string[]
}

/** Facts an installer reports after a completed install. */
export interface InstalledPackage {
  /** Name of the package the install put in place. */
  readonly packageName: string
  /** Version of that package as installed. */
  readonly version: string
}

/** Provider of the install of one capability kind. */
export interface CapabilityInstaller {
  /** The kind this installer installs. */
  readonly kind: CapabilityKind
  /**
   * Describe the install without changing anything.
   * @param request - the resolved request.
   * @returns the changes the install would make.
   * @throws CapabilityError `CAPABILITY_SCOPE_DENIED` or `CAPABILITY_INSTALL_UNSUPPORTED` when the installer cannot install into the scope.
   */
  preview(request: InstallRequest): InstallPreview
  /**
   * Install the entry and restore its previous state if cancellation interrupts activation.
   * @param request - the resolved request.
   * @param signal - aborted by the install timeout, the caller's cancellation, or teardown. The installer waits for
   *   activation to settle and reverses it before reporting cancellation. A rollback failure reports unconfirmed state.
   * @returns what was installed.
   * @throws CapabilityError `CAPABILITY_ALREADY_INSTALLED`, `CAPABILITY_DIGEST_MISMATCH`, or `CAPABILITY_INSTALL_FAILED`.
   */
  install(request: InstallRequest, signal: AbortSignal): Promise<InstalledPackage>
}

/** The exact change a person is asked to approve. */
export interface InstallPlan {
  /** The entry at request time; its digest pins what was approved. */
  readonly entry: CapabilityEntry
  /** Where the install takes effect. */
  readonly scope: CapabilityScope
  /** Id of the requesting Agent. */
  readonly agentId: string
  /** Preset the Agent runs, or `undefined` for a preset-free composition. */
  readonly preset: string | undefined
  /** Environment the Agent is bound to, or `undefined` in the Host world. */
  readonly environmentId: string | undefined
  /** The model's stated reason. */
  readonly reason: string
  /** Changes the installer will make. */
  readonly changes: readonly string[]
}

/** Who approved an install. */
export interface InstallApproval {
  /** Approval request id, which pairs `approval/asked` and `approval/decided`. */
  readonly requestId: string
  /** The human principal recorded by the Inbox. */
  readonly approver: { readonly kind: 'human'; readonly id: string }
  /** SHA-256 digest of the install plan that the human reviewed. */
  readonly planDigest: string
}

/** Payload of the `capability/installed` Session event. */
export interface CapabilityInstalledData {
  /** Id of the catalog entry that was installed. */
  readonly entry: CapabilityEntryId
  /** Entry kind. */
  readonly kind: CapabilityKind
  /** Entry name. */
  readonly name: string
  /** Entry version as approved. */
  readonly version: string
  /** Content pin the installed package was verified against, or `null` when the source pinned none and nothing was verified. */
  readonly digest: string | null
  /** Publisher of the entry. */
  readonly publisher: string
  /** Where the install took effect. */
  readonly scope: CapabilityScope
  /** Preset of the requesting Agent, or `null`. */
  readonly preset: string | null
  /** Environment of the requesting Agent, or `null`. */
  readonly environment: string | null
  /** Package the installer put in place. */
  readonly packageName: string
  /** Version of that package as installed. */
  readonly installedVersion: string
  /** Approval request id of the decision that allowed the install. */
  readonly approval: string
  /** Principal that approved it. */
  readonly approvedBy: string
  /** The model's stated reason. */
  readonly reason: string
}

/** Settings of the install service. */
export interface InstallSettings {
  /** Whether a request may name the `deployment` scope. */
  readonly allowDeploymentScope: boolean
  /** Milliseconds before requesting cancellation. The call waits for rollback to settle. */
  readonly timeoutMs: number
}

/** What the model asks for in `capability_request`, with the Agent that asks. */
export interface PlanRequest {
  /** Catalog entry id. */
  readonly entry: string
  /** Requested scope. */
  readonly scope: CapabilityScope
  /** The requesting Agent. */
  readonly agent: Agent
  /** The model's stated reason. */
  readonly reason: string
}

/** Service mounted on `ctx.capabilityInstalls`. */
export interface CapabilityInstallService {
  /**
   * Register the installer of one kind.
   * @param installer - installer to add.
   * @returns the disposer that removes it.
   * @throws Error when an installer of that kind is registered.
   */
  registerInstaller(installer: CapabilityInstaller): () => void
  /**
   * Resolve a request into the exact change a person approves, without changing anything.
   * @param request - entry id, scope, the requesting Agent, and the model's reason.
   * @returns the plan.
   * @throws CapabilityError `CAPABILITY_NOT_FOUND`, `CAPABILITY_SCOPE_DENIED`, or `CAPABILITY_INSTALL_UNSUPPORTED`.
   */
  plan(request: PlanRequest): InstallPlan
  /**
   * Install an approved plan and log `capability/installed` to the requesting Agent's Session.
   * @param plan - the plan that was approved.
   * @param agent - the requesting Agent.
   * @param approval - the recorded human approval of this call and its exact plan; absent or stale fails closed.
   * @param signal - cancellation of the call.
   * @returns the logged record.
   * @throws CapabilityError `CAPABILITY_APPROVAL_REQUIRED`, `CAPABILITY_NOT_FOUND`, `CAPABILITY_DIGEST_MISMATCH`,
   *   `CAPABILITY_ALREADY_INSTALLED`, or `CAPABILITY_INSTALL_FAILED`. Rollback failures report unconfirmed state.
   */
  install(plan: InstallPlan, agent: Agent, approval: InstallApproval | undefined, signal: AbortSignal): Promise<CapabilityInstalledData>
}
