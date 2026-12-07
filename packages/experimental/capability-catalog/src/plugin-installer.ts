/**
 * The installer of `plugin` entries: `plugin-manager` puts the package in the profile and the Agent's composition
 * overlay mounts its rows, so the tools reach the requesting Agent alone.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/plugin-installer
 */

import { randomUUID } from 'node:crypto'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { PresetOverlay } from '@moonweaveai/cantilune-agent-preset-registry'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { PluginInstallRequestId } from '@moonweaveai/cantilune-plugin-manager'
import type { Context } from '@moonweaveai/cordis'
import { installFailure, type CapabilityError } from './errors.ts'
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
}

type OverlayRows = PresetOverlay['rows']

function targetOf(request: InstallRequest): { spec: string; registry?: string } {
  return request.entry.installTarget ?? { spec: `${request.entry.name}@${request.entry.version}` }
}

/**
 * Build the installer of plugin entries. A pinned entry installs only content the profile's lockfile resolves to the
 * pin, and an entry without a pin never reuses a package that is already in the profile.
 * @param ports - lazy reads of `pluginManager` and `agentPresets`.
 * @returns the installer; it keeps the rows it mounted per Agent so later installs add to them.
 */
export function createPluginInstaller(ports: PluginInstallerPorts): CapabilityInstaller {
  const mounted = new WeakMap<Agent, Map<string, OverlayRows>>()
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
    install: (request, signal) => serial(async () => {
      signal.throwIfAborted()
      const manager = ports.manager()
      const presets = ports.presets()
      if (manager === undefined || (request.scope === 'agent' && presets === undefined)) {
        throw installFailure('CAPABILITY_INSTALL_FAILED', {
          en: 'The plugin manager or the agent preset registry is not available; nothing was installed.',
          zh: '插件管理器或智能体预设注册表不可用，未安装任何内容。',
        })
      }
      const { name, version, digest } = request.entry
      const own = mounted.get(request.agent)?.has(name) === true
      const existing = (await manager.listBundles()).find(bundle => bundle.name === name && bundle.installed)
      signal.throwIfAborted()
      if (own || existing?.enabled === true) {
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
        installedVersion = await place(manager, request, signal)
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
      if (request.scope === 'agent') {
        await mount(manager, presets as PresetPort, request, mounted, rollback, signal)
      } else if (!placed) {
        await enableExisting(manager, name, signal)
      }
      return { packageName: name, version }
    }),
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
