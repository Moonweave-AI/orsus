/** Explicit local-source selection through existing Messages configuration and authorization APIs. */
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { brandString } from '@moonweaveai/orsus-brand'
import type SettingsForms from '@moonweaveai/orsus-settings'
import type { SettingsDescriptor, SettingsPathOp } from '@moonweaveai/orsus-settings'
import type { WechatFeedOnboarding, WechatSetupCandidateId, WechatSetupState, WechatSetupUnavailableReason } from '@moonweaveai/orsus-feed-collector/types'
import type { BundledMessageAssets } from './bundled-assets.ts'
import type { WeChatSourceConfig } from './capture-types.ts'
import type { Config } from './index.ts'
import type { MessageRuntime } from './runtime.ts'
import { discoverLocalWechatAccounts, type LocalWechatAccount } from './wechat-local-discovery.ts'

/** Deployment-owned limits for a newly selected source; the plugin schema supplies defaults. */
export type WechatOnboardingSourceDefaults = Pick<WeChatSourceConfig,
  'intervalMs' | 'timeoutMs' | 'checkIntervalMs' | 'maxTextBytes' | 'batchRows' | 'batchBytes'> & {
  /** Delay between checks for changed WeChat files on a newly connected source; a change starts a sweep at once. */
    readonly watchIntervalMs: number
    /** Decoded-media limits applied to a newly connected source so cached pictures, voice and files are read too. */
    readonly media: NonNullable<WeChatSourceConfig['media']>
  }

/** Host-owned inputs; browser and model callers supply only opaque discovered candidate identifiers. */
export interface WechatOnboardingOptions {
  readonly platform: NodeJS.Platform
  readonly osHome: string
  readonly storageHome: string
  readonly namespace: string
  readonly settings: Pick<SettingsForms, 'describe' | 'mutate' | 'writable'>
  readonly config: () => Config
  readonly runtime: Pick<MessageRuntime, 'health' | 'refresh' | 'authorizeWechatCandidate'
    | 'wechatArticleFeedAvailable' | 'wechatArticleAccountKey'>
  readonly assets: BundledMessageAssets | undefined
  /** Latest schema-resolved wechatOnboarding budgets, sampled once per explicit connection. */
  readonly sourceDefaults: () => WechatOnboardingSourceDefaults
  readonly lifetime: AbortSignal
}

function unavailable(reason: WechatSetupUnavailableReason): WechatSetupState { return { status: 'unavailable', reason } }
function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}


class LocalWechatOnboarding implements WechatFeedOnboarding {
  private busy = false
  constructor(private readonly options: WechatOnboardingOptions) {}

  async discover(signal: AbortSignal): Promise<WechatSetupState> {
    const combined = AbortSignal.any([signal, this.options.lifetime])
    combined.throwIfAborted()
    const accounts = await this.accounts(combined)
    if (!Array.isArray(accounts)) return accounts.state
    return this.view(accounts, combined)
  }

  async connect(candidate: WechatSetupCandidateId, signal: AbortSignal): Promise<WechatSetupState> {
    if (this.busy) return unavailable('profile-conflict')
    this.busy = true
    try { return await this.connectSelected(candidate, signal) }
    finally { this.busy = false }
  }

