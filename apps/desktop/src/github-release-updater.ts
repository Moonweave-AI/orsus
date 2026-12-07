/** Multi-platform GitHub Releases version detection, streaming download, SHA-256 verification, and installer handoff. */

import { spawn } from 'node:child_process'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { gt, prerelease, valid } from 'semver'
import { dshCachePath } from '@moonweaveai/orsus-home-paths'

/** Default GitHub repository hosting Orsus Desktop releases. */
export const DEFAULT_GITHUB_RELEASE_REPO = 'Moonweave-AI/orsus'

/** Default GitHub REST API origin. */
export const DEFAULT_GITHUB_API_BASE_URL = 'https://api.github.com'

/** Supported 6-platform release target identifiers. */
export type GitHubReleasePlatformTarget =
  | 'macos-arm64'
  | 'macos-x64'
  | 'windows-x64'
  | 'windows-arm64'
  | 'linux-x64'
  | 'linux-arm64'

/** Machine-readable failure codes for GitHub release update operations. */
export type GitHubReleaseErrorCode =
  | 'invalid-config'
  | 'unsupported-platform'
  | 'network-error'
  | 'invalid-response'
  | 'asset-not-found'
  | 'checksum-missing'
  | 'checksum-mismatch'
  | 'download-error'
  | 'install-error'

/** Structured error raised by GitHub release check, download, verification, or install steps. */
export class GitHubReleaseUpdateError extends Error {
  override readonly name = 'GitHubReleaseUpdateError'

