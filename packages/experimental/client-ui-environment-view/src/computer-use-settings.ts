/**
 * Host-side coordinator for Settings › Computer use (`CU-11`, `BT-3`, `DK-7`):
 * Browser mode/site policy/partitions, Full-screen shortcut/permissions/speed/preferences/voice,
 * and Agents' computers runtime readiness, size presets, multi-source provider config, and idle sleep.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/computer-use-settings
 */

import { join } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { assertNever } from '@moonweaveai/orsus-util-values'
import {
  fallbackContainerRuntimeReadiness,
  readContainerRuntimeReadiness,
  resolveAgentBrowserTabs,
  resolveResidentsService,
} from './desks.ts'
import { EnvironmentViewError } from './errors.ts'
import { resolveHostScreenService } from './host-desktop.ts'
import type {
  BrowserModeSetting,
  BrowserSitePolicyModeSetting,
  ComputerUseSettingsPatch,
  ComputerUseSettingsSnapshot,
  DeskProviderSource,
  DeskSizePreset,
  FullScreenSpeedSetting,
  IdleSleepTimeoutSetting,
  ScreenPermissionItem,
  VoiceStreamingModeSetting,
} from './types.ts'

const INITIAL_SETTINGS_PROBE_TIMEOUT_MS = 2_000