  private async connectSelected(candidate: WechatSetupCandidateId, signal: AbortSignal): Promise<WechatSetupState> {
    const limits = this.options.sourceDefaults()
    if (limits.checkIntervalMs > limits.timeoutMs || limits.maxTextBytes > limits.batchBytes) throw new Error('Invalid WeChat onboarding limits')
    const caller = AbortSignal.any([signal, this.options.lifetime])
    const combined = AbortSignal.any([caller, AbortSignal.timeout(limits.timeoutMs)])
    caller.throwIfAborted()
    const accounts = await this.accounts(combined)
    if (!Array.isArray(accounts)) return accounts.state
    const selected = accounts.find(row => row.id === candidate)
    if (!selected) return unavailable('profile-conflict')
    if (!this.options.settings.writable) return unavailable('profile-read-only')
    const descriptor = this.descriptor()
    if (!descriptor) return unavailable('provider-disabled')
    const previous = structuredClone(this.options.config())
    const assets = this.options.assets
    if (!assets || !previous.native) return unavailable('native-runtime-missing')
    if (previous.native.executable !== '' && (previous.native.executable !== assets.service.executable || previous.native.sha256 !== assets.service.sha256)
      || previous.native.executable === '' && previous.native.sha256 !== '') return unavailable('profile-conflict')
    const home = previous.home || this.options.storageHome
    if (!isAbsolute(home)) return unavailable('profile-conflict')
    const sources = previous.wechatSources ?? []
    const matching = sources.filter(source => source.root === selected.root && source.accountId === selected.account)
    if (matching.length > 1) return unavailable('profile-conflict')
    const existing = matching[0]
    if (existing && (existing.readerExecutable !== '' && (existing.readerExecutable !== assets.reader.executable || existing.readerSha256 !== assets.reader.sha256)
      || existing.readerExecutable === '' && existing.readerSha256 !== '')) return unavailable('profile-conflict')
    const source: WeChatSourceConfig = existing ? { ...existing, enabled: true }
      : { ...limits, id: `feed-wechat-${selected.id.slice(0, 24)}`, accountId: selected.account, root: selected.root,
        enabled: true, readerExecutable: '', readerSha256: '' }
    if (!existing && (sources.length >= 16 || sources.some(row => row.id === source.id))) return unavailable('profile-conflict')
    const selectedSources = existing ? sources.map(row => row === existing ? source : row) : [...sources, source]
    const accountsGranted = [...new Set([...previous.accountIds, selected.account])]
    const desired = Object.assign({}, previous, { home, runtimeEnabled: true, accountIds: accountsGranted,
      wechatSources: selectedSources, wechatArticleSourceId: source.id })
    const operations: SettingsPathOp[] = [
      { op: 'set', path: ['home'], value: home },
      { op: 'set', path: ['runtimeEnabled'], value: true },
      { op: 'set', path: ['accountIds'], value: accountsGranted },
      { op: 'set', path: ['wechatSources'], value: selectedSources },
      { op: 'set', path: ['wechatArticleSourceId'], value: source.id },
    ]
    try {
      await this.options.runtime.authorizeWechatCandidate({ ...source, enabled: false,
        readerExecutable: assets.reader.executable, readerSha256: assets.reader.sha256 }, home, combined)
      combined.throwIfAborted()
    } catch (error) {
      caller.throwIfAborted()
      return unavailable(errorCode(error) === 'scope_denied' ? 'profile-conflict' : 'needs-supported-authorization')
    }
    try {
      combined.throwIfAborted()
      // An admitted atomic edit can finish after cancellation; its accepted selection is not rolled back.
      await this.options.settings.mutate(this.options.namespace, operations, descriptor.revision)
    } catch (error) {
      caller.throwIfAborted()
      return unavailable(errorCode(error) === 'SETTINGS_CONFLICT' ? 'profile-conflict' : 'setup-failed')
    }
    // A completed settings write is the commit point; late caller cancellation does not undo the accepted selection.
    if (!isDeepStrictEqual(this.options.config(), desired)) return unavailable('profile-conflict')
    const activation = AbortSignal.any([this.options.lifetime, AbortSignal.timeout(limits.timeoutMs)])
    try {
      await this.options.runtime.refresh()
      while (!activation.aborted) {
        const state = await this.view(accounts, activation)
        if (state.status === 'ready' && state.connected === candidate) return state
        const current = await this.options.runtime.health()
        activation.throwIfAborted()
        if (current.runtime !== 'ready' || current.sources.some(row => row.id === source.id && (row.state === 'error' || row.state === 'blocked'))) break
        await this.pause(limits.checkIntervalMs, activation)
      }
    } catch (error) { void error }
    return unavailable('configured-not-connected')
  }

  private descriptor(): SettingsDescriptor | undefined {
    return this.options.settings.describe({ redactSecrets: true }).find(row => row.ns === this.options.namespace)
  }

  private async accounts(signal: AbortSignal): Promise<LocalWechatAccount[] | { state: WechatSetupState }> {
    if (!['darwin', 'win32', 'linux'].includes(this.options.platform)) return { state: unavailable('unsupported-host') }
    // Only macOS Desktop bundles a verified reader; Windows and Linux report the same missing-runtime state until one is configured.
    if (!this.options.assets) return { state: unavailable('native-runtime-missing') }
    const result = await discoverLocalWechatAccounts(this.options.osHome, signal, this.options.platform)
    if (!result.accounts.length) return { state: unavailable(result.denied ? 'permission-required' : 'no-local-account') }
    return [...result.accounts]
  }

  private async view(accounts: readonly LocalWechatAccount[], signal: AbortSignal): Promise<WechatSetupState> {
    signal.throwIfAborted()
    const config = this.options.config()
    const sources = config.wechatSources?.filter(row => row.enabled && config.accountIds.includes(row.accountId))
    const active = config.wechatArticleSourceId !== undefined
      ? sources?.find(row => row.id === config.wechatArticleSourceId) : sources?.length === 1 ? sources[0] : undefined
    const selected = active && config.accountIds.includes(active.accountId)
      ? accounts.find(row => row.root === active.root && row.account === active.accountId) : undefined
    const signature = JSON.stringify(config)
    const key = selected && this.options.runtime.wechatArticleFeedAvailable()
      ? await this.options.runtime.wechatArticleAccountKey(signal) : null
    signal.throwIfAborted()
    const connected = selected && key && signature === JSON.stringify(this.options.config())
      ? brandString<WechatSetupCandidateId>(selected.id) : undefined
    return { status: 'ready', candidates: accounts.map(row => ({ id: brandString<WechatSetupCandidateId>(row.id), label: row.account })),
      ...(connected && { connected }) }
  }

  private pause(milliseconds: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        reject(signal.reason instanceof Error ? signal.reason : new Error('WeChat onboarding cancelled'))
      }
      const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, milliseconds)
      signal.addEventListener('abort', stop, { once: true })
    })
  }
}

/** Create the bundled source selector without discovering files, changing settings, or requesting authorization.
 * @param options - Fixed Host locations, existing public services and schema-resolved source limits.
 * @returns Owner actions with zero profile writes before candidate authorization. Admitted edits can complete after cancellation;
 * activation failures report configured-not-connected.
 */
export function createWechatFeedOnboarding(options: WechatOnboardingOptions): WechatFeedOnboarding {
  return new LocalWechatOnboarding(options)
}
