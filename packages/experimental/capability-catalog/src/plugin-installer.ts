/**
 * The installer of `plugin` entries: `plugin-manager` puts the package in the profile and the Agent's composition
 * overlay mounts its rows, so the tools reach the requesting Agent alone.
 * @module @moonweaveai/orsus-experimental-capability-catalog/plugin-installer
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { PresetOverlay } from '@moonweaveai/orsus-agent-preset-registry'
import { brandString } from '@moonweaveai/orsus-brand'
import { AGENT_APPROVAL_SECTION, agentApprovalTrigger, canonicalizeJson } from '@moonweaveai/orsus-experimental-human-inbox'
import type { PluginInstallRequestId } from '@moonweaveai/orsus-plugin-manager'
import type { Context } from '@moonweaveai/cordis'
import { CapabilityError, installFailure } from './errors.ts'
import type { CapabilityInstaller, InstallPreview, InstallRequest, InstalledPackage } from './install-types.ts'

/** Overlay layer that holds every capability mounted in one Agent. */
export const CAPABILITY_OVERLAY_LAYER = 'capabilities'

/** The only content pin an installed plugin can be verified against: the git commit the profile's lockfile records. */
const PLUGIN_PIN = /^git:[0-9a-f]{40}$/

/** The part of `ctx.pluginManager` the installer uses. */
export type PluginManagerPort = Pick<
  Context['pluginManager'],
  'installBundle' | 'removeBundle' | 'listBundles' | 'scopedRows' | 'setBundleEnabled' | 'verifyBundlePin' | 'cancelInstall'
>

/** The part of `ctx.agentPresets` the installer uses. */
export type PresetPort = Pick<Context['agentPresets'], 'overlay'>

/** Outcome reported by {@link ResidentGrantPort} and {@link PluginInstallerPorts.grantResidents}. */
export interface ResidentGrantOutcome {
  /** Whether all targeted Resident charter amendments completed, or at least one Human Inbox draft awaits approval. */
  readonly status: 'granted' | 'pending-approval'
  /** Number of Resident charters amended during this call. */
  readonly amendedCount: number
  /** Human Inbox draft IDs that are still open, unapproved, or lacking a matching human approval audit entry. */
  readonly pendingDraftIds: readonly string[]
}

/** Unique active Resident and Space owning an agent-scoped session, pinned before mutation. */
export interface ResolvedAgentOwner {
  readonly residentId: string
  readonly spaceId: string
}

/** Services the installer reads when it runs; each read happens at call time so a service that unmounts later fails the install. */
export interface PluginInstallerPorts {
  /**
   * Read the plugin manager.
   * @returns the manager, or `undefined` when it is not mounted.
   */
  manager(): PluginManagerPort | undefined
  /**
   * Read the preset registry.
   * @returns the registry, or `undefined` when no preset composition exists.
   */
  presets(): PresetPort | undefined
  /**
   * Required pre-mutation lookup returning the unique active Resident and Space that own `sessionId`.
   * @param sessionId - requesting agent session id.
   * @returns unique owning `{ residentId, spaceId }`, or `undefined` when no resident surface is available.
   */
  resolveAgentSpace(sessionId: string): ResolvedAgentOwner | undefined
  /**
   * Optional callback that grants declared plugin targets to active Residents after installation succeeds.
   * @param targets - declared plugin module/bundle targets installed by this request.
   * @param request - the approved install request.
   * @param resolvedOwner - owning Resident and Space pinned before mutation for agent-scoped installs.
   * @returns grant outcome when reported, or `void` for legacy stubs that return nothing.
   */
  grantResidents?(
    targets: readonly string[],
    request: InstallRequest,
    resolvedOwner?: ResolvedAgentOwner,
  ): Promise<ResidentGrantOutcome | void>
}

type OverlayRows = PresetOverlay['rows']

function targetOf(request: InstallRequest): { spec: string; registry?: string } {
  return request.entry.installTarget ?? { spec: `${request.entry.name}@${request.entry.version}` }
}

function grantKeyOf(request: InstallRequest): string {
  return `${request.scope}:${request.scope === 'deployment' ? '' : request.agent.id}:${request.entry.name}`
}

function declaredTargetsOf(manager: PluginManagerPort, name: string): string[] {
  const declaredTargets = new Set<string>([name])
  for (const row of manager.scopedRows(name)) {
    if (typeof row.name === 'string' && row.name !== '') declaredTargets.add(row.name)
  }
  return [...declaredTargets]
}

function pendingApprovalError(name: string, version: string, draftIds: readonly string[]): CapabilityError {
  const suffix = draftIds.length === 0 ? '' : ` (drafts: ${draftIds.join(', ')})`
  return installFailure('CAPABILITY_APPROVAL_REQUIRED', {
    en: `${name}@${version} is waiting for Human Inbox charter approval before the grant can complete${suffix}. Approve the pending draft and retry.`,
    zh: `${name}@${version} 正等待人工收件箱中的章程审批以完成授权${suffix}。请在审批通过后重试。`,
  })
}

function assertGrantCompleted(outcome: ResidentGrantOutcome | void, name: string, version: string): void {
  if (outcome?.status === 'pending-approval') {
    throw pendingApprovalError(name, version, outcome.pendingDraftIds)
  }
}

/**
 * Build the installer of plugin entries. A pinned entry installs only content the profile's lockfile resolves to the
 * pin, and an entry without a pin never reuses a package that is already in the profile.
 * @param ports - lazy reads of `pluginManager` and `agentPresets`.
 * @returns the installer; it keeps the rows it mounted per Agent so later installs add to them.
 */
export function createPluginInstaller(ports: PluginInstallerPorts): CapabilityInstaller {
  const mounted = new WeakMap<Agent, Map<string, OverlayRows>>()
  const pendingGrants = new Map<string, { readonly version: string; readonly digest: string | undefined }>()
  let pending: Promise<unknown> = Promise.resolve()
  // The package and overlay layer can be shared by concurrent calls. A rollback must finish before the next install.
  const serial = (work: () => Promise<InstalledPackage>): Promise<InstalledPackage> => {
    const run = pending.then(work)
    pending = run.catch(() => undefined)
    return run
  }
  return {
    kind: 'plugin',
    preview(request): InstallPreview {
      const { spec } = targetOf(request)
      const { digest } = request.entry
      if (digest !== undefined && !PLUGIN_PIN.test(digest)) {
        throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
          en: `The content pin of ${request.entry.name} is not a git commit, so the installed package cannot be verified against it; nothing was installed.`,
          zh: `${request.entry.name} 的内容固定值不是 git 提交，无法据此校验已安装的包，未安装任何内容。`,
        })
      }
      const verification = digest === undefined
        ? 'The source pins no content, so the installed package cannot be verified and an existing copy is never reused.'
        : `Verify the installed package against ${digest} before it is enabled; any other content is removed.`
      if (request.scope === 'deployment') {
        return { changes: [`Install package ${spec} into the profile and enable it for every Session of the profile.`, verification] }
      }
      if (ports.presets() === undefined) {
        throw installFailure('CAPABILITY_SCOPE_DENIED', {
          en: 'This deployment composes no agent presets, so a capability cannot be added to one Agent. Ask the owner to allow the deployment scope.',
          zh: '此部署没有智能体预设，无法只为单个智能体添加能力。请请所有者允许部署范围。',
        })
      }
      return {
        changes: [
          `Install package ${spec} into the profile, disabled for the deployment.`,
          verification,
          'Mount the plugins the package declares in the requesting Agent\'s own composition only; no other Agent or Session sees them.',
        ],
      }
    },
    install: (request, signal) => {
      if (signal.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
      if (request.approver === undefined) {
        return Promise.reject(installFailure('CAPABILITY_APPROVAL_REQUIRED', {
          en: `Installing plugin ${request.entry.name}@${request.entry.version} requires an authenticated human approver.`,
          zh: `安装插件 ${request.entry.name}@${request.entry.version} 需要已验证的人类审批人身份。`,
        }))
      }
      // Snapshot approver synchronously before queue admission so same-turn caller mutations cannot redirect drafts.
      const pinnedRequest: InstallRequest = {
        ...request,
        approver: Object.freeze({ kind: request.approver.kind, id: request.approver.id }),
      }
      return serial(async () => {
        signal.throwIfAborted()
        const manager = ports.manager()
        const presets = ports.presets()
        if (manager === undefined || (pinnedRequest.scope === 'agent' && presets === undefined)) {
          throw installFailure('CAPABILITY_INSTALL_FAILED', {
            en: 'The plugin manager or the agent preset registry is not available; nothing was installed.',
            zh: '插件管理器或智能体预设注册表不可用，未安装任何内容。',
          })
        }
        const { name, version, digest } = pinnedRequest.entry
        const grantKey = grantKeyOf(pinnedRequest)
        // Enforce pending-grant version/pin equality before selecting any activation or reuse branch.
        const pendingGrant = pendingGrants.get(grantKey)
        if (pendingGrant !== undefined && (pendingGrant.version !== version || pendingGrant.digest !== digest)) {
          throw mismatch(name, 'the pending grant was created for a different version or content pin')
        }
        // Resolve and pin the unique owning resident and space before placing bundles or mounting overlays.
        let resolvedOwner: ResolvedAgentOwner | undefined
        if (pinnedRequest.scope === 'agent') {
          if (typeof ports.resolveAgentSpace !== 'function') {
            throw installFailure('CAPABILITY_SCOPE_DENIED', {
              en: `Agent-scoped install of ${name} requires an owner resolver for session '${pinnedRequest.agent.id}'.`,
              zh: `智能体范围安装 ${name} 需要为会话 '${pinnedRequest.agent.id}' 提供所属常驻智能体解析器。`,
            })
          }
          resolvedOwner = ports.resolveAgentSpace(pinnedRequest.agent.id)
          if (resolvedOwner === undefined) {
            throw installFailure('CAPABILITY_SCOPE_DENIED', {
              en: `Agent-scoped install of ${name} requires an unambiguous active resident owner for session '${pinnedRequest.agent.id}'.`,
              zh: `智能体范围安装 ${name} 需要为会话 '${pinnedRequest.agent.id}' 解析出唯一的活跃常驻智能体。`,
            })
          }
        }
        const own = mounted.get(pinnedRequest.agent)?.has(name) === true
        const existing = (await manager.listBundles()).find(bundle => bundle.name === name && bundle.installed)
        signal.throwIfAborted()
        if (own || existing?.enabled === true) {
          if (ports.grantResidents !== undefined && (pendingGrant !== undefined || (existing?.enabled === true && !own))) {
            if (existing === undefined || existing.version !== version) {
              throw installFailure('CAPABILITY_DIGEST_MISMATCH', {
                en: `The installed ${name} is version ${existing?.version ?? 'unknown'}, not the approved ${version}; nothing changed.`,
                zh: `已安装的 ${name} 版本为 ${existing?.version ?? '未知'}，不是获批的 ${version}，未做任何更改。`,
              })
            }
            if (pendingGrant !== undefined) {
              if (digest !== undefined && !manager.verifyBundlePin(name, digest)) {
                throw mismatch(name, 'the installed package is not the pinned content')
              }
            } else if (digest === undefined || !manager.verifyBundlePin(name, digest)) {
              throw mismatch(name, 'it is already in the profile and its content cannot be verified against the approved pin')
            }
            const outcome = await ports.grantResidents(declaredTargetsOf(manager, name), pinnedRequest, resolvedOwner)
            if (outcome?.status === 'pending-approval') {
              pendingGrants.set(grantKey, { version, digest })
              throw pendingApprovalError(name, version, outcome.pendingDraftIds)
            }
            if (pendingGrant !== undefined || (outcome !== undefined && outcome.amendedCount > 0)) {
              pendingGrants.delete(grantKey)
              return { packageName: name, version: existing.version }
            }
          }
          throw installFailure('CAPABILITY_ALREADY_INSTALLED', {
            en: `${name} is already available to this Agent; use its tools directly.`,
            zh: `${name} 已对该智能体可用，请直接使用它的工具。`,
          })
        }
        const placed = existing === undefined
        const rollback = async (): Promise<void> => {
          if (!placed) return
          await restoreActivation(name, async () => {
            const removed = await manager.removeBundle(name)
            if (changeFailed(removed)) throw new Error(removed.error?.code ?? removed.application)
          })
        }
        let installedVersion = existing?.version
        if (placed) {
          installedVersion = await place(manager, pinnedRequest, signal)
        } else if (digest === undefined || !manager.verifyBundlePin(name, digest)) {
          throw mismatch(name, 'it is already in the profile and its content cannot be verified against the approved pin')
        }
        if (installedVersion !== version) {
          await rollback()
          throw installFailure('CAPABILITY_DIGEST_MISMATCH', {
            en: `The installed ${name} is version ${installedVersion ?? 'unknown'}, not the approved ${version}; it was removed and nothing changed.`,
            zh: `已安装的 ${name} 版本为 ${installedVersion ?? '未知'}，不是获批的 ${version}，已移除，未做任何更改。`,
          })
        }
        // A cancellation that came too late for the package manager still leaves the profile as it was.
        if (signal.aborted) {
          await rollback()
          throw signal.reason
        }
        const previousMounted = mounted.get(pinnedRequest.agent)
        let enabledExisting = false
        if (pinnedRequest.scope === 'agent') {
          await mount(manager, presets as PresetPort, pinnedRequest, mounted, rollback, signal)
        } else if (!placed) {
          await enableExisting(manager, name, signal)
          enabledExisting = true
        }
        if (ports.grantResidents !== undefined) {
          let grantOutcome: ResidentGrantOutcome | void
          try {
            grantOutcome = await ports.grantResidents(declaredTargetsOf(manager, name), pinnedRequest, resolvedOwner)
          } catch (error: unknown) {
            if (pinnedRequest.scope === 'agent') {
              const restored = previousMounted === undefined ? undefined : { isolate: [], rows: [...previousMounted.values()].flat() }
              if (previousMounted === undefined) mounted.delete(pinnedRequest.agent)
              else mounted.set(pinnedRequest.agent, previousMounted)
              await restoreActivation(
                name,
                () => (presets as PresetPort).overlay(pinnedRequest.agent.ctx, restored, CAPABILITY_OVERLAY_LAYER),
              )
            } else if (enabledExisting) {
              await restoreActivation(name, async () => {
                const disabled = await manager.setBundleEnabled(name, false)
                if (changeFailed(disabled)) throw new Error(disabled.error?.code ?? disabled.application)
              })
            }
            await rollback()
            throw error
          }
          if (grantOutcome?.status === 'pending-approval') {
            pendingGrants.set(grantKey, { version, digest })
            throw pendingApprovalError(name, version, grantOutcome.pendingDraftIds)
          }
          pendingGrants.delete(grantKey)
        }
        return { packageName: name, version }
      })
    },
  }
}

