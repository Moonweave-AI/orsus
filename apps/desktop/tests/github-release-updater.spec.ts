import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppUpdater } from 'electron-updater'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GitHubReleaseUpdateError,
  GitHubReleaseUpdater,
  applyDownloadedArtifact,
  normalizeSemver,
  parseSha256Sums,
  resolveGitHubPlatformTarget,
  resolveGitHubReleaseRepo,
  resolveGitHubReleaseUpdaterConfig,
  resolveMacOsAppBundlePath,
  selectPlatformReleaseAsset,
  verifySha256Digest,
  type DownloadedGitHubRelease,
  type GitHubReleaseAsset,
  type GitHubReleaseDownloadProgress,
} from '../src/github-release-updater.ts'
import type { DesktopUpdateState } from '../src/ipc.ts'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('electron-updater', () => ({
  default: { autoUpdater: { autoDownload: true, autoInstallOnAppQuit: true } },
}))

const { DesktopUpdateCoordinator } = await import('../src/update-coordinator.ts')

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orsus-gh-updater-'))
  tempDirs.push(dir)
  return dir
}

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function streamedResponse(chunks: readonly Buffer[], totalLength?: number): Response {
  const total = totalLength ?? chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-length': String(total) },
  })
}

const SIX_PLATFORM_ASSETS: readonly GitHubReleaseAsset[] = [
  { name: 'orsus-0.2.0-macos-arm64.dmg', downloadUrl: 'https://downloads.example/macos-arm64.dmg', size: 1000 },
  { name: 'orsus-0.2.0-macos-arm64.dmg.blockmap', downloadUrl: 'https://downloads.example/macos-arm64.blockmap', size: 10 },
  { name: 'orsus-0.2.0-macos-x64.dmg', downloadUrl: 'https://downloads.example/macos-x64.dmg', size: 1000 },
  { name: 'orsus-0.2.0-windows-x64.exe', downloadUrl: 'https://downloads.example/windows-x64.exe', size: 1000 },
  { name: 'orsus-0.2.0-windows-x64.zip', downloadUrl: 'https://downloads.example/windows-x64.zip', size: 1000 },
  { name: 'orsus-0.2.0-windows-arm64.exe', downloadUrl: 'https://downloads.example/windows-arm64.exe', size: 1000 },
  { name: 'orsus-0.2.0-linux-x64.AppImage', downloadUrl: 'https://downloads.example/linux-x64.AppImage', size: 1000 },
  { name: 'orsus-0.2.0-linux-x64.deb', downloadUrl: 'https://downloads.example/linux-x64.deb', size: 1000 },
  { name: 'orsus-0.2.0-linux-arm64.AppImage', downloadUrl: 'https://downloads.example/linux-arm64.AppImage', size: 1000 },
  { name: 'SHA256SUMS.txt', downloadUrl: 'https://downloads.example/SHA256SUMS.txt', size: 512 },
]

