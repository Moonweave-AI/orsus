/**
 * `Settings › Computer use` section (`CU-11`, `BT-3`, `DK-7`), registered via `settings.section` slot
 * (`id: 'computer-use'`, `order: 25`) with three calm subsections matching Design Lab `ComputerUse.tsx`:
 * Browser, Full screen, and Agents' computers.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/ComputerUseSettings
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Button,
  ConfirmDialog,
  Input,
  QuietArea,
  SettingCard,
  SettingItem,
  SettingSection,
  Switch,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  BrowserModeSetting,
  BrowserSitePolicyModeSetting,
  ComputerUseSettingsPatch,
  ComputerUseSettingsSnapshot,
  DeskLifecycleRequest,
  DeskProviderSource,
  DeskSizePreset,
  FullScreenSpeedSetting,
  IdleSleepTimeoutSetting,
  ScreenPermissionItem,
  VoiceStreamingModeSetting,
} from '../types.ts'
import type { EnvironmentViewKey, NS } from './locales.ts'
import type { EnvironmentViewRemote } from './model.ts'
import css from './environment-view.module.css'

/** Injected collaborators for {@link ComputerUseSettingsSection}. */
export interface ComputerUseSettingsInjected {
  /** Keep the view bound to the current Session even while the settings dialog stays open. */
  readonly hooks: { readonly mountedSession: ObservableSnapshot<SessionId | undefined> }
  /** Resolves an active Session id for RPC calls. */
  readonly resolveSessionId: () => Promise<SessionId>
  /** Host environmentView Remote client. */
  readonly remote: EnvironmentViewRemote
  /** Optional OS System Settings opener (Electron desktop bridge or test hook). */
  readonly onOpenSystemSettings?: ((permission: ScreenPermissionItem['id']) => void) | undefined
  /** Optional callback launching a live full-screen session (`"Try it"` / `"Show again"`). */
  readonly onTryFullScreen?: (() => void) | undefined
}

/** Props of {@link ComputerUseSettingsSection}. */
export type ComputerUseSettingsProps = InjectFace<ComputerUseSettingsInjected> & PropsLocale<typeof NS>

function useMicrophonePermission(): PermissionState | undefined {
  const [permission, setPermission] = useState<PermissionState>()
  useEffect(() => {
    let active = true
    let observed: PermissionStatus | undefined
    const update = () => { setPermission(observed?.state) }
    const observe = async () => {
      try {
        const status = await navigator.permissions.query({ name: 'microphone' })
        if (!active) return
        observed = status
        observed.addEventListener('change', update)
        update()
      } catch {
        // Some clients do not implement the microphone permission descriptor.
        if (active) setPermission(undefined)
      }
    }
    void observe()
    return () => {
      active = false
      observed?.removeEventListener('change', update)
    }
  }, [])
  return permission
}

function parseOriginInput(raw: string): string[] {
  return raw
    .split(/[,\n]+/u)
    .map(item => item.trim())
    .filter(item => item.length > 0 && !/\s/u.test(item))
}

function formatKeyChord(event: KeyboardEvent<HTMLButtonElement>): string | null {
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return null
  const parts: string[] = []
  if (event.ctrlKey) parts.push('Control')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  if (event.metaKey) parts.push('Meta')
  if (parts.length === 0) return null
  const keyName = event.code === 'Space'
    ? 'Space'
    : event.code.startsWith('Key')
      ? event.code.slice(3)
      : event.code.startsWith('Digit')
        ? event.code.slice(5)
        : event.code
  parts.push(keyName)
  return parts.join('+')
}

function permissionLabelKey(id: ScreenPermissionItem['id']): EnvironmentViewKey {
  switch (id) {
    case 'screen-recording': return 'settings.fullScreen.perm.screenRecording'
    case 'accessibility': return 'settings.fullScreen.perm.accessibility'
    case 'microphone': return 'settings.fullScreen.perm.microphone'
  }
}

// Must exceed environment-docker's DEFAULT_PROBE_TIMEOUT_MS (2000ms) and cold session creation.
const SETTINGS_LOAD_TIMEOUT_MS = 10_000

/**
 * Render `Settings › Computer use` (`Browser`, `Full screen`, and `Agents' computers`).
 * @param props - Remote client, session resolver, optional OS settings opener, and bound locale translator.
 * @returns Complete Computer Use settings section.
 */