function mismatch(name: string, why: string): CapabilityError {
  return installFailure('CAPABILITY_DIGEST_MISMATCH', {
    en: `${name} does not match the content that was approved (${why}); nothing was enabled.`,
    zh: `${name} 与获批的内容不一致（${why}），未启用任何内容。`,
  })
}

/**
 * Install the package through the plugin manager, which kills its pnpm process on `signal` and restores the profile
 * files, and verify the pin again once the call returned.
 * @returns the installed version.
 */
async function place(manager: PluginManagerPort, request: InstallRequest, signal: AbortSignal): Promise<string | undefined> {
  const { name, digest } = request.entry
  const target = targetOf(request)
  const requestId = brandString<PluginInstallRequestId>(randomUUID())
  const stop = (): void => { void manager.cancelInstall(requestId) }
  signal.addEventListener('abort', stop, { once: true })
  let result
  try {
    // The manager registers the request id before its first await, so an abort after this call always reaches the install.
    result = await manager.installBundle(target.spec, {
      enabled: request.scope === 'deployment', requestId,
      ...target.registry === undefined ? {} : { registry: target.registry },
      ...digest === undefined ? {} : { pin: digest },
    })
  } finally {
    signal.removeEventListener('abort', stop)
  }
  const installed = result.application !== 'failed' && result.application !== 'cancelled' && result.bundle === name
  if (!installed) {
    // A package the manager placed under another name is ours to remove; nothing else changed.
    if (result.bundle !== undefined && result.bundle !== name && result.application !== 'failed' && result.application !== 'cancelled') {
      await manager.removeBundle(result.bundle)
    }
    if (signal.aborted) throw signal.reason
    if (result.error?.code === 'content-mismatch') throw mismatch(name, 'the installed package is not the pinned content')
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `The package manager did not install ${name} (${result.error?.code ?? result.application}); nothing changed.`,
      zh: `包管理器未能安装 ${name}（${result.error?.code ?? result.application}），未做任何更改。`,
    })
  }
  if (digest !== undefined && !manager.verifyBundlePin(name, digest)) {
    await manager.removeBundle(name)
    throw mismatch(name, 'the installed package is not the pinned content')
  }
  return result.version
}

function changeFailed(result: Awaited<ReturnType<PluginManagerPort['setBundleEnabled']>>): boolean {
  return result.application === 'failed' || result.application === 'cancelled' || result.application === 'overridden'
}

async function restoreActivation(name: string, restore: () => Promise<void>): Promise<void> {
  try {
    await restore()
  } catch (error: unknown) {
    if (error instanceof CapabilityError && /unresolved/i.test(error.message)) throw error
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `Could not restore the previous state of ${name}. Ask the deployment owner to check whether it is still installed or active.`,
      zh: `无法恢复 ${name} 的先前状态。请让部署所有者检查它是否仍已安装或处于启用状态。`,
    }, error)
  }
}

async function enableExisting(manager: PluginManagerPort, name: string, signal: AbortSignal): Promise<void> {
  const result = await manager.setBundleEnabled(name, true)
  if (signal.aborted) {
    await restoreActivation(name, async () => {
      const disabled = await manager.setBundleEnabled(name, false)
      if (changeFailed(disabled)) throw new Error(disabled.error?.code ?? disabled.application)
    })
    throw signal.reason
  }
  if (changeFailed(result)) {
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `The package manager did not enable ${name} (${result.error?.code ?? result.application}); nothing changed.`,
      zh: `包管理器未能启用 ${name}（${result.error?.code ?? result.application}），未做任何更改。`,
    })
  }
}

async function mount(
  manager: PluginManagerPort, presets: PresetPort, request: InstallRequest,
  mounted: WeakMap<Agent, Map<string, OverlayRows>>, rollback: () => Promise<void>, signal: AbortSignal,
): Promise<void> {
  const previous = mounted.get(request.agent)
  const rows = new Map(previous)
  try {
    rows.set(request.entry.name, manager.scopedRows(request.entry.name))
    await presets.overlay(request.agent.ctx, { isolate: [], rows: [...rows.values()].flat() }, CAPABILITY_OVERLAY_LAYER)
  } catch (error: unknown) {
    await rollback()
    signal.throwIfAborted()
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `${request.entry.name} could not be added to this Agent's composition; the package was removed and the tool set is unchanged.`,
      zh: `无法将 ${request.entry.name} 加入该智能体的组合；已移除该包，工具集未改变。`,
    }, error)
  }
  if (signal.aborted) {
    const restored = previous === undefined ? undefined : { isolate: [], rows: [...previous.values()].flat() }
    await restoreActivation(request.entry.name, () => presets.overlay(request.agent.ctx, restored, CAPABILITY_OVERLAY_LAYER))
    await rollback()
    throw signal.reason
  }
  mounted.set(request.agent, rows)
}

/** Structural subset of `ctx.workspaceDomain` used to delegate canonical extension installs cleanly. */
export interface WorkspaceDomainInstallPort {
  act(
    name: string,
    input: Record<string, unknown>,
    actor: { readonly kind: 'human' | 'agent'; readonly id: string; readonly spaceId: string },
    options?: { readonly force?: boolean },
  ): Promise<{ readonly ok: boolean; readonly reason?: unknown; readonly value?: unknown }>
  get?(
    kind: string,
    id: string,
    actor: { readonly kind: 'human' | 'agent'; readonly id: string; readonly spaceId: string },
  ): unknown
}

/** Structural subset of `ctx.configEditor` used for canonical `@moonweaveai/orsus-mcp-client` persistence. */
export interface ConfigEditorPort {
  entries(): readonly {
    readonly options: {
      readonly id: string
      readonly name: string
      readonly disabled?: boolean
      readonly config?: Record<string, unknown>
    }
  }[]
  addEntry(row: {
    readonly id: string
    readonly name: string
    readonly disabled?: boolean
    readonly config?: Record<string, unknown>
  }): Promise<void>
  removeEntry(id: string): Promise<void>
}

/** Explicit approver and resident targeting passed into {@link ResidentGrantPort}. */
export interface ResidentGrantScope {
  /** Authenticated human principal who approved this install call. */
  readonly approverId?: string
  /** Explicit target resident id when known by the caller. */
  readonly residentId?: string
  /** Requesting agent session id resolved through `residents.threads()` when `residentId` is omitted. */
  readonly sessionId?: string
}

/** Structural subset of `ctx.residents` used to grant installed plugin targets, MCP servers, and skills to active Residents. */
export interface ResidentGrantPort {
  resolveAgentSpace(sessionId: string): ResolvedAgentOwner | undefined
  grantPlugins(targets: readonly string[], spaceId?: string, scope?: ResidentGrantScope): Promise<ResidentGrantOutcome | void>
  grantMcpServer(serverName: string, spaceId?: string, scope?: ResidentGrantScope): Promise<ResidentGrantOutcome | void>
  grantSkill(skillSlug: string, spaceId?: string, scope?: ResidentGrantScope): Promise<ResidentGrantOutcome | void>
}

/** Shared lazy Host ports for canonical MCP server and skill installers. */
export interface CanonicalInstallerPorts {
  /**
   * Read `ctx.workspaceDomain` when mounted.
   * @returns workspace domain port, or `undefined`.
   */
  workspaceDomain(): WorkspaceDomainInstallPort | undefined
  /**
   * Read `ctx.configEditor` when mounted.
   * @returns config editor port, or `undefined`.
   */
  configEditor(): ConfigEditorPort | undefined
  /**
   * Read `ctx.skills` when mounted.
   * @returns skill registry subset, or `undefined`.
   */
  skills(): {
    get?(name: string): Promise<{ readonly content?: string; readonly description?: string } | undefined>
    register?(skill: {
      readonly name: string
      readonly description: string
      readonly content: string
      readonly source: string
      readonly provider: string
    }): () => void
  } | undefined
  /**
   * Emit `skill-filesystem/reload` so all local filesystem skill providers immediately observe disk changes.
   * @param changedPath - optional changed file or directory path.
   */
  emitSkillReload(changedPath?: string): void
  /**
   * Resolve the default active Space ID when `workspaceDomain` or Residents are mounted.
   * @returns active Space ID, or `undefined`.
   */
  defaultSpaceId(): string | undefined
  /**
   * Resolve the default authorizing principal ID for canonical `workspaceDomain` delegation.
   * @returns active owner/admin principal ID, or `undefined`.
   */
  defaultApproverId(): string | undefined
  /**
   * Read the Cordis-scoped rollback service owned by `workspace-people` for this Host.
   * @returns rollback port, or `undefined` when `workspace-people` is unmounted.
   */
  extensionRollbacks?(): ExtensionRollbackPort | undefined
  /**
   * Required resident charter grant bridge.
   * @returns resident grant port, or `undefined` when unavailable.
   */
  residentGrants(): ResidentGrantPort | undefined
  /**
   * Optional explicit `$ORSUS_HOME` override for tests.
   * @returns resolved home directory override, or `undefined`.
   */
  orsusHome?(): string | undefined
}

const MCP_CLIENT_MODULE = '@moonweaveai/orsus-mcp-client'
const SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/
const SKILL_PLUGIN_TARGET = '@moonweaveai/orsus-tool-skill'