describe('github-release-updater helpers', () => {
  it('normalizes semver tags, repository slugs/URLs, and SHA256SUMS lines', () => {
    expect(normalizeSemver('v0.2.0')).toBe('0.2.0')
    expect(normalizeSemver('0.1.0-beta.2')).toBe('0.1.0-beta.2')
    expect(normalizeSemver('not-a-version')).toBeNull()

    expect(resolveGitHubReleaseRepo('Moonweave-AI/orsus')).toBe('Moonweave-AI/orsus')
    expect(resolveGitHubReleaseRepo('https://github.com/Moonweave-AI/orsus.git')).toBe('Moonweave-AI/orsus')
    expect(() => resolveGitHubReleaseRepo('ftp://github.com/Moonweave-AI/orsus')).toThrow(GitHubReleaseUpdateError)

    const digest = sha256('payload')
    const sumsText = [
      '# comment',
      `${digest}  ./dist/orsus-0.2.0-linux-x64.AppImage`,
      `${digest.toUpperCase()} *orsus-0.2.0-macos-arm64.dmg`,
    ].join('\n')
    const sums = parseSha256Sums(sumsText)
    expect(sums.get('orsus-0.2.0-linux-x64.AppImage')).toBe(digest)
    expect(sums.get('orsus-0.2.0-macos-arm64.dmg')).toBe(digest)
    expect(verifySha256Digest(digest, digest.toUpperCase())).toBe(true)
    expect(verifySha256Digest(digest, '0'.repeat(64))).toBe(false)
    expect(verifySha256Digest('short', digest)).toBe(false)
  })

  it.each([
    ['darwin', 'arm64', 'macos-arm64', 'orsus-0.2.0-macos-arm64.dmg'],
    ['darwin', 'x64', 'macos-x64', 'orsus-0.2.0-macos-x64.dmg'],
    ['win32', 'x64', 'windows-x64', 'orsus-0.2.0-windows-x64.exe'],
    ['win32', 'arm64', 'windows-arm64', 'orsus-0.2.0-windows-arm64.exe'],
    ['linux', 'x64', 'linux-x64', 'orsus-0.2.0-linux-x64.AppImage'],
    ['linux', 'arm64', 'linux-arm64', 'orsus-0.2.0-linux-arm64.AppImage'],
  ] as const)('matches %s/%s -> %s asset %s', (platform, arch, target, expectedAsset) => {
    expect(resolveGitHubPlatformTarget(platform, arch)).toBe(target)
    expect(selectPlatformReleaseAsset(SIX_PLATFORM_ASSETS, target)?.name).toBe(expectedAsset)
  })

  it('prefers signed installers over unsigned artifacts and rejects unsupported platforms', () => {
    const matched = selectPlatformReleaseAsset([
      { name: 'orsus-0.2.0-mac-arm64-unsigned.dmg', downloadUrl: 'https://example/unsigned.dmg', size: 10 },
      { name: 'orsus-0.2.0-mac-arm64.dmg', downloadUrl: 'https://example/signed.dmg', size: 10 },
    ], 'macos-arm64')
    expect(matched?.name).toBe('orsus-0.2.0-mac-arm64.dmg')
    expect(() => resolveGitHubPlatformTarget('freebsd', 'x64')).toThrow(GitHubReleaseUpdateError)
  })
})

