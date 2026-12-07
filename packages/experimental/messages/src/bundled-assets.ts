/** Resolve signed Desktop resources against the launcher-owned installation anchor. */
import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { ProfileContext } from '@moonweaveai/cantilune-app-boot'
import type { Config } from './index.ts'

interface BundledExecutable {
  readonly executable: string
  readonly sha256: string
}

/** Both approved binaries in one immutable Desktop release. */
export interface BundledMessageAssets {
  readonly service: BundledExecutable
  readonly reader: BundledExecutable
}

type Host = Pick<NodeJS.Process, 'arch' | 'platform' | 'execPath' | 'versions'>

async function verifiedExecutable(executable: string, sha256: string): Promise<BundledExecutable | undefined> {
  const metadata = await lstat(executable)
  if (!metadata.isFile() || (metadata.mode & 0o111) === 0) return undefined
  return createHash('sha256').update(await readFile(executable)).digest('hex') === sha256 ? { executable, sha256 } : undefined
}

/**
 * Resolve resources only from the actual packaged macOS Desktop installation.
 * @param profile - launcher-owned name and dependency anchor.
 * @param host - current process executable, platform, architecture, and version markers.
 * @returns the verified bundle, or undefined when the release has no valid native message assets.
 */
export async function loadBundledMessageAssets(
  profile: Pick<ProfileContext, 'name' | 'installAnchor'> | undefined,
  host: Host,
): Promise<BundledMessageAssets | undefined> {
  if (profile?.name !== 'desktop' || host.platform !== 'darwin' || !host.versions.electron
    || (host.arch !== 'arm64' && host.arch !== 'x64') || !isAbsolute(host.execPath) || !isAbsolute(profile.installAnchor)) return undefined
  const resources = resolve(dirname(host.execPath), '..', 'Resources')
  const anchor = join(resources, 'app.asar', 'dsh', 'node_modules', '@moonweaveai', 'dsh', 'package.json')
  if (resolve(profile.installAnchor) !== anchor) return undefined
  const directory = join(resources, 'runtime', 'messages')
  try {
    const metadata = await lstat(join(directory, 'manifest.json'))
    if (!metadata.isFile() || metadata.size > 4096) return undefined
    const manifest: unknown = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
    if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)
      || !('schemaVersion' in manifest) || manifest.schemaVersion !== 1 || !('platform' in manifest) || manifest.platform !== host.platform
      || !('arch' in manifest) || manifest.arch !== host.arch || !('serviceSha256' in manifest)
      || typeof manifest.serviceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.serviceSha256)
      || !('readerSha256' in manifest) || typeof manifest.readerSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.readerSha256)) return undefined
    const [service, reader] = await Promise.all([
      verifiedExecutable(join(directory, 'message-service'), manifest.serviceSha256),
      verifiedExecutable(join(directory, 'wechat-scan'), manifest.readerSha256),
    ])
    return service && reader ? { service, reader } : undefined
  } catch (error) {
    void error
    return undefined
  }
}

/**
 * Resolve paired blank executable selectors from trusted Desktop resources.
 * @param config - accepted profile values, including explicit account grants and lifecycle budgets.
 * @param assets - verified assets belonging to the current Desktop installation.
 * @returns runtime values with explicit selectors preserved and no persisted settings edits.
 */
export function resolveBundledMessageConfig(config: Config, assets: BundledMessageAssets | undefined): Config {
  if (assets === undefined) return config
  return Object.assign({}, config, {
    ...(config.native?.executable === '' && config.native.sha256 === '' && {
      native: { ...config.native, ...assets.service },
    }),
    ...(config.wechatSources !== undefined && {
      wechatSources: config.wechatSources.map(source => source.readerExecutable === '' && source.readerSha256 === ''
        ? { ...source, readerExecutable: assets.reader.executable, readerSha256: assets.reader.sha256 }
        : source),
    }),
  })
}