const DEFAULT_DENIED_PERMISSIONS: readonly ScreenPermissionItem[] = [
  { id: 'screen-recording', granted: false, required: true },
  { id: 'accessibility', granted: false, required: true },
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

interface PersistedComputerUseState {
  browserMode: BrowserModeSetting
  separateProfile: boolean
  sitePolicyMode: BrowserSitePolicyModeSetting
  allowedOrigins: string[]
  blockedOrigins: string[]
  fullScreenEnabled: boolean
  shortcut: string
  shortcutConflict: string | undefined
  speed: FullScreenSpeedSetting
  confirmationPosture: 'always-confirm-sensitive' | 'confirm-all'
  firstUseSheetSeen: boolean
  defaultSizePreset: DeskSizePreset
  defaultSource: DeskProviderSource
  sshProfileId: string | undefined
  cloudEndpoint: string | undefined
  registryMirror: string | undefined
  idleSleep: IdleSleepTimeoutSetting
  keepFilesAndSignIns: boolean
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

function fromElectronSiteMode(mode: 'all' | 'allowlist' | 'denylist'): BrowserSitePolicyModeSetting {
  switch (mode) {
    case 'all': return 'any'
    case 'allowlist': return 'listed-only'
    case 'denylist': return 'ask-new'
    /* v8 ignore next 2 -- closed union exhaustiveness guard */
    default: return assertNever(mode, 'SitePolicyMode')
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

/**
 * Host-owned settings coordinator backing the `Settings › Computer use` section (`CU-11`, `BT-3`, `DK-7`).
 */
export class ComputerUseSettingsCoordinator {
  private readonly state: PersistedComputerUseState = {
    browserMode: 'builtin-tab',
    separateProfile: true,
    sitePolicyMode: 'any',
    allowedOrigins: [],
    blockedOrigins: [],
    fullScreenEnabled: true,
    shortcut: 'Control+Alt+Space',
    shortcutConflict: undefined,
    speed: 'balanced',
    confirmationPosture: 'always-confirm-sensitive',
    firstUseSheetSeen: false,
    defaultSizePreset: 'medium',
    defaultSource: 'local-docker',
    sshProfileId: undefined,
    cloudEndpoint: undefined,
    registryMirror: undefined,
    idleSleep: '15m',
    keepFilesAndSignIns: true,
  }

  private preferenceWrites = Promise.resolve()

  /**
   * @param ctx - Host services for browser tabs, screen sessions, runtime and residents.
   * @param onBrowserModeChanged - Reconnect open Host views when the Agent browser route changes.
   */
  constructor(private readonly ctx: Context, private readonly onBrowserModeChanged?: () => void) {
    const rootBus = ctx.root as Context & { on(name: string, listener: (payload: unknown) => void): () => void }
    ctx.effect(() => rootBus.on('screen/shortcut-status', (raw) => {
      if (typeof raw !== 'object' || raw === null) return
      const record = raw as Record<string, unknown>
      if (typeof record.accelerator === 'string' && record.accelerator.length > 0) {
        this.state.shortcut = record.accelerator
      }
      if (record.conflict === true && typeof record.reason === 'string') {
        this.state.shortcutConflict = record.reason
      } else if (record.registered === true) {
        this.state.shortcutConflict = undefined
      }
    }), 'computer-use-settings: shortcut status')
  }

  /** Browser route shared with the Agent's Host browser tools. */
  get browserMode(): BrowserModeSetting {
    return this.ctx.get('browserEnvironment')?.hostBrowserMode?.() ?? this.state.browserMode
  }

  /**
   * Read the unified Settings › Computer use snapshot (`Browser`, `Full screen`, `Agents' computers`).
   * @param agent - Active Session owner.
   * @param signal - Cancels live probes.
   * @returns Complete settings snapshot ready for the Client UI.
   */
  async snapshot(agent: Agent, signal: AbortSignal): Promise<ComputerUseSettingsSnapshot> {
    signal.throwIfAborted()
    const [containerRuntime, permissions, preferences] = await Promise.all([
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
        () => [...DEFAULT_DENIED_PERMISSIONS],
      ),
      this.readPreferences(),
    ])
    signal.throwIfAborted()

    const browserTabs = resolveAgentBrowserTabs(this.ctx)
    const livePolicy = browserTabs?.getSitePolicy?.()
    const sitePolicyMode = livePolicy === undefined ? this.state.sitePolicyMode : fromElectronSiteMode(livePolicy.mode)
    const allowedOrigins = livePolicy === undefined ? [...this.state.allowedOrigins] : [...livePolicy.allow]
    const blockedOrigins = livePolicy === undefined ? [...this.state.blockedOrigins] : [...livePolicy.deny]

    const residents = (resolveResidentsService(this.ctx)?.list() ?? []).filter(resident => resident.state !== 'archived')
    const envRecords = residents.length > 0 && typeof this.ctx.environments.list === 'function' ? this.ctx.environments.list() : []
    const byResident = new Map<string, (typeof envRecords)[number]>()
    for (const record of envRecords) {
      if (record.state === 'destroyed' || record.owner.kind !== 'resident' || byResident.has(record.owner.id)) continue
      byResident.set(record.owner.id, record)
    }
    const activeTab = browserTabs?.inspect(agent)

    const partitions = residents.length > 0
      ? residents.map(resident => ({
        residentId: resident.id,
        name: resident.name?.trim() || resident.charter.name?.trim() || resident.id,
        partitionKey: resident.id,
        activeTab: activeTab?.partitionKey === resident.id,
      }))
      : [{
        residentId: agent.id,
        name: 'Default agent',
        partitionKey: agent.id,
        activeTab: activeTab !== undefined,
      }]

    const agents = residents.map((resident) => {
      const name = resident.name?.trim() || resident.charter.name?.trim() || resident.id
      const record = byResident.get(resident.id)
      const hasComputer = resident.charter.environment?.mode === 'own' || record !== undefined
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
        ? (cpus !== undefined && cpus <= 2 ? 'small' : cpus !== undefined && cpus >= 8 ? 'large' : this.state.defaultSizePreset)
        : undefined
      const provider = record?.provider ?? resident.charter.environment?.request?.provider
      const source: DeskProviderSource | undefined = !hasComputer
        ? undefined
        : provider === 'ssh'
          ? 'remote-ssh'
          : provider?.includes('cloud') === true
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

    const downloadFolder = join(agent.session.header.cwd ?? process.cwd(), 'downloads')

    return {
      browser: {
        mode: this.browserMode,
        separateProfile: this.state.separateProfile,
        sitePolicyMode,
        allowedOrigins,
        blockedOrigins,
        downloadFolder,
        partitions,
      },
      fullScreen: {
        enabled: this.state.fullScreenEnabled,
        shortcut: this.state.shortcut,
        ...(this.state.shortcutConflict === undefined ? {} : { shortcutConflict: this.state.shortcutConflict }),
        permissions,
        speed: this.state.speed,
        confirmationPosture: this.state.confirmationPosture,
        ...preferences,
        ...readVoiceModel(this.ctx),
        firstUseSheetSeen: this.state.firstUseSheetSeen,
      },
      agentsComputers: {
        containerRuntime,
        defaultSizePreset: this.state.defaultSizePreset,
        defaultSource: this.state.defaultSource,
        ...(this.state.sshProfileId === undefined ? {} : { sshProfileId: this.state.sshProfileId }),
        ...(this.state.cloudEndpoint === undefined ? {} : { cloudEndpoint: this.state.cloudEndpoint }),
        ...(this.state.registryMirror === undefined ? {} : { registryMirror: this.state.registryMirror }),
        idleSleep: this.state.idleSleep,
        keepFilesAndSignIns: this.state.keepFilesAndSignIns,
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
    if (patch.fullScreen?.voiceMode !== undefined) {
      await configureVoiceMode(this.ctx, patch.fullScreen.voiceMode)
      signal.throwIfAborted()
    }
    if (patch.browser !== undefined) {
      if (patch.browser.mode !== undefined && patch.browser.mode !== this.browserMode) {
        this.ctx.get('browserEnvironment')?.setHostBrowserMode?.(patch.browser.mode)
        this.state.browserMode = patch.browser.mode
        this.onBrowserModeChanged?.()
      }
      if (patch.browser.separateProfile !== undefined) this.state.separateProfile = patch.browser.separateProfile
      if (patch.browser.sitePolicyMode !== undefined) this.state.sitePolicyMode = patch.browser.sitePolicyMode
      if (patch.browser.allowedOrigins !== undefined) this.state.allowedOrigins = normalizeOriginList(patch.browser.allowedOrigins)
      if (patch.browser.blockedOrigins !== undefined) this.state.blockedOrigins = normalizeOriginList(patch.browser.blockedOrigins)
      const browserTabs = resolveAgentBrowserTabs(this.ctx)
      if (typeof browserTabs?.updateSitePolicy === 'function') {
        browserTabs.updateSitePolicy({
          mode: toElectronSiteMode(this.state.sitePolicyMode),
          allow: [...this.state.allowedOrigins],
          deny: [...this.state.blockedOrigins],
        })
      }
    }
    if (patch.fullScreen !== undefined) {
      if (patch.fullScreen.enabled !== undefined) this.state.fullScreenEnabled = patch.fullScreen.enabled
      if (patch.fullScreen.shortcut !== undefined) {
        const trimmed = patch.fullScreen.shortcut.trim()
        if (trimmed.length > 0) {
          this.state.shortcut = trimmed
          this.state.shortcutConflict = undefined
          const emitter = this.ctx.root as Context & { emit(name: string, payload: unknown): void }
          emitter.emit('screen/shortcut-configure', { accelerator: trimmed })
        }
      }
      if (patch.fullScreen.speed !== undefined) this.state.speed = patch.fullScreen.speed
      if (patch.fullScreen.confirmationPosture !== undefined) this.state.confirmationPosture = patch.fullScreen.confirmationPosture
      if (patch.fullScreen.firstUseSheetSeen !== undefined) this.state.firstUseSheetSeen = patch.fullScreen.firstUseSheetSeen
      if (patch.fullScreen.preferencesText !== undefined) {
        await this.savePreferences(patch.fullScreen.preferencesText, signal)
      }
    }
    if (patch.agentsComputers !== undefined) {
      if (patch.agentsComputers.defaultSizePreset !== undefined) this.state.defaultSizePreset = patch.agentsComputers.defaultSizePreset
      if (patch.agentsComputers.defaultSource !== undefined) this.state.defaultSource = patch.agentsComputers.defaultSource
      if ('sshProfileId' in patch.agentsComputers) this.state.sshProfileId = patch.agentsComputers.sshProfileId
      if ('cloudEndpoint' in patch.agentsComputers) this.state.cloudEndpoint = patch.agentsComputers.cloudEndpoint
      if ('registryMirror' in patch.agentsComputers) this.state.registryMirror = patch.agentsComputers.registryMirror
      if (patch.agentsComputers.idleSleep !== undefined) this.state.idleSleep = patch.agentsComputers.idleSleep
      if (patch.agentsComputers.keepFilesAndSignIns !== undefined) {
        this.state.keepFilesAndSignIns = patch.agentsComputers.keepFilesAndSignIns
      }
    }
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
    await browserTabs?.clearPartition?.(partitionKey)
  }

  /**
   * Reset the first-use introduction sheet flag so `"Show again"` displays the full-screen intro sheet.
   */
  resetFirstUseSheet(): void {
    this.state.firstUseSheetSeen = false
    const emitter = this.ctx.root as Context & { emit(name: string, payload: unknown): void }
    emitter.emit('screen/first-use-reset', {})
  }

  private async readPermissions(signal: AbortSignal): Promise<readonly ScreenPermissionItem[]> {
    const hostScreen = resolveHostScreenService(this.ctx)
    if (hostScreen === undefined) return [...DEFAULT_DENIED_PERMISSIONS]
    try {
      const perms = await hostScreen.checkPermissions(signal)
      return [
        { id: 'screen-recording', granted: perms.screenRecording, required: true },
        { id: 'accessibility', granted: perms.accessibility, required: true },
      ]
    } catch (_probeErr) {
      return [...DEFAULT_DENIED_PERMISSIONS]
    }
  }
}