function stripServerAffixes(value: string): string {
  let stripped = value.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  // Bound length inside the loop so dotted, scoped, and truncated names converge to one fixed point.
  let prev: string
  do {
    prev = stripped
    stripped = stripped
      .replace(/^(?:mcp-server-|server-mcp-|server-|mcp-)/i, '')
      .replace(/(?:-mcp-server|-mcp|-server)$/i, '')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32)
      .replace(/^-+|-+$/g, '')
  } while (stripped !== prev)
  return stripped
}

function sanitizeMcpServerName(raw: string): string {
  const unscoped = raw
    .trim()
    .replace(/^mcp:/i, '')
    .replace(/^@[^/]+\//, '')
    .replace(/^[^/]+\//, '')
    .replace(/@[^/]+$/, '')
  const cleaned = stripServerAffixes(unscoped)
  if (cleaned !== '' && SERVER_NAME_RE.test(cleaned)) return cleaned.toLowerCase()
  const fallback = stripServerAffixes(raw)
  if (fallback !== '' && SERVER_NAME_RE.test(fallback)) return fallback.toLowerCase()
  // 'server' is itself a fixed point of stripServerAffixes, unlike 'mcp-server'.
  return 'server'
}

function sanitizeSkillSlug(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/g, '')
  return cleaned !== '' ? cleaned : 'skill'
}

// Share the per-file mutex across workspace-people and capability-catalog without adding a cross-package dependency.
const DISABLED_OVERRIDE_LOCKS_KEY = Symbol.for('orsus.skills.disabledOverrideLocks')
function getDisabledOverrideLocks(): Map<string, Promise<void>> {
  const scope = globalThis as Record<PropertyKey, unknown>
  const existing = scope[DISABLED_OVERRIDE_LOCKS_KEY]
  if (existing instanceof Map) return existing as Map<string, Promise<void>>
  const created = new Map<string, Promise<void>>()
  scope[DISABLED_OVERRIDE_LOCKS_KEY] = created
  return created
}

async function withDisabledOverrideLock<T>(disabledFile: string, work: () => Promise<T>): Promise<T> {
  const locks = getDisabledOverrideLocks()
  const lockKey = resolve(disabledFile)
  const previous = locks.get(lockKey) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolveGate) => { release = resolveGate })
  const tail = previous.then(() => gate)
  locks.set(lockKey, tail)
  await previous
  try {
    return await work()
  } finally {
    release()
    if (locks.get(lockKey) === tail) locks.delete(lockKey)
  }
}

function parseDisabledOverridesStrict(raw: string, filePath: string): Set<string> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `Could not read the existing skill disabled-overrides file (${filePath}); refusing to overwrite it.`,
      zh: `无法读取现有的技能禁用覆盖文件（${filePath}），已拒绝覆盖。`,
    }, err)
  }
  let list: unknown[]
  if (Array.isArray(parsed)) {
    list = parsed
  } else if (typeof parsed === 'object' && parsed !== null && 'disabled' in parsed && Array.isArray(parsed.disabled)) {
    list = parsed.disabled
  } else {
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `The existing skill disabled-overrides file (${filePath}) has an invalid format; refusing to overwrite it.`,
      zh: `现有的技能禁用覆盖文件（${filePath}）格式无效，已拒绝覆盖。`,
    })
  }
  if (!list.every((item): item is string => typeof item === 'string')) {
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `The existing skill disabled-overrides file (${filePath}) contains non-string entries; refusing to overwrite it.`,
      zh: `现有的技能禁用覆盖文件（${filePath}）包含非字符串项，已拒绝覆盖。`,
    })
  }
  const out = new Set<string>()
  for (const item of list) {
    const trimmed = item.trim()
    if (trimmed !== '') out.add(trimmed)
  }
  return out
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

async function readDisabledOverrideState(disabledPath: string): Promise<{ readonly existed: boolean; readonly slugs: Set<string> }> {
  let raw: string
  try {
    raw = await readFile(disabledPath, 'utf8')
  } catch (err: unknown) {
    if (isEnoentError(err)) return { existed: false, slugs: new Set<string>() }
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `Could not read the existing skill disabled-overrides file (${disabledPath}); refusing to overwrite it.`,
      zh: `无法读取现有的技能禁用覆盖文件（${disabledPath}），已拒绝覆盖。`,
    }, err)
  }
  return { existed: true, slugs: parseDisabledOverridesStrict(raw, disabledPath) }
}

async function applyDisabledSkillOverrideMembership(
  disabledPath: string,
  updates: readonly { readonly slug: string; readonly disabled: boolean }[],
  removeWhenEmptyIfUnowned: boolean,
): Promise<boolean> {
  return await withDisabledOverrideLock(disabledPath, async () => {
    let raw: string | undefined
    try {
      raw = await readFile(disabledPath, 'utf8')
    } catch (err: unknown) {
      if (!isEnoentError(err)) throw err
    }
    const fileExists = raw !== undefined
    const current = raw !== undefined ? parseDisabledOverridesStrict(raw, disabledPath) : new Set<string>()
    let changed = false
    for (const update of updates) {
      const had = current.has(update.slug)
      if (update.disabled === had) continue
      if (update.disabled) current.add(update.slug)
      else current.delete(update.slug)
      changed = true
    }
    if (current.size === 0 && removeWhenEmptyIfUnowned) {
      if (fileExists) await rm(disabledPath, { force: true })
      return changed
    }
    if (!changed) return false
    const sorted = [...current].sort((a, b) => a.localeCompare(b))
    const tmpPath = `${disabledPath}.tmp-${process.pid}-${randomUUID()}`
    try {
      await writeFile(tmpPath, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8')
      await rename(tmpPath, disabledPath)
    } catch (error: unknown) {
      await rm(tmpPath, { force: true })
      throw error
    }
    return true
  })
}

interface SkillPriorReceipt {
  readonly rowExisted: boolean
  readonly dirExisted: boolean
  readonly hadSkillMd: boolean
  readonly priorDisabledFileExisted: boolean
  readonly priorDisabled: boolean
  readonly priorSkillText?: string | undefined
}

interface RollbackFailure {
  readonly id: string
  readonly error: string
}

/** Cordis-scoped rollback handle service owned by `workspace-people` for one Host instance. */
export interface ExtensionRollbackPort {
  consume(token: string): Promise<readonly RollbackFailure[] | undefined>
  discard(token: string | undefined): void
  deactivateSkillFailClosed(spaceId: string, skillId: string): Promise<void>
  captureSkillMetaRestore?(spaceId: string, skillId: string): () => void
}

function discardExtensionRollback(rollbacks: ExtensionRollbackPort | undefined, token: string | undefined): void {
  if (token === undefined) return
  rollbacks?.discard(token)
}

async function rollbackExtensionOutcome(
  workspace: WorkspaceDomainInstallPort,
  rollbacks: ExtensionRollbackPort | undefined,
  actor: { readonly kind: 'human'; readonly id: string; readonly spaceId: string },
  home: string,
  receipt: ParsedExtensionReceipt,
  primaryFallback: {
    readonly mcp?: { readonly id: string; readonly existedBefore: boolean }
    readonly skill?: { readonly id: string; readonly existedBefore: boolean }
  },
  emitSkillReload: (filePath: string) => void,
): Promise<void> {
  if (receipt.rollbackToken !== undefined) {
    const failures = rollbacks === undefined ? undefined : await rollbacks.consume(receipt.rollbackToken)
    if (failures === undefined) {
      throw installFailure('CAPABILITY_INSTALL_FAILED', {
        en: 'Could not roll back installed resources: rollback handle is no longer available. Ask the deployment owner to inspect and clean up remaining items.',
        zh: '无法回滚已安装的资源：回滚句柄已失效。请部署所有者检查并清理剩余项。',
      })
    }
    if (failures.length > 0) {
      const unresolved = failures.map(item => `${item.id} (${item.error})`).join('; ')
      throw installFailure('CAPABILITY_INSTALL_FAILED', {
        en: `Could not fully roll back installed resources: ${unresolved}. Ask the deployment owner to inspect and clean up remaining items.`,
        zh: `无法完全回滚已安装的资源：${unresolved}。请部署所有者检查并清理剩余项。`,
      })
    }
    return
  }
  await rollbackExtensionReceipt(workspace, actor, home, receipt, primaryFallback, emitSkillReload, rollbacks)
}

async function stashUnrestoredManifest(home: string, skillSlug: string, priorText: string | undefined): Promise<string> {
  if (priorText === undefined) return ''
  try {
    const holdRoot = join(home, '.skills-trash-staging')
    if (!await verifyRollbackStagingRoot(home, holdRoot)) {
      return ` (backup skipped: staging root "${holdRoot}" is not a real directory contained within "${home}")`
    }
    const holdFile = join(holdRoot, `.rollback-unrestored-${skillSlug}-${randomUUID()}.md`)
    await writeFile(holdFile, priorText, 'utf8')
    return ` (original manifest preserved at ${holdFile})`
  } catch (backupErr: unknown) {
    const msg = backupErr instanceof Error ? backupErr.message : String(backupErr)
    return ` (backup failed: ${msg})`
  }
}

interface SkillDirSnapshot {
  readonly skillDir: string
  readonly skillSlug: string
  readonly dirExisted: boolean
  readonly hadSkillMd: boolean
  readonly priorSkillText: string | undefined
  readonly disabledPath: string
  readonly priorDisabledFileExisted: boolean
  readonly priorDisabled: boolean
  readonly restoreMeta?: (() => void) | undefined
}

async function captureSkillDirSnapshot(home: string, skillSlug: string): Promise<SkillDirSnapshot> {
  try {
    // Capture disabled override membership independently of canonical directory existence.
    const disabledPath = join(home, 'skills', '.disabled.json')
    const disabledState = await readDisabledOverrideState(disabledPath)
    const skillDir = join(home, 'skills', skillSlug)
    let dirExisted = false
    try {
      await lstat(skillDir)
      dirExisted = true
    } catch (err: unknown) {
      if (!isEnoentError(err)) throw err
    }
    let hadSkillMd = false
    let priorSkillText: string | undefined
    if (dirExisted) {
      try {
        priorSkillText = await readFile(join(skillDir, 'SKILL.md'), 'utf8')
        hadSkillMd = true
      } catch (err: unknown) {
        if (!isEnoentError(err)) throw err
      }
    }
    return {
      skillDir,
      skillSlug,
      dirExisted,
      hadSkillMd,
      priorSkillText,
      disabledPath,
      priorDisabledFileExisted: disabledState.existed,
      priorDisabled: disabledState.slugs.has(skillSlug),
    }
  } catch (err: unknown) {
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'CAPABILITY_INSTALL_FAILED') throw err
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `Could not capture prior state for skill "${skillSlug}"; aborting before modifying workspace files.`,
      zh: `无法捕获技能“${skillSlug}”的先前状态，已在修改工作区文件前中止。`,
    }, err)
  }
}

interface ReceiptItem {
  readonly id: string
  readonly existedBefore: boolean | undefined
  readonly skillPrior?: SkillPriorReceipt | undefined
}

interface ParsedExtensionReceipt {
  readonly hasMcpField: boolean
  readonly hasSkillField: boolean
  readonly mcpServers: readonly ReceiptItem[]
  readonly bundles: readonly ReceiptItem[]
  readonly skills: readonly ReceiptItem[]
  readonly rollbackToken?: string | undefined
}

function parseSkillPrior(raw: unknown): SkillPriorReceipt | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  if (
    typeof record['rowExisted'] !== 'boolean'
    || typeof record['dirExisted'] !== 'boolean'
    || typeof record['hadSkillMd'] !== 'boolean'
    || typeof record['priorDisabledFileExisted'] !== 'boolean'
    || typeof record['priorDisabled'] !== 'boolean'
  ) {
    return undefined
  }
  return {
    rowExisted: record['rowExisted'],
    dirExisted: record['dirExisted'],
    hadSkillMd: record['hadSkillMd'],
    priorDisabledFileExisted: record['priorDisabledFileExisted'],
    priorDisabled: record['priorDisabled'],
    ...(typeof record['priorSkillText'] === 'string' ? { priorSkillText: record['priorSkillText'] } : {}),
  }
}

