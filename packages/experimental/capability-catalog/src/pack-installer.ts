/**
 * The installer of `pack` entries: verifies the pack's pinned SHA-256 digest and mounts its overlay rows into the
 * requesting Agent's own preset composition only, leaving sibling Agents' presets untouched.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/pack-installer
 */

import type { Agent } from '@moonweaveai/cantilune-agent'
import type { PresetOverlay } from '@moonweaveai/cantilune-agent-preset-registry'
import { installFailure } from './errors.ts'
import type { CapabilityInstaller, InstallPreview, InstalledPackage } from './install-types.ts'
import type { PresetPort } from './plugin-installer.ts'
import type { CapabilityEntry } from './types.ts'

/** Overlay layer holding domain packs mounted into one Agent's preset composition. */
export const PACK_OVERLAY_LAYER = 'capability-packs'

const PACK_SHA256_PIN = /^sha256:[0-9a-f]{64}$/u
const PLACEHOLDER_SHA256_PIN = `sha256:${'0'.repeat(64)}`

/** Verified overlay rows and digest returned by a pack resolver. */
export interface ResolvedPackOverlay {
  /** Verified `sha256:<64 hex>` digest of the pack overlay being mounted. */
  readonly digest: string
  /** Cordis plugin rows from the pack's `cordis.patch.yml` overlay. */
  readonly rows: PresetOverlay['rows']
  /** Optional service names isolated within the target Agent's realm. */
  readonly isolate?: readonly string[]
}

/** Dependencies of {@link createPackInstaller}, read lazily on each call. */
export interface PackInstallerPorts {
  /**
   * Read the preset registry.
   * @returns the registry, or `undefined` when no preset composition exists.
   */
  presets(): PresetPort | undefined
  /**
   * Resolve a catalog pack entry into its verified overlay rows and digest.
   * @param entry - catalog entry of kind `'pack'`.
   * @returns the resolved overlay, or `undefined` when the pack is unknown or unavailable.
   */
  resolvePack(entry: CapabilityEntry): ResolvedPackOverlay | undefined
}

function isPinnedPackDigest(digest: string | undefined): digest is string {
  return digest !== undefined && PACK_SHA256_PIN.test(digest) && digest !== PLACEHOLDER_SHA256_PIN
}

function mergeOverlays(overlays: ReadonlyMap<string, ResolvedPackOverlay>): PresetOverlay {
  const list = [...overlays.values()]
  return {
    isolate: [...new Set(list.flatMap(item => item.isolate ?? []))],
    rows: list.flatMap(item => item.rows),
  }
}

/**
 * Build the installer for `pack` capability entries. Every pack install requires a non-placeholder `sha256:<64 hex>`
 * digest pin and `agent` scope, verifies the resolved overlay digest against the approved entry digest, and mounts
 * the pack rows on the requesting Agent's preset overlay only.
 * @param ports - lazy reads of `agentPresets` and pack overlay resolution.
 * @returns a {@link CapabilityInstaller} handling `kind: 'pack'`.
 */
