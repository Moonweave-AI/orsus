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
  readContainerRuntimeReadiness,
  resolveAgentBrowserTabs,
  resolveResidentsService,
} from './desks.ts'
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
  preferencesText: string
  voiceMode: VoiceStreamingModeSetting
  voiceModelStatus: 'ready' | 'downloading' | 'not-installed'
  voiceModelLabel: string
  firstUseSheetSeen: boolean
  defaultSizePreset: DeskSizePreset
  defaultSource: DeskProviderSource
  sshProfileId: string | undefined
  cloudEndpoint: string | undefined
  registryMirror: string | undefined
  idleSleep: IdleSleepTimeoutSetting
  keepFilesAndSignIns: boolean
}

interface ScreenPreferencesTargetLike {
  savePreferences?(text: string, signal?: AbortSignal): Promise<void>
  getPreferences?(signal?: AbortSignal): Promise<string | undefined>
}

function resolveScreenPreferencesTarget(ctx: Context): ScreenPreferencesTargetLike | undefined {
  const candidate: unknown = ctx.get('screenSession' as string)
  if (typeof candidate !== 'object' || candidate === null) return undefined
  return candidate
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
    preferencesText: '',
    voiceMode: 'local',
    voiceModelStatus: 'ready',
    voiceModelLabel: 'Whisper Small (local)',
    firstUseSheetSeen: false,
    defaultSizePreset: 'medium',
    defaultSource: 'local-docker',
    sshProfileId: undefined,
    cloudEndpoint: undefined,
    registryMirror: undefined,
    idleSleep: '15m',
    keepFilesAndSignIns: true,
  }

  /** @param ctx - Host Cordis context bridging browser tabs, host screen, screen session, container runtime, and residents. */
  constructor(private readonly ctx: Context) {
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

  /**
   * Read the unified Settings › Computer use snapshot (`Browser`, `Full screen`, `Agents' computers`).
   * @param agent - Active Session owner.
   * @param signal - Cancels live probes.
   * @returns Complete settings snapshot ready for the Client UI.
   */
  async snapshot(agent: Agent, signal: AbortSignal): Promise<ComputerUseSettingsSnapshot> {
    signal.throwIfAborted()
    const [containerRuntime, permissions] = await Promise.all([
      readContainerRuntimeReadiness(this.ctx, signal, false),
      this.readPermissions(signal),
    ])

    const browserTabs = resolveAgentBrowserTabs(this.ctx)
    const livePolicy = browserTabs?.getSitePolicy?.()
    const sitePolicyMode = livePolicy === undefined ? this.state.sitePolicyMode : fromElectronSiteMode(livePolicy.mode)
    const allowedOrigins = livePolicy === undefined ? [...this.state.allowedOrigins] : [...livePolicy.allow]
    const blockedOrigins = livePolicy === undefined ? [...this.state.blockedOrigins] : [...livePolicy.deny]

    const residents = (resolveResidentsService(this.ctx)?.list() ?? []).filter(resident => resident.state !== 'archived')
    const envRecords = typeof this.ctx.environments.list === 'function' ? this.ctx.environments.list() : []
    const activeTab = browserTabs?.inspect(agent)

    const partitions = residents.length > 0
      ? residents.map(resident => ({
        residentId: resident.id,
        name: resident.name?.trim() || resident.charter.name?.trim() || resident.id,
        partitionKey: resident.id,
        activeTab: activeTab !== undefined && activeTab.tabId.includes(resident.id),
      }))
      : [{
        residentId: agent.id,
        name: 'Default agent',
        partitionKey: agent.id,
        activeTab: activeTab !== undefined,
      }]

    const agents = residents.map((resident) => {
      const name = resident.name?.trim() || resident.charter.name?.trim() || resident.id
      const record = envRecords.find(
        rec => rec.owner.kind === 'resident' && rec.owner.id === resident.id && rec.state !== 'destroyed',
      )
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

    const prefTarget = resolveScreenPreferencesTarget(this.ctx)
    if (typeof prefTarget?.getPreferences === 'function') {
      const remoteText = await prefTarget.getPreferences(signal).catch(() => undefined)
      if (typeof remoteText === 'string') this.state.preferencesText = remoteText
    }

    const downloadFolder = join(agent.session.header.cwd ?? process.cwd(), 'downloads')

    return {
      browser: {
        mode: this.state.browserMode,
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
        preferencesText: this.state.preferencesText,
        voiceMode: this.state.voiceMode,
        voiceModelStatus: this.state.voiceModelStatus,
        voiceModelLabel: this.state.voiceModelLabel,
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
    if (patch.browser !== undefined) {
      if (patch.browser.mode !== undefined) this.state.browserMode = patch.browser.mode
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
      if (patch.fullScreen.voiceMode !== undefined) this.state.voiceMode = patch.fullScreen.voiceMode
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
    this.state.preferencesText = text
    const prefTarget = resolveScreenPreferencesTarget(this.ctx)
    if (typeof prefTarget?.savePreferences === 'function') {
      await prefTarget.savePreferences(text, signal)
    }
    const emitter = this.ctx.root as Context & { emit(name: string, payload: unknown): void }
    emitter.emit('screen/preferences-updated', { preferencesText: text })
    return text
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
    if (hostScreen === undefined) {
      return [
        { id: 'screen-recording', granted: false, required: true },
        { id: 'accessibility', granted: false, required: true },
        { id: 'microphone', granted: false, required: false },
      ]
    }
    try {
      const perms = await hostScreen.checkPermissions(signal)
      return [
        { id: 'screen-recording', granted: perms.screenRecording, required: true },
        { id: 'accessibility', granted: perms.accessibility, required: true },
        { id: 'microphone', granted: perms.listenEvent, required: false },
      ]
    } catch (_probeErr) {
      return [
        { id: 'screen-recording', granted: false, required: true },
        { id: 'accessibility', granted: false, required: true },
        { id: 'microphone', granted: false, required: false },
      ]
    }
  }
}