  /**
   * @param code - Stable discriminant for failure handling and telemetry.
   * @param message - Diagnostic summary suitable for main-process logs and classification.
   * @param options - Optional underlying error cause.
   */
  constructor(
    readonly code: GitHubReleaseErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}

/** One downloadable asset attached to a GitHub release. */
export interface GitHubReleaseAsset {
  readonly name: string
  readonly downloadUrl: string
  readonly size: number
  readonly contentType?: string
}

/** Validated newer GitHub release matched to the current platform and architecture. */
export interface GitHubReleaseUpdate {
  readonly version: string
  readonly tagName: string
  readonly name: string
  readonly publishedAt: string
  readonly htmlUrl: string
  readonly prerelease: boolean
  readonly releaseNotes: string
  readonly notes: readonly string[]
  readonly platformTarget: GitHubReleasePlatformTarget
  readonly asset: GitHubReleaseAsset
  readonly checksumAsset?: GitHubReleaseAsset
}

/** Result of checking GitHub Releases against the installed application version. */
export type GitHubReleaseCheckResult =
  | { readonly available: false; readonly currentVersion: string }
  | { readonly available: true; readonly currentVersion: string; readonly release: GitHubReleaseUpdate }

/** Live streaming transfer progress reported while downloading an update asset. */
export interface GitHubReleaseDownloadProgress {
  readonly percent: number
  readonly bytesPerSecond: number
  readonly transferred: number
  readonly total: number
}

/** Verified local installer artifact ready for platform handoff. */
export interface DownloadedGitHubRelease {
  readonly version: string
  readonly filePath: string
  readonly sha256: string
  readonly bytes: number
  readonly assetName: string
  readonly platformTarget: GitHubReleasePlatformTarget
}

/** Configuration for {@link GitHubReleaseUpdater}. */
export interface GitHubReleaseUpdaterConfig {
  readonly repository: string
  readonly apiBaseUrl: string
  readonly downloadDir: string
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly requestTimeoutMs: number
  readonly downloadTimeoutMs: number
  readonly allowPrerelease?: boolean
  readonly fetchImpl?: typeof fetch
  readonly launchInstaller?: (artifact: DownloadedGitHubRelease) => Promise<void>
}

interface RawGitHubAsset {
  readonly name: string
  readonly browser_download_url: string
  readonly size: number
  readonly content_type?: string
}

interface RawGitHubRelease {
  readonly tag_name: string
  readonly name?: string | null
  readonly body?: string | null
  readonly draft?: boolean
  readonly prerelease?: boolean
  readonly published_at?: string | null
  readonly created_at?: string | null
  readonly html_url?: string
  readonly assets?: readonly RawGitHubAsset[]
}

const REPO_SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u
const SHA256_LINE_RE = /^([a-fA-F0-9]{64})\s+\*?(.+)$/u
const EXCLUDED_ASSET_EXT_RE = /\.(?:blockmap|sha256|sha512|sig|asc|yml|yaml|txt|json)$/iu
const CHECKSUM_FILE_RE = /^sha256sums(?:\.txt)?$/iu

/**
 * Normalize an optional `v`-prefixed tag or version string into a canonical semver string.
 * @param raw - Candidate version or release tag such as `v0.2.0` or `0.1.0-beta.2`.
 * @returns Valid canonical semver string, or `null` when invalid.
 */
export function normalizeSemver(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  return valid(trimmed.startsWith('v') || trimmed.startsWith('V') ? trimmed.slice(1) : trimmed)
}

/**
 * Parse a `owner/repo` slug or GitHub repository URL into a validated `owner/repo` string.
 * @param input - Repository slug or full `https://github.com/<owner>/<repo>` URL.
 * @returns Normalized `owner/repo` slug.
 */
export function resolveGitHubReleaseRepo(input: string = DEFAULT_GITHUB_RELEASE_REPO): string {
  const trimmed = input.trim()
  if (REPO_SLUG_RE.test(trimmed)) return trimmed
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (cause) {
    throw new GitHubReleaseUpdateError('invalid-config', `github release updater: invalid repository ${JSON.stringify(input)}`, { cause })
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new GitHubReleaseUpdateError('invalid-config', `github release updater: unsupported repository protocol ${parsed.protocol}`)
  }
  const slug = parsed.pathname.replace(/^\/+|\/+$/gu, '').replace(/\.git$/iu, '')
  if (!REPO_SLUG_RE.test(slug)) {
    throw new GitHubReleaseUpdateError('invalid-config', `github release updater: invalid repository path ${JSON.stringify(slug)}`)
  }
  return slug
}

/**
 * Resolve updater settings from environment variables, optional application manifest, and overrides.
 * @param env - Process environment mapping.
 * @param manifest - Optional parsed application `package.json` metadata.
 * @param overrides - Caller-supplied test or shell overrides.
 * @returns Validated updater configuration.
 */
export function resolveGitHubReleaseUpdaterConfig(
  env: NodeJS.ProcessEnv = process.env,
  manifest?: unknown,
  overrides: Partial<GitHubReleaseUpdaterConfig> = {},
): GitHubReleaseUpdaterConfig {
  const manifestRepo = typeof manifest === 'object' && manifest !== null && 'orsusDesktopGithubReleasesRepo' in manifest
    && typeof (manifest as Record<string, unknown>).orsusDesktopGithubReleasesRepo === 'string'
    ? (manifest as Record<string, unknown>).orsusDesktopGithubReleasesRepo as string
    : undefined
  const rawRepo = overrides.repository ?? env.ORSUS_DESKTOP_GITHUB_RELEASES_REPO ?? manifestRepo ?? DEFAULT_GITHUB_RELEASE_REPO
  const rawApiBase = overrides.apiBaseUrl ?? env.ORSUS_DESKTOP_GITHUB_API_BASE_URL ?? DEFAULT_GITHUB_API_BASE_URL
  let parsedBase: URL
  try {
    parsedBase = new URL(rawApiBase.trim())
  } catch (cause) {
    throw new GitHubReleaseUpdateError('invalid-config', `github release updater: invalid API base URL ${JSON.stringify(rawApiBase)}`, {
      cause,
    })
  }
  if (parsedBase.protocol !== 'https:' && parsedBase.protocol !== 'http:') {
    throw new GitHubReleaseUpdateError('invalid-config', `github release updater: unsupported API protocol ${parsedBase.protocol}`)
  }
  return {
    repository: resolveGitHubReleaseRepo(rawRepo),
    apiBaseUrl: parsedBase.href.replace(/\/+$/u, ''),
    downloadDir: overrides.downloadDir ?? dshCachePath('updates'),
    platform: overrides.platform ?? process.platform,
    arch: overrides.arch ?? process.arch,
    requestTimeoutMs: overrides.requestTimeoutMs ?? 30_000,
    downloadTimeoutMs: overrides.downloadTimeoutMs ?? 600_000,
    ...(overrides.allowPrerelease === undefined ? {} : { allowPrerelease: overrides.allowPrerelease }),
    ...(overrides.fetchImpl === undefined ? {} : { fetchImpl: overrides.fetchImpl }),
    ...(overrides.launchInstaller === undefined ? {} : { launchInstaller: overrides.launchInstaller }),
  }
}

/**
 * Map a Node.js platform and architecture pair to one of the 6 supported release target names.
 * @param platform - Node.js platform (`darwin`, `win32`, or `linux`).
 * @param arch - Node.js CPU architecture (`arm64` or `x64`).
 * @returns Canonical release target name.
 */
export function resolveGitHubPlatformTarget(platform: NodeJS.Platform, arch: string): GitHubReleasePlatformTarget {
  if (platform === 'darwin' && arch === 'arm64') return 'macos-arm64'
  if (platform === 'darwin' && arch === 'x64') return 'macos-x64'
  if (platform === 'win32' && arch === 'x64') return 'windows-x64'
  if (platform === 'win32' && arch === 'arm64') return 'windows-arm64'
  if (platform === 'linux' && arch === 'x64') return 'linux-x64'
  if (platform === 'linux' && arch === 'arm64') return 'linux-arm64'
  throw new GitHubReleaseUpdateError(
    'unsupported-platform',
    `github release updater: unsupported platform target ${platform}-${arch}`,
  )
}

interface TargetMatcher {
  readonly pattern: RegExp
  readonly extensions: readonly string[]
}

const TARGET_MATCHERS: Readonly<Record<GitHubReleasePlatformTarget, TargetMatcher>> = {
  'macos-arm64': {
    pattern: /(?:^|[^a-z0-9])(?:macos|mac|darwin)[._-](?:arm64|aarch64)(?:$|[^a-z0-9])/iu,
    extensions: ['.dmg', '.zip', '.pkg'],
  },
  'macos-x64': {
    pattern: /(?:^|[^a-z0-9])(?:macos|mac|darwin)[._-](?:x64|x86_64|amd64)(?:$|[^a-z0-9])/iu,
    extensions: ['.dmg', '.zip', '.pkg'],
  },
  'windows-x64': {
    pattern: /(?:^|[^a-z0-9])(?:windows|win|win32)[._-](?:x64|x86_64|amd64)(?:$|[^a-z0-9])/iu,
    extensions: ['.exe', '.msi', '.zip'],
  },
  'windows-arm64': {
    pattern: /(?:^|[^a-z0-9])(?:windows|win|win32)[._-](?:arm64|aarch64)(?:$|[^a-z0-9])/iu,
    extensions: ['.exe', '.msi', '.zip'],
  },
  'linux-x64': {
    pattern: /(?:^|[^a-z0-9])linux[._-](?:x64|amd64|x86_64)(?:$|[^a-z0-9])/iu,
    extensions: ['.appimage', '.deb', '.tar.gz', '.rpm'],
  },
  'linux-arm64': {
    pattern: /(?:^|[^a-z0-9])linux[._-](?:arm64|aarch64)(?:$|[^a-z0-9])/iu,
    extensions: ['.appimage', '.deb', '.tar.gz', '.rpm'],
  },
}

/**
 * Select the best-matching installer asset for a specific platform target.
 * Signed installers rank ahead of `-unsigned` artifacts, and primary installer
 * extensions rank ahead of archive fallbacks.
 * @param assets - Assets declared on the GitHub release.
 * @param target - Target platform and architecture.
 * @returns Matched installer asset, or `undefined` if none matches.
 */
export function selectPlatformReleaseAsset(
  assets: readonly GitHubReleaseAsset[],
  target: GitHubReleasePlatformTarget,
): GitHubReleaseAsset | undefined {
  const matcher = TARGET_MATCHERS[target]
  const scored: Array<{ readonly asset: GitHubReleaseAsset; readonly score: number }> = []
  for (const asset of assets) {
    const lower = asset.name.toLowerCase()
    if (EXCLUDED_ASSET_EXT_RE.test(lower) || CHECKSUM_FILE_RE.test(lower)) continue
    if (!matcher.pattern.test(asset.name)) continue
    const extIndex = matcher.extensions.findIndex(ext => lower.endsWith(ext))
    if (extIndex === -1) continue
    const unsignedPenalty = lower.includes('unsigned') ? 100 : 0
    scored.push({ asset, score: unsignedPenalty + extIndex })
  }
  scored.sort((left, right) => left.score - right.score || left.asset.name.localeCompare(right.asset.name))
  return scored[0]?.asset
}

/**
 * Parse a `SHA256SUMS.txt` file into a map keyed by exact entry name and basename.
 * @param contents - Raw text of `SHA256SUMS.txt`.
 * @returns Map from filename to lowercase 64-character hex SHA-256 digest.
 */
export function parseSha256Sums(contents: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const rawLine of contents.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const match = SHA256_LINE_RE.exec(line)
    if (match === null) continue
    const hash = match[1]
    const rawName = match[2]
    if (hash === undefined || rawName === undefined) continue
    const normalizedHash = hash.toLowerCase()
    const cleanName = rawName.trim().replace(/^\.\//u, '')
    if (cleanName === '') continue
    map.set(cleanName, normalizedHash)
    map.set(basename(cleanName), normalizedHash)
  }
  return map
}

/**
 * Compare two 64-character hexadecimal SHA-256 digests in constant time.
 * @param expectedHex - Expected digest from `SHA256SUMS.txt`.
 * @param actualHex - Digest computed over the downloaded bytes.
 * @returns true when both inputs are valid SHA-256 hex strings and equal.
 */
export function verifySha256Digest(expectedHex: string, actualHex: string): boolean {
  const hexRe = /^[a-f0-9]{64}$/iu
  if (!hexRe.test(expectedHex) || !hexRe.test(actualHex)) return false
  const left = Buffer.from(expectedHex.toLowerCase(), 'hex')
  const right = Buffer.from(actualHex.toLowerCase(), 'hex')
  return left.byteLength === right.byteLength && timingSafeEqual(left, right)
}

function parseNotes(body: string): readonly string[] {
  return body
    .slice(0, 12_000)
    .split(/\r?\n/u)
    .map(line => line.trim().replace(/^#{1,6}\s+/u, '').replace(/^[-*•]\s+/u, ''))
    .filter(Boolean)
}

function parseRawAsset(value: unknown): GitHubReleaseAsset | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.name !== 'string' || typeof record.browser_download_url !== 'string') return undefined
  const size = typeof record.size === 'number' && Number.isSafeInteger(record.size) && record.size >= 0 ? record.size : 0
  return {
    name: record.name,
    downloadUrl: record.browser_download_url,
    size,
    ...(typeof record.content_type === 'string' ? { contentType: record.content_type } : {}),
  }
}

function parseRawRelease(
  value: unknown,
  target: GitHubReleasePlatformTarget,
): GitHubReleaseUpdate | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Partial<RawGitHubRelease>
  if (raw.draft === true || typeof raw.tag_name !== 'string') return undefined
  const version = normalizeSemver(raw.tag_name)
  if (version === null) return undefined
  const assets = Array.isArray(raw.assets)
    ? raw.assets.map(parseRawAsset).filter((entry): entry is GitHubReleaseAsset => entry !== undefined)
    : []
  const matchedAsset = selectPlatformReleaseAsset(assets, target)
  if (matchedAsset === undefined) return undefined
  const checksumAsset = assets.find(asset => CHECKSUM_FILE_RE.test(asset.name))
  const releaseNotes = typeof raw.body === 'string' ? raw.body.slice(0, 12_000) : ''
  const publishedAt = typeof raw.published_at === 'string' && raw.published_at !== ''
    ? raw.published_at
    : typeof raw.created_at === 'string' ? raw.created_at : ''
  return {
    version,
    tagName: raw.tag_name,
    name: typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : raw.tag_name,
    publishedAt,
    htmlUrl: typeof raw.html_url === 'string' ? raw.html_url : '',
    prerelease: raw.prerelease === true || prerelease(version) !== null,
    releaseNotes,
    notes: parseNotes(releaseNotes),
    platformTarget: target,
    asset: matchedAsset,
    ...(checksumAsset === undefined ? {} : { checksumAsset }),
  }
}

function sanitizePathSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._+-]/gu, '_')
}

/**
 * Default platform installer handoff for downloaded GitHub Release assets.
 * On Linux AppImage builds running from `$APPIMAGE`, atomically replaces the
 * running AppImage and spawns the updated binary detached; otherwise opens the
 * installer artifact with the platform launcher.
 * @param artifact - SHA-256 verified downloaded artifact.
 * @returns Resolution once the platform installer handoff has started.
 */
export async function defaultLaunchGitHubInstaller(artifact: DownloadedGitHubRelease): Promise<void> {
  if (artifact.platformTarget.startsWith('linux-') && artifact.filePath.toLowerCase().endsWith('.appimage')) {
    await chmod(artifact.filePath, 0o755)
    const currentAppImage = process.env.APPIMAGE
    let targetExecutable = artifact.filePath
    if (currentAppImage !== undefined && currentAppImage !== '') {
      const stagedPath = `${currentAppImage}.update-${String(process.pid)}-${randomUUID()}`
      await copyFile(artifact.filePath, stagedPath)
      await chmod(stagedPath, 0o755)
      await rename(stagedPath, currentAppImage)
      targetExecutable = currentAppImage
    }
    const child = spawn(targetExecutable, [], { detached: true, stdio: 'ignore' })
    child.unref()
    return
  }
  const command = process.platform === 'darwin'
    ? { bin: 'open', args: [artifact.filePath] }
    : process.platform === 'win32'
      ? { bin: artifact.filePath, args: [] }
      : { bin: 'xdg-open', args: [artifact.filePath] }
  const child = spawn(command.bin, command.args, { detached: true, stdio: 'ignore' })
  child.unref()
}