export function createPackInstaller(ports: PackInstallerPorts): CapabilityInstaller {
  const mounted = new WeakMap<Agent, Map<string, ResolvedPackOverlay>>()
  let pending: Promise<unknown> = Promise.resolve()
  const serial = (work: () => Promise<InstalledPackage>): Promise<InstalledPackage> => {
    const run = pending.then(work)
    pending = run.catch(() => undefined)
    return run
  }
  return {
    kind: 'pack',
    preview(request): InstallPreview {
      const { entry, scope } = request
      if (!isPinnedPackDigest(entry.digest)) {
        throw installFailure('CAPABILITY_DIGEST_MISMATCH', {
          en: `Pack ${entry.name} does not carry a pinned non-placeholder sha256 digest; nothing was installed.`,
          zh: `领域包 ${entry.name} 未提供非占位的固定 sha256 摘要，未安装任何内容。`,
        })
      }
      if (scope !== 'agent') {
        throw installFailure('CAPABILITY_SCOPE_DENIED', {
          en: `Pack ${entry.name} installs into one Agent's preset only; request scope "agent".`,
          zh: `领域包 ${entry.name} 只能安装到单个智能体的预设中，请请求范围“agent”。`,
        })
      }
      if (ports.presets() === undefined) {
        throw installFailure('CAPABILITY_SCOPE_DENIED', {
          en: 'This deployment composes no agent presets, so a domain pack cannot be added to one Agent.',
          zh: '此部署没有智能体预设，无法将领域包添加到单个智能体。',
        })
      }
      const resolved = ports.resolvePack(entry)
      if (resolved === undefined) {
        throw installFailure('CAPABILITY_INSTALL_UNSUPPORTED', {
          en: `No pack overlay is registered for ${entry.name}; nothing was installed.`,
          zh: `未找到领域包 ${entry.name} 的覆盖配置，未安装任何内容。`,
        })
      }
      if (!isPinnedPackDigest(resolved.digest) || resolved.digest !== entry.digest) {
        throw installFailure('CAPABILITY_DIGEST_MISMATCH', {
          en: `Pack ${entry.name} overlay digest does not match the catalog pin ${entry.digest}; nothing was installed.`,
          zh: `领域包 ${entry.name} 的覆盖配置摘要与目录固定值 ${entry.digest} 不一致，未安装任何内容。`,
        })
      }
      return {
        changes: [
          `Verify domain pack ${entry.name}@${entry.version} against pinned digest ${entry.digest}.`,
          `Mount ${entry.name} overlay rows in the requesting Agent's preset composition only; sibling Agents remain unchanged.`,
        ],
      }
    },
    install: (request, signal) => serial(async () => {
      signal.throwIfAborted()
      const presets = ports.presets()
      if (presets === undefined) {
        throw installFailure('CAPABILITY_INSTALL_FAILED', {
          en: 'The agent preset registry is not available; nothing was installed.',
          zh: '智能体预设注册表不可用，未安装任何内容。',
        })
      }
      const { entry, agent } = request
      if (!isPinnedPackDigest(entry.digest)) {
        throw installFailure('CAPABILITY_DIGEST_MISMATCH', {
          en: `Pack ${entry.name} does not carry a pinned non-placeholder sha256 digest; nothing was installed.`,
          zh: `领域包 ${entry.name} 未提供非占位的固定 sha256 摘要，未安装任何内容。`,
        })
      }
      const previous = mounted.get(agent)
      if (previous?.has(entry.name) === true) {
        throw installFailure('CAPABILITY_ALREADY_INSTALLED', {
          en: `Pack ${entry.name} is already mounted in this Agent's preset.`,
          zh: `领域包 ${entry.name} 已挂载到该智能体的预设中。`,
        })
      }
      const resolved = ports.resolvePack(entry)
      if (resolved === undefined) {
        throw installFailure('CAPABILITY_INSTALL_FAILED', {
          en: `Pack ${entry.name} overlay is no longer available; nothing was installed.`,
          zh: `领域包 ${entry.name} 的覆盖配置已不可用，未安装任何内容。`,
        })
      }
      if (!isPinnedPackDigest(resolved.digest) || resolved.digest !== entry.digest) {
        throw installFailure('CAPABILITY_DIGEST_MISMATCH', {
          en: `Pack ${entry.name} overlay digest does not match the approved pin ${entry.digest}; nothing was mounted.`,
          zh: `领域包 ${entry.name} 的覆盖配置摘要与获批固定值 ${entry.digest} 不一致，未挂载任何内容。`,
        })
      }
      const next = new Map(previous)
      next.set(entry.name, resolved)
      try {
        await presets.overlay(agent.ctx, mergeOverlays(next), PACK_OVERLAY_LAYER)
      } catch (error: unknown) {
        signal.throwIfAborted()
        throw installFailure('CAPABILITY_INSTALL_FAILED', {
          en: `Pack ${entry.name} could not be mounted in this Agent's preset; no preset was changed.`,
          zh: `无法将领域包 ${entry.name} 挂载到该智能体的预设中，预设未发生更改。`,
        }, error)
      }
      if (signal.aborted) {
        const restored = previous === undefined ? undefined : mergeOverlays(previous)
        try {
          await presets.overlay(agent.ctx, restored, PACK_OVERLAY_LAYER)
        } catch (error: unknown) {
          throw installFailure('CAPABILITY_INSTALL_FAILED', {
            en: `Could not restore the previous preset state after cancelling ${entry.name}.`,
            zh: `取消安装 ${entry.name} 后无法恢复先前的预设状态。`,
          }, error)
        }
        throw signal.reason
      }
      mounted.set(agent, next)
      return { packageName: entry.name, version: entry.version }
    }),
  }
}