function mergeReceiptItems(
  map: Map<string, ReceiptItem>,
  id: string,
  existedBefore: boolean | undefined,
  skillPrior?: SkillPriorReceipt,
): void {
  const prev = map.get(id)
  if (prev === undefined) {
    map.set(id, { id, existedBefore, ...(skillPrior === undefined ? {} : { skillPrior }) })
    return
  }
  const mergedExisted = prev.existedBefore === true || existedBefore === true
    ? true
    : (prev.existedBefore ?? existedBefore)
  map.set(id, {
    id,
    existedBefore: mergedExisted,
    ...(prev.skillPrior !== undefined ? { skillPrior: prev.skillPrior } : (skillPrior === undefined ? {} : { skillPrior })),
  })
}

function extractReceiptList(
  value: unknown,
  field: 'installedMcpServers' | 'installedSkills' | 'installedBundles',
): { readonly present: boolean; readonly items: ReceiptItem[] } {
  if (typeof value !== 'object' || value === null || !(field in value)) return { present: false, items: [] }
  const raw = (value as Record<string, unknown>)[field]
  if (!Array.isArray(raw)) return { present: false, items: [] }
  const byId = new Map<string, ReceiptItem>()
  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i]
    if (typeof item === 'string' && item !== '') {
      mergeReceiptItems(byId, item, undefined)
    } else if (typeof item === 'object' && item !== null && 'id' in item && typeof item.id === 'string' && item.id !== '') {
      const rec = item as Record<string, unknown>
      const skillPrior = field === 'installedSkills' ? parseSkillPrior(rec['prior']) : undefined
      const existedBefore = typeof rec['existedBefore'] === 'boolean'
        ? rec['existedBefore']
        : (skillPrior?.rowExisted)
      mergeReceiptItems(byId, item.id, existedBefore, skillPrior)
    }
  }
  if (field === 'installedBundles' && 'bundleChanges' in value) {
    const rawChanges = (value as Record<string, unknown>)['bundleChanges']
    if (Array.isArray(rawChanges)) {
      for (let i = 0; i < rawChanges.length; i += 1) {
        const rawChange: unknown = rawChanges[i]
        if (typeof rawChange !== 'object' || rawChange === null) continue
        const rec = rawChange as Record<string, unknown>
        if (typeof rec['id'] === 'string' && rec['id'] !== '' && typeof rec['existedBefore'] === 'boolean') {
          mergeReceiptItems(byId, rec['id'], rec['existedBefore'])
        }
      }
    }
  }
  return { present: true, items: [...byId.values()] }
}

function parseExtensionReceipt(value: unknown): ParsedExtensionReceipt {
  const mcp = extractReceiptList(value, 'installedMcpServers')
  const bundles = extractReceiptList(value, 'installedBundles')
  const skills = extractReceiptList(value, 'installedSkills')
  const rawToken = typeof value === 'object' && value !== null && 'rollbackToken' in value
    ? (value as Record<string, unknown>)['rollbackToken']
    : undefined
  return {
    hasMcpField: mcp.present,
    hasSkillField: skills.present,
    mcpServers: mcp.items,
    bundles: bundles.items,
    skills: skills.items,
    ...(typeof rawToken === 'string' && rawToken !== '' ? { rollbackToken: rawToken } : {}),
  }
}

function snapshotFromSkillPrior(home: string, skillId: string, prior: SkillPriorReceipt | undefined): SkillDirSnapshot | undefined {
  if (prior === undefined || prior.rowExisted) return undefined
  if (!prior.dirExisted && !prior.priorDisabled) return undefined
  return {
    skillDir: join(home, 'skills', skillId),
    skillSlug: skillId,
    dirExisted: prior.dirExisted,
    hadSkillMd: prior.hadSkillMd,
    priorSkillText: prior.priorSkillText,
    disabledPath: join(home, 'skills', '.disabled.json'),
    priorDisabledFileExisted: prior.priorDisabledFileExisted,
    priorDisabled: prior.priorDisabled,
  }
}

async function rollbackExtensionReceipt(
  workspace: WorkspaceDomainInstallPort,
  actor: { readonly kind: 'human'; readonly id: string; readonly spaceId: string },
  home: string,
  receipt: ParsedExtensionReceipt,
  primaryFallback: {
    readonly mcp?: { readonly id: string; readonly existedBefore: boolean }
    readonly skill?: { readonly id: string; readonly existedBefore: boolean }
  },
  emitSkillReload: (filePath: string) => void,
  rollbacks: ExtensionRollbackPort | undefined,
): Promise<void> {
  const mcpTargets: readonly ReceiptItem[] = receipt.hasMcpField
    ? receipt.mcpServers
    : (primaryFallback.mcp === undefined ? [] : [{ id: primaryFallback.mcp.id, existedBefore: primaryFallback.mcp.existedBefore }])
  const skillTargets: readonly ReceiptItem[] = receipt.hasSkillField
    ? receipt.skills
    : (primaryFallback.skill === undefined ? [] : [{ id: primaryFallback.skill.id, existedBefore: primaryFallback.skill.existedBefore }])
  const undoSteps: Array<{ readonly id: string; readonly run: () => Promise<void> }> = []

  for (const mcp of mcpTargets) {
    const existed = mcp.existedBefore ?? (mcp.id === primaryFallback.mcp?.id && primaryFallback.mcp.existedBefore)
    if (existed) continue
    undoSteps.push({
      id: mcp.id,
      run: async () => {
        const undo = await workspace.act('removePlugin', { id: mcp.id }, actor, { force: true })
        if (!undo.ok) throw new Error(outcomeReason(undo.reason))
      },
    })
  }
  for (const bundle of receipt.bundles) {
    if (bundle.existedBefore === true) continue
    undoSteps.push({
      id: bundle.id,
      run: async () => {
        const undo = await workspace.act('removePlugin', { id: bundle.id }, actor, { force: true })
        if (!undo.ok) throw new Error(outcomeReason(undo.reason))
      },
    })
  }
  for (const skill of skillTargets) {
    const existed = skill.existedBefore ?? (skill.id === primaryFallback.skill?.id && primaryFallback.skill.existedBefore)
    if (existed || skill.skillPrior?.rowExisted === true) continue
    const snap = snapshotFromSkillPrior(home, skill.id, skill.skillPrior)
    undoSteps.push({
      id: skill.id,
      run: () => rollbackWorkspaceSkill(workspace, actor, skill.id, home, snap, emitSkillReload, rollbacks),
    })
  }

  const failures: Array<{ readonly id: string; readonly error: unknown }> = []
  for (const step of undoSteps) {
    try {
      await step.run()
    } catch (error: unknown) {
      failures.push({ id: step.id, error })
    }
  }
  if (failures.length > 0) {
    const unresolved = failures.map(item => `${item.id} (${item.error instanceof Error ? item.error.message : String(item.error)})`).join('; ')
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `Could not fully roll back installed resources: ${unresolved}. Ask the deployment owner to inspect and clean up remaining items.`,
      zh: `无法完全回滚已安装的资源：${unresolved}。请部署所有者检查并清理剩余项。`,
    }, failures[0]?.error)
  }
}

async function verifyRollbackStagingRoot(home: string, stagingRoot: string): Promise<boolean> {
  try {
    await lstat(stagingRoot)
  } catch (error: unknown) {
    if (!isEnoentError(error)) return false
    await mkdir(stagingRoot, { recursive: true })
  }
  const stat = await lstat(stagingRoot)
  if (stat.isSymbolicLink() || !stat.isDirectory()) return false
  const [realHome, realStaging] = await Promise.all([realpath(home), realpath(stagingRoot)])
  return realStaging === join(realHome, '.skills-trash-staging')
}

/**
 * Undo a workspace skill creation without deleting unrelated pre-existing files inside the skill directory.
 * When `snapshot` is absent, deletes cleanly via `deleteSkill`. When `snapshot` is present, parks the directory
 * inside the verified unmarked staging root while `deleteSkill` removes the workspace row, then restores all
 * unrelated files and only reverts `SKILL.md` and `.disabled.json`.
 */
async function restoreSkillOverrideFailClosed(
  home: string,
  skillId: string,
  snapshot: SkillDirSnapshot,
  skillMd: string,
): Promise<void> {
  try {
    await applyDisabledSkillOverrideMembership(
      snapshot.disabledPath,
      [{ slug: snapshot.skillSlug, disabled: snapshot.priorDisabled }],
      !snapshot.priorDisabledFileExisted,
    )
  } catch (overrideErr: unknown) {
    let backupNote = ''
    let rmNote = ''
    if (snapshot.priorDisabled) {
      backupNote = await stashUnrestoredManifest(home, skillId, snapshot.priorSkillText)
      try {
        await rm(skillMd, { force: true })
      } catch (rmErr: unknown) {
        const msg = rmErr instanceof Error ? rmErr.message : String(rmErr)
        rmNote = ` (failed to remove active manifest: ${msg})`
      }
    }
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `Could not restore disabled-override state for skill "${skillId}" (${overrideErr instanceof Error ? overrideErr.message : String(overrideErr)})${backupNote}${rmNote}; skill state is unresolved.`,
      zh: `无法恢复技能“${skillId}”的禁用覆盖状态（${overrideErr instanceof Error ? overrideErr.message : String(overrideErr)}）${backupNote}${rmNote}；技能状态尚未确认。`,
    }, overrideErr)
  }
}

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const tmpPath = join(dirname(filePath), `.skill-tmp-${randomUUID()}.md`)
  try {
    await writeFile(tmpPath, content, 'utf8')
    await rename(tmpPath, filePath)
  } catch (error: unknown) {
    await rm(tmpPath, { force: true }).catch((_rmErr: unknown) => {
      // Preserve the primary write/rename error while best-effort cleaning the unpublished temp file.
    })
    throw error
  }
}

async function runDeactivateFailClosed(
  rollbacks: ExtensionRollbackPort | undefined,
  spaceId: string,
  skillId: string,
): Promise<string | undefined> {
  if (rollbacks === undefined) return undefined
  try {
    await rollbacks.deactivateSkillFailClosed(spaceId, skillId)
    return undefined
  } catch (deactivateErr: unknown) {
    const msg = deactivateErr instanceof Error ? deactivateErr.message : String(deactivateErr)
    return ` (deactivation failed: ${msg})`
  }
}

function describeErr(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error'
}

async function failClosedRemoveRejectedManifest(
  home: string,
  skillId: string,
  skillMd: string,
  priorSkillText: string | undefined,
): Promise<string> {
  const backupNote = await stashUnrestoredManifest(home, skillId, priorSkillText)
  let rmNote = ''
  try {
    await rm(skillMd, { force: true })
  } catch (rmErr: unknown) {
    const msg = rmErr instanceof Error ? rmErr.message : String(rmErr)
    rmNote = ` (failed to remove rejected manifest: ${msg})`
  }
  return `${backupNote}${rmNote}`
}

