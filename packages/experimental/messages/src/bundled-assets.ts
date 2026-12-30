/** Resolve signed Desktop resources against the launcher-owned installation anchor. */
import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ProfileContext } from '@moonweaveai/orsus-app-boot'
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

const DEFAULT_NATIVE_LIMITS = {
  timeoutMs: 10_000,
  maxInflight: 4,
  stopTimeoutMs: 10_000,
} as const

async function verifiedExecutable(
  executable: string,
  sha256: string,
  platform: NodeJS.Platform,
): Promise<BundledExecutable | undefined> {
  const metadata = await lstat(executable)
  if (!metadata.isFile() || (platform !== 'win32' && (metadata.mode & 0o111) === 0)) return undefined
  return createHash('sha256').update(await readFile(executable)).digest('hex') === sha256 ? { executable, sha256 } : undefined
}

async function hashLocalExecutable(
  executable: string,
  platform: NodeJS.Platform,
): Promise<BundledExecutable | undefined> {
  try {
    const metadata = await lstat(executable)
    if (!metadata.isFile() || (platform !== 'win32' && (metadata.mode & 0o111) === 0)) return undefined
    const sha256 = createHash('sha256').update(await readFile(executable)).digest('hex')
    return { executable, sha256 }
  } catch (error) {
    void error
    return undefined
  }
}

async function loadDevelopmentMessageAssets(platform: NodeJS.Platform): Promise<BundledMessageAssets | undefined> {
  const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const suffix = platform === 'win32' ? '.exe' : ''
  const releaseDir = join(packageRoot, 'service-rs', 'target', 'release')
  const [service, reader] = await Promise.all([
    hashLocalExecutable(join(releaseDir, `message-service${suffix}`), platform),
    hashLocalExecutable(join(releaseDir, `wechat-scan${suffix}`), platform),
  ])
  return service !== undefined && reader !== undefined ? { service, reader } : undefined
}

function packagedResourcesFromAnchor(installAnchor: string): string | undefined {
  const resolved = resolve(installAnchor)
  const segments = resolved.split(sep)
  const asarIndex = segments.findIndex(seg => seg === 'app.asar' || seg === 'app.asar.unpacked')
  if (asarIndex <= 0) return undefined
  const resources = resolved.slice(0, resolved.indexOf(`${sep}${segments[asarIndex]}${sep}`))
  if (resources === '' || !isAbsolute(resources)) return undefined
  const expectedAsar = join(resources, 'app.asar', 'orsus', 'node_modules', '@moonweaveai', 'orsus', 'package.json')
  const expectedUnpacked = join(resources, 'app.asar.unpacked', 'orsus', 'node_modules', '@moonweaveai', 'orsus', 'package.json')
  return resolved === expectedAsar || resolved === expectedUnpacked ? resources : undefined
}

/**
 * Resolve resources from the packaged Desktop installation on Windows, macOS, and Linux,
 * falling back to workspace-built native binaries when running an unpackaged development profile.
 * @param profile - launcher-owned name and dependency anchor.
 * @param host - current process executable, platform, architecture, and version markers.
 * @returns the verified bundle, or undefined when the release has no valid native message assets.
 */
export async function loadBundledMessageAssets(
  profile: Pick<ProfileContext, 'name' | 'installAnchor'> | undefined,
  host: Host,
): Promise<BundledMessageAssets | undefined> {
  if ((host.platform !== 'darwin' && host.platform !== 'win32' && host.platform !== 'linux')
    || (host.arch !== 'arm64' && host.arch !== 'x64')) return undefined
  if (profile?.name === 'desktop' && isAbsolute(profile.installAnchor)) {
    const resources = packagedResourcesFromAnchor(profile.installAnchor)
    if (resources !== undefined) {
      const directory = join(resources, 'runtime', 'messages')
      const suffix = host.platform === 'win32' ? '.exe' : ''
      try {
        const metadata = await lstat(join(directory, 'manifest.json'))
        if (metadata.isFile() && metadata.size <= 4096) {
          const manifest: unknown = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
          if (typeof manifest === 'object' && manifest !== null && !Array.isArray(manifest)
            && 'schemaVersion' in manifest && manifest.schemaVersion === 1 && 'platform' in manifest && manifest.platform === host.platform
            && 'arch' in manifest && manifest.arch === host.arch && 'serviceSha256' in manifest
            && typeof manifest.serviceSha256 === 'string' && /^[a-f0-9]{64}$/.test(manifest.serviceSha256)
            && 'readerSha256' in manifest && typeof manifest.readerSha256 === 'string' && /^[a-f0-9]{64}$/.test(manifest.readerSha256)) {
            const [service, reader] = await Promise.all([
              verifiedExecutable(join(directory, `message-service${suffix}`), manifest.serviceSha256, host.platform),
              verifiedExecutable(join(directory, `wechat-scan${suffix}`), manifest.readerSha256, host.platform),
            ])
            if (service && reader) return { service, reader }
          }
        }
      } catch (error) {
        void error
      }
      return undefined
    }
  }
  return loadDevelopmentMessageAssets(host.platform)
}

/**
 * Resolve paired blank executable selectors from trusted Desktop resources and fill blank home/native defaults.
 * @param config - accepted profile values, including explicit account grants and lifecycle budgets.
 * @param assets - verified assets belonging to the current Desktop installation.
 * @param defaultHome - optional profile-owned messages storage directory used when `config.home` is empty.
 * @returns runtime values with explicit selectors preserved and no persisted settings edits.
 */
export function resolveBundledMessageConfig(
  config: Config,
  assets: BundledMessageAssets | undefined,
  defaultHome?: string,
): Config {
  const home = config.home === '' && defaultHome !== undefined && defaultHome !== '' ? defaultHome : config.home
  if (assets === undefined) {
    return home === config.home ? config : Object.assign({}, config, { home })
  }
  const native = config.native === undefined
    ? { ...DEFAULT_NATIVE_LIMITS, ...assets.service }
    : config.native.executable === '' && config.native.sha256 === ''
      ? { ...config.native, ...assets.service }
      : config.native
  return Object.assign({}, config, {
    home,
    native,
    ...(config.wechatSources !== undefined && {
      wechatSources: config.wechatSources.map(source => source.readerExecutable === '' && source.readerSha256 === ''
        ? { ...source, readerExecutable: assets.reader.executable, readerSha256: assets.reader.sha256 }
        : source),
    }),
  })
}
