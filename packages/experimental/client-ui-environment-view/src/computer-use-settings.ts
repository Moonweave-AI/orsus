/**
 * Host-side coordinator for Settings › Computer use (`CU-11`, `BT-3`, `DK-7`):
 * Browser mode/site policy/partitions, Full-screen shortcut/permissions/speed/preferences/voice,
 * and Agents' computers runtime readiness, size presets, multi-source provider config, and idle sleep.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/computer-use-settings
 */

import { join } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { preferredEnvironmentRecord } from '@moonweaveai/orsus-experimental-environment'
import { peerUnaryRestriction, principalOf, type RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { ComputerUseChoices, Config } from './config.ts'
import {
  fallbackContainerRuntimeReadiness,
  assignedComputerProvider,
  readContainerRuntimeReadiness,
  resolveAgentBrowserTabs,
  resolveContainerRuntimeService,
  resolveResidentsService,
  resolveScreenSessionService,
} from './desks.ts'
import { EnvironmentViewError } from './errors.ts'
import { classifyHostScreen, classifyHostScreenFailure, resolveHostScreenService } from './host-desktop.ts'
import type {
  ComputerUseCheckStep,
  AllowedApplication,
  BrowserModeSetting,
  BrowserSitePolicyModeSetting,
  ComputerUseFullScreenSettings,
  ComputerUseSettingsPatch,
  ComputerUseSettingsSnapshot,
  DeskProviderSource,
  DeskSizePreset,
  IdleSleepTimeoutSetting,
  ScreenGrantHolder,
  ScreenPermissionItem,
  VoiceStreamingModeSetting,
} from './types.ts'

const INITIAL_SETTINGS_PROBE_TIMEOUT_MS = 2_000

type ScreenAccess = Pick<ComputerUseFullScreenSettings, 'permissions' | 'screenState' | 'grantHolder'>

const UNKNOWN_PERMISSIONS: readonly ScreenPermissionItem[] = [
  { id: 'screen-recording', granted: false, status: 'unknown', required: true },
  { id: 'accessibility', granted: false, status: 'unknown', required: true },
]

async function runBoundedProbe<T>(
  outerSignal: AbortSignal,
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>,
  fallback: () => T,
): Promise<T> {
  outerSignal.throwIfAborted()
  const controller = new AbortController()
  const onOuterAbort = (): void => { controller.abort(outerSignal.reason) }
  outerSignal.addEventListener('abort', onOuterAbort, { once: true })
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
      resolve(fallback())
    }, timeoutMs)
  })
  try {
    const work = run(controller.signal).catch((error: unknown) => {
      if (timedOut) return fallback()
      if (outerSignal.aborted) throw error
      throw error
    })
    return await Promise.race([work, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    outerSignal.removeEventListener('abort', onOuterAbort)
  }
}

/** Idle minutes behind each choice. The idle timer cannot wait forever: "never" is 24 days, the most whole days it holds. */
const IDLE_SLEEP_MINUTES: Record<IdleSleepTimeoutSetting, number> = {
  '5m': 5, '15m': 15, '1h': 60, 'never': 24 * 24 * 60,
}

interface SpeechRegistry {
  snapshot(): {
    readonly providers: readonly {
      readonly id: string
      readonly name: string
      readonly location: 'host-local' | 'cloud'
      readonly streaming?: boolean
      readonly languages: readonly string[]
      readonly preparation: { readonly phase: string }
    }[]
    readonly selection: { readonly providerId: string; readonly language: string }
  }
  configure?(patch: { readonly providerId: string }): Promise<void>
}

function speechRegistry(ctx: Context): SpeechRegistry | undefined {
  const service: unknown = ctx.get('speechToText' as string)
  return typeof service === 'object' && service !== null && 'snapshot' in service && typeof service.snapshot === 'function'
    ? service as SpeechRegistry
    : undefined
}

function speechOptions(registry: SpeechRegistry | undefined) {
  const snapshot = registry?.snapshot()
  const selected = snapshot?.providers.find(item => item.id === snapshot.selection.providerId)
  const providers = snapshot?.providers.filter(item => item.streaming && item.languages.includes(snapshot.selection.language)) ?? []
  const local = providers.find(item => item.location === 'host-local')
  const cloud = providers.find(item => item.location === 'cloud')
  const model = providers.find(item => item.id === selected?.id)
  const voiceMode: VoiceStreamingModeSetting = selected?.location === 'cloud' ? 'cloud' : 'local'
  return { voiceMode, model, local, cloud }
}

function readVoiceModel(ctx: Context) {
  const registry = speechRegistry(ctx)
  const { voiceMode, model, local, cloud } = speechOptions(registry)
  const voiceModes: VoiceStreamingModeSetting[] = []
  if (registry?.configure !== undefined) {
    if (local !== undefined) voiceModes.push('local')
    if (cloud !== undefined) voiceModes.push('cloud')
  }
  const phase = model?.preparation.phase
  const voiceModelStatus: ComputerUseSettingsSnapshot['fullScreen']['voiceModelStatus'] =
    phase === 'ready' && voiceMode === 'cloud' ? 'selected'
      : phase === 'ready' || phase === 'standby' || phase === 'downloading' ? phase
        : phase === 'checking' || phase === 'waking' || phase === 'loading' ? 'preparing'
          : phase === 'unprepared' ? 'not-installed' : 'unavailable'
  return { voiceMode, voiceModes, voiceModelStatus, voiceModelLabel: model?.name ?? '' }
}

async function configureVoiceMode(ctx: Context, mode: VoiceStreamingModeSetting) {
  const registry = speechRegistry(ctx)
  const options = speechOptions(registry)
  if (options.model !== undefined && options.voiceMode === mode) return
  const provider = mode === 'cloud' ? options.cloud : options.local
  if (provider === undefined || registry?.configure === undefined) {
    throw new EnvironmentViewError('No streaming provider supports this mode and language.', 'VIEW_SURFACE_UNAVAILABLE')
  }
  await registry.configure({ providerId: provider.id })
  if (registry.snapshot().selection.providerId !== provider.id) {
    throw new EnvironmentViewError('The speech provider selection could not be confirmed.', 'VIEW_SURFACE_UNAVAILABLE')
  }
}

const settingsSlot = { key: 'computer-use-settings' } as const

interface PreferenceEntry {
  readonly factId: string
  readonly key: string
  readonly statement: string
}

interface ScreenPreferencesTargetLike {
  listPreferences(slot: typeof settingsSlot): Promise<readonly PreferenceEntry[]>
  addPreference(text: string, slot: typeof settingsSlot): Promise<PreferenceEntry>
  updatePreference(id: string, text: string, slot: typeof settingsSlot): Promise<{ preference: PreferenceEntry }>
  removePreference(id: string, slot: typeof settingsSlot): Promise<unknown>
}

function resolveScreenPreferencesTarget(ctx: Context): ScreenPreferencesTargetLike | undefined {
  const candidate: unknown = ctx.get('screenSession' as string)
  if (typeof candidate !== 'object' || candidate === null
    || !('listPreferences' in candidate) || typeof candidate.listPreferences !== 'function'
    || !('addPreference' in candidate) || typeof candidate.addPreference !== 'function'
    || !('updatePreference' in candidate) || typeof candidate.updatePreference !== 'function'
    || !('removePreference' in candidate) || typeof candidate.removePreference !== 'function') return undefined
  return candidate as ScreenPreferencesTargetLike
}

async function readSettingsPreference(target: ScreenPreferencesTargetLike): Promise<PreferenceEntry | undefined> {
  const entries = (await target.listPreferences(settingsSlot)).filter(entry => entry.key === settingsSlot.key)
  if (entries.length > 1) {
    throw new EnvironmentViewError('Resolve conflicting computer-use preferences in memory before editing.', 'VIEW_SURFACE_UNAVAILABLE')
  }
  return entries[0]
}

function toElectronSiteMode(mode: BrowserSitePolicyModeSetting): 'all' | 'allowlist' | 'denylist' {
  switch (mode) {
    case 'any': return 'all'
    case 'ask-new': return 'denylist'
    case 'listed-only': return 'allowlist'
    /* v8 ignore next 2 -- closed union exhaustiveness guard */
    default: return assertNever(mode, 'BrowserSitePolicyModeSetting')
  }
}

function normalizeOriginList(items: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of items) {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || /\s/u.test(trimmed) || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/** The settings calls that list and change a provider's saved application decisions. */
interface GrantSettings {
  describe?: () => readonly { readonly ns: string; readonly revision: number; readonly value?: unknown }[]
  mutate: (ns: string, ops: readonly { op: 'set'; path: readonly string[]; value: unknown }[], revision: number) => Promise<unknown>
}

/** A saved application decision as the computer-use provider's profile entry holds it. */
function isAllowedApplication(value: unknown): value is AllowedApplication {
  return typeof value === 'object' && value !== null
    && 'id' in value && typeof value.id === 'string'
    && 'name' in value && typeof value.name === 'string'
    && 'executablePath' in value && typeof value.executablePath === 'string'
}

/**
 * Taking back an application decision changes what agents may do on this computer, which is the owner's call.
 * @param patch - requested settings changes.
 * @param invocation - the Remote call asking; `undefined` for Host code.
 * @throws EnvironmentViewError `VIEW_UNSUPPORTED` for another principal or an owner Peer limited to listed endpoints.
 */
export function assertMayChangeAllowedApps(patch: ComputerUseSettingsPatch, invocation: RemoteInvocation | undefined): void {
  if (patch.removeAllowedApp === undefined || invocation === undefined) return
  if (principalOf(invocation) !== undefined || peerUnaryRestriction(invocation.peer) !== undefined) {
    throw new EnvironmentViewError('Only the owner of this computer can change which apps agents may control.', 'VIEW_UNSUPPORTED')
  }
}

/** Site rules in force for agent browsing. */
export interface SitePolicyState {
  readonly mode: BrowserSitePolicyModeSetting
  readonly allowed: string[]
  readonly blocked: string[]
}

/**
 * Host-owned settings coordinator backing the `Settings › Computer use` section (`CU-11`, `BT-3`, `DK-7`).
 */
export class ComputerUseSettingsCoordinator {
  private shortcutConflict: string | undefined
  private shellAttached = false
  /** Profile entry the choices are saved in; absent when the plugin was mounted without the Loader. */
  private readonly entryId: string | undefined
  private preferenceWrites = Promise.resolve()

  /**
   * @param ctx - Host services for browser tabs, screen sessions, runtime and residents.
   * @param config - Plugin configuration holding the saved choices.
   * @param onBrowserModeChanged - Reconnect open Host views when the Agent browser route changes.
   */
  constructor(
    private readonly ctx: Context,
    private readonly config: Pick<Config, 'computerUse'>,
    private readonly onBrowserModeChanged?: () => void,
  ) {
    this.entryId = ctx.fiber.entry?.options.id
    const rootBus = ctx.root as Context & { on(name: string, listener: (payload: unknown) => void): () => void }
    ctx.effect(() => rootBus.on('screen/shortcut-status', (raw) => {
      if (typeof raw !== 'object' || raw === null) return
      const record = raw as Record<string, unknown>
      if (record.accelerator !== this.choices.shortcut) return
      this.shortcutConflict = record.conflict === true && typeof record.reason === 'string' ? record.reason : undefined
    }), 'computer-use-settings: shortcut status')
    ctx.effect(() => rootBus.on('screen/shell-attached', () => {
      this.shellAttached = true
      this.applyShortcut()
    }), 'computer-use-settings: desktop shell')
    ctx.effect(() => rootBus.on('screen/shell-detached', () => {
      this.shellAttached = false
    }), 'computer-use-settings: desktop shell detach')
    ctx.on('loader/volatile-update', () => { this.applyAll() })
    // Each owner service receives the saved choices when it appears, whichever plugin starts first.
    ctx.inject(['screenSession' as string], () => { this.guard(() => this.applyFullScreen()) })
    ctx.inject(['containerRuntime' as string], () => { this.guard(() => { this.applyRegistryMirror() }) })
    ctx.inject(['agentBrowserTabs' as string], () => { this.guard(() => { this.applySitePolicy() }) })
    ctx.inject(['browserEnvironment'], () => { this.guard(() => { this.applyBrowserMode() }) })
    this.guard(() => { this.applyIdleSleep() })
    this.applyShortcut()
  }

  private get choices() { return this.config.computerUse.get() }

  /**
   * Save changed choices in the plugin's profile entry and pass them to the services that carry them out.
   * @param patch - Changed choices.
   * @throws EnvironmentViewError `VIEW_SURFACE_UNAVAILABLE` without the settings service or a profile entry.
   */
  async save(patch: Partial<ComputerUseChoices>): Promise<void> {
    if (Object.keys(patch).length === 0) return
    const settings = this.ctx.get('settings')
    if (settings === undefined || this.entryId === undefined) {
      throw new EnvironmentViewError('Computer use settings require the settings service and a profile entry.', 'VIEW_SURFACE_UNAVAILABLE')
    }
    // The runtime refuses an address that is not a registry before anything is saved.
    if (patch.registryMirror !== undefined) resolveContainerRuntimeService(this.ctx)?.useRegistryMirror?.(patch.registryMirror)
    try {
      await settings.update(this.entryId, { computerUse: patch })
    } catch (error) {
      this.guard(() => { this.applyRegistryMirror() })
      throw error
    }
    await this.applyFullScreen()
    if (patch.idleSleep !== undefined) await this.updateIdleComputers()
  }

  /** One service refusing a saved choice must not keep the others from receiving theirs. */
  private guard(apply: () => void | Promise<void>): void {
    const report = (error: unknown): void => { this.ctx.logger.warn('A saved computer-use choice could not be applied.', error) }
    try {
      void Promise.resolve(apply()).catch(report)
    } catch (error) {
      report(error)
    }
  }

  private applyAll(): void {
    this.guard(() => this.applyFullScreen())
    this.guard(() => { this.applyRegistryMirror() })
    this.guard(() => { this.applySitePolicy() })
    this.guard(() => { this.applyBrowserMode() })
    this.guard(() => { this.applyIdleSleep() })
    this.applyShortcut()
  }

  private async applyFullScreen(): Promise<void> {
    const { fullScreenEnabled: enabled, speed } = this.choices
    await resolveScreenSessionService(this.ctx)?.configure?.({ enabled, speed })
  }

  private applyRegistryMirror(): void {
    resolveContainerRuntimeService(this.ctx)?.useRegistryMirror?.(this.choices.registryMirror)
  }

  private applyIdleSleep(): void {
    this.ctx.environments.setIdleSuspendDefault(IDLE_SLEEP_MINUTES[this.choices.idleSleep])
  }

  private applySitePolicy(): void {
    const { sitePolicyMode, allowedOrigins, blockedOrigins } = this.choices
    if (sitePolicyMode === undefined && allowedOrigins.length === 0 && blockedOrigins.length === 0) return
    resolveAgentBrowserTabs(this.ctx)?.updateSitePolicy?.({
      mode: toElectronSiteMode(sitePolicyMode ?? 'any'), allow: [...allowedOrigins], deny: [...blockedOrigins],
    })
  }

  private applyBrowserMode(): void {
    const { browserMode } = this.choices
    const browser = this.ctx.get('browserEnvironment')
    if (browserMode === undefined || browser?.hostBrowserMode?.() === browserMode) return
    // A profile shared with a Host without the built-in tab keeps that Host on its own mode.
    if (browser?.hostBrowserModes?.().includes(browserMode) !== true) return
    browser.setHostBrowserMode?.(browserMode)
    this.onBrowserModeChanged?.()
  }

  /** Profile entries of computer-use providers, with the applications each may control without asking. */
  private allowedAppEntries() {
    const settings: GrantSettings | undefined = this.ctx.get('settings')
    // A Host without a profile editor has no saved decisions to list.
    if (typeof settings?.describe !== 'function') return []
    return settings.describe().flatMap((descriptor) => {
      const value = descriptor.value
      if (typeof value !== 'object' || value === null || !('allowedApps' in value) || !Array.isArray(value.allowedApps)) return []
      const saved: readonly unknown[] = value.allowedApps
      return [{ ns: descriptor.ns, revision: descriptor.revision, apps: saved.filter(isAllowedApplication) }]
    })
  }

  private allowedApps(): AllowedApplication[] {
    const apps = this.allowedAppEntries().flatMap(entry => entry.apps)
    return [...new Map(apps.map(app => [app.id, app])).values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Take back "Always allow"; the provider stops running work that used it as soon as the profile changes. */
  private async removeAllowedApp(id: string): Promise<void> {
    const entries = this.allowedAppEntries().filter(entry => entry.apps.some(app => app.id === id))
    const settings: GrantSettings | undefined = this.ctx.get('settings')
    if (settings === undefined) throw new EnvironmentViewError('Computer use settings require the settings service.', 'VIEW_SURFACE_UNAVAILABLE')
    for (const entry of entries) {
      await settings.mutate(entry.ns, [{ op: 'set', path: ['allowedApps'], value: entry.apps.filter(app => app.id !== id) }], entry.revision)
    }
  }

  private applyShortcut(): void {
    const { shortcut: accelerator, fullScreenEnabled: enabled } = this.choices
    const emitter = this.ctx.root as Context & { emit(name: string, payload: unknown): void }
    emitter.emit('screen/shortcut-configure', { accelerator, enabled })
  }

  /** Existing Agent computers take a changed idle time too; one that changes meanwhile keeps its own and is reported. */
  private async updateIdleComputers(): Promise<void> {
    const idleSuspendMinutes = IDLE_SLEEP_MINUTES[this.choices.idleSleep]
    const computers = this.ctx.environments.list().filter(record =>
      record.owner.kind === 'resident' && record.state !== 'destroyed' && record.idleSuspendMinutes !== idleSuspendMinutes)
    await Promise.all(computers.map(async (record) => {
      try {
        await this.ctx.environments.updateRecord(record.id, record.revision, { idleSuspendMinutes })
      } catch (error) {
        this.ctx.logger.warn(`Agent computer ${record.id} keeps its earlier idle time.`, error)
      }
    }))
  }

  /**
   * Which sites agents may open. The Desktop tab service owns the site lists and can restrict to them; asking about
   * new sites is this Host's own setting, which the tab service does not store.
   * @returns the mode with the listed and blocked site patterns.
   */
  sitePolicy(): SitePolicyState {
    const live = resolveAgentBrowserTabs(this.ctx)?.getSitePolicy?.()
    return {
      mode: live?.mode === 'allowlist' ? 'listed-only' : this.choices.sitePolicyMode ?? 'any',
      allowed: [...live?.allow ?? this.choices.allowedOrigins],
      blocked: [...live?.deny ?? this.choices.blockedOrigins],
    }
  }

  /** Browser route shared with the Agent's Host browser tools. */
  get browserMode(): BrowserModeSetting {
    return this.ctx.get('browserEnvironment')?.hostBrowserMode?.() ?? this.choices.browserMode ?? 'builtin-tab'
  }

  /**
   * Read the unified Settings › Computer use snapshot (`Browser`, `Full screen`, `Agents' computers`).
   * @param agent - Active Session owner.
   * @param signal - Cancels live probes.
   * @returns Complete settings snapshot ready for the Client UI.
   */
  async snapshot(agent: Agent, signal: AbortSignal): Promise<ComputerUseSettingsSnapshot> {
    signal.throwIfAborted()
    const [containerRuntime, access, preferences] = await Promise.all([
      runBoundedProbe(
        signal,
        INITIAL_SETTINGS_PROBE_TIMEOUT_MS,
        probeSignal => readContainerRuntimeReadiness(this.ctx, probeSignal, false),
        () => fallbackContainerRuntimeReadiness(this.ctx, true),
      ),
      runBoundedProbe(
        signal,
        INITIAL_SETTINGS_PROBE_TIMEOUT_MS,
        probeSignal => this.readPermissions(probeSignal),
        (): ScreenAccess => ({ permissions: [...UNKNOWN_PERMISSIONS], screenState: 'HOST_SCREEN_HELPER_TIMEOUT' }),
      ),
      this.readPreferences(),
    ])
    signal.throwIfAborted()

    const { mode: sitePolicyMode, allowed: allowedOrigins, blocked: blockedOrigins } = this.sitePolicy()

    const residents = (resolveResidentsService(this.ctx)?.list() ?? []).filter(resident => resident.state !== 'archived')
    const envRecords = residents.length > 0 && typeof this.ctx.environments.list === 'function' ? this.ctx.environments.list() : []
    const byResident = new Map<string, (typeof envRecords)[number][]>()
    for (const record of envRecords) {
      if (record.state === 'destroyed' || record.owner.kind !== 'resident') continue
      const records = byResident.get(record.owner.id)
      if (records === undefined) byResident.set(record.owner.id, [record])
      else records.push(record)
    }
    const browserTabs = resolveAgentBrowserTabs(this.ctx)
    const activeTab = browserTabs?.inspect(agent)

    const partitions = typeof browserTabs?.clearPartition !== 'function'
      ? []
      : residents.length > 0
        ? residents.map(resident => ({
          residentId: resident.id,
          name: resident.name?.trim() || resident.charter.name?.trim() || resident.id,
          partitionKey: resident.id,
          activeTab: activeTab?.partitionKey === resident.id,
        }))
        : activeTab !== undefined
          ? [{
            residentId: activeTab.partitionKey,
            name: activeTab.partitionKey,
            partitionKey: activeTab.partitionKey,
            activeTab: true,
          }]
          : []

    const agents = residents.map((resident) => {
      const name = resident.name?.trim() || resident.charter.name?.trim() || resident.id
      const selected = assignedComputerProvider(resident)
      const image = resident.charter.environment?.request?.image
      const record = preferredEnvironmentRecord((byResident.get(resident.id) ?? []).filter(candidate =>
        (selected === undefined || candidate.provider === selected) && (image === undefined || candidate.image === image)))
      const provider = record?.provider ?? selected
      const hasComputer = provider !== undefined
      const status = record === undefined
        ? (hasComputer ? 'suspended' as const : undefined)
        : record.state === 'running'
          ? 'running' as const
          : record.state === 'provisioning'
            ? 'provisioning' as const
            : record.state === 'failed'
              ? 'unavailable' as const
              : 'suspended' as const
      const cpus = resident.charter.environment?.request?.resources?.cpus
      const sizePreset: DeskSizePreset | undefined = hasComputer
        ? (cpus === undefined ? this.choices.defaultSizePreset : cpus <= 2 ? 'small' : cpus >= 8 ? 'large' : 'medium')
        : undefined
      const source: DeskProviderSource | undefined = !hasComputer
        ? undefined
        : provider === 'ssh'
          ? 'remote-ssh'
          : provider.includes('cloud')
            ? 'cloud'
            : 'local-docker'
      return {
        residentId: resident.id,
        name,
        hasComputer,
        ...(record === undefined ? {} : { environmentId: record.id }),
        ...(status === undefined ? {} : { status }),
        ...(sizePreset === undefined ? {} : { sizePreset }),
        ...(source === undefined ? {} : { source }),
      }
    })

    const choices = this.choices
    const downloadFolder = join(agent.session.header.cwd ?? process.cwd(), 'downloads')

    return {
      allowedApps: this.allowedApps(),
      browser: {
        mode: this.browserMode,
        modes: [...this.ctx.get('browserEnvironment')?.hostBrowserModes?.() ?? []],
        sitePolicyMode,
        allowedOrigins,
        blockedOrigins,
        downloadFolder,
        partitions,
      },
      fullScreen: {
        enabled: choices.fullScreenEnabled,
        shortcut: choices.shortcut,
        ...(this.shortcutConflict === undefined ? {} : { shortcutConflict: this.shortcutConflict }),
        ...access,
        speed: choices.speed,
        ...preferences,
        ...readVoiceModel(this.ctx),
      },
      agentsComputers: {
        containerRuntime,
        defaultSizePreset: choices.defaultSizePreset,
        defaultSource: choices.defaultSource,
        registryMirror: choices.registryMirror,
        idleSleep: choices.idleSleep,
        agents,
      },
    }
  }

  /**
   * Apply a partial Computer Use settings patch and propagate live policy/preference changes to mounted services.
   * @param agent - Active Session owner.
   * @param patch - Nested updates across `browser`, `fullScreen`, and `agentsComputers`.
   * @param signal - Cancels async preference writes or probes.
   * @returns Refreshed settings snapshot.
   */
  async update(agent: Agent, patch: ComputerUseSettingsPatch, signal: AbortSignal): Promise<ComputerUseSettingsSnapshot> {
    signal.throwIfAborted()
    if (patch.removeAllowedApp !== undefined) await this.removeAllowedApp(patch.removeAllowedApp)
    if (patch.fullScreen?.voiceMode !== undefined) {
      await configureVoiceMode(this.ctx, patch.fullScreen.voiceMode)
      signal.throwIfAborted()
    }
    const { browser = {}, fullScreen = {}, agentsComputers = {} } = patch
    const next: Partial<ComputerUseChoices> = {}
    const previousMode = this.browserMode
    if (browser.mode !== undefined && browser.mode !== previousMode) {
      // A Host without the built-in tab refuses here, before anything is saved.
      this.ctx.get('browserEnvironment')?.setHostBrowserMode?.(browser.mode)
      next.browserMode = browser.mode
    }
    if (browser.sitePolicyMode !== undefined || browser.allowedOrigins !== undefined || browser.blockedOrigins !== undefined) {
      const current = this.sitePolicy()
      next.sitePolicyMode = browser.sitePolicyMode ?? current.mode
      next.allowedOrigins = normalizeOriginList(browser.allowedOrigins ?? current.allowed)
      next.blockedOrigins = normalizeOriginList(browser.blockedOrigins ?? current.blocked)
    }
    if (fullScreen.enabled !== undefined) next.fullScreenEnabled = fullScreen.enabled
    const shortcut = fullScreen.shortcut?.trim() ?? ''
    if (shortcut !== '') {
      this.shortcutConflict = undefined
      next.shortcut = shortcut
    }
    if (fullScreen.speed !== undefined) next.speed = fullScreen.speed
    if (agentsComputers.defaultSizePreset !== undefined) next.defaultSizePreset = agentsComputers.defaultSizePreset
    if (agentsComputers.defaultSource !== undefined) next.defaultSource = agentsComputers.defaultSource
    if (agentsComputers.registryMirror !== undefined) next.registryMirror = agentsComputers.registryMirror.trim()
    if (agentsComputers.idleSleep !== undefined) next.idleSleep = agentsComputers.idleSleep
    try {
      await this.save(next)
    } catch (error) {
      if (next.browserMode !== undefined) this.ctx.get('browserEnvironment')?.setHostBrowserMode?.(previousMode)
      throw error
    }
    if (next.browserMode !== undefined) this.onBrowserModeChanged?.()
    if (fullScreen.preferencesText !== undefined) await this.savePreferences(fullScreen.preferencesText, signal)
    return await this.snapshot(agent, signal)
  }

  /**
   * Persist natural-language `"How you like things done"` preferences for full-screen computer use.
   * @param text - Updated preference text.
   * @param signal - Cancels persistence.
   * @returns Stored normalized text.
   */
  async savePreferences(text: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted()
    const pending = this.preferenceWrites.then(() => this.writePreferences(text.trim(), signal))
    // Each caller receives its own failure. A later save may proceed after a failed operation.
    this.preferenceWrites = pending.then(() => undefined, () => undefined)
    return await pending
  }

  private async readPreferences() {
    const target = resolveScreenPreferencesTarget(this.ctx)
    if (target === undefined) return { preferencesText: '', preferencesUnavailable: true }
    try {
      const current = await readSettingsPreference(target)
      return { preferencesText: current?.statement ?? '' }
    } catch (error) {
      this.ctx.logger.warn('Computer-use preferences are unavailable.', error)
      return { preferencesText: '', preferencesUnavailable: true }
    }
  }

  private async writePreferences(text: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted()
    const target = resolveScreenPreferencesTarget(this.ctx)
    if (target === undefined) throw new EnvironmentViewError('Computer-use preferences require screen session and memory services.', 'VIEW_SURFACE_UNAVAILABLE')
    const current = await readSettingsPreference(target)
    signal.throwIfAborted()
    if (text === (current?.statement ?? '')) return text
    let saved: string
    if (current === undefined) {
      saved = (await target.addPreference(text, settingsSlot)).statement
    } else if (text === '') {
      await target.removePreference(current.factId, settingsSlot)
      saved = ''
    } else {
      saved = (await target.updatePreference(current.factId, text, settingsSlot)).preference.statement
    }
    const emitter = this.ctx.root as Context & { emit(name: string, payload: unknown): void }
    emitter.emit('screen/preferences-updated', { preferencesText: saved })
    return saved
  }

  /**
   * Clear persistent browser cookies and storage for one agent partition (`BT-3`).
   * @param partitionKey - Agent or resident partition identifier.
   * @param signal - Cancels cleanup.
   */
  async clearBrowserPartition(partitionKey: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const browserTabs = resolveAgentBrowserTabs(this.ctx)
    if (typeof browserTabs?.clearPartition !== 'function') {
      throw new EnvironmentViewError('Agent browser tab service is unavailable.', 'AGENT_TAB_UNAVAILABLE')
    }
    await browserTabs.clearPartition(partitionKey)
  }

  /**
   * Ask the Desktop shell to show the full-screen introduction again.
   */
  resetFirstUseSheet(): void {
    if (!this.shellAttached) {
      throw new EnvironmentViewError('Desktop screen shell is not attached.', 'VIEW_SURFACE_UNAVAILABLE')
    }
    const emitter = this.ctx.root as Context & { emit(name: string, payload: unknown): void }
    emitter.emit('screen/first-use-reset', {})
  }

  /**
   * Try screen control on this computer now.
   * @param signal - cancels the check.
   * @returns every step with what a failure means.
   */
  async check(signal: AbortSignal): Promise<readonly ComputerUseCheckStep[]> {
    const hostScreen = resolveHostScreenService(this.ctx)
    if (hostScreen?.selfTest === undefined) return [{ id: 'load', ok: false, screenState: 'HOST_SCREEN_UNAVAILABLE' }]
    const steps = await hostScreen.selfTest(signal)
    return steps.map(step => step.ok
      ? { id: step.id, ok: true }
      : { id: step.id, ok: false, screenState: classifyHostScreenFailure(hostScreen, step), detail: step.detail })
  }

  private async readPermissions(signal: AbortSignal): Promise<ScreenAccess> {
    const hostScreen = resolveHostScreenService(this.ctx)
    if (hostScreen === undefined) return { permissions: [...UNKNOWN_PERMISSIONS], screenState: 'HOST_SCREEN_UNAVAILABLE' }
    const platform = hostScreen.driverCapabilities?.platform
    // Windows and Linux grant no screen or accessibility permission, so they have no rows to be missing.
    const hasPermissions = platform !== 'windows' && platform !== 'linux'
    try {
      const perms = await hostScreen.checkPermissions(signal)
      const rows: readonly ScreenPermissionItem[] = hasPermissions
        ? [
          { id: 'screen-recording', granted: perms.screenRecording, status: perms.screenRecording ? 'granted' : 'missing', required: true },
          { id: 'accessibility', granted: perms.accessibility, status: perms.accessibility ? 'granted' : 'missing', required: true },
        ]
        : []
      const missing = rows.some(row => !row.granted)
      return {
        permissions: rows,
        screenState: classifyHostScreen(hostScreen, perms, false),
        ...(missing && platform === 'macos' ? { grantHolder: macosGrantHolder(process.execPath, process.env.TERM_PROGRAM) } : {}),
      }
    } catch (error) {
      return {
        permissions: hasPermissions ? [...UNKNOWN_PERMISSIONS] : [],
        screenState: classifyHostScreenFailure(hostScreen, error),
      }
    }
  }
}

const TERMINAL_NAMES: ReadonlyMap<string, string> = new Map([
  ['Apple_Terminal', 'Terminal'],
  ['iTerm.app', 'iTerm'],
  ['vscode', 'Visual Studio Code'],
  ['WarpTerminal', 'Warp'],
  ['ghostty', 'Ghostty'],
])

/**
 * Name the program macOS asks about: the application bundle the Host runs from, else the one it was started from.
 * @param execPath - Executable of the running Host process.
 * @param termProgram - `TERM_PROGRAM` of its environment.
 * @returns The bundle's path, or the starting program's name (its `TERM_PROGRAM` value when not a known terminal).
 */
export function macosGrantHolder(execPath: string, termProgram: string | undefined): ScreenGrantHolder {
  const bundle = /^(.*?\.app)\//.exec(execPath)?.[1]
  if (bundle !== undefined) return { kind: 'app', path: bundle }
  return { kind: 'terminal', name: termProgram === undefined ? 'Terminal' : TERMINAL_NAMES.get(termProgram) ?? termProgram }
}