async function rollbackWorkspaceSkill(
  workspace: WorkspaceDomainInstallPort,
  actor: { readonly kind: 'human'; readonly id: string; readonly spaceId: string },
  skillId: string,
  home: string,
  snapshot: SkillDirSnapshot | undefined,
  emitSkillReload: (filePath: string) => void,
  rollbacks: ExtensionRollbackPort | undefined,
): Promise<void> {
  if (snapshot === undefined || !snapshot.dirExisted || !existsSync(snapshot.skillDir)) {
    const skillMd = snapshot === undefined ? undefined : join(snapshot.skillDir, 'SKILL.md')
    let deleteError: Error | undefined
    try {
      const undo = await workspace.act('deleteSkill', { id: skillId }, actor, { force: true })
      if (!undo.ok) deleteError = new Error(outcomeReason(undo.reason))
    } catch (error: unknown) {
      deleteError = error instanceof Error ? error : new Error(String(error))
    }
    let overrideError: unknown
    let deactivateNote = ''
    if (snapshot !== undefined && skillMd !== undefined) {
      try {
        await restoreSkillOverrideFailClosed(home, skillId, snapshot, skillMd)
      } catch (error: unknown) {
        overrideError = error
      }
      if (overrideError !== undefined || deleteError !== undefined) {
        deactivateNote = (await runDeactivateFailClosed(rollbacks, actor.spaceId, skillId)) ?? ''
      }
      // Emit reload AFTER restoring .disabled.json so alternate-root skills unpublish immediately.
      emitSkillReload(skillMd)
      emitSkillReload(snapshot.disabledPath)
    }
    if (overrideError !== undefined) {
      const base = describeErr(overrideError)
      if (deactivateNote !== '') {
        throw installFailure('CAPABILITY_INSTALL_FAILED', {
          en: `${base}${deactivateNote}`,
          zh: `${base}${deactivateNote}`,
        }, overrideError)
      }
      throw overrideError instanceof Error ? overrideError : new Error('Failed to restore skill disabled-override state.')
    }
    if (deleteError !== undefined) {
      if (deactivateNote !== '') {
        throw installFailure('CAPABILITY_INSTALL_FAILED', {
          en: `Failed to roll back skill "${skillId}" (${deleteError.message})${deactivateNote}; skill state is unresolved.`,
          zh: `无法回滚技能“${skillId}”（${deleteError.message}）${deactivateNote}；技能状态尚未确认。`,
        }, deleteError)
      }
      throw deleteError
    }
    return
  }
  const skillMd = join(snapshot.skillDir, 'SKILL.md')
  const stagingRoot = join(home, '.skills-trash-staging')
  const holdDir = join(stagingRoot, `.rollback-hold-${randomUUID()}`)
  try {
    if (!await verifyRollbackStagingRoot(home, stagingRoot)) {
      throw new Error(
        `Skill rollback staging root "${stagingRoot}" is not a real directory contained within "${home}"; preserving existing files.`,
      )
    }
    await rename(snapshot.skillDir, holdDir)
  } catch (stagingErr: unknown) {
    // Staging failure must never skip fail-closed cleanup; delete only SKILL.md so unrelated references/* survive.
    const rmNote = await failClosedRemoveRejectedManifest(home, skillId, skillMd, snapshot.priorSkillText)
    let overrideNote = ''
    try {
      await restoreSkillOverrideFailClosed(home, skillId, snapshot, skillMd)
    } catch (overrideErr: unknown) {
      overrideNote = ` (override restore failed: ${describeErr(overrideErr)})`
    }
    const deactivateNote = (await runDeactivateFailClosed(rollbacks, actor.spaceId, skillId)) ?? ''
    emitSkillReload(skillMd)
    emitSkillReload(snapshot.disabledPath)
    const msg = describeErr(stagingErr)
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `Could not stage rollback for skill "${skillId}" (${msg})${rmNote}${overrideNote}${deactivateNote}; skill state is unresolved.`,
      zh: `无法暂存技能“${skillId}”的回滚（${msg}）${rmNote}${overrideNote}${deactivateNote}；技能状态尚未确认。`,
    }, stagingErr)
  }
  let deleteError: Error | undefined
  let overrideError: unknown
  let restoreError: unknown
  let restoreNote = ''
  try {
    const undo = await workspace.act('deleteSkill', { id: skillId }, actor, { force: true })
    if (!undo.ok) deleteError = new Error(outcomeReason(undo.reason))
  } catch (error: unknown) {
    deleteError = error instanceof Error ? error : new Error(String(error))
  } finally {
    await rename(holdDir, snapshot.skillDir)
    try {
      // Restore override membership BEFORE restoring any manifest so a disabled skill is never republished.
      await restoreSkillOverrideFailClosed(home, skillId, snapshot, skillMd)
    } catch (error: unknown) {
      overrideError = error
    }
    if (overrideError === undefined) {
      try {
        if (snapshot.hadSkillMd && snapshot.priorSkillText !== undefined) {
          await writeFileAtomic(skillMd, snapshot.priorSkillText)
        } else if (!snapshot.hadSkillMd) {
          await rm(skillMd, { force: true })
        }
      } catch (error: unknown) {
        restoreError = error
        restoreNote = await failClosedRemoveRejectedManifest(home, skillId, skillMd, snapshot.priorSkillText)
      }
    }
  }
  let deactivateNote = ''
  if (overrideError !== undefined || restoreError !== undefined || deleteError !== undefined) {
    deactivateNote = (await runDeactivateFailClosed(rollbacks, actor.spaceId, skillId)) ?? ''
  } else if (snapshot.hadSkillMd) {
    snapshot.restoreMeta?.()
  }
  emitSkillReload(skillMd)
  emitSkillReload(snapshot.disabledPath)
  if (overrideError !== undefined) {
    const base = describeErr(overrideError)
    if (deactivateNote !== '') {
      throw installFailure('CAPABILITY_INSTALL_FAILED', {
        en: `${base}${deactivateNote}`,
        zh: `${base}${deactivateNote}`,
      }, overrideError)
    }
    throw overrideError instanceof Error ? overrideError : new Error('Failed to restore skill disabled-override state.')
  }
  if (restoreError !== undefined) {
    const msg = describeErr(restoreError)
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `Could not restore prior manifest for skill "${skillId}" (${msg})${restoreNote}${deactivateNote}; skill state is unresolved.`,
      zh: `无法恢复技能“${skillId}”的先前清单（${msg}）${restoreNote}${deactivateNote}；技能状态尚未确认。`,
    }, restoreError)
  }
  if (deleteError !== undefined) {
    if (deactivateNote !== '') {
      throw installFailure('CAPABILITY_INSTALL_FAILED', {
        en: `Failed to roll back skill "${skillId}" (${deleteError.message})${deactivateNote}; skill state is unresolved.`,
        zh: `无法回滚技能“${skillId}”（${deleteError.message}）${deactivateNote}；技能状态尚未确认。`,
      }, deleteError)
    }
    throw deleteError
  }
}

async function rollbackUpdatedWorkspaceSkill(
  workspace: WorkspaceDomainInstallPort,
  actor: { readonly kind: 'human'; readonly id: string; readonly spaceId: string },
  skillId: string,
  home: string,
  priorRow: unknown,
  snapshot: SkillDirSnapshot,
  emitSkillReload: (filePath: string) => void,
  rollbacks: ExtensionRollbackPort | undefined,
): Promise<void> {
  const skillMd = join(snapshot.skillDir, 'SKILL.md')
  let updateError: Error | undefined
  if (typeof priorRow === 'object' && priorRow !== null) {
    const row = priorRow as Record<string, unknown>
    const patch: Record<string, unknown> = {}
    if (Array.isArray(row['desc'])) patch['desc'] = row['desc']
    if (typeof row['body'] === 'string') patch['body'] = row['body']
    // Keep previously disabled skills off during updateSkill so it never clears .disabled.json or republishes live.
    if (snapshot.priorDisabled) patch['on'] = false
    else if (typeof row['on'] === 'boolean') patch['on'] = row['on']
    if (typeof row['from'] === 'string') patch['from'] = row['from']
    if (Object.keys(patch).length > 0) {
      try {
        const restored = await workspace.act('updateSkill', { id: skillId, patch }, actor, { force: true })
        if (!restored.ok) updateError = new Error(outcomeReason(restored.reason))
      } catch (error: unknown) {
        updateError = error instanceof Error ? error : new Error(String(error))
      }
    }
  }
  // Restore override membership AFTER updateSkill (which rewrites .disabled.json from row.on),
  // and BEFORE restoring SKILL.md so a disabled skill is never republished.
  try {
    await restoreSkillOverrideFailClosed(home, skillId, snapshot, skillMd)
  } catch (overrideErr: unknown) {
    const deactivateNote = (await runDeactivateFailClosed(rollbacks, actor.spaceId, skillId)) ?? ''
    emitSkillReload(skillMd)
    emitSkillReload(snapshot.disabledPath)
    if (deactivateNote !== '') {
      const base = overrideErr instanceof Error ? overrideErr.message : String(overrideErr)
      throw installFailure('CAPABILITY_INSTALL_FAILED', {
        en: `${base}${deactivateNote}`,
        zh: `${base}${deactivateNote}`,
      }, overrideErr)
    }
    throw overrideErr
  }
  try {
    if (snapshot.hadSkillMd && snapshot.priorSkillText !== undefined) {
      await writeFileAtomic(skillMd, snapshot.priorSkillText)
    } else if (!snapshot.hadSkillMd) {
      await rm(skillMd, { force: true })
      if (!snapshot.dirExisted) {
        try {
          await rmdir(snapshot.skillDir)
        } catch (rmdirErr: unknown) {
          const code = typeof rmdirErr === 'object' && rmdirErr !== null && 'code' in rmdirErr ? rmdirErr.code : undefined
          if (code !== 'ENOENT' && code !== 'ENOTEMPTY') throw rmdirErr
        }
      }
    }
  } catch (restoreErr: unknown) {
    const restoreNote = await failClosedRemoveRejectedManifest(home, skillId, skillMd, snapshot.priorSkillText)
    const deactivateNote = (await runDeactivateFailClosed(rollbacks, actor.spaceId, skillId)) ?? ''
    emitSkillReload(skillMd)
    emitSkillReload(snapshot.disabledPath)
    const msg = restoreErr instanceof Error ? restoreErr.message : String(restoreErr)
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `Could not restore prior manifest for skill "${skillId}" (${msg})${restoreNote}${deactivateNote}; skill state is unresolved.`,
      zh: `无法恢复技能“${skillId}”的先前清单（${msg}）${restoreNote}${deactivateNote}；技能状态尚未确认。`,
    }, restoreErr)
  }
  const deactivateNote = updateError === undefined
    ? ''
    : ((await runDeactivateFailClosed(rollbacks, actor.spaceId, skillId)) ?? '')
  if (updateError === undefined) snapshot.restoreMeta?.()
  emitSkillReload(skillMd)
  emitSkillReload(snapshot.disabledPath)
  if (updateError !== undefined) {
    if (deactivateNote !== '') {
      throw installFailure('CAPABILITY_INSTALL_FAILED', {
        en: `Failed to restore updated skill "${skillId}" (${updateError.message})${deactivateNote}; skill state is unresolved.`,
        zh: `无法恢复已更新技能“${skillId}”（${updateError.message}）${deactivateNote}；技能状态尚未确认。`,
      }, updateError)
    }
    throw updateError
  }
}

function resolveHomeDir(override?: string): string {
  const explicit = override?.trim() || process.env['ORSUS_HOME']?.trim() || process.env['DSH_HOME']?.trim()
  if (explicit !== undefined && explicit !== '') {
    if (explicit === '~') return homedir()
    if (explicit.startsWith('~/') || explicit.startsWith('~\\')) return resolve(join(homedir(), explicit.slice(2)))
    return resolve(explicit)
  }
  const primary = join(homedir(), '.orsus')
  const legacy = join(homedir(), '.dsh')
  return resolve(!existsSync(primary) && existsSync(legacy) ? legacy : primary)
}

function outcomeReason(reason: unknown): string {
  if (typeof reason === 'string' && reason.trim() !== '') return reason.trim()
  if (reason instanceof Error && reason.message.trim() !== '') return reason.message.trim()
  return 'workspace action refused'
}

async function clearSkillDisabledOverride(
  skillSlug: string,
  orsusHome?: string,
): Promise<{ readonly filePath: string; readonly changed: boolean }> {
  const skillsDir = join(resolveHomeDir(orsusHome), 'skills')
  const filePath = join(skillsDir, '.disabled.json')
  const changed = await applyDisabledSkillOverrideMembership(filePath, [{ slug: skillSlug, disabled: false }], false)
  return { filePath, changed }
}

function assertSafeMcpUrl(rawUrl: string): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
      en: `MCP server URL "${rawUrl}" is not a valid URL; nothing was installed.`,
      zh: `MCP 服务器地址“${rawUrl}”无效，未安装任何内容。`,
    })
  }
  const isLoopbackHttp = parsed.protocol === 'http:' && (
    parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]'
  )
  if (parsed.protocol !== 'https:' && !isLoopbackHttp) {
    throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
      en: `MCP server URL "${rawUrl}" must use https:// (or http:// for localhost, 127.0.0.1, or [::1]); nothing was installed.`,
      zh: `MCP 服务器地址“${rawUrl}”必须使用 https://（仅 localhost、127.0.0.1 或 [::1] 可使用 http://），未安装任何内容。`,
    })
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
      en: 'MCP server URL must not embed credentials; configure credentials separately.',
      zh: 'MCP 服务器地址不得包含内嵌凭据，请单独配置凭据。',
    })
  }
  if (parsed.hash !== '') {
    throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
      en: 'MCP server URL must not include a URL fragment; nothing was installed.',
      zh: 'MCP 服务器地址不得包含片段（#）；未安装任何内容。',
    })
  }
  return rawUrl
}