/**
 * GitHub Releases updater supporting macOS, Windows, and Linux with prerelease
 * fallback, streaming download progress, exact SHA-256 verification against
 * `SHA256SUMS.txt`, and platform installer handoff.
 */
export class GitHubReleaseUpdater {
  private readonly fetchImpl: typeof fetch
  private readonly launchInstaller: (artifact: DownloadedGitHubRelease) => Promise<void>

  /**
   * @param config - Validated updater configuration.
   */
  constructor(readonly config: GitHubReleaseUpdaterConfig) {
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch
    this.launchInstaller = config.launchInstaller ?? defaultLaunchGitHubInstaller
  }

  /**
   * Check GitHub Releases for a newer semantic version matching the current platform.
   * Queries `/releases/latest` first; when the current version is a prerelease
   * (or `allowPrerelease` is true, or `/releases/latest` returns 404), falls back
   * to `/releases` so prerelease upgrades (`0.1.0-beta.1` -> `0.1.0-beta.2` or `0.2.0`)
   * resolve seamlessly.
   * @param currentVersion - Installed semantic version string.
   * @param options - Optional prerelease and cancellation settings.
   * @returns Whether a newer release with a matching platform asset is available.
   */
  async checkForUpdate(
    currentVersion: string,
    options: { readonly includePrerelease?: boolean; readonly signal?: AbortSignal } = {},
  ): Promise<GitHubReleaseCheckResult> {
    const normalizedCurrent = normalizeSemver(currentVersion)
    if (normalizedCurrent === null) {
      throw new GitHubReleaseUpdateError(
        'invalid-config',
        `github release updater: invalid current version ${JSON.stringify(currentVersion)}`,
      )
    }
    const target = resolveGitHubPlatformTarget(this.config.platform, this.config.arch)
    const includePrerelease = options.includePrerelease
      ?? this.config.allowPrerelease
      ?? (prerelease(normalizedCurrent) !== null)

    const candidates: GitHubReleaseUpdate[] = []
    const latestUrl = `${this.config.apiBaseUrl}/repos/${this.config.repository}/releases/latest`
    const latestResponse = await this.requestJson(latestUrl, normalizedCurrent, options.signal, true)
    if (latestResponse !== null) {
      const parsedLatest = parseRawRelease(latestResponse, target)
      if (parsedLatest !== undefined && (!parsedLatest.prerelease || includePrerelease)) {
        candidates.push(parsedLatest)
      }
    }

    if (includePrerelease || latestResponse === null) {
      const listUrl = `${this.config.apiBaseUrl}/repos/${this.config.repository}/releases?per_page=20`
      const listResponse = await this.requestJson(listUrl, normalizedCurrent, options.signal, false)
      if (Array.isArray(listResponse)) {
        for (const item of listResponse) {
          const parsed = parseRawRelease(item, target)
          if (parsed === undefined) continue
          if (parsed.prerelease && !includePrerelease) continue
          candidates.push(parsed)
        }
      }
    }

    let best: GitHubReleaseUpdate | undefined
    for (const candidate of candidates) {
      if (!gt(candidate.version, normalizedCurrent)) continue
      if (best === undefined || gt(candidate.version, best.version)) {
        best = candidate
      }
    }
    if (best === undefined) {
      return { available: false, currentVersion: normalizedCurrent }
    }
    return { available: true, currentVersion: normalizedCurrent, release: best }
  }