export function ComputerUseSettingsSection(props: ComputerUseSettingsProps): ReactNode {
  const { useMountedSession, remote, resolveSessionId, t } = props
  const mounted = useMountedSession(id => id)
  const [attempt, setAttempt] = useState(0)
  const [target, setTarget] = useState<{ remote: EnvironmentViewRemote; mounted: SessionId | undefined; id: SessionId | null }>()

  useEffect(() => {
    let active = true
    if (remote.getComputerUseSettings === undefined) {
      setTarget({ remote, mounted, id: null })
      return () => { active = false }
    }
    const timer = setTimeout(() => {
      if (active) setTarget({ remote, mounted, id: null })
    }, SETTINGS_LOAD_TIMEOUT_MS)
    const resolve = async () => {
      try {
        const id = mounted ?? await resolveSessionId()
        if (active) {
          clearTimeout(timer)
          setTarget(old => old?.remote === remote && old.mounted === mounted && old.id === id ? old : { remote, mounted, id })
        }
      } catch {
        if (active) {
          clearTimeout(timer)
          setTarget({ remote, mounted, id: null })
        }
      }
    }
    void resolve()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [attempt, mounted, remote, resolveSessionId])

  if (remote.getComputerUseSettings === undefined) {
    return (
      <section className={css.settingsRoot} aria-label={t('settings.sectionTitle')} data-testid="settings-computer-use-section">
        <p role="status" className={css.settingsStatus}>{t('settings.unavailable')}</p>
      </section>
    )
  }

  if (target?.remote !== remote || target.mounted !== mounted || target.id === null) {
    return (
      <section className={css.settingsRoot} aria-label={t('settings.sectionTitle')} data-testid="settings-computer-use-section">
        {target?.remote === remote && target.id === null ? (
          <>
            <p role="alert" className={css.settingsError}>{t('settings.loadFailed')}</p>
            <Button className={css.settingsRetry} size="sm" variant="ghost" onClick={() => { setTarget(undefined); setAttempt(value => value + 1) }}>
              {t('settings.retry')}
            </Button>
          </>
        ) : <p role="status" className={css.settingsStatus}>{t('settings.loading')}</p>}
      </section>
    )
  }
  return <SessionSettings key={target.id} {...props} sessionId={target.id} />
}

function SessionSettings(props: ComputerUseSettingsProps & { readonly sessionId: SessionId }): ReactNode {
  const { sessionId, remote, onOpenSystemSettings, onTryFullScreen, t } = props
  const resolveSessionId = async () => {
    const current = await props.resolveSessionId()
    if (current !== sessionId) throw new Error('Computer-use settings session changed')
    return sessionId
  }
  const microphone = useMicrophonePermission()
  const [snapshot, setSnapshot] = useState<ComputerUseSettingsSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  const [errorNotice, setErrorNotice] = useState<string | null>(null)
  const [allowedDraft, setAllowedDraft] = useState('')
  const [blockedDraft, setBlockedDraft] = useState('')
  const [prefsDraft, setPrefsDraft] = useState<string>()
  const [mirrorDraft, setMirrorDraft] = useState('')
  const [recordingShortcut, setRecordingShortcut] = useState(false)
  const [clearingKey, setClearingKey] = useState<string | null>(null)
  const [reprobing, setReprobing] = useState(false)
  const [pendingRemoveAgent, setPendingRemoveAgent] = useState<{
    readonly residentId: string
    readonly name: string
    readonly environmentId: string
  } | null>(null)

  const syncDrafts = useCallback((next: ComputerUseSettingsSnapshot) => {
    setSnapshot(next)
    setAllowedDraft(next.browser.allowedOrigins.join(', '))
    setBlockedDraft(next.browser.blockedOrigins.join(', '))
    setMirrorDraft(next.agentsComputers.registryMirror ?? '')
  }, [])

  const reading = useRef<AbortController | null>(null)
  const load = useCallback(async () => {
    reading.current?.abort()
    const controller = new AbortController()
    reading.current = controller
    const { signal } = controller
    setLoading(true)
    setLoadFailed(false)
    const timer = setTimeout(() => {
      controller.abort()
      setLoadFailed(true)
      setLoading(false)
    }, SETTINGS_LOAD_TIMEOUT_MS)
    const onAbort = (): void => { clearTimeout(timer) }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const result = await remote.getComputerUseSettings?.(sessionId, signal)
      if (signal.aborted) return
      if (result?.ok) syncDrafts(result.value)
      else setLoadFailed(true)
    } catch {
      if (!signal.aborted) setLoadFailed(true)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (!signal.aborted) setLoading(false)
    }
  }, [remote, sessionId, syncDrafts])

  useEffect(() => {
    void load()
    return () => { reading.current?.abort() }
  }, [load])

  const patchSettings = async (patch: ComputerUseSettingsPatch, customSavedMessage?: string): Promise<void> => {
    if (remote.updateComputerUseSettings === undefined || saving) return
    const failure = patch.fullScreen?.voiceMode === undefined ? t('settings.saveFailed') : t('settings.fullScreen.voiceSaveFailed')
    setSaving(true)
    setErrorNotice(null)
    setSavedNotice(null)
    try {
      const sessionId = await resolveSessionId()
      const result = await remote.updateComputerUseSettings(sessionId, patch, new AbortController().signal)
      if (!result.ok) {
        setErrorNotice(failure)
      } else {
        syncDrafts(result.value)
        if (patch.fullScreen?.preferencesText !== undefined) {
          setPrefsDraft(draft => draft === patch.fullScreen?.preferencesText ? undefined : draft)
        }
        setSavedNotice(customSavedMessage ?? t('settings.saved'))
      }
    } catch {
      setErrorNotice(failure)
    } finally {
      setSaving(false)
    }
  }

  const handleSavePreferences = async (): Promise<void> => {
    if (saving || snapshot === null || snapshot.fullScreen.preferencesUnavailable) return
    const text = prefsDraft ?? snapshot.fullScreen.preferencesText
    if (remote.saveScreenPreferences === undefined) {
      await patchSettings({ fullScreen: { preferencesText: text } }, t('settings.fullScreen.prefsSaved'))
      return
    }
    setSaving(true)
    setErrorNotice(null)
    setSavedNotice(null)
    try {
      const sessionId = await resolveSessionId()
      const res = await remote.saveScreenPreferences(sessionId, text, new AbortController().signal)
      if (!res.ok) {
        setErrorNotice(t('settings.saveFailed'))
      } else {
        setSnapshot(current => current === null ? null : {
          ...current, fullScreen: { ...current.fullScreen, preferencesText: res.value },
        })
        setPrefsDraft(draft => draft === text ? undefined : draft)
        setSavedNotice(t('settings.fullScreen.prefsSaved'))
      }
    } catch {
      setErrorNotice(t('settings.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const handleClearPartition = async (partitionKey: string, name: string): Promise<void> => {
    if (remote.clearAgentBrowserPartition === undefined || clearingKey !== null) return
    setClearingKey(partitionKey)
    setErrorNotice(null)
    setSavedNotice(null)
    try {
      const sessionId = await resolveSessionId()
      const res = await remote.clearAgentBrowserPartition(sessionId, partitionKey, new AbortController().signal)
      if (res.ok) setSavedNotice(t('settings.browser.partitionCleared', { name }))
      else setErrorNotice(t('settings.saveFailed'))
    } catch {
      setErrorNotice(t('settings.saveFailed'))
    } finally {
      setClearingKey(null)
    }
  }

  const handleResetFirstUse = async (): Promise<void> => {
    if (remote.resetFirstUseSheet === undefined) return
    setErrorNotice(null)
    setSavedNotice(null)
    try {
      const sessionId = await resolveSessionId()
      const res = await remote.resetFirstUseSheet(sessionId, new AbortController().signal)
      if (res.ok) {
        setSavedNotice(t('settings.fullScreen.showAgainDone'))
        onTryFullScreen?.()
      } else {
        setErrorNotice(t('settings.saveFailed'))
      }
    } catch {
      setErrorNotice(t('settings.saveFailed'))
    }
  }

  const handleReprobeRuntime = async (): Promise<void> => {
    if (remote.reprobeContainerRuntime === undefined || reprobing) return
    setReprobing(true)
    setErrorNotice(null)
    try {
      const sessionId = await resolveSessionId()
      const res = await remote.reprobeContainerRuntime(sessionId, new AbortController().signal)
      if (res.ok) {
        setSnapshot(current => current === null ? null : {
          ...current,
          agentsComputers: { ...current.agentsComputers, containerRuntime: res.value },
        })
      } else {
        setErrorNotice(t('settings.loadFailed'))
      }
    } catch {
      setErrorNotice(t('settings.loadFailed'))
    } finally {
      setReprobing(false)
    }
  }

  const handleLifecycle = async (request: DeskLifecycleRequest): Promise<void> => {
    if (remote.deskLifecycle === undefined || saving) return
    setSaving(true)
    setErrorNotice(null)
    setSavedNotice(null)
    try {
      const sessionId = await resolveSessionId()
      const res = await remote.deskLifecycle(sessionId, request, new AbortController().signal)
      if (!res.ok) {
        setErrorNotice(res.error.message || t('settings.saveFailed'))
      } else {
        await load()
        setSavedNotice(t('settings.saved'))
      }
    } catch {
      setErrorNotice(t('settings.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <section className={css.settingsRoot} aria-label={t('settings.sectionTitle')} data-testid="settings-computer-use-section">
        <p role="status" className={css.settingsStatus}>{t('settings.loading')}</p>
      </section>
    )
  }

  if (loadFailed || snapshot === null) {
    return (
      <section className={css.settingsRoot} aria-label={t('settings.sectionTitle')} data-testid="settings-computer-use-section">
        <p role="alert" className={css.settingsError}>{t('settings.loadFailed')}</p>
        <Button className={css.settingsRetry} size="sm" variant="ghost" onClick={() => { void load() }}>
          {t('settings.retry')}
        </Button>
      </section>
    )
  }

  const { browser, fullScreen, agentsComputers } = snapshot
  const permissions: ScreenPermissionItem[] = [
    ...fullScreen.permissions.filter(item => item.id !== 'microphone'),
    { id: 'microphone', required: false, granted: microphone === 'granted' },
  ]
  const runtime = agentsComputers.containerRuntime
  const missingScreenRecording = fullScreen.permissions.some(perm => perm.id === 'screen-recording' && !perm.granted)
  const voiceStatusKeys = {
    ready: 'settings.fullScreen.voiceModelReady',
    selected: 'settings.fullScreen.voiceModelSelected',
    standby: 'settings.fullScreen.voiceModelStandby',
    preparing: 'settings.fullScreen.voiceModelPreparing',
    downloading: 'settings.fullScreen.voiceModelDownloading',
    'not-installed': 'settings.fullScreen.voiceModelMissing',
    unavailable: 'settings.fullScreen.voiceModelUnavailable',
  } as const

  return (
    <section
      className={css.settingsRoot}
      aria-label={t('settings.sectionTitle')}
      aria-busy={saving}
      data-testid="settings-computer-use-section"
    >
      {missingScreenRecording && (
        <div className={css.settingsPermBanner} role="status" data-cu-perm-banner="">
          <span className={css.settingsPermBannerCopy}>{t('settings.fullScreen.permBannerMissing')}</span>
          <Button
            size="sm"
            variant="ghost"
            data-cu-perm-banner-open=""
            onClick={() => { onOpenSystemSettings?.('screen-recording') }}
          >
            {t('settings.fullScreen.openSystemSettings')}
          </Button>
        </div>
      )}
      {/* 1. Browser (BT-3) */}
      <SettingSection title={t('settings.browser.title')} description={t('settings.browser.desc')}>
        <SettingCard>
          <SettingItem
            label={t('settings.browser.modeLabel')}
            description={t('settings.browser.modeDesc')}
            control={(
              <select
                className={css.settingsSelect}
                aria-label={t('settings.browser.modeLabel')}
                value={browser.mode}
                disabled={saving}
                data-cu-browser-mode=""
                onChange={(event) => {
                  void patchSettings({ browser: { mode: event.target.value as BrowserModeSetting } })
                }}
              >
                <option value="builtin-tab">{t('settings.browser.mode.builtin')}</option>
                <option value="external-browser">{t('settings.browser.mode.external')}</option>
              </select>
            )}
          />
          <SettingItem
            label={t('settings.browser.profileLabel')}
            description={t('settings.browser.profileDesc')}
            control={(
              <Switch
                checked={browser.separateProfile}
                label={t('settings.browser.profileLabel')}
                disabled={saving}
                onChange={(checked) => { void patchSettings({ browser: { separateProfile: checked } }) }}
              />
            )}
          />
          <SettingItem
            label={t('settings.browser.sitePolicyLabel')}
            description={t('settings.browser.sitePolicyDesc')}
            control={(
              <select
                className={css.settingsSelect}
                aria-label={t('settings.browser.sitePolicyLabel')}
                value={browser.sitePolicyMode}
                disabled={saving}
                data-cu-site-policy=""
                onChange={(event) => {
                  void patchSettings({ browser: { sitePolicyMode: event.target.value as BrowserSitePolicyModeSetting } })
                }}
              >
                <option value="any">{t('settings.browser.sitePolicy.any')}</option>
                <option value="ask-new">{t('settings.browser.sitePolicy.askNew')}</option>
                <option value="listed-only">{t('settings.browser.sitePolicy.listedOnly')}</option>
              </select>
            )}
          />
          <div className={css.settingsStackedRow}>
            <label className={css.giveField}>
              <span className={css.giveFieldLabel}>{t('settings.browser.allowedOriginsLabel')}</span>
              <Input
                value={allowedDraft}
                placeholder={t('settings.browser.allowedOriginsPlaceholder')}
                disabled={saving}
                data-cu-allowed-origins=""
                onChange={(event) => { setAllowedDraft(event.target.value) }}
              />
            </label>
            <label className={css.giveField}>
              <span className={css.giveFieldLabel}>{t('settings.browser.blockedOriginsLabel')}</span>
              <Input
                value={blockedDraft}
                placeholder={t('settings.browser.blockedOriginsPlaceholder')}
                disabled={saving}
                data-cu-blocked-origins=""
                onChange={(event) => { setBlockedDraft(event.target.value) }}
              />
            </label>
            <div className={css.settingsInlineActions}>
              <Button
                size="sm"
                variant="ghost"
                disabled={saving}
                data-cu-save-origins=""
                onClick={() => {
                  void patchSettings({
                    browser: {
                      allowedOrigins: parseOriginInput(allowedDraft),
                      blockedOrigins: parseOriginInput(blockedDraft),
                    },
                  })
                }}
              >
                {t('settings.browser.saveOrigins')}
              </Button>
            </div>
          </div>
          <SettingItem
            label={t('settings.browser.downloadsLabel')}
            description={t('settings.browser.downloadsDesc')}
            control={<code className={css.settingsPath} data-cu-downloads-folder="">{browser.downloadFolder}</code>}
          />
          <div className={css.settingsStackedRow}>
            <span className={css.giveFieldLabel}>{t('settings.browser.partitionsLabel')}</span>
            <p className={css.settingsHint}>{t('settings.browser.partitionsDesc')}</p>
            <div className={css.settingsPartitionList}>
              {browser.partitions.map(partition => (
                <div key={partition.partitionKey} className={css.settingsPartitionRow}>
                  <span className={css.settingsPartitionName}>{partition.name}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={clearingKey !== null}
                    data-cu-clear-partition={partition.partitionKey}
                    onClick={() => { void handleClearPartition(partition.partitionKey, partition.name) }}
                  >
                    {t(clearingKey === partition.partitionKey ? 'settings.browser.clearingPartition' : 'settings.browser.clearPartition')}
                  </Button>
                </div>
              ))}
            </div>
          </div>
        </SettingCard>
      </SettingSection>

      {/* 2. Full screen (CU-11) */}
      <SettingSection
        title={t('settings.fullScreen.title')}
        description={t('settings.fullScreen.desc')}
        action={(
          <Button
            size="sm"
            variant="ghost"
            disabled={saving || !fullScreen.enabled}
            data-cu-try-it=""
            onClick={() => { onTryFullScreen?.() }}
          >
            {t('settings.fullScreen.tryIt')}
          </Button>
        )}
      >
        <SettingCard>
          <SettingItem
            label={t('settings.fullScreen.enableLabel')}
            description={t('settings.fullScreen.enableDesc')}
            control={(
              <Switch
                checked={fullScreen.enabled}
                label={t('settings.fullScreen.enableLabel')}
                disabled={saving}
                onChange={(checked) => { void patchSettings({ fullScreen: { enabled: checked } }) }}
              />
            )}
          />
          <SettingItem
            label={t('settings.fullScreen.shortcutLabel')}
            description={t('settings.fullScreen.shortcutDesc')}
            hint={fullScreen.shortcutConflict}
            control={(
              <div className={css.settingsShortcutRow}>
                <code className={css.settingsShortcutKey} data-cu-shortcut-value="">{fullScreen.shortcut}</code>
                <button
                  type="button"
                  className={css.settingsShortcutBtn}
                  disabled={saving}
                  data-cu-shortcut-record=""
                  onClick={() => { setRecordingShortcut(prev => !prev) }}
                  onKeyDown={(event) => {
                    if (!recordingShortcut) return
                    event.preventDefault()
                    if (event.key === 'Escape') {
                      setRecordingShortcut(false)
                      return
                    }
                    const chord = formatKeyChord(event)
                    if (chord !== null) {
                      setRecordingShortcut(false)
                      void patchSettings({ fullScreen: { shortcut: chord } })
                    }
                  }}
                >
                  {t(recordingShortcut ? 'settings.fullScreen.shortcutRecording' : 'settings.fullScreen.shortcutRecord')}
                </button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={saving || fullScreen.shortcut === 'Control+Alt+Space'}
                  onClick={() => { void patchSettings({ fullScreen: { shortcut: 'Control+Alt+Space' } }) }}
                >
                  {t('settings.fullScreen.shortcutReset')}
                </Button>
              </div>
            )}
          />
          <div className={css.settingsStackedRow}>
            <span className={css.giveFieldLabel}>{t('settings.fullScreen.permissionsLabel')}</span>
            <p className={css.settingsHint}>{t('settings.fullScreen.permissionsDesc')}</p>
            <div className={css.settingsPermList} data-cu-permissions="">
              {permissions.map(perm => (
                <div key={perm.id} className={css.settingsPermRow} data-perm-id={perm.id} data-granted={perm.granted ? '' : undefined}>
                  <span className={css.settingsPermName}>{t(permissionLabelKey(perm.id))}</span>
                  <div className={css.settingsPermRight}>
                    <span className={css.settingsPermBadge} data-granted={perm.granted ? '' : undefined}>
                      {t(perm.id === 'microphone' && microphone === undefined
                        ? 'settings.fullScreen.perm.unknown'
                        : perm.granted ? 'settings.fullScreen.perm.granted' : 'settings.fullScreen.perm.missing')}
                    </span>
                    {!perm.granted && (
                      <Button
                        size="sm"
                        variant="ghost"
                        data-open-system-settings={perm.id}
                        onClick={() => { onOpenSystemSettings?.(perm.id) }}
                      >
                        {t('settings.fullScreen.openSystemSettings')}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <SettingItem
            label={t('settings.fullScreen.showAgainLabel')}
            description={t('settings.fullScreen.showAgainDesc')}
            control={(
              <Button
                size="sm"
                variant="ghost"
                disabled={saving}
                data-cu-show-again=""
                onClick={() => { void handleResetFirstUse() }}
              >
                {t('settings.fullScreen.showAgain')}
              </Button>
            )}
          />
          <SettingItem
            label={t('settings.fullScreen.speedLabel')}
            description={t('settings.fullScreen.speedDesc')}
            control={(
              <select
                className={css.settingsSelect}
                aria-label={t('settings.fullScreen.speedLabel')}
                value={fullScreen.speed}
                disabled={saving}
                data-cu-speed=""
                onChange={(event) => {
                  void patchSettings({ fullScreen: { speed: event.target.value as FullScreenSpeedSetting } })
                }}
              >
                <option value="deliberate">{t('settings.fullScreen.speed.deliberate')}</option>
                <option value="balanced">{t('settings.fullScreen.speed.balanced')}</option>
                <option value="fast">{t('settings.fullScreen.speed.fast')}</option>
              </select>
            )}
          />
          <div className={css.settingsStackedRow}>
            <div className={css.giveField} data-cu-preferences-editor="">
              <span className={css.giveFieldLabel}>{t('settings.fullScreen.prefsLabel')}</span>
              {snapshot.fullScreen.preferencesUnavailable ? (
                <>
                  <span role="status" className={css.settingsHint}>{t('settings.fullScreen.prefsUnavailable')}</span>
                  <Button size="sm" variant="ghost" disabled={saving} onClick={() => { void load() }}>{t('settings.retry')}</Button>
                </>
              ) : (
                <>
                  <span className={css.settingsHint}>{t('settings.fullScreen.prefsDesc')}</span>
                  <QuietArea
                    label={t('settings.fullScreen.prefsLabel')}
                    value={prefsDraft ?? snapshot.fullScreen.preferencesText}
                    placeholder={t('settings.fullScreen.prefsPlaceholder')}
                    rows={3}
                    onChange={setPrefsDraft}
                  />
                </>
              )}
            </div>
            <div className={css.settingsInlineActions}>
              <Button
                size="sm"
                variant="ghost"
                disabled={saving || snapshot.fullScreen.preferencesUnavailable === true}
                data-cu-preferences-save=""
                onClick={() => { void handleSavePreferences() }}
              >
                {t('settings.fullScreen.prefsSave')}
              </Button>
            </div>
          </div>
          <SettingItem
            label={t('settings.fullScreen.voiceLabel')}
            description={t('settings.fullScreen.voiceDesc')}
            hint={fullScreen.voiceModelLabel === '' ? t('settings.fullScreen.voiceModelUnavailable') : t('settings.fullScreen.voiceModelStatus', {
              model: fullScreen.voiceModelLabel,
              status: t(voiceStatusKeys[fullScreen.voiceModelStatus]),
            })}
            control={(
              <select
                className={css.settingsSelect}
                aria-label={t('settings.fullScreen.voiceLabel')}
                value={fullScreen.voiceModelLabel === '' ? '' : fullScreen.voiceMode}
                disabled={saving || fullScreen.voiceModes.length === 0}
                data-cu-voice-mode=""
                onChange={(event) => {
                  void patchSettings({ fullScreen: { voiceMode: event.target.value as VoiceStreamingModeSetting } })
                }}
              >
                {fullScreen.voiceModelLabel === '' && (
                  <option disabled value="">{t('settings.fullScreen.voiceChoose')}</option>
                )}
                <option value="local" disabled={!fullScreen.voiceModes.includes('local')}>
                  {t('settings.fullScreen.voice.local')}
                </option>
                <option value="cloud" disabled={!fullScreen.voiceModes.includes('cloud')}>
                  {t('settings.fullScreen.voice.cloud')}
                </option>
              </select>
            )}
          />
          <p className={css.settingsPrivacyNotice} data-cu-privacy-notice="">
            {t('settings.fullScreen.privacyNotice')}
          </p>
        </SettingCard>
      </SettingSection>

      {/* 3. Agents' computers (DK-7) */}
      <SettingSection title={t('settings.computers.title')} description={t('settings.computers.desc')}>
        <SettingCard>
          <SettingItem
            label={t('settings.computers.runtimeLabel')}
            description={runtime.message}
            control={(
              <div className={css.settingsRuntimeRight}>
                <span className={css.settingsPermBadge} data-granted={runtime.available ? '' : undefined} data-cu-runtime-status="">
                  {runtime.available
                    ? t('settings.computers.runtimeReady', { runtime: runtime.runtime ?? 'Docker' })
                    : t('settings.computers.runtimeMissing')}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={reprobing}
                  data-cu-reprobe-runtime=""
                  onClick={() => { void handleReprobeRuntime() }}
                >
                  {t(reprobing ? 'settings.computers.reprobing' : 'settings.computers.reprobe')}
                </Button>
              </div>
            )}
          />
          {!runtime.available && (
            <div className={css.settingsStackedRow} data-cu-runtime-guidance="">
              <ul className={css.runtimeOptionList}>
                {runtime.installOptions.map(opt => (
                  <li key={opt.id} className={css.runtimeOptionRow}>
                    <span className={css.runtimeOptionName}>{opt.label}</span>
                    {opt.command !== undefined && <code className={css.runtimeOptionCmd}>{opt.command}</code>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className={css.settingsStackedRow}>
            <span className={css.giveFieldLabel}>{t('settings.computers.agentsLabel')}</span>
            <p className={css.settingsHint}>{t('settings.computers.agentsDesc')}</p>
            {agentsComputers.agents.length === 0 ? (
              <p className={css.settingsHint}>{t('settings.computers.agentsEmpty')}</p>
            ) : (
              <div className={css.settingsPartitionList} data-cu-agent-list="">
                {agentsComputers.agents.map(agentRow => (
                  <div key={agentRow.residentId} className={css.settingsPartitionRow}>
                    <span className={css.settingsPartitionName}>{agentRow.name}</span>
                    <Switch
                      checked={agentRow.hasComputer}
                      label={agentRow.name}
                      disabled={saving}
                      onChange={(checked) => {
                        if (checked) {
                          void handleLifecycle({
                            action: 'give',
                            residentId: agentRow.residentId,
                            sizePreset: agentsComputers.defaultSizePreset,
                            source: agentsComputers.defaultSource,
                            ...(agentsComputers.registryMirror === undefined ? {} : { registryMirror: agentsComputers.registryMirror }),
                          })
                        } else if (agentRow.environmentId !== undefined) {
                          setPendingRemoveAgent({
                            residentId: agentRow.residentId,
                            name: agentRow.name,
                            environmentId: agentRow.environmentId,
                          })
                        }
                      }}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
          <SettingItem
            label={t('settings.computers.defaultSizeLabel')}
            description={t('settings.computers.defaultSizeDesc')}
            control={(
              <select
                className={css.settingsSelect}
                aria-label={t('settings.computers.defaultSizeLabel')}
                value={agentsComputers.defaultSizePreset}
                disabled={saving}
                data-cu-default-size=""
                onChange={(event) => {
                  void patchSettings({ agentsComputers: { defaultSizePreset: event.target.value as DeskSizePreset } })
                }}
              >
                <option value="small">{t('lifecycle.size.small')}</option>
                <option value="medium">{t('lifecycle.size.medium')}</option>
                <option value="large">{t('lifecycle.size.large')}</option>
              </select>
            )}
          />
          <SettingItem
            label={t('settings.computers.defaultSourceLabel')}
            description={t('settings.computers.defaultSourceDesc')}
            control={(
              <select
                className={css.settingsSelect}
                aria-label={t('settings.computers.defaultSourceLabel')}
                value={agentsComputers.defaultSource}
                disabled={saving}
                data-cu-default-source=""
                onChange={(event) => {
                  void patchSettings({ agentsComputers: { defaultSource: event.target.value as DeskProviderSource } })
                }}
              >
                <option value="local-docker">{t('lifecycle.source.localDocker')}</option>
                <option value="remote-ssh">{t('lifecycle.source.remoteSsh')}</option>
                <option value="cloud">{t('lifecycle.source.cloud')}</option>
              </select>
            )}
          />
          <SettingItem
            label={t('settings.computers.registryMirrorLabel')}
            description={t('settings.computers.registryMirrorDesc')}
            control={(
              <div className={css.settingsMirrorRow}>
                <Input
                  value={mirrorDraft}
                  placeholder={t('settings.computers.registryMirrorPlaceholder')}
                  disabled={saving}
                  data-cu-registry-mirror=""
                  onChange={(event) => { setMirrorDraft(event.target.value) }}
                  onBlur={() => {
                    const trimmed = mirrorDraft.trim()
                    if (trimmed !== (agentsComputers.registryMirror ?? '')) {
                      void patchSettings({ agentsComputers: { registryMirror: trimmed === '' ? undefined : trimmed } })
                    }
                  }}
                />
              </div>
            )}
          />
          <SettingItem
            label={t('settings.computers.idleSleepLabel')}
            description={t('settings.computers.idleSleepDesc')}
            control={(
              <select
                className={css.settingsSelect}
                aria-label={t('settings.computers.idleSleepLabel')}
                value={agentsComputers.idleSleep}
                disabled={saving}
                data-cu-idle-sleep=""
                onChange={(event) => {
                  void patchSettings({ agentsComputers: { idleSleep: event.target.value as IdleSleepTimeoutSetting } })
                }}
              >
                <option value="5m">{t('settings.computers.idleSleep.5m')}</option>
                <option value="15m">{t('settings.computers.idleSleep.15m')}</option>
                <option value="1h">{t('settings.computers.idleSleep.1h')}</option>
                <option value="never">{t('settings.computers.idleSleep.never')}</option>
              </select>
            )}
          />
          <SettingItem
            label={t('settings.computers.keepFilesLabel')}
            description={t('settings.computers.keepFilesDesc')}
            control={(
              <Switch
                checked={agentsComputers.keepFilesAndSignIns}
                label={t('settings.computers.keepFilesLabel')}
                disabled={saving}
                onChange={(checked) => { void patchSettings({ agentsComputers: { keepFilesAndSignIns: checked } }) }}
              />
            )}
          />
        </SettingCard>
      </SettingSection>

      {errorNotice !== null && <p role="alert" className={css.settingsError}>{errorNotice}</p>}
      {savedNotice !== null && <p role="status" className={css.settingsSaved}>{savedNotice}</p>}

      {pendingRemoveAgent !== null && (
        <ConfirmDialog
          title={t('settings.computers.removeAgentTitle', { name: pendingRemoveAgent.name })}
          confirmLabel={t('settings.computers.removeAgentConfirm')}
          cancelLabel={t('lifecycle.cancel')}
          closeLabel={t('lifecycle.close')}
          danger
          onClose={() => { setPendingRemoveAgent(null) }}
          onConfirm={() => {
            const target = pendingRemoveAgent
            setPendingRemoveAgent(null)
            void handleLifecycle({
              action: 'remove',
              residentId: target.residentId,
              environmentId: target.environmentId,
              confirmed: true,
            })
          }}
        >
          {t('settings.computers.removeAgentBody')}
        </ConfirmDialog>
      )}
    </section>
  )
}