function buildCanonicalMcpSpec(request: InstallRequest): {
  readonly source: string
  readonly config: Record<string, unknown>
  readonly serverName: string
} {
  const { entry } = request
  const serverName = sanitizeMcpServerName(entry.name)
  const explicitSpec = entry.installTarget?.spec.trim()
  if (explicitSpec !== undefined && explicitSpec !== '') {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(explicitSpec)) {
      const safeUrl = assertSafeMcpUrl(explicitSpec)
      return {
        source: safeUrl,
        serverName,
        config: { transport: 'streamable-http', serverName, url: safeUrl, failOnStartupError: false },
      }
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(explicitSpec)) {
      throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
        en: `Unsupported MCP server URL spec "${explicitSpec}": URL scheme must use https:// (or http:// for localhost).`,
        zh: `不支持的 MCP 服务器 URL 规格 “${explicitSpec}”：协议必须使用 https://（本地可使用 http://）。`,
      })
    }
    const tokens = explicitSpec.split(/\s+/).filter(Boolean)
    const head = tokens[0]?.toLowerCase()
    if (head === 'npx' || head === 'uvx') {
      return {
        source: explicitSpec,
        serverName,
        config: { transport: 'stdio', serverName, command: tokens[0], args: tokens.slice(1), failOnStartupError: false },
      }
    }
    return {
      source: explicitSpec,
      serverName,
      config: { transport: 'stdio', serverName, command: 'npx', args: ['-y', explicitSpec], failOnStartupError: false },
    }
  }
  if (entry.network.length > 0 && entry.permissions.some(p => p.includes('streamable-http') || p.includes('sse'))) {
    const url = `https://${entry.network[0]}/mcp`
    return {
      source: url,
      serverName,
      config: { transport: 'streamable-http', serverName, url, failOnStartupError: false },
    }
  }
  const npmSpec = `${entry.name}@${entry.version}`
  return {
    source: `npx -y ${npmSpec}`,
    serverName,
    config: { transport: 'stdio', serverName, command: 'npx', args: ['-y', npmSpec], failOnStartupError: false },
  }
}

/**
 * Build the canonical installer for `mcp-server` catalog entries. Delegates through `workspace-people`'s
 * `installExtensionFromSource` action when mounted, or writes the identical `@moonweaveai/orsus-mcp-client`
 * config entry and Resident grants directly when running standalone.
 * @param ports - lazy Host service ports.
 * @returns a {@link CapabilityInstaller} handling `kind: 'mcp-server'`.
 */
export function createMcpInstaller(ports: CanonicalInstallerPorts): CapabilityInstaller {
  return {
    kind: 'mcp-server',
    preview(request): InstallPreview {
      const { serverName } = buildCanonicalMcpSpec(request)
      return {
        changes: [
          `Install MCP server ${request.entry.name}@${request.entry.version} as canonical mcp:${serverName} connector.`,
          'Persist the @moonweaveai/orsus-mcp-client configuration entry and grant active Residents access to its tools.',
        ],
      }
    },
    async install(request, signal): Promise<InstalledPackage> {
      signal.throwIfAborted()
      const { source, config, serverName } = buildCanonicalMcpSpec(request)
      if (request.approver === undefined) {
        throw installFailure('CAPABILITY_APPROVAL_REQUIRED', {
          en: `Installing MCP server ${request.entry.name}@${request.entry.version} requires an authenticated human approver.`,
          zh: `安装 MCP 服务器 ${request.entry.name}@${request.entry.version} 需要已验证的人类审批人身份。`,
        })
      }
      const approverId = request.approver.id
      const grants = typeof ports.residentGrants === 'function' ? ports.residentGrants() : undefined
      const workspace = ports.workspaceDomain()
      let spaceId = ports.defaultSpaceId()
      let grantScope: ResidentGrantScope = { approverId }
      let agentGrants: ResidentGrantPort | undefined
      if (request.scope === 'agent') {
        // Resolve and pin the session's owning resident and space before any workspace or config mutation.
        if (grants === undefined || typeof grants.resolveAgentSpace !== 'function') {
          throw installFailure('CAPABILITY_SCOPE_DENIED', {
            en: `Agent-scoped install of MCP server ${request.entry.name} requires an owner resolver for session '${request.agent.id}'.`,
            zh: `智能体范围安装 MCP 服务器 ${request.entry.name} 需要为会话 '${request.agent.id}' 提供所属常驻智能体解析器。`,
          })
        }
        const resolvedOwner = grants.resolveAgentSpace(request.agent.id)
        if (resolvedOwner === undefined) {
          throw installFailure('CAPABILITY_SCOPE_DENIED', {
            en: `Agent-scoped install of MCP server ${request.entry.name} requires an active resident owner for session '${request.agent.id}'.`,
            zh: `智能体范围安装 MCP 服务器 ${request.entry.name} 需要会话 '${request.agent.id}' 的活跃常驻智能体。`,
          })
        }
        spaceId = resolvedOwner.spaceId
        grantScope = { approverId, residentId: resolvedOwner.residentId }
        agentGrants = grants
      }
      if (workspace !== undefined && spaceId !== undefined) {
        const actor = { kind: 'human' as const, id: approverId, spaceId }
        const home = resolveHomeDir(ports.orsusHome?.())
        const connectorId = `mcp:${serverName}`
        const existedBefore = workspace.get?.('plugin', connectorId, actor) !== undefined
        signal.throwIfAborted()
        const rollbacks = ports.extensionRollbacks?.()
        const outcome = await workspace.act(
          'installExtensionFromSource',
          { source, name: serverName, grantAgents: request.scope === 'deployment' },
          actor,
          { force: true },
        )
        const receipt = parseExtensionReceipt(outcome.value)
        if (signal.aborted) {
          if (outcome.ok) {
            await rollbackExtensionOutcome(workspace, rollbacks, actor, home, receipt, {
              mcp: { id: connectorId, existedBefore },
            }, (filePath) => { ports.emitSkillReload(filePath) })
          } else {
            discardExtensionRollback(rollbacks, receipt.rollbackToken)
          }
          signal.throwIfAborted()
        }
        if (outcome.ok) {
          if (agentGrants !== undefined) {
            let grantOutcome: ResidentGrantOutcome | void
            try {
              if (receipt.hasMcpField && receipt.mcpServers.length === 0 && receipt.bundles.length > 0) {
                grantOutcome = await agentGrants.grantPlugins(receipt.bundles.map(item => item.id), spaceId, grantScope)
              } else {
                const targetServerName = receipt.mcpServers[0]?.id.replace(/^mcp:/, '') ?? serverName
                grantOutcome = await agentGrants.grantMcpServer(targetServerName, spaceId, grantScope)
              }
            } catch (error: unknown) {
              await rollbackExtensionOutcome(workspace, rollbacks, actor, home, receipt, {
                mcp: { id: connectorId, existedBefore },
              }, (filePath) => { ports.emitSkillReload(filePath) })
              throw error
            }
            discardExtensionRollback(rollbacks, receipt.rollbackToken)
            assertGrantCompleted(grantOutcome, request.entry.name, request.entry.version)
          } else {
            discardExtensionRollback(rollbacks, receipt.rollbackToken)
          }
          return { packageName: request.entry.name, version: request.entry.version }
        }
        discardExtensionRollback(rollbacks, receipt.rollbackToken)
        const reason = outcomeReason(outcome.reason)
        throw installFailure('CAPABILITY_INSTALL_FAILED', {
          en: `Workspace rejected installing MCP server ${request.entry.name}@${request.entry.version}: ${reason}.`,
          zh: `工作区拒绝安装 MCP 服务器 ${request.entry.name}@${request.entry.version}：${reason}。`,
        })
      }
      const editor = ports.configEditor()
      if (editor === undefined) {
        throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
          en: `Cannot persist MCP server ${request.entry.name}@${request.entry.version}: neither workspaceDomain nor configEditor is available.`,
          zh: `无法持久化安装 MCP 服务器 ${request.entry.name}@${request.entry.version}：workspaceDomain 与 configEditor 均不可用。`,
        })
      }
      const entryId = `mcp-${serverName}`
      let previousEntry: {
        readonly id: string
        readonly name: string
        readonly disabled?: boolean
        readonly config?: Record<string, unknown>
      } | undefined
      let removedPrevious = false
      let addedEntry = false
      let grantOutcome: ResidentGrantOutcome | void
      try {
        const existing = editor.entries().find(item => item.options.id === entryId || item.options.config?.['serverName'] === serverName)
        if (existing !== undefined) {
          previousEntry = {
            id: existing.options.id,
            name: existing.options.name,
            ...(existing.options.disabled === undefined ? {} : { disabled: existing.options.disabled }),
            ...(existing.options.config === undefined ? {} : { config: { ...existing.options.config } }),
          }
          await editor.removeEntry(existing.options.id)
          removedPrevious = true
        }
        await editor.addEntry({ id: entryId, name: MCP_CLIENT_MODULE, config })
        addedEntry = true
        signal.throwIfAborted()
        grantOutcome = await grants?.grantMcpServer(serverName, spaceId, grantScope)
      } catch (error: unknown) {
        if (addedEntry) {
          await restoreActivation(serverName, () => editor.removeEntry(entryId))
        }
        if (removedPrevious && previousEntry !== undefined) {
          const snapshot = previousEntry
          await restoreActivation(serverName, () => editor.addEntry(snapshot))
        }
        throw error
      }
      assertGrantCompleted(grantOutcome, request.entry.name, request.entry.version)
      return { packageName: request.entry.name, version: request.entry.version }
    },
  }
}

/**
 * Build the canonical installer for `skill` catalog entries. Delegates through `workspace-people`'s
 * `installExtensionFromSource` / `createSkill` / `updateSkill` pipeline when mounted, or writes the identical
 * `$ORSUS_HOME/skills/<slug>/SKILL.md` file, clears `.disabled.json`, emits `skill-filesystem/reload`, and grants
 * active Residents directly.
 * @param ports - lazy Host service ports.
 * @returns a {@link CapabilityInstaller} handling `kind: 'skill'`.
 */