describe('GitHubReleaseUpdater check, streaming download, and SHA-256 verification', () => {
  it('supports prerelease fallback (0.1.0-beta.1 -> 0.1.0-beta.2 and 0.1.0-beta.1 -> 0.2.0)', async () => {
    const dir = await makeTempDir()
    const rawAssets = SIX_PLATFORM_ASSETS.map(asset => ({
      name: asset.name.replace('0.2.0', '0.1.0-beta.2'),
      browser_download_url: asset.downloadUrl,
      size: asset.size,
    }))
    const fetchBeta = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('/releases/latest')) return new Response('Not Found', { status: 404 })
      if (url.includes('/releases?per_page=')) {
        return Response.json([
          {
            tag_name: 'v0.1.0-beta.2',
            name: 'Orsus 0.1.0-beta.2',
            body: '- Streaming updates\n- Atomic backup',
            prerelease: true,
            published_at: '2026-12-07T10:00:00Z',
            html_url: 'https://github.com/Moonweave-AI/orsus/releases/tag/v0.1.0-beta.2',
            assets: rawAssets,
          },
        ])
      }
      throw new Error(`unexpected URL ${url}`)
    }) as typeof fetch

    const updater = new GitHubReleaseUpdater(resolveGitHubReleaseUpdaterConfig({}, undefined, {
      downloadDir: dir,
      platform: 'linux',
      arch: 'x64',
      fetchImpl: fetchBeta,
    }))
    const betaCheck = await updater.checkForUpdate('0.1.0-beta.1')
    expect(betaCheck.available).toBe(true)
    if (betaCheck.available) {
      expect(betaCheck.release.version).toBe('0.1.0-beta.2')
      expect(betaCheck.release.platformTarget).toBe('linux-x64')
      expect(betaCheck.release.notes).toEqual(['Streaming updates', 'Atomic backup'])
      expect(betaCheck.release.publishedAt).toBe('2026-12-07T10:00:00Z')
    }

    const fetchStable = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('/releases/latest')) {
        return Response.json({
          tag_name: 'v0.2.0',
          name: 'Orsus 0.2.0',
          body: '## Highlights\n- General availability',
          prerelease: false,
          published_at: '2026-12-08T10:00:00Z',
          html_url: 'https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0',
          assets: SIX_PLATFORM_ASSETS.map(asset => ({
            name: asset.name,
            browser_download_url: asset.downloadUrl,
            size: asset.size,
          })),
        })
      }
      if (url.includes('/releases?per_page=')) {
        return Response.json([
          {
            tag_name: 'v0.1.0-beta.2',
            prerelease: true,
            published_at: '2026-12-07T10:00:00Z',
            assets: rawAssets,
          },
        ])
      }
      throw new Error(`unexpected URL ${url}`)
    }) as typeof fetch

    const stableUpdater = new GitHubReleaseUpdater(resolveGitHubReleaseUpdaterConfig({}, undefined, {
      downloadDir: dir,
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: fetchStable,
    }))
    const stableCheck = await stableUpdater.checkForUpdate('0.1.0-beta.1')
    expect(stableCheck.available).toBe(true)
    if (stableCheck.available) {
      expect(stableCheck.release.version).toBe('0.2.0')
      expect(stableCheck.release.asset.name).toBe('orsus-0.2.0-macos-arm64.dmg')
    }
    const upToDate = await stableUpdater.checkForUpdate('0.2.0')
    expect(upToDate.available).toBe(false)
  })

  it('streams download progress and verifies exact SHA-256 match', async () => {
    const dir = await makeTempDir()
    const chunk1 = Buffer.from('orsus-binary-part-1-')
    const chunk2 = Buffer.from('orsus-binary-part-2')
    const fullBody = Buffer.concat([chunk1, chunk2])
    const expectedHash = sha256(fullBody)

    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${expectedHash}  orsus-0.2.0-linux-x64.AppImage\n`, { status: 200 })
      }
      if (url.endsWith('linux-x64.AppImage')) {
        return streamedResponse([chunk1, chunk2], fullBody.byteLength)
      }
      return Response.json({
        tag_name: 'v0.2.0',
        published_at: '2026-12-08T00:00:00Z',
        html_url: 'https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0',
        assets: SIX_PLATFORM_ASSETS.map(asset => ({
          name: asset.name,
          browser_download_url: asset.downloadUrl,
          size: asset.name.endsWith('AppImage') ? fullBody.byteLength : asset.size,
        })),
      })
    }) as typeof fetch

    const updater = new GitHubReleaseUpdater(resolveGitHubReleaseUpdaterConfig({}, undefined, {
      downloadDir: dir,
      platform: 'linux',
      arch: 'x64',
      fetchImpl,
    }))
    const check = await updater.checkForUpdate('0.1.0')
    expect(check.available).toBe(true)
    if (!check.available) throw new Error('expected update')

    const progressEvents: GitHubReleaseDownloadProgress[] = []
    const artifact = await updater.downloadUpdate(check.release, (progress) => {
      progressEvents.push(progress)
    })

    expect(artifact.sha256).toBe(expectedHash)
    expect(artifact.bytes).toBe(fullBody.byteLength)
    expect(await readFile(artifact.filePath)).toEqual(fullBody)
    expect(progressEvents[0]?.percent).toBe(0)
    expect(progressEvents.at(-1)?.percent).toBe(100)
    expect(progressEvents.at(-1)?.transferred).toBe(fullBody.byteLength)
    expect(progressEvents.at(-1)?.total).toBe(fullBody.byteLength)
  })

  it('rejects SHA-256 mismatch and immediately deletes the corrupted file', async () => {
    const dir = await makeTempDir()
    const corruptedBody = Buffer.from('tampered-installer-bytes')
    const expectedHash = sha256('authentic-installer-bytes')

    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${expectedHash}  orsus-0.2.0-windows-x64.exe\n`, { status: 200 })
      }
      if (url.endsWith('windows-x64.exe')) {
        return streamedResponse([corruptedBody], corruptedBody.byteLength)
      }
      return Response.json({
        tag_name: 'v0.2.0',
        published_at: '2026-12-08T00:00:00Z',
        assets: SIX_PLATFORM_ASSETS.map(asset => ({
          name: asset.name,
          browser_download_url: asset.downloadUrl,
          size: corruptedBody.byteLength,
        })),
      })
    }) as typeof fetch

    const updater = new GitHubReleaseUpdater(resolveGitHubReleaseUpdaterConfig({}, undefined, {
      downloadDir: dir,
      platform: 'win32',
      arch: 'x64',
      fetchImpl,
    }))
    const check = await updater.checkForUpdate('0.1.0')
    expect(check.available).toBe(true)
    if (!check.available) throw new Error('expected update')

    await expect(updater.downloadUpdate(check.release)).rejects.toMatchObject({
      name: 'GitHubReleaseUpdateError',
      code: 'checksum-mismatch',
    })
    const versionDir = join(dir, '0.2.0')
    expect(existsSync(join(versionDir, 'orsus-0.2.0-windows-x64.exe'))).toBe(false)
    expect(await readdir(versionDir)).toEqual([])
  })

  it('integrates with DesktopUpdateCoordinator for Linux/unsigned fallback and one-click updateAndRestart', async () => {
    const dir = await makeTempDir()
    const payload = Buffer.from('linux-appimage-v0.2.0')
    const expectedHash = sha256(payload)
    const installedArtifacts: DownloadedGitHubRelease[] = []

    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${expectedHash}  orsus-0.2.0-linux-x64.AppImage\n`, { status: 200 })
      }
      if (url.endsWith('linux-x64.AppImage')) {
        return streamedResponse([payload], payload.byteLength)
      }
      return Response.json({
        tag_name: 'v0.2.0',
        body: '- Linux auto-update enabled',
        published_at: '2026-12-08T00:00:00Z',
        html_url: 'https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0',
        assets: SIX_PLATFORM_ASSETS.map(asset => ({
          name: asset.name,
          browser_download_url: asset.downloadUrl,
          size: payload.byteLength,
        })),
      })
    }) as typeof fetch

    const githubUpdater = new GitHubReleaseUpdater(resolveGitHubReleaseUpdaterConfig({}, undefined, {
      downloadDir: dir,
      platform: 'linux',
      arch: 'x64',
      fetchImpl,
      launchInstaller: async (artifact) => { installedArtifacts.push(artifact) },
    }))
    const events = new EventEmitter()
    const updater: AppUpdater = Object.assign(events, {
      checkForUpdates: vi.fn(),
      downloadUpdate: vi.fn(),
      quitAndInstall: vi.fn(),
    }) as never
    const states: DesktopUpdateState[] = []
    const beforeRestart = vi.fn(async () => true)
    const coordinator = new DesktopUpdateCoordinator(
      (state) => { states.push(state); return state },
      beforeRestart,
      updater,
      () => false,
      () => '0.1.0-beta.1',
      undefined,
      'nightly',
      githubUpdater,
    )

    try {
      const result = await coordinator.updateAndRestart()
      expect(result.phase).toBe('installing')
      expect(result.version).toBe('0.2.0')
      expect(beforeRestart).toHaveBeenCalledExactlyOnceWith({ oneClick: true })
      expect(installedArtifacts).toHaveLength(1)
      expect(installedArtifacts[0]?.sha256).toBe(expectedHash)
      expect(states.map(state => state.phase)).toContain('available')
      expect(states.map(state => state.phase)).toContain('downloading')
      expect(states.map(state => state.phase)).toContain('ready')
      expect(states.map(state => state.phase)).toContain('installing')
    } finally {
      coordinator.dispose()
    }
  })

  it('enables Linux auto-update publishing in electron-builder-config without blocking open-source builds', () => {
    const githubLinux = createElectronBuilderConfig({
      ORSUS_DESKTOP_APP_ID: 'com.example.linux',
      ORSUS_DESKTOP_TARGET_PLATFORM: 'linux',
      ORSUS_DESKTOP_TARGET_ARCH: 'x64',
    }, 'linux', 'x64')
    expect(githubLinux.extraMetadata.orsusDesktopGithubReleasesRepo).toBe('Moonweave-AI/orsus')
    expect(githubLinux.publish).toEqual([{ provider: 'github', owner: 'Moonweave-AI', repo: 'orsus' }])

    const genericLinux = createElectronBuilderConfig({
      ORSUS_DESKTOP_APP_ID: 'com.example.linux',
      ORSUS_DESKTOP_TARGET_PLATFORM: 'linux',
      ORSUS_DESKTOP_TARGET_ARCH: 'arm64',
      DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com',
      DOWNLOAD_TEST_RELEASE_ID: '0123456789abcdef0123456789abcdef',
    }, 'linux', 'arm64')
    expect(genericLinux.publish).toEqual([{
      provider: 'generic',
      url: 'https://updates.example.com/orsus-desk/0123456789abcdef0123456789abcdef/feeds/linux-arm64/',
      channel: 'nightly',
    }])
  })

  it('applies macOS .dmg and .zip updates with detached atomic swap and falls back cleanly when unwritable', async () => {
    const dir = await makeTempDir()
    expect(resolveMacOsAppBundlePath('/Applications/Orsus.app/Contents/MacOS/Orsus')).toBe('/Applications/Orsus.app')
    expect(resolveMacOsAppBundlePath('/Volumes/Orsus/Orsus.app/Contents/MacOS/Orsus')).toBeUndefined()
    expect(resolveMacOsAppBundlePath('/private/var/folders/AppTranslocation/abc/Orsus.app/Contents/MacOS/Orsus')).toBeUndefined()

    const unref = vi.fn()
    const spawnImpl = vi.fn(() => ({ unref })) as never
    const dmgArtifact: DownloadedGitHubRelease = {
      version: '0.2.0',
      filePath: join(dir, 'orsus-0.2.0-macos-arm64.dmg'),
      sha256: 'a'.repeat(64),
      bytes: 1024,
      assetName: 'orsus-0.2.0-macos-arm64.dmg',
      platformTarget: 'macos-arm64',
    }

    const dmgResult = await applyDownloadedArtifact(dmgArtifact, {
      platform: 'darwin',
      execPath: '/Applications/Orsus.app/Contents/MacOS/Orsus',
      pid: 4242,
      tempDir: dir,
      checkWritable: async () => true,
      spawnImpl,
    })
    expect(dmgResult.mode).toBe('macos-app-replace')
    expect(dmgResult.targetPath).toBe('/Applications/Orsus.app')
    expect(dmgResult.scriptPath).toBeDefined()
    const dmgScript = await readFile(dmgResult.scriptPath!, 'utf8')
    expect(dmgScript).toContain('OLD_PID=4242')
    expect(dmgScript).toContain('hdiutil attach "$ARTIFACT" -nobrowse -quiet -mountpoint "$MOUNT_DIR"')
    expect(dmgScript).toContain('open -a "$TARGET_APP"')
    expect(spawnImpl).toHaveBeenCalledWith('/bin/sh', [dmgResult.scriptPath], { detached: true, stdio: 'ignore' })
    expect(unref).toHaveBeenCalledOnce()

    const zipArtifact: DownloadedGitHubRelease = {
      ...dmgArtifact,
      filePath: join(dir, 'orsus-0.2.0-macos-arm64.zip'),
      assetName: 'orsus-0.2.0-macos-arm64.zip',
    }
    const zipResult = await applyDownloadedArtifact(zipArtifact, {
      platform: 'darwin',
      execPath: '/Applications/Orsus.app/Contents/MacOS/Orsus',
      pid: 4243,
      tempDir: dir,
      checkWritable: async () => true,
      spawnImpl,
    })
    expect(zipResult.mode).toBe('macos-app-replace')
    const zipScript = await readFile(zipResult.scriptPath!, 'utf8')
    expect(zipScript).toContain('ditto -xk "$ARTIFACT" "$STAGE_DIR"')
    expect(zipScript).toContain('open -a "$TARGET_APP"')

    const openFallback = vi.fn(async () => undefined)
    const fallbackResult = await applyDownloadedArtifact(dmgArtifact, {
      platform: 'darwin',
      execPath: '/Applications/Orsus.app/Contents/MacOS/Orsus',
      pid: 4244,
      tempDir: dir,
      checkWritable: async () => false,
      openFallback,
      spawnImpl,
    })
    expect(fallbackResult.mode).toBe('fallback-open')
    expect(openFallback).toHaveBeenCalledExactlyOnceWith(dmgArtifact.filePath)
  })

  it('applies Windows NSIS .exe silently when writable and falls back when elevation is required', async () => {
    const dir = await makeTempDir()
    const unref = vi.fn()
    const spawnImpl = vi.fn(() => ({ unref })) as never
    const exeArtifact: DownloadedGitHubRelease = {
      version: '0.2.0',
      filePath: 'C:\\Users\\Alice\\AppData\\Local\\Temp\\orsus-0.2.0-windows-x64.exe',
      sha256: 'b'.repeat(64),
      bytes: 2048,
      assetName: 'orsus-0.2.0-windows-x64.exe',
      platformTarget: 'windows-x64',
    }

    const silentResult = await applyDownloadedArtifact(exeArtifact, {
      platform: 'win32',
      execPath: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Orsus\\Orsus.exe',
      pid: 5150,
      env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      tempDir: dir,
      checkWritable: async () => true,
      spawnImpl,
    })
    expect(silentResult.mode).toBe('windows-silent-nsis')
    expect(silentResult.scriptPath).toBeDefined()
    const winScript = await readFile(silentResult.scriptPath!, 'utf8')
    expect(winScript).toContain('set "OLD_PID=5150"')
    expect(winScript).toContain('/S')
    expect(winScript).toContain('--updated')
    expect(spawnImpl).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\cmd.exe',
      ['/d', '/c', silentResult.scriptPath],
      { detached: true, stdio: 'ignore', windowsHide: true },
    )
    expect(unref).toHaveBeenCalledOnce()

    const openFallback = vi.fn(async () => undefined)
    const elevatedResult = await applyDownloadedArtifact(exeArtifact, {
      platform: 'win32',
      execPath: 'C:\\Program Files\\Orsus\\Orsus.exe',
      pid: 5151,
      tempDir: dir,
      checkWritable: async () => false,
      openFallback,
      spawnImpl,
    })
    expect(elevatedResult.mode).toBe('fallback-open')
    expect(openFallback).toHaveBeenCalledExactlyOnceWith(exeArtifact.filePath)
  })

  it('keeps Linux AppImage atomic swap and detached relaunch', async () => {
    const dir = await makeTempDir()
    const currentAppImage = join(dir, 'Orsus.AppImage')
    const downloadedAppImage = join(dir, 'orsus-0.2.0-linux-x64.AppImage')
    await writeFile(currentAppImage, 'old-appimage')
    await writeFile(downloadedAppImage, 'new-appimage')

    const unref = vi.fn()
    const spawnImpl = vi.fn(() => ({ unref })) as never
    const result = await applyDownloadedArtifact({
      version: '0.2.0',
      filePath: downloadedAppImage,
      sha256: 'c'.repeat(64),
      bytes: 12,
      assetName: 'orsus-0.2.0-linux-x64.AppImage',
      platformTarget: 'linux-x64',
    }, {
      platform: 'linux',
      env: { APPIMAGE: currentAppImage },
      pid: 6161,
      spawnImpl,
    })
    expect(result).toEqual({ mode: 'linux-appimage-swap', targetPath: currentAppImage })
    expect(await readFile(currentAppImage, 'utf8')).toBe('new-appimage')
    expect(spawnImpl).toHaveBeenCalledWith(currentAppImage, [], { detached: true, stdio: 'ignore' })
    expect(unref).toHaveBeenCalledOnce()
  })
})
