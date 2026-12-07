/** User-authorized downloads, GitHub Releases SHA-256 fallback, and one-click installation of one Desktop release. */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import electronUpdater, { type AppUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater'
import { gt, prerelease, valid } from 'semver'
import type { DesktopUpdateState } from './ipc.ts'
import { DesktopUpdateHttpExecutor } from './update-http-executor.ts'
import { DesktopUpdatePreparationError } from './update-error.ts'
import {
  GitHubReleaseUpdateError,
  type DownloadedGitHubRelease,
  type GitHubReleaseUpdate,
  type GitHubReleaseUpdater,
} from './github-release-updater.ts'

const { autoUpdater } = electronUpdater

/** Options forwarded to `beforeRestart` when preparing to install an update. */
export interface DesktopUpdateRestartOptions {
  /** True when initiated by one-click update-and-restart to skip redundant confirmation modals. */
  readonly oneClick?: boolean
}

type ReleaseMetadata = Pick<DesktopUpdateState, 'notes' | 'size' | 'publishedAt' | 'releaseUrl' | 'source'>

/** Owns one updater target until its download, verification, and installation settle. */
export class DesktopUpdateCoordinator {
  private current: DesktopUpdateState = { phase: 'idle' }
  private candidate: string | undefined
  private candidateSource: 'electron-updater' | 'github-release' | undefined
  private githubRelease: GitHubReleaseUpdate | undefined
  private githubDownloaded: DownloadedGitHubRelease | undefined
  private release: ReleaseMetadata = {}
  private downloaded = false
  private disposed = false
  private checkOperation: Promise<DesktopUpdateState> | undefined
  private downloadOperation: Promise<DesktopUpdateState> | undefined
  private installOperation: Promise<DesktopUpdateState> | undefined
  private oneClickOperation: Promise<DesktopUpdateState> | undefined

  private readonly onProgress = (progress: ProgressInfo): void => {
    if (this.downloadOperation === undefined || this.downloaded || this.candidateSource !== 'electron-updater') return
    const percent = Math.min(100, Math.max(0, progress.percent))
    const bytesPerSecond = Number.isFinite(progress.bytesPerSecond) ? Math.round(progress.bytesPerSecond) : undefined
    const transferred = Number.isFinite(progress.transferred) ? progress.transferred : undefined
    const total = Number.isFinite(progress.total) ? progress.total : undefined
    this.setState({
      phase: percent >= 100 ? 'verifying' : 'downloading',
      ...this.target(),
      percent,
      ...(bytesPerSecond === undefined ? {} : { bytesPerSecond }),
      ...(transferred === undefined ? {} : { transferred }),
      ...(total === undefined ? {} : { total }),
    })
  }

  private readonly onDownloaded = (info: UpdateInfo): void => {
    if (this.downloadOperation === undefined || this.candidateSource !== 'electron-updater' || info.version !== this.candidate) return
    this.downloaded = true
  }

  private readonly onError = (error: Error): void => {
    // Check/download promises own their failures. Installation can fail after quitAndInstall returns.
    if (this.current.phase === 'installing') {
      this.setState(this.failure(error, 'install'))
    }
  }

  /**
   * @param publish - Receives observable states for every Desktop window.
   * @param beforeRestart - Completes task authorization, pre-update backup, admission locking, and Host shutdown.
   * @param updater - Process-owned Electron updater, replaceable at the network/platform test boundary.
   * @param enabled - Whether this process has a packaged electron-updater feed (`app-update.yml`).
   * @param currentVersion - Actual installed application version.
   * @param channel - Installed package channel; omitted test/local callers retain nightly.
   * @param downloadResult - Once per completed download attempt, including platform preparation failures.
   * @param githubUpdater - Optional multi-platform GitHub Releases SHA-256 updater fallback (Linux/unsigned builds).
   */
  constructor(
    private readonly publish: (state: DesktopUpdateState) => DesktopUpdateState,
    private readonly beforeRestart: (options?: DesktopUpdateRestartOptions) => Promise<boolean>,
    private readonly updater: AppUpdater = autoUpdater,
    private readonly enabled: () => boolean = () => app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml')),
    private readonly currentVersion: () => string = () => app.getVersion(),
    private readonly downloadResult?: (success: boolean, reason?: string) => void,
    private readonly channel: 'nightly' | 'latest' = 'nightly',
    private readonly githubUpdater?: GitHubReleaseUpdater,
  ) {
    if (updater === autoUpdater) {
      // electron-updater omits this internal transport property from its public declarations.
      // Real-Electron qualification exercises the pinned dependency integration.
      const transportOwner = updater as AppUpdater & { httpExecutor: DesktopUpdateHttpExecutor }
      transportOwner.httpExecutor = new DesktopUpdateHttpExecutor(
        Number(process.env.ORSUS_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS ?? 60_000),
        (authInfo, callback) => { updater.emit('login', authInfo, callback) },
      )
    }
    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    this.updater.channel = channel
    this.updater.allowPrerelease = channel === 'nightly'
    // Selecting a channel can enable downgrade in electron-updater.
    this.updater.allowDowngrade = false
    this.updater.on('download-progress', this.onProgress)
    this.updater.on('update-downloaded', this.onDownloaded)
    this.updater.on('error', this.onError)
  }

  /** Latest observable state; complete download identity remains main-process-owned. */
  get state(): DesktopUpdateState { return this.current }

  /**
   * Check metadata without downloading, joining any current check.
   * @param manual - Whether a failed check must remain visible in the status indicator.
   * @returns The check result, including a silent automatic failure when applicable.
   */
  async check(manual = false): Promise<DesktopUpdateState> {
    this.assertLive()
    if (this.downloadOperation !== undefined || this.installOperation !== undefined || this.downloaded) return this.current
    if (!manual && this.current.phase === 'error' && this.current.failedOperation === 'download') return this.current
    this.checkOperation ??= Promise.resolve().then(() => this.doCheck())
      .finally(() => { this.checkOperation = undefined })
    const result = await this.checkOperation
    if (manual && result.phase === 'error') this.setState(result)
    return result
  }

  /**
   * Download and verify the checked release artifact without restarting.
   * @param version - Version shown in the user's download confirmation.
   * @returns Download readiness or failure, without authorizing installation.
   */
  async download(version: string): Promise<DesktopUpdateState> {
    this.assertLive()
    if (this.downloaded || this.installOperation !== undefined) return this.current
    this.downloadOperation ??= Promise.resolve().then(async () => {
      await this.checkOperation
      this.assertLive()
      if (this.candidate === undefined) throw new Error('desktop update: no checked update is available')
      if (version !== this.candidate) throw new Error('desktop update: download confirmation is stale')
      this.setState({ phase: 'downloading', ...this.target(), percent: 0 })
      try {
        if (this.candidateSource === 'github-release') {
          if (this.githubUpdater === undefined || this.githubRelease === undefined) {
            throw new Error('desktop update: GitHub release candidate is unavailable')
          }
          const artifact = await this.githubUpdater.downloadUpdate(this.githubRelease, (progress) => {
            if (this.disposed || this.downloaded) return
            this.setState({
              phase: progress.percent >= 100 ? 'verifying' : 'downloading',
              ...this.target(),
              percent: progress.percent,
              bytesPerSecond: progress.bytesPerSecond,
              transferred: progress.transferred,
              total: progress.total,
            })
          })
          this.githubDownloaded = artifact
          this.downloaded = true
          this.downloadResult?.(true)
          return this.setState({ phase: 'ready', ...this.target() })
        }
        await this.updater.downloadUpdate()
        if (!this.downloaded) throw new Error('desktop update: platform preparation did not report readiness')
        this.downloadResult?.(true)
        return this.setState({ phase: 'ready', ...this.target() })
      } catch (error) {
        this.downloaded = false
        this.githubDownloaded = undefined
        const reason = error instanceof DesktopUpdatePreparationError
          ? error.kind
          : error instanceof GitHubReleaseUpdateError
            ? error.code
            : 'download_failed'
        this.downloadResult?.(false, reason)
        return this.setState(this.failure(error, 'download'))
      }
    }).finally(() => { this.downloadOperation = undefined })
    return this.downloadOperation
  }

  /**
   * Install a prepared target after running `beforeRestart` (backup, drain, and Host stop).
   * @param version - Exact version displayed in the confirmation, never a renderer-selected URL.
   * @param options - Optional restart flags (such as `oneClick`).
   * @returns Installation handoff or a recoverable preparation error.
   */
  async install(version: string, options?: DesktopUpdateRestartOptions): Promise<DesktopUpdateState> {
    this.assertLive()
    if (!this.downloaded || this.downloadOperation !== undefined || version !== this.candidate) {
      throw new Error('desktop update: confirmed target is not ready')
    }
    this.installOperation ??= Promise.resolve().then(async () => {
      this.setState({ phase: 'installing', ...this.target() })
      try {
        if (!await this.beforeRestart(options)) return this.setState({ phase: 'ready', ...this.target() })
        this.assertLive()
        if (this.candidateSource === 'github-release') {
          if (this.githubUpdater === undefined || this.githubDownloaded === undefined) {
            throw new Error('desktop update: verified GitHub release artifact is unavailable')
          }
          await this.githubUpdater.installUpdate(this.githubDownloaded)
          return this.current
        }
        this.updater.quitAndInstall(true, true)
        return this.current
      } catch (error) {
        if (this.current.phase === 'error' && this.current.failedOperation === 'install') return this.current
        return this.setState(this.failure(error, 'install'))
      }
    }).finally(() => { this.installOperation = undefined })
    return this.installOperation
  }

  /**
   * Perform check (if needed) -> download -> SHA-256 verify -> pre-update backup
   * -> drain tasks -> install & relaunch in a single user-authorized action.
   * @param version - Optional expected target version; defaults to the checked candidate.
   * @returns Final update state reached by the one-click pipeline.
   */
  async updateAndRestart(version?: string): Promise<DesktopUpdateState> {
    this.assertLive()
    if (this.oneClickOperation !== undefined) return this.oneClickOperation
    this.oneClickOperation = Promise.resolve().then(async () => {
      if (this.candidate === undefined || this.current.phase === 'idle'
        || (this.current.phase === 'error' && this.current.failedOperation === 'check')) {
        const checked = await this.check(true)
        if (checked.phase !== 'available' && checked.phase !== 'ready') return checked
      }
      const targetVersion = version ?? this.candidate
      if (targetVersion === undefined) return this.current
      if (!this.downloaded || this.candidate !== targetVersion) {
        const downloaded = await this.download(targetVersion)
        if (downloaded.phase !== 'ready') return downloaded
      }
      return this.install(targetVersion, { oneClick: true })
    }).finally(() => { this.oneClickOperation = undefined })
    return this.oneClickOperation
  }

  /** Remove owned listeners and prevent pending library operations from publishing into closed UI. */
  dispose(): void {
    this.disposed = true
    this.updater.off('download-progress', this.onProgress)
    this.updater.off('update-downloaded', this.onDownloaded)
    // Pending updater promises can still emit EventEmitter errors during shutdown.
    void Promise.allSettled([this.checkOperation, this.downloadOperation, this.installOperation, this.oneClickOperation])
      .then(() => { this.updater.off('error', this.onError) })
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('desktop update: coordinator is disposed')
  }

  private setState(state: DesktopUpdateState): DesktopUpdateState {
    if (!this.disposed) {
      this.current = state
      this.publish(state)
    }
    return state
  }

  private failure(error: unknown, failedOperation: 'check' | 'download' | 'install'): DesktopUpdateState {
    return {
      phase: 'error',
      ...this.target(),
      failedOperation,
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof DesktopUpdatePreparationError ? {
        preparationFailure: error.kind,
        ...(error.technicalDetails === undefined ? {} : { technicalDetails: error.technicalDetails }),
      } : {}),
    }
  }

  private target(): Pick<DesktopUpdateState, 'version' | 'notes' | 'size' | 'publishedAt' | 'releaseUrl' | 'source'> {
    return this.candidate === undefined ? {} : { version: this.candidate, ...this.release }
  }

  private async checkViaGitHub(): Promise<DesktopUpdateState> {
    if (this.githubUpdater === undefined) {
      throw new Error('desktop update: this application has no packaged update source')
    }
    const current = this.currentVersion()
    const includePrerelease = this.channel === 'nightly' || prerelease(current) !== null
    const checked = await this.githubUpdater.checkForUpdate(current, { includePrerelease })
    if (!checked.available) {
      this.candidate = undefined
      this.candidateSource = undefined
      this.githubRelease = undefined
      this.githubDownloaded = undefined
      this.release = {}
      return this.setState({ phase: 'idle' })
    }
    const { release } = checked
    if (this.channel === 'latest' && prerelease(current) === null && release.version.includes('-')) {
      throw new Error('desktop update: latest feed contains a prerelease')
    }
    this.candidate = release.version
    this.candidateSource = 'github-release'
    this.githubRelease = release
    this.githubDownloaded = undefined
    this.release = {
      ...(release.notes.length > 0 ? { notes: release.notes } : {}),
      ...(Number.isSafeInteger(release.asset.size) && release.asset.size > 0 ? { size: release.asset.size } : {}),
      ...(release.publishedAt !== '' ? { publishedAt: release.publishedAt } : {}),
      ...(release.htmlUrl !== '' ? { releaseUrl: release.htmlUrl } : {}),
      source: 'github-release',
    }
    return this.setState({ phase: 'available', ...this.target() })
  }

  private async doCheck(): Promise<DesktopUpdateState> {
    try {
      this.assertLive()
      if (!this.enabled()) {
        if (this.githubUpdater !== undefined) return await this.checkViaGitHub()
        throw new Error('desktop update: this application has no packaged update source')
      }
      let result
      try {
        result = await this.updater.checkForUpdates()
      } catch (updaterError) {
        if (this.githubUpdater !== undefined) return await this.checkViaGitHub()
        throw updaterError
      }
      if (result === null) {
        if (this.githubUpdater !== undefined) return await this.checkViaGitHub()
        throw new Error('desktop update: no check result was returned')
      }
      const version = result.updateInfo.version
      if (valid(version) === null) throw new Error('desktop update: feed version is invalid')
      if (this.channel === 'latest' && version.includes('-')) throw new Error('desktop update: latest feed contains a prerelease')
      this.candidate = result.isUpdateAvailable && gt(version, this.currentVersion()) ? version : undefined
      this.githubRelease = undefined
      this.githubDownloaded = undefined
      if (this.candidate === undefined) {
        this.candidateSource = undefined
        this.release = {}
        return this.setState({ phase: 'idle' })
      }
      this.candidateSource = 'electron-updater'
      const { releaseNotes, files } = result.updateInfo
      // Feed data: tolerate a null entry that the updater declarations exclude.
      const note = typeof releaseNotes === 'string' ? releaseNotes : Array.isArray(releaseNotes)
        ? releaseNotes.find((entry: { version: string; note: string | null } | null) => entry?.version === version)?.note : undefined
      const notes = typeof note === 'string' ? note.slice(0, 12_000).split(/\r?\n/u)
        .map(line => line.trim().replace(/^[-*•]\s+/u, '')).filter(Boolean) : undefined
      const size = Array.isArray(files) && files.length === 1 ? files[0]?.size : undefined
      this.release = {
        ...(notes?.length ? { notes } : {}),
        ...(size !== undefined && Number.isSafeInteger(size) && size > 0 ? { size } : {}),
      }
      return this.setState({ phase: 'available', ...this.target() })
    } catch (error) {
      return this.failure(error, 'check')
    }
  }
}