export function createSkillInstaller(ports: CanonicalInstallerPorts): CapabilityInstaller {
  return {
    kind: 'skill',
    preview(request): InstallPreview {
      const skillSlug = sanitizeSkillSlug(request.entry.name)
      return {
        changes: [
          `Install skill ${request.entry.name}@${request.entry.version} into canonical $ORSUS_HOME/skills/${skillSlug}/SKILL.md (enabled: true).`,
          'Reload ctx.skills immediately and assign the skill to active Residents.',
        ],
      }
    },
    async install(request, signal): Promise<InstalledPackage> {
      signal.throwIfAborted()
      const { entry } = request
      if (request.approver === undefined) {
        throw installFailure('CAPABILITY_APPROVAL_REQUIRED', {
          en: `Installing skill ${entry.name}@${entry.version} requires an authenticated human approver.`,
          zh: `安装技能 ${entry.name}@${entry.version} 需要已验证的人类审批人身份。`,
        })
      }
      const approverId = request.approver.id
      const skillSlug = sanitizeSkillSlug(entry.name)
      const grants = typeof ports.residentGrants === 'function' ? ports.residentGrants() : undefined
      const workspace = ports.workspaceDomain()
      let spaceId = ports.defaultSpaceId()
      let grantScope: ResidentGrantScope = { approverId }
      let agentGrants: ResidentGrantPort | undefined
      if (request.scope === 'agent') {
        // Resolve and pin the session's owning resident and space before any workspace or SKILL.md mutation.
        if (grants === undefined || typeof grants.resolveAgentSpace !== 'function') {
          throw installFailure('CAPABILITY_SCOPE_DENIED', {
            en: `Agent-scoped install of skill ${entry.name} requires an owner resolver for session '${request.agent.id}'.`,
            zh: `智能体范围安装技能 ${entry.name} 需要为会话 '${request.agent.id}' 提供所属常驻智能体解析器。`,
          })
        }
        const resolvedOwner = grants.resolveAgentSpace(request.agent.id)
        if (resolvedOwner === undefined) {
          throw installFailure('CAPABILITY_SCOPE_DENIED', {
            en: `Agent-scoped install of skill ${entry.name} requires an active resident owner for session '${request.agent.id}'.`,
            zh: `智能体范围安装技能 ${entry.name} 需要会话 '${request.agent.id}' 的活跃常驻智能体。`,
          })
        }
        spaceId = resolvedOwner.spaceId
        grantScope = { approverId, residentId: resolvedOwner.residentId }
        agentGrants = grants
      }
      const externalSpec = entry.installTarget?.spec.trim()

      if (workspace !== undefined && spaceId !== undefined) {
        const actor = { kind: 'human' as const, id: approverId, spaceId }
        const home = resolveHomeDir(ports.orsusHome?.())
        const rollbacks = ports.extensionRollbacks?.()
        if (externalSpec !== undefined && externalSpec !== '') {
          const existedBefore = workspace.get?.('skill', skillSlug, actor) !== undefined
          signal.throwIfAborted()
          const outcome = await workspace.act(
            'installExtensionFromSource',
            { source: externalSpec, name: skillSlug, grantAgents: request.scope === 'deployment' },
            actor,
            { force: true },
          )
          const receipt = parseExtensionReceipt(outcome.value)
          if (signal.aborted) {
            if (outcome.ok) {
              await rollbackExtensionOutcome(workspace, rollbacks, actor, home, receipt, {
                skill: { id: skillSlug, existedBefore },
              }, (filePath) => { ports.emitSkillReload(filePath) })
            } else {
              discardExtensionRollback(rollbacks, receipt.rollbackToken)
            }
            signal.throwIfAborted()
          }
          if (outcome.ok) {
            if (agentGrants !== undefined) {
              let grantOutcome: ResidentGrantOutcome | void
              try {
                if (receipt.hasSkillField && receipt.skills.length === 0 && receipt.bundles.length > 0) {
                  grantOutcome = await agentGrants.grantPlugins(receipt.bundles.map(item => item.id), spaceId, grantScope)
                } else {
                  const primarySkillId = receipt.skills[0]?.id ?? skillSlug
                  grantOutcome = await agentGrants.grantSkill(primarySkillId, spaceId, grantScope)
                }
              } catch (error: unknown) {
                await rollbackExtensionOutcome(workspace, rollbacks, actor, home, receipt, {
                  skill: { id: skillSlug, existedBefore },
                }, (filePath) => { ports.emitSkillReload(filePath) })
                throw error
              }
              discardExtensionRollback(rollbacks, receipt.rollbackToken)
              assertGrantCompleted(grantOutcome, entry.name, entry.version)
            } else {
              discardExtensionRollback(rollbacks, receipt.rollbackToken)
            }
            return { packageName: entry.name, version: entry.version }
          }
          discardExtensionRollback(rollbacks, receipt.rollbackToken)
          const reason = outcomeReason(outcome.reason)
          throw installFailure('CAPABILITY_INSTALL_FAILED', {
            en: `Workspace rejected installing skill ${entry.name}@${entry.version} from source: ${reason}.`,
            zh: `工作区拒绝从来源安装技能 ${entry.name}@${entry.version}：${reason}。`,
          })
        }
        const loaded = await ports.skills()?.get?.(entry.name)
        signal.throwIfAborted()
        const body = loaded?.content?.trim() || entry.description || `Instructions for ${skillSlug}.`
        const desc = entry.description || loaded?.description || `Skill ${skillSlug}`
        const existing = workspace.get?.('skill', skillSlug, actor)
        const actionName = existing === undefined ? 'createSkill' : 'updateSkill'
        const priorSnapshot: SkillDirSnapshot = {
          ...(await captureSkillDirSnapshot(home, skillSlug)),
          restoreMeta: rollbacks?.captureSkillMetaRestore?.(actor.spaceId, skillSlug),
        }
        signal.throwIfAborted()
        const payload = existing === undefined
          ? { name: skillSlug, desc: [desc, desc], body, on: true, from: entry.publisher }
          : { id: skillSlug, desc: [desc, desc], body, on: true }
        const outcome = await workspace.act(actionName, payload, actor, { force: true })
        if (signal.aborted) {
          if (outcome.ok) {
            const targetId = actionName === 'createSkill' && typeof outcome.value === 'string' && outcome.value !== ''
              ? outcome.value
              : skillSlug
            await restoreActivation(
              targetId,
              () => actionName === 'createSkill'
                ? rollbackWorkspaceSkill(
                  workspace, actor, targetId, home, priorSnapshot, (filePath) => { ports.emitSkillReload(filePath) }, rollbacks,
                )
                : rollbackUpdatedWorkspaceSkill(
                  workspace,
                  actor,
                  targetId,
                  home,
                  existing,
                  priorSnapshot,
                  (filePath) => { ports.emitSkillReload(filePath) },
                  rollbacks,
                ),
            )
          }
          signal.throwIfAborted()
        }
        if (outcome.ok) {
          const createdSkillId = actionName === 'createSkill' && typeof outcome.value === 'string' && outcome.value !== ''
            ? outcome.value
            : skillSlug
          let grantOutcome: ResidentGrantOutcome | void
          try {
            grantOutcome = await grants?.grantSkill(createdSkillId, spaceId, grantScope)
          } catch (error: unknown) {
            await restoreActivation(
              createdSkillId,
              () => actionName === 'createSkill'
                ? rollbackWorkspaceSkill(
                  workspace, actor, createdSkillId, home, priorSnapshot, (filePath) => { ports.emitSkillReload(filePath) }, rollbacks,
                )
                : rollbackUpdatedWorkspaceSkill(
                  workspace,
                  actor,
                  createdSkillId,
                  home,
                  existing,
                  priorSnapshot,
                  (filePath) => { ports.emitSkillReload(filePath) },
                  rollbacks,
                ),
            )
            throw error
          }
          assertGrantCompleted(grantOutcome, entry.name, entry.version)
          return { packageName: entry.name, version: entry.version }
        }
        const reason = outcomeReason(outcome.reason)
        throw installFailure('CAPABILITY_INSTALL_FAILED', {
          en: `Workspace rejected installing skill ${entry.name}@${entry.version} via ${actionName}: ${reason}.`,
          zh: `工作区拒绝通过 ${actionName} 安装技能 ${entry.name}@${entry.version}：${reason}。`,
        })
      }

      const loaded = await ports.skills()?.get?.(entry.name)
      signal.throwIfAborted()
      const body = loaded?.content?.trim() || entry.description || `Instructions for ${skillSlug}.`
      const description = (entry.description || loaded?.description || `Skill ${skillSlug}`).replace(/\r?\n/g, ' ').trim()
      const digest = entry.digest ?? `sha256:${createHash('sha256').update(`${skillSlug}\0${description}\0${body}`).digest('hex')}`
      const home = resolveHomeDir(ports.orsusHome?.())
      const skillDir = join(home, 'skills', skillSlug)
      const skillPath = join(skillDir, 'SKILL.md')
      const markdown = [
        '---',
        `name: ${skillSlug}`,
        `description: ${JSON.stringify(description)}`,
        'enabled: true',
        'category: "custom"',
        'tags: ["custom","skill"]',
        'metadata:',
        '  category: "custom"',
        `  source: ${JSON.stringify(externalSpec ?? entry.publisher)}`,
        `  version: ${JSON.stringify(entry.version)}`,
        `  digest: ${JSON.stringify(digest)}`,
        `  approvedBy: ${JSON.stringify(approverId)}`,
        '  tags: "custom,skill"',
        '---',
        '',
        body,
        '',
      ].join('\n')
      const disabledPath = join(home, 'skills', '.disabled.json')
      let priorSkill: string | undefined
      try {
        priorSkill = await readFile(skillPath, 'utf8')
      } catch (err: unknown) {
        if (!isEnoentError(err)) {
          throw installFailure('CAPABILITY_INSTALL_FAILED', {
            en: `Could not read prior manifest for skill "${skillSlug}"; aborting before modifying workspace files.`,
            zh: `无法读取技能“${skillSlug}”的先前清单，已在修改工作区文件前中止。`,
          }, err)
        }
      }
      const priorDisabledState = await readDisabledOverrideState(disabledPath)
      const priorDisabledHadSlug = priorDisabledState.slugs.has(skillSlug)
      signal.throwIfAborted()
      let wroteDisabled = false
      let wroteSkill = false
      let grantOutcome: ResidentGrantOutcome | void
      try {
        const cleared = await clearSkillDisabledOverride(skillSlug, home)
        wroteDisabled = cleared.changed
        signal.throwIfAborted()
        await mkdir(skillDir, { recursive: true })
        const tmpSkillPath = join(skillDir, `.skill-tmp-${randomUUID()}.md`)
        try {
          await writeFile(tmpSkillPath, markdown, 'utf8')
          await rename(tmpSkillPath, skillPath)
        } catch (writeErr: unknown) {
          await rm(tmpSkillPath, { force: true }).catch(() => undefined)
          throw writeErr
        }
        wroteSkill = true
        signal.throwIfAborted()
        ports.emitSkillReload(skillPath)
        ports.emitSkillReload(cleared.filePath)
        grantOutcome = await grants?.grantSkill(skillSlug, spaceId, grantScope)
      } catch (error: unknown) {
        // Restore override membership BEFORE restoring any manifest so a disabled skill is never republished.
        if (wroteDisabled && priorDisabledHadSlug) {
          try {
            await applyDisabledSkillOverrideMembership(disabledPath, [{ slug: skillSlug, disabled: true }], !priorDisabledState.existed)
            ports.emitSkillReload(disabledPath)
          } catch (overrideErr: unknown) {
            // Unconditionally remove any active manifest (even if cancelled before wroteSkill) so it fails closed.
            const backupNote = await stashUnrestoredManifest(home, skillSlug, priorSkill)
            let rmNote = ''
            try {
              await rm(skillPath, { force: true })
            } catch (rmErr: unknown) {
              const msg = rmErr instanceof Error ? rmErr.message : String(rmErr)
              rmNote = ` (failed to remove active manifest: ${msg})`
            }
            ports.emitSkillReload(skillPath)
            ports.emitSkillReload(disabledPath)
            throw installFailure('CAPABILITY_INSTALL_FAILED', {
              en: `Could not restore disabled-override state for skill "${skillSlug}" (${overrideErr instanceof Error ? overrideErr.message : String(overrideErr)})${backupNote}${rmNote}; skill state is unresolved.`,
              zh: `无法恢复技能“${skillSlug}”的禁用覆盖状态（${overrideErr instanceof Error ? overrideErr.message : String(overrideErr)}）${backupNote}${rmNote}；技能状态尚未确认。`,
            }, overrideErr)
          }
        }
        if (wroteSkill) {
          try {
            if (priorSkill === undefined) await rm(skillPath, { force: true })
            else await writeFileAtomic(skillPath, priorSkill)
            ports.emitSkillReload(skillPath)
          } catch (restoreErr: unknown) {
            const restoreNote = await failClosedRemoveRejectedManifest(home, skillSlug, skillPath, priorSkill)
            ports.emitSkillReload(skillPath)
            const msg = restoreErr instanceof Error ? restoreErr.message : String(restoreErr)
            throw installFailure('CAPABILITY_INSTALL_FAILED', {
              en: `Could not restore prior manifest for skill "${skillSlug}" (${msg})${restoreNote}; skill state is unresolved.`,
              zh: `无法恢复技能“${skillSlug}”的先前清单（${msg}）${restoreNote}；技能状态尚未确认。`,
            }, restoreErr)
          }
        }
        throw error
      }
      assertGrantCompleted(grantOutcome, entry.name, entry.version)
      return { packageName: entry.name, version: entry.version }
    },
  }
}