  /**
   * Stream-download a matched release asset and verify its exact SHA-256 hash
   * against `SHA256SUMS.txt`. Corrupted or mismatched files are deleted immediately.
   * @param release - Release returned by {@link checkForUpdate}.
   * @param onProgress - Optional streaming progress callback.
   * @param signal - Optional abort signal to cancel the download.
   * @returns Verified local artifact metadata and path.
   */
  async downloadUpdate(
    release: GitHubReleaseUpdate,
    onProgress?: (progress: GitHubReleaseDownloadProgress) => void,
    signal?: AbortSignal,
  ): Promise<DownloadedGitHubRelease> {
    if (release.checksumAsset === undefined) {
      throw new GitHubReleaseUpdateError(
        'checksum-missing',
        `ERR_UPDATER_CHECKSUM_MISMATCH: release ${release.version} does not publish SHA256SUMS.txt`,
      )
    }
    const sumsText = await this.fetchText(release.checksumAsset.downloadUrl, release.version, signal)
    const sums = parseSha256Sums(sumsText)
    const expectedSha256 = sums.get(release.asset.name) ?? sums.get(basename(release.asset.name))
    if (expectedSha256 === undefined) {
      throw new GitHubReleaseUpdateError(
        'checksum-missing',
        `ERR_UPDATER_CHECKSUM_MISMATCH: SHA256SUMS.txt has no checksum for ${release.asset.name}`,
      )
    }

    const versionDir = join(this.config.downloadDir, sanitizePathSegment(release.version))
    await mkdir(versionDir, { recursive: true, mode: 0o700 })
    const safeAssetName = basename(release.asset.name)
    const finalPath = join(versionDir, safeAssetName)
    const partPath = join(versionDir, `${safeAssetName}.part-${randomUUID()}`)

    const controller = new AbortController()
    const timeout = setTimeout(() => { controller.abort(new Error('ETIMEDOUT')) }, this.config.downloadTimeoutMs)
    const onExternalAbort = (): void => { controller.abort(signal?.reason) }
    signal?.addEventListener('abort', onExternalAbort, { once: true })

    let streamClosed = false
    const writer = createWriteStream(partPath, { mode: 0o600 })
    const closeWriter = async (abort: boolean): Promise<void> => {
      if (streamClosed) return
      streamClosed = true
      await new Promise<void>((resolve, reject) => {
        if (abort) {
          writer.destroy()
          resolve()
          return
        }
        writer.end((error?: Error | null) => {
          if (error !== undefined && error !== null) reject(error)
          else resolve()
        })
      })
    }

    try {
      const response = await this.fetchImpl(release.asset.downloadUrl, {
        headers: { 'User-Agent': `Orsus-Desktop/${release.version}` },
        redirect: 'follow',
        signal: controller.signal,
      })
      if (!response.ok || response.body === null) {
        throw new GitHubReleaseUpdateError(
          'download-error',
          `github release updater: asset download failed with HTTP ${String(response.status)}`,
        )
      }
      const headerLength = Number(response.headers.get('content-length'))
      const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : release.asset.size
      const hash = createHash('sha256')
      const reader = response.body.getReader()
      const startedAt = Date.now()
      let transferred = 0

      onProgress?.({ percent: 0, bytesPerSecond: 0, transferred: 0, total })

      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        const bytes = chunk.value
        hash.update(bytes)
        await new Promise<void>((resolve, reject) => {
          writer.write(bytes, (error?: Error | null) => {
            if (error !== undefined && error !== null) reject(error)
            else resolve()
          })
        })
        transferred += bytes.byteLength
        const elapsedSec = Math.max((Date.now() - startedAt) / 1_000, 0.001)
        const bytesPerSecond = Math.round(transferred / elapsedSec)
        const percent = total > 0 ? Math.min(100, Math.round((transferred / total) * 1000) / 10) : 0
        onProgress?.({ percent, bytesPerSecond, transferred, total })
      }

      await closeWriter(false)
      const actualSha256 = hash.digest('hex')
      if (!verifySha256Digest(expectedSha256, actualSha256)) {
        await rm(partPath, { force: true })
        await rm(finalPath, { force: true })
        throw new GitHubReleaseUpdateError(
          'checksum-mismatch',
          `ERR_UPDATER_CHECKSUM_MISMATCH: expected ${expectedSha256} for ${safeAssetName}, got ${actualSha256}`,
        )
      }

      await rename(partPath, finalPath)
      if (release.platformTarget.startsWith('linux-') && finalPath.toLowerCase().endsWith('.appimage')) {
        await chmod(finalPath, 0o755)
      }
      return {
        version: release.version,
        filePath: finalPath,
        sha256: actualSha256,
        bytes: transferred,
        assetName: safeAssetName,
        platformTarget: release.platformTarget,
      }
    } catch (error) {
      await closeWriter(true)
      await rm(partPath, { force: true }).catch(() => undefined)
      if (error instanceof GitHubReleaseUpdateError) throw error
      throw new GitHubReleaseUpdateError(
        'download-error',
        error instanceof Error ? error.message : String(error),
        { cause: error },
      )
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onExternalAbort)
    }
  }

  /**
   * Hand off a verified downloaded release artifact to the platform installer.
   * @param artifact - Verified local artifact from {@link downloadUpdate}.
   * @returns Resolution once installer handoff succeeds.
   */
  async installUpdate(artifact: DownloadedGitHubRelease): Promise<void> {
    try {
      await this.launchInstaller(artifact)
    } catch (error) {
      throw new GitHubReleaseUpdateError(
        'install-error',
        error instanceof Error ? error.message : String(error),
        { cause: error },
      )
    }
  }

  private async requestJson(
    url: string,
    currentVersion: string,
    signal: AbortSignal | undefined,
    allowNotFound: boolean,
  ): Promise<unknown> {
    const controller = new AbortController()
    const timeout = setTimeout(() => { controller.abort(new Error('ETIMEDOUT')) }, this.config.requestTimeoutMs)
    const onExternalAbort = (): void => { controller.abort(signal?.reason) }
    signal?.addEventListener('abort', onExternalAbort, { once: true })
    try {
      const response = await this.fetchImpl(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Orsus-Desktop/${currentVersion}`,
        },
        signal: controller.signal,
      })
      if (allowNotFound && response.status === 404) return null
      if (!response.ok) {
        throw new GitHubReleaseUpdateError(
          'network-error',
          `github release updater: API request failed with HTTP ${String(response.status)}`,
        )
      }
      const payload: unknown = await response.json()
      return payload
    } catch (error) {
      if (error instanceof GitHubReleaseUpdateError) throw error
      throw new GitHubReleaseUpdateError(
        'network-error',
        error instanceof Error ? error.message : String(error),
        { cause: error },
      )
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onExternalAbort)
    }
  }

  private async fetchText(url: string, version: string, signal: AbortSignal | undefined): Promise<string> {
    const controller = new AbortController()
    const timeout = setTimeout(() => { controller.abort(new Error('ETIMEDOUT')) }, this.config.requestTimeoutMs)
    const onExternalAbort = (): void => { controller.abort(signal?.reason) }
    signal?.addEventListener('abort', onExternalAbort, { once: true })
    try {
      const response = await this.fetchImpl(url, {
        headers: { 'User-Agent': `Orsus-Desktop/${version}` },
        redirect: 'follow',
        signal: controller.signal,
      })
      if (!response.ok) {
        throw new GitHubReleaseUpdateError(
          'network-error',
          `github release updater: SHA256SUMS fetch failed with HTTP ${String(response.status)}`,
        )
      }
      return await response.text()
    } catch (error) {
      if (error instanceof GitHubReleaseUpdateError) throw error
      throw new GitHubReleaseUpdateError(
        'network-error',
        error instanceof Error ? error.message : String(error),
        { cause: error },
      )
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onExternalAbort)
    }
  }
}
