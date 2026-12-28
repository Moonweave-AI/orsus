/**
 * `Settings › Computer use` section, registered in the `settings.section` slot (`id: 'computer-use'`, `order: 25`),
 * with three subsections: Browser, Full screen, and Agents' computers.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/ComputerUseSettings
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ErrorBar,
  Button, EmptyState, ErrorState, ConfirmDialog, Input, QuietArea, SettingCard, SettingItem, SettingSection, Switch, Select, isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  ComputerUseCheckStep,
  BrowserModeSetting,
  BrowserSitePolicyModeSetting,
  ComputerUseSettingsPatch,
  ComputerUseSettingsSnapshot,
  DeskLifecycleRequest,
  DeskSizePreset,
  FullScreenSpeedSetting,
  IdleSleepTimeoutSetting,
  ScreenPermissionItem,
  VoiceStreamingModeSetting,
} from '../types.ts'
import { canCreateComputer, ComputerSetup, deskSizeOptions, RuntimeOptions } from './DeskOptions.tsx'
import { HOST_DESKTOP_NOTICES } from './host-desktop-notices.ts'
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
  readonly onTryFullScreen?: (() => void | Promise<void>) | undefined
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
  if (isComposingKey(event)) return null
  if (['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'Process'].includes(event.key)) return null
  if (event.getModifierState('AltGraph')) return null
  if (/^(?:Control|Alt|Shift|Meta)(?:Left|Right)?$/u.test(event.code)) return null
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

function resolvePermissionStatus(
  perm: ScreenPermissionItem,
  microphone: PermissionState | undefined,
): 'granted' | 'missing' | 'unknown' {
  if (perm.id === 'microphone') {
    return microphone === undefined ? 'unknown' : microphone === 'granted' ? 'granted' : 'missing'
  }
  return perm.status ?? (perm.granted ? 'granted' : 'missing')
}

// Must exceed environment-docker's DEFAULT_PROBE_TIMEOUT_MS (2000ms) and cold session creation.
const SETTINGS_LOAD_TIMEOUT_MS = 10_000
/** How often the open page reads the computers again, during a setup and otherwise. */
const SETUP_REFRESH_MS = 2000
const IDLE_REFRESH_MS = 5000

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
        <EmptyState illustration="computer" title={t('settings.unavailableTitle')} body={t('settings.unavailable')} />
      </section>
    )
  }

  if (target?.remote !== remote || target.mounted !== mounted || target.id === null) {
    return (
      <section className={css.settingsRoot} aria-label={t('settings.sectionTitle')} data-testid="settings-computer-use-section">
        {target?.remote === remote && target.id === null ? (
          <ErrorState
            illustration="computer" title={t('settings.loadFailedTitle')} desc={t('settings.loadFailed')} retryLabel={t('settings.retry')}
            onRetry={() => { setTarget(undefined); setAttempt(value => value + 1) }}
          />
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
  const [creating, setCreating] = useState(false)
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  const [errorNotice, setErrorNotice] = useState<string | null>(null)
  /** The switch the Host always keeps on that the person last clicked; its row says why. */
  const [alwaysOn, setAlwaysOn] = useState<'profile' | 'files' | null>(null)
  const [allowedDraft, setAllowedDraft] = useState('')
  const [blockedDraft, setBlockedDraft] = useState('')
  const [prefsDraft, setPrefsDraft] = useState<string>()
  const [mirrorDraft, setMirrorDraft] = useState('')
  const [recordingShortcut, setRecordingShortcut] = useState(false)
  const [clearingKey, setClearingKey] = useState<string | null>(null)
  const [reprobing, setReprobing] = useState(false)
  const [checking, setChecking] = useState(false)
  const [checkSteps, setCheckSteps] = useState<readonly ComputerUseCheckStep[]>()
  const [pendingRemoveAgent, setPendingRemoveAgent] = useState<{
    readonly residentId: string
    readonly name: string
    readonly environmentId: string
  } | null>(null)

  /** Counts whole snapshots received, so a slower background read cannot put older values back. */
  const received = useRef(0)
  const syncDrafts = useCallback((next: ComputerUseSettingsSnapshot) => {
    received.current += 1
    setSnapshot(next)
    setAllowedDraft(next.browser.allowedOrigins.join(', '))
    setBlockedDraft(next.browser.blockedOrigins.join(', '))
    setMirrorDraft(next.agentsComputers.registryMirror)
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

  // A computer setup runs on the Host, also when started elsewhere, so its progress is read again while this page is
  // open. Only the computers part is replaced: text a person is typing stays.
  const runtimeNow = snapshot?.agentsComputers.containerRuntime
  const settingUp = saving || (runtimeNow?.setup !== undefined && runtimeNow.setup.failed !== true)
  const open = snapshot !== null
  useEffect(() => {
    if (!open) return undefined
    const controller = new AbortController()
    let busy = false
    const read = async (): Promise<void> => {
      if (busy || document.visibilityState === 'hidden') return
      busy = true
      const before = received.current
      try {
        const result = await remote.getComputerUseSettings?.(sessionId, controller.signal)
        if (result?.ok && !controller.signal.aborted && received.current === before) {
          setSnapshot(current => current === null ? null : { ...current, agentsComputers: result.value.agentsComputers })
        }
      } catch (_unanswered) {
        // The shown state stays; the next turn reads again.
      }
      busy = false
    }
    const timer = setInterval(() => { void read() }, settingUp ? SETUP_REFRESH_MS : IDLE_REFRESH_MS)
    return () => {
      clearInterval(timer)
      controller.abort()
    }
  }, [open, remote, sessionId, settingUp])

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

  const handleTryFullScreen = async (): Promise<void> => {
    if (onTryFullScreen === undefined) return
    setErrorNotice(null)
    try {
      await onTryFullScreen()
    } catch (error) {
      setErrorNotice(error instanceof Error && error.message !== '' ? error.message : t('dockSize.fullScreenUnavailable'))
    }
  }

  const handleCheck = async (): Promise<void> => {
    if (remote.checkComputerUse === undefined || checking) return
    setChecking(true)
    setCheckSteps(undefined)
    setErrorNotice(null)
    try {
      const res = await remote.checkComputerUse(await resolveSessionId(), new AbortController().signal)
      if (res.ok) setCheckSteps(res.value)
      else setErrorNotice(t('settings.fullScreen.checkFailed'))
    } catch {
      setErrorNotice(t('settings.fullScreen.checkFailed'))
    } finally {
      setChecking(false)
    }
  }

  const handleResetFirstUse = async (): Promise<void> => {
    if (remote.resetFirstUseSheet === undefined || onTryFullScreen === undefined) return
    setErrorNotice(null)
    setSavedNotice(null)
    try {
      const sessionId = await resolveSessionId()
      const res = await remote.resetFirstUseSheet(sessionId, new AbortController().signal)
      if (res.ok) {
        setSavedNotice(t('settings.fullScreen.showAgainDone'))
        await onTryFullScreen()
      } else {
        setErrorNotice(t('settings.saveFailed'))
      }
    } catch (error) {
      setErrorNotice(error instanceof Error && error.message !== '' ? error.message : t('settings.saveFailed'))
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
    setCreating(request.action === 'give')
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
    } catch (error) {
      // A member's refused charter change arrives here with its reason.
      setErrorNotice(error instanceof Error ? error.message : t('settings.saveFailed'))
    } finally {
      setCreating(false)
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
        <ErrorState
          illustration="computer" title={t('settings.loadFailedTitle')} desc={t('settings.loadFailed')} retryLabel={t('settings.retry')}
          onRetry={() => { void load() }}
        />
      </section>
    )
  }

  const { browser, fullScreen, agentsComputers } = snapshot
  const permissions: ScreenPermissionItem[] = [
    ...fullScreen.permissions.filter(item => item.id !== 'microphone'),
    { id: 'microphone', required: false, granted: microphone === 'granted' },
  ]
  const runtime = agentsComputers.containerRuntime
  const { screenState, grantHolder } = fullScreen
  const screenProblem = screenState === undefined || screenState === 'HOST_SCREEN_READY' || screenState === 'HOST_SCREEN_PERMISSION_REQUIRED'
    ? undefined
    : t(HOST_DESKTOP_NOTICES[screenState])
  const missingScreenRecording = fullScreen.permissions.some(
    perm => perm.id === 'screen-recording' && resolvePermissionStatus(perm, microphone) === 'missing',
  )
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
          {onOpenSystemSettings !== undefined && (
            <Button
              size="sm"
              variant="ghost"
              data-cu-perm-banner-open=""
              onClick={() => { onOpenSystemSettings('screen-recording') }}
            >
              {t('settings.fullScreen.openSystemSettings')}
            </Button>
          )}
        </div>
      )}
      {(grantHolder !== undefined || screenProblem !== undefined) && (
        <div className={css.settingsPermBanner} role="status" data-cu-screen-state={screenState}>
          <span className={css.settingsPermBannerCopy}>
            {grantHolder === undefined
              ? screenProblem
              : grantHolder.kind === 'app'
                ? t('settings.fullScreen.permStepsApp', { path: grantHolder.path })
                : t('settings.fullScreen.permStepsTerminal', { name: grantHolder.name })}
          </span>
          <Button size="sm" variant="ghost" data-cu-check-again="" onClick={() => { void load() }}>
            {t('settings.fullScreen.checkAgain')}
          </Button>
        </div>
      )}
      {/* 1. Browser (BT-3) */}
      <SettingSection title={t('settings.browser.title')} description={t('settings.browser.desc')}>
        <SettingCard className={css.flat}>
          <SettingItem
            className={css.flatRow}
            label={t('settings.browser.modeLabel')}
            description={t('settings.browser.modeDesc')}
            control={(
              <span className={css.settingsSelect} data-cu-browser-mode="">
                <Select
                  ariaLabel={t('settings.browser.modeLabel')}
                  placeholder={t('settings.browser.modeLabel')}
                  value={browser.mode}
                  disabled={saving || browser.modes.length === 0}
                  options={[
                    { id: 'builtin-tab', label: t('settings.browser.mode.builtin'), disabled: !browser.modes.includes('builtin-tab') },
                    { id: 'external-browser', label: t('settings.browser.mode.external'), disabled: !browser.modes.includes('external-browser') },
                  ]}
                  onChange={(value) => {
                    void patchSettings({ browser: { mode: value as BrowserModeSetting } })
                  }}
                />
              </span>
            )}
          />
          <SettingItem
            className={css.flatRow}
            label={t('settings.browser.profileLabel')}
            description={t('settings.browser.profileDesc')}
            hint={alwaysOn === 'profile' ? <span role="status">{t('settings.browser.profileAlways')}</span> : undefined}
            control={(
              <Switch
                checked
                label={t('settings.browser.profileLabel')}
                disabled={saving}
                onChange={() => { setAlwaysOn('profile') }}
              />
            )}
          />
          <SettingItem
            className={css.flatRow}
            label={t('settings.browser.sitePolicyLabel')}
            description={t('settings.browser.sitePolicyDesc')}
            control={(
              <span className={css.settingsSelect} data-cu-site-policy="">
                <Select
                  ariaLabel={t('settings.browser.sitePolicyLabel')}
                  placeholder={t('settings.browser.sitePolicyLabel')}
                  value={browser.sitePolicyMode}
                  disabled={saving}
                  options={[
                    { id: 'any', label: t('settings.browser.sitePolicy.any') },
                    { id: 'ask-new', label: t('settings.browser.sitePolicy.askNew') },
                    { id: 'listed-only', label: t('settings.browser.sitePolicy.listedOnly') },
                  ]}
                  onChange={(value) => {
                    void patchSettings({ browser: { sitePolicyMode: value as BrowserSitePolicyModeSetting } })
                  }}
                />
              </span>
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
            className={css.flatRow}
            label={t('settings.browser.downloadsLabel')}
            description={t('settings.browser.downloadsDesc')}
            control={<code className={css.settingsPath} data-cu-downloads-folder="">{browser.downloadFolder}</code>}
          />
          {browser.partitions.length > 0 && (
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
          )}
        </SettingCard>
      </SettingSection>

      {/* Saved application decisions */}
      <SettingSection title={t('settings.apps.title')} description={t('settings.apps.desc')}>
        {(snapshot.allowedApps ?? []).length === 0
          ? <EmptyState illustration="computer" title={t('settings.apps.emptyTitle')} body={t('settings.apps.emptyBody')} />
          : (
            <SettingCard className={css.flat}>
              {(snapshot.allowedApps ?? []).map(app => (
                <SettingItem
                  className={css.flatRow}
                  key={app.id}
                  label={app.name}
                  description={<code className={css.settingsPath}>{app.executablePath}</code>}
                  hint={app.grantedAt === undefined ? undefined : t('settings.apps.since', { date: new Date(app.grantedAt).toLocaleDateString() })}
                  control={(
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={saving}
                      aria-label={t('settings.apps.removeAria', { name: app.name })}
                      data-cu-remove-app={app.id}
                      onClick={() => { void patchSettings({ removeAllowedApp: app.id }, t('settings.apps.removed', { name: app.name })) }}
                    >
                      {t('settings.apps.remove')}
                    </Button>
                  )}
                />
              ))}
            </SettingCard>
          )}
      </SettingSection>

      {/* 2. Full screen (CU-11) */}
      <SettingSection
        title={t('settings.fullScreen.title')}
        description={t('settings.fullScreen.desc')}
        action={onTryFullScreen === undefined ? undefined : (
          <Button
            size="sm"
            variant="ghost"
            disabled={saving || !fullScreen.enabled}
            data-cu-try-it=""
            onClick={() => { void handleTryFullScreen() }}
          >
            {t('settings.fullScreen.tryIt')}
          </Button>
        )}
      >
        <SettingCard className={css.flat}>
          <SettingItem
            className={css.flatRow}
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
            className={css.flatRow}
            label={t('settings.fullScreen.shortcutLabel')}
            description={t('settings.fullScreen.shortcutDesc')}
            hint={fullScreen.shortcutConflict}
            control={(
              <div className={css.settingsShortcutRow}>
                <code className={css.settingsShortcutKey} data-cu-shortcut-value="">{fullScreen.shortcut}</code>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={saving}
                  data-cu-shortcut-record=""
                  onClick={() => { setRecordingShortcut(prev => !prev) }}
                  onKeyDown={(event) => {
                    if (!recordingShortcut || isComposingKey(event)) return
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
                </Button>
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
              {permissions.map((perm) => {
                const status = resolvePermissionStatus(perm, microphone)
                return (
                  <div key={perm.id} className={css.settingsPermRow} data-perm-id={perm.id} data-granted={status === 'granted' ? '' : undefined}>
                    <span className={css.settingsPermName}>{t(permissionLabelKey(perm.id))}</span>
                    <div className={css.settingsPermRight}>
                      <span className={css.settingsPermBadge} data-granted={status === 'granted' ? '' : undefined}>
                        {t(status === 'unknown'
                          ? 'settings.fullScreen.perm.unknown'
                          : status === 'granted' ? 'settings.fullScreen.perm.granted' : 'settings.fullScreen.perm.missing')}
                      </span>
                      {status === 'missing' && onOpenSystemSettings !== undefined && (
                        <Button
                          size="sm"
                          variant="ghost"
                          data-open-system-settings={perm.id}
                          onClick={() => { onOpenSystemSettings(perm.id) }}
                        >
                          {t('settings.fullScreen.openSystemSettings')}
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
          {remote.checkComputerUse !== undefined && (
            <SettingItem
              className={css.flatRow}
              label={t('settings.fullScreen.checkLabel')}
              description={t('settings.fullScreen.checkDesc')}
              control={(
                <Button size="sm" variant="ghost" disabled={checking} data-cu-check="" onClick={() => { void handleCheck() }}>
                  {t(checking ? 'settings.fullScreen.checking' : 'settings.fullScreen.check')}
                </Button>
              )}
            />
          )}
          {checkSteps !== undefined && (
            <ul className={css.settingsPermList} data-cu-check-result="">
              {checkSteps.map(step => (
                <li key={step.id} className={css.settingsPermRow} data-check-step={step.id} data-ok={step.ok ? '' : undefined}>
                  <span className={css.settingsPermName}>{t(`settings.fullScreen.checkStep.${step.id}`)}</span>
                  <span>
                    {step.ok || step.screenState === undefined || step.screenState === 'HOST_SCREEN_READY'
                      ? t(step.ok ? 'settings.fullScreen.checkPassed' : 'settings.fullScreen.checkFailed')
                      : t(HOST_DESKTOP_NOTICES[step.screenState])}
                    {step.detail !== undefined && (
                      <details>
                        <summary>{t('settings.fullScreen.checkDetails')}</summary>
                        {step.detail}
                      </details>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {onTryFullScreen !== undefined && (
            <SettingItem
              className={css.flatRow}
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
          )}
          <SettingItem
            className={css.flatRow}
            label={t('settings.fullScreen.speedLabel')}
            description={t('settings.fullScreen.speedDesc')}
            control={(
              <span className={css.settingsSelect} data-cu-speed="">
                <Select
                  ariaLabel={t('settings.fullScreen.speedLabel')}
                  placeholder={t('settings.fullScreen.speedLabel')}
                  value={fullScreen.speed}
                  disabled={saving}
                  options={[
                    { id: 'deliberate', label: t('settings.fullScreen.speed.deliberate') },
                    { id: 'balanced', label: t('settings.fullScreen.speed.balanced') },
                    { id: 'fast', label: t('settings.fullScreen.speed.fast') },
                  ]}
                  onChange={(value) => {
                    void patchSettings({ fullScreen: { speed: value as FullScreenSpeedSetting } })
                  }}
                />
              </span>
            )}
          />
          <div className={`${css.settingsStackedRow} ${css.flatRow}`}>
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
            className={css.flatRow}
            label={t('settings.fullScreen.voiceLabel')}
            description={t('settings.fullScreen.voiceDesc')}
            hint={fullScreen.voiceModelLabel === '' ? t('settings.fullScreen.voiceModelUnavailable') : t('settings.fullScreen.voiceModelStatus', {
              model: fullScreen.voiceModelLabel,
              status: t(voiceStatusKeys[fullScreen.voiceModelStatus]),
            })}
            control={(
              <span className={css.settingsSelect} data-cu-voice-mode="">
                <Select
                  ariaLabel={t('settings.fullScreen.voiceLabel')}
                  placeholder={t('settings.fullScreen.voiceChoose')}
                  value={fullScreen.voiceModelLabel === '' ? null : fullScreen.voiceMode}
                  disabled={saving || fullScreen.voiceModes.length === 0}
                  options={[
                    { id: 'local', label: t('settings.fullScreen.voice.local'), disabled: !fullScreen.voiceModes.includes('local') },
                    { id: 'cloud', label: t('settings.fullScreen.voice.cloud'), disabled: !fullScreen.voiceModes.includes('cloud') },
                  ]}
                  onChange={(value) => {
                    void patchSettings({ fullScreen: { voiceMode: value as VoiceStreamingModeSetting } })
                  }}
                />
              </span>
            )}
          />
          <p className={css.settingsPrivacyNotice} data-cu-privacy-notice="">
            {t('settings.fullScreen.privacyNotice')}
          </p>
        </SettingCard>
      </SettingSection>

      {/* 3. Agents' computers (DK-7) */}
      <SettingSection title={t('settings.computers.title')} description={t('settings.computers.desc')}>
        <SettingCard className={css.flat}>
          <SettingItem
            className={css.flatRow}
            label={t('settings.computers.runtimeLabel')}
            description={runtime.canProvisionLocalContainer ? t('network.local') : canCreateComputer(runtime) ? t('lifecycle.bootstrapReady') : t('lifecycle.runtimeMissingBody')}
            control={(
              <div className={css.settingsRuntimeRight}>
                <span className={css.settingsPermBadge} data-granted={canCreateComputer(runtime) ? '' : undefined} data-cu-runtime-status="">
                  {runtime.canProvisionLocalContainer
                    ? t('settings.computers.runtimeReady', { runtime: runtime.runtime ?? 'Docker' })
                    : t(canCreateComputer(runtime) ? 'lifecycle.bootstrapReady' : 'settings.computers.runtimeMissing')}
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
          <ComputerSetup runtime={runtime} busy={saving || reprobing} onLifecycle={(request) => { void handleLifecycle(request) }} t={t} />
          {!canCreateComputer(runtime) && (
            <div className={css.settingsStackedRow} data-cu-runtime-guidance="">
              <RuntimeOptions runtime={runtime} busy={saving || reprobing} onStart={(request) => { void handleLifecycle(request) }} t={t} />
            </div>
          )}
          <div className={css.settingsStackedRow}>
            <span className={css.giveFieldLabel}>{t('settings.computers.agentsLabel')}</span>
            <p className={css.settingsHint}>{t('settings.computers.agentsDesc')}</p>
            {creating && <p className={css.settingsHint} role="status">{t('lifecycle.giving')}</p>}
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
                      disabled={saving || (!agentRow.hasComputer && !canCreateComputer(runtime))}
                      onChange={(checked) => {
                        if (checked) {
                          void handleLifecycle({
                            action: 'give',
                            residentId: agentRow.residentId,
                            sizePreset: agentsComputers.defaultSizePreset,
                            source: 'local-docker',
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
            className={css.flatRow}
            label={t('settings.computers.defaultSizeLabel')}
            description={t('settings.computers.defaultSizeDesc')}
            control={(
              <span className={css.settingsSelect} data-cu-default-size="">
                <Select
                  ariaLabel={t('settings.computers.defaultSizeLabel')}
                  placeholder={t('settings.computers.defaultSizeLabel')}
                  value={agentsComputers.defaultSizePreset}
                  disabled={saving}
                  options={deskSizeOptions(t)}
                  onChange={(value) => {
                    void patchSettings({ agentsComputers: { defaultSizePreset: value as DeskSizePreset } })
                  }}
                />
              </span>
            )}
          />
          <SettingItem
            className={css.flatRow}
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
                    if (trimmed !== agentsComputers.registryMirror) void patchSettings({ agentsComputers: { registryMirror: trimmed } })
                  }}
                />
              </div>
            )}
          />
          <SettingItem
            className={css.flatRow}
            label={t('settings.computers.idleSleepLabel')}
            description={t('settings.computers.idleSleepDesc')}
            control={(
              <span className={css.settingsSelect} data-cu-idle-sleep="">
                <Select
                  ariaLabel={t('settings.computers.idleSleepLabel')}
                  placeholder={t('settings.computers.idleSleepLabel')}
                  value={agentsComputers.idleSleep}
                  disabled={saving}
                  options={[
                    { id: '5m', label: t('settings.computers.idleSleep.5m') },
                    { id: '15m', label: t('settings.computers.idleSleep.15m') },
                    { id: '1h', label: t('settings.computers.idleSleep.1h') },
                    { id: 'never', label: t('settings.computers.idleSleep.never') },
                  ]}
                  onChange={(value) => {
                    void patchSettings({ agentsComputers: { idleSleep: value as IdleSleepTimeoutSetting } })
                  }}
                />
              </span>
            )}
          />
          <SettingItem
            className={css.flatRow}
            label={t('settings.computers.keepFilesLabel')}
            description={t('settings.computers.keepFilesDesc')}
            hint={alwaysOn === 'files' ? <span role="status">{t('settings.computers.keepFilesAlways')}</span> : undefined}
            control={(
              <Switch
                checked
                label={t('settings.computers.keepFilesLabel')}
                disabled={saving}
                onChange={() => { setAlwaysOn('files') }}
              />
            )}
          />
        </SettingCard>
      </SettingSection>

      {errorNotice !== null && <ErrorBar onDismiss={() => { setErrorNotice(null) }}>{errorNotice}</ErrorBar>}
      {savedNotice !== null && <p role="status" className={css.settingsSaved}>{savedNotice}</p>}

      {pendingRemoveAgent !== null && (
        <ConfirmDialog
          soft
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