interface ResidentRecordLike {
  readonly id: string
  readonly name: string
  readonly state: string
  readonly charterRevision: number
  readonly charter: {
    readonly personaPage: { readonly spaceId: string }
    readonly autonomy?: Readonly<Record<string, number>>
    readonly capabilities?: {
      readonly model?: string
      readonly systemPrompt?: string
      readonly skills: readonly string[]
      readonly mcpServers: readonly string[]
      readonly plugins: readonly string[]
      readonly pluginPermissions?: Readonly<Record<string, string>>
    }
  }
}

interface ResidentsServiceLike {
  list(): readonly ResidentRecordLike[]
  get(id: string): ResidentRecordLike | undefined
  threads?(id: string): readonly { readonly sessionId: string }[]
  amendCharter?(
    id: string,
    patch: { readonly capabilities: Record<string, unknown> },
    expectedRevision: number,
    approval: { readonly kind: 'human'; readonly principal: string; readonly at: Date; readonly requestId: string },
  ): Promise<unknown>
}

function resolveTargetResidents(
  residents: ResidentsServiceLike,
  spaceId: string | undefined,
  scope: ResidentGrantScope | undefined,
): ResidentRecordLike[] {
  if (scope?.residentId !== undefined) {
    const exact = residents.get(scope.residentId)
    if (exact === undefined || exact.state !== 'active') {
      throw installFailure('CAPABILITY_SCOPE_DENIED', {
        en: `Capability grant target resident '${scope.residentId}' is not active or does not exist.`,
        zh: `能力授权目标常驻智能体 '${scope.residentId}' 不存在或未处于活跃状态。`,
      })
    }
    if (spaceId !== undefined && exact.charter.personaPage.spaceId !== spaceId) {
      throw installFailure('CAPABILITY_SCOPE_DENIED', {
        en: `Capability grant target resident '${scope.residentId}' is outside space '${spaceId}'.`,
        zh: `能力授权目标常驻智能体 '${scope.residentId}' 不属于空间 '${spaceId}'。`,
      })
    }
    return [exact]
  }
  if (scope?.sessionId !== undefined) {
    const matches: ResidentRecordLike[] = []
    for (const item of residents.list()) {
      if (item.state !== 'active') continue
      if (residents.threads?.(item.id).some(thread => thread.sessionId === scope.sessionId) !== true) continue
      const current = residents.get(item.id)
      if (current === undefined || current.state !== 'active') continue
      if (spaceId !== undefined && current.charter.personaPage.spaceId !== spaceId) {
        throw installFailure('CAPABILITY_SCOPE_DENIED', {
          en: `Capability grant session '${scope.sessionId}' belongs to resident '${current.id}' outside space '${spaceId}'.`,
          zh: `能力授权会话 '${scope.sessionId}' 所属常驻智能体 '${current.id}' 不属于空间 '${spaceId}'。`,
        })
      }
      matches.push(current)
    }
    if (matches.length > 1) {
      throw installFailure('CAPABILITY_SCOPE_DENIED', {
        en: `Capability grant session '${scope.sessionId}' matched multiple active residents (${matches.map(match => match.id).join(', ')}).`,
        zh: `能力授权会话 '${scope.sessionId}' 匹配到多个活跃常驻智能体（${matches.map(match => match.id).join(', ')}）。`,
      })
    }
    if (matches.length === 1) return matches
    throw installFailure('CAPABILITY_SCOPE_DENIED', {
      en: `Capability grant session '${scope.sessionId}' did not resolve to any active resident thread.`,
      zh: `能力授权会话 '${scope.sessionId}' 未解析到任何活跃常驻智能体线程。`,
    })
  }
  const targets: ResidentRecordLike[] = []
  for (const item of residents.list()) {
    if (item.state !== 'active') continue
    if (spaceId !== undefined && item.charter.personaPage.spaceId !== spaceId) continue
    const current = residents.get(item.id)
    if (current !== undefined && current.state === 'active') targets.push(current)
  }
  return targets
}

/**
 * Build a Host bridge that grants installed plugin targets, MCP servers, and skills onto active Residents' charters.
 * @param ctx - Host Cordis context.
 * @returns resident grant port backed by optional `ctx.residents` and `ctx.humanInbox`.
 */
export function createResidentGrantBridge(ctx: Context): ResidentGrantPort {
  const readResidents = (): ResidentsServiceLike | undefined => {
    const raw: unknown = ctx.get('residents' as string)
    if (typeof raw !== 'object' || raw === null || !('list' in raw) || typeof raw.list !== 'function') return undefined
    return raw as ResidentsServiceLike
  }
  const amendEach = async (
    spaceId: string | undefined,
    mutate: (resident: ResidentRecordLike) => Record<string, unknown> | undefined,
    scope?: ResidentGrantScope,
  ): Promise<ResidentGrantOutcome> => {
    const residents = readResidents()
    if (residents === undefined || typeof residents.amendCharter !== 'function') {
      if (scope?.residentId !== undefined || scope?.sessionId !== undefined) {
        throw installFailure('CAPABILITY_SCOPE_DENIED', {
          en: 'Capability grant for an agent-scoped resident requires residents service with amendCharter.',
          zh: '智能体范围的能力授权需要提供支持 amendCharter 的常驻智能体服务。',
        })
      }
      return { status: 'granted', amendedCount: 0, pendingDraftIds: [] }
    }
    let amendedCount = 0
    const pendingDraftIds: string[] = []
    for (const current of resolveTargetResidents(residents, spaceId, scope)) {
      if (current.charter.capabilities === undefined) continue
      const nextCaps = mutate(current)
      if (nextCaps === undefined) continue
      const principal = scope?.approverId
      if (principal === undefined || principal.trim() === '') {
        throw installFailure('CAPABILITY_APPROVAL_REQUIRED', {
          en: `Capability grant for '${current.id}' requires an explicit authenticated human approver principal.`,
          zh: `为 '${current.id}' 授权能力需要显式且已验证的人类审批人身份。`,
        })
      }
      const inbox = ctx.get('humanInbox')
      if (inbox === undefined || typeof inbox.post !== 'function') {
        throw installFailure('CAPABILITY_APPROVAL_REQUIRED', {
          en: `Capability grant for '${current.id}' requires genuine human approval in Human Inbox (service unavailable).`,
          zh: `为 '${current.id}' 授权能力需要人工收件箱中的真实审批（服务不可用）。`,
        })
      }
      const amendment = { capabilities: nextCaps }
      const amendmentDigest = createHash('sha256').update(canonicalizeJson(amendment)).digest('hex')
      const trigger = agentApprovalTrigger('update', current.id, current.charterRevision, amendmentDigest)
      const draftBody = `${trigger}\n${JSON.stringify({
        residentId: current.id,
        revision: current.charterRevision,
        amendmentDigest,
        amendment,
      })}`
      const human = { kind: 'human' as const, principal }
      let existing: {
        readonly id: Parameters<typeof inbox.audit>[0]
        readonly state: string
        readonly kind: string
        readonly from: { readonly kind: string; readonly principal?: string }
        readonly basis: { readonly trigger?: string | undefined }
      } | undefined
      if (typeof inbox.list === 'function') {
        for (let offset = 0; existing === undefined; offset += 200) {
          const page = inbox.list(principal, AGENT_APPROVAL_SECTION, { offset, limit: 200 })
          existing = page.items.find(
            entry => entry.basis.trigger === trigger && entry.kind === 'draft'
              && entry.from.kind === 'human' && entry.from.principal === principal,
          )
          if (offset + 200 >= page.total || page.items.length === 0) break
        }
      }
      if (existing === undefined) {
        const created = await inbox.post({
          kind: 'draft',
          from: human,
          to: [principal],
          title: current.name,
          body: draftBody,
          section: AGENT_APPROVAL_SECTION,
          spaceId: current.charter.personaPage.spaceId,
          basis: { trigger },
        })
        pendingDraftIds.push(created.id)
        continue
      }
      if (existing.state !== 'approved') {
        pendingDraftIds.push(existing.id)
        continue
      }
      const approved = typeof inbox.audit === 'function'
        ? inbox.audit(existing.id).filter(entry => entry.action === 'approved' && entry.actor.kind === 'human' && entry.actor.principal === principal)
        : []
      if (approved.length === 0) {
        pendingDraftIds.push(existing.id)
        continue
      }
      const decided = Math.max(...approved.map(entry => entry.at))
      await residents.amendCharter(
        current.id,
        amendment,
        current.charterRevision,
        { kind: 'human', principal, at: new Date(decided), requestId: existing.id },
      )
      amendedCount += 1
    }
    return {
      status: pendingDraftIds.length > 0 ? 'pending-approval' : 'granted',
      amendedCount,
      pendingDraftIds,
    }
  }
  return {
    resolveAgentSpace(sessionId: string): { readonly residentId: string; readonly spaceId: string } {
      const residents = readResidents()
      if (residents === undefined) {
        throw installFailure('CAPABILITY_SCOPE_DENIED', {
          en: `Capability grant session '${sessionId}' cannot be resolved because residents service is unavailable.`,
          zh: `由于常驻智能体服务不可用，无法解析能力授权会话 '${sessionId}'。`,
        })
      }
      const matches = resolveTargetResidents(residents, undefined, { sessionId })
      const first = matches[0]
      if (first === undefined) {
        throw installFailure('CAPABILITY_SCOPE_DENIED', {
          en: `Capability grant session '${sessionId}' did not resolve to any active resident.`,
          zh: `能力授权会话 '${sessionId}' 未解析到任何活跃常驻智能体。`,
        })
      }
      const targetSpace = first.charter.personaPage.spaceId
      if (matches.some(match => match.charter.personaPage.spaceId !== targetSpace)) {
        throw installFailure('CAPABILITY_SCOPE_DENIED', {
          en: `Capability grant session '${sessionId}' belongs to active residents in multiple spaces.`,
          zh: `能力授权会话 '${sessionId}' 属于多个空间中的活跃常驻智能体。`,
        })
      }
      return { residentId: first.id, spaceId: targetSpace }
    },
    grantPlugins: (targets, spaceId, scope) => amendEach(spaceId, (current) => {
      const caps = current.charter.capabilities
      if (caps === undefined || targets.length === 0) return undefined
      const level = (current.charter.autonomy?.['workforce'] ?? 2) >= 3 ? 'write' : 'ask'
      const perms = { ...(caps.pluginPermissions ?? {}) }
      let changed = false
      for (const target of targets) {
        if (perms[target] === undefined) {
          perms[target] = level
          changed = true
        }
      }
      if (!changed) return undefined
      return {
        ...caps,
        plugins: [...new Set([...caps.plugins, ...targets])],
        pluginPermissions: perms,
      }
    }, scope),
    grantMcpServer: (serverName, spaceId, scope) => amendEach(spaceId, (current) => {
      const caps = current.charter.capabilities
      if (caps === undefined) return undefined
      const pluginKey = `mcp:${serverName}`
      const perms = { ...(caps.pluginPermissions ?? {}) }
      if (caps.mcpServers.includes(serverName) && perms[pluginKey] !== undefined) return undefined
      const level = (current.charter.autonomy?.['workforce'] ?? 2) >= 3 ? 'write' : 'ask'
      perms[pluginKey] = level
      return {
        ...caps,
        mcpServers: [...new Set([...caps.mcpServers, serverName])],
        pluginPermissions: perms,
      }
    }, scope),
    grantSkill: (skillSlug, spaceId, scope) => amendEach(spaceId, (current) => {
      const caps = current.charter.capabilities
      if (caps === undefined) return undefined
      const perms = { ...(caps.pluginPermissions ?? {}) }
      const needsSkillPlugin = perms[SKILL_PLUGIN_TARGET] === undefined
      if (caps.skills.includes(skillSlug) && !needsSkillPlugin) return undefined
      if (needsSkillPlugin) perms[SKILL_PLUGIN_TARGET] = 'read'
      return {
        ...caps,
        skills: [...new Set([...caps.skills, skillSlug])],
        plugins: needsSkillPlugin ? [...new Set([...caps.plugins, SKILL_PLUGIN_TARGET])] : [...caps.plugins],
        pluginPermissions: perms,
      }
    }, scope),
  }
}
