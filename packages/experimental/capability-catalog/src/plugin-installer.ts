/**
 * The installer of `plugin` entries: `plugin-manager` puts the package in the profile and the Agent's composition
 * overlay mounts its rows, so the tools reach the requesting Agent alone.
 * @module @moonweaveai/dsh-experimental-capability-catalog/plugin-installer
 */

import type { Agent } from '@moonweaveai/dsh-agent'
import type { PresetOverlay } from '@moonweaveai/dsh-agent-preset-registry'
import type {} from '@moonweaveai/dsh-plugin-manager'
import type { Context } from '@moonweaveai/cordis'
import { installFailure } from './errors.ts'
import type { CapabilityInstaller, InstallPreview, InstallRequest, InstalledPackage } from './install-types.ts'

/** Overlay layer that holds every capability mounted in one Agent. */
export const CAPABILITY_OVERLAY_LAYER = 'capabilities'

/** The part of `ctx.pluginManager` the installer uses. */
export type PluginManagerPort = Pick<
  Context['pluginManager'], 'installBundle' | 'removeBundle' | 'listBundles' | 'scopedRows'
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

function packageSpec(request: InstallRequest): string {
  return `${request.entry.name}@${request.entry.version}`
}

/**
 * Build the installer of plugin entries.
 * @param ports - lazy reads of `pluginManager` and `agentPresets`.
 * @returns the installer; it keeps the rows it mounted per Agent so later installs add to them.
 */
export function createPluginInstaller(ports: PluginInstallerPorts): CapabilityInstaller {
  const mounted = new WeakMap<Agent, Map<string, OverlayRows>>()
  return {
    kind: 'plugin',
    preview(request): InstallPreview {
      const spec = packageSpec(request)
      if (request.scope === 'deployment') {
        return { changes: [`Install package ${spec} into the profile and enable it for every Session of the profile.`] }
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
          'Mount the plugins the package declares in the requesting Agent\'s own composition only; no other Agent or Session sees them.',
        ],
      }
    },
    async install(request, signal): Promise<InstalledPackage> {
      const manager = ports.manager()
      const presets = ports.presets()
      if (manager === undefined || (request.scope === 'agent' && presets === undefined)) {
        throw installFailure('CAPABILITY_INSTALL_FAILED', {
          en: 'The plugin manager or the agent preset registry is not available; nothing was installed.',
          zh: '插件管理器或智能体预设注册表不可用，未安装任何内容。',
        })
      }
      const { name, version } = request.entry
      const own = mounted.get(request.agent)?.has(name) === true
      const existing = (await manager.listBundles()).find(bundle => bundle.name === name && bundle.installed)
      if (own || existing?.enabled === true) {
        throw installFailure('CAPABILITY_ALREADY_INSTALLED', {
          en: `${name} is already available to this Agent; use its tools directly.`,
          zh: `${name} 已对该智能体可用，请直接使用它的工具。`,
        })
      }
      signal.throwIfAborted()
      const placed = existing === undefined
      let installedVersion = existing?.version
      if (placed) {
        const result = await manager.installBundle(packageSpec(request), { enabled: request.scope === 'deployment' })
        if (result.application === 'failed' || result.application === 'cancelled' || result.bundle !== name) {
          throw installFailure('CAPABILITY_INSTALL_FAILED', {
            en: `The package manager did not install ${name} (${result.error?.code ?? result.application}); nothing changed.`,
            zh: `包管理器未能安装 ${name}（${result.error?.code ?? result.application}），未做任何更改。`,
          })
        }
        installedVersion = result.version
      }
      const rollback = async (): Promise<void> => {
        if (placed) await manager.removeBundle(name)
      }
      if (installedVersion !== version) {
        await rollback()
        throw installFailure('CAPABILITY_DIGEST_MISMATCH', {
          en: `The installed ${name} is version ${installedVersion ?? 'unknown'}, not the approved ${version}; it was removed and nothing changed.`,
          zh: `已安装的 ${name} 版本为 ${installedVersion ?? '未知'}，不是获批的 ${version}，已移除，未做任何更改。`,
        })
      }
      if (request.scope === 'agent') await mount(manager, presets as PresetPort, request, mounted, rollback)
      return { packageName: name, version }
    },
  }
}

async function mount(
  manager: PluginManagerPort, presets: PresetPort, request: InstallRequest,
  mounted: WeakMap<Agent, Map<string, OverlayRows>>, rollback: () => Promise<void>,
): Promise<void> {
  const rows = new Map(mounted.get(request.agent))
  try {
    rows.set(request.entry.name, manager.scopedRows(request.entry.name))
    await presets.overlay(request.agent.ctx, { isolate: [], rows: [...rows.values()].flat() }, CAPABILITY_OVERLAY_LAYER)
  } catch (error: unknown) {
    await rollback()
    throw installFailure('CAPABILITY_INSTALL_FAILED', {
      en: `${request.entry.name} could not be added to this Agent's composition; the package was removed and the tool set is unchanged.`,
      zh: `无法将 ${request.entry.name} 加入该智能体的组合；已移除该包，工具集未改变。`,
    }, error)
  }
  mounted.set(request.agent, rows)
}
