/**
 * First-use onboarding and live OS permissions sheet (`CU-14`).
 * Displays live status for Screen Recording, Accessibility, Input Monitoring, and Microphone,
 * provides one-click Settings deep links / OS prompts, polls live status while visible, and
 * enforces required grants before starting a full-screen session.
 * @module @moonweaveai/orsus-experimental-client-ui-screen-bar/client/FirstUseSheet
 */

import { useEffect, useRef } from 'react'
import { Check, ExternalLink, Keyboard, Mic, MousePointer2, RefreshCw, ShieldCheck } from 'lucide-react'
import type {
  ScreenBarPermissionEntry,
  ScreenBarPermissionKind,
  ScreenBarPermissionsReport,
  ScreenBarPermissionStatus,
} from '../types.ts'
import type { ScreenBarKey, ScreenBarTranslate } from './locales.ts'
import css from './ScreenBar.module.css'

/** Props accepted by {@link FirstUseSheet}. */
export interface FirstUseSheetProps {
  /** Agent display name referenced in the introduction copy. */
  readonly agentName: string
  /** Latest cross-platform permissions report from `apps/desktop/src/screen-permissions.ts`. */
  readonly permissionsReport: ScreenBarPermissionsReport | undefined
  /** Localized translator bound to the `screen-bar` dictionary. */
  readonly t: ScreenBarTranslate
  /** Polling interval in ms while the sheet is visible (validated config field, default `1000`). */
  readonly pollIntervalMs: number
  /** Open the OS System Settings pane for one permission kind. */
  readonly onOpenPermissionSettings: (kind: ScreenBarPermissionKind) => void
  /** Trigger the native OS prompt (Accessibility / Microphone) or fallback to Settings. */
  readonly onPromptPermission: (kind: ScreenBarPermissionKind) => void
  /** Re-probe live permissions immediately. */
  readonly onRefreshPermissions: () => void
  /** Notify Electron main when this sheet mounts/unmounts so background live polling stays scoped. */
  readonly onPollingActiveChange?: (active: boolean) => void
  /** Dismiss without marking first-use onboarding complete (`"Not now"`). */
  readonly onNotNow: () => void
  /** Complete onboarding and enter the ready bar (`"Start"`). */
  readonly onStart: () => void
}

const ORDERED_KINDS: readonly ScreenBarPermissionKind[] = [
  'screen-recording',
  'accessibility',
  'input-monitoring',
  'microphone',
]

const PERMISSION_LABEL_KEYS: Readonly<Record<ScreenBarPermissionKind, ScreenBarKey>> = {
  'screen-recording': 'intro.perm.screen-recording.label',
  accessibility: 'intro.perm.accessibility.label',
  'input-monitoring': 'intro.perm.input-monitoring.label',
  microphone: 'intro.perm.microphone.label',
}

const PERMISSION_WHY_KEYS: Readonly<Record<ScreenBarPermissionKind, ScreenBarKey>> = {
  'screen-recording': 'intro.perm.screen-recording.why',
  accessibility: 'intro.perm.accessibility.why',
  'input-monitoring': 'intro.perm.input-monitoring.why',
  microphone: 'intro.perm.microphone.why',
}

const STATUS_KEYS: Readonly<Record<ScreenBarPermissionStatus, ScreenBarKey>> = {
  granted: 'intro.status.granted',
  'not-required': 'intro.status.not-required',
  denied: 'intro.status.denied',
  'not-determined': 'intro.status.not-determined',
  restricted: 'intro.status.restricted',
  unknown: 'intro.status.unknown',
}

function assertNeverStatus(value: never): never {
  throw new Error(`screen-bar first-use: unexpected permission status ${String(value)}`)
}

function isPermissionSatisfied(status: ScreenBarPermissionStatus): boolean {
  switch (status) {
    case 'granted':
    case 'not-required':
      return true
    case 'denied':
    case 'not-determined':
    case 'restricted':
    case 'unknown':
      return false
    default:
      return assertNeverStatus(status)
  }
}

/**
 * Determine whether all required OS permissions in `report` are satisfied.
 * @param report - Cross-platform permissions report, or `undefined` while loading.
 * @returns `true` when starting a full-screen session is allowed.
 */
export function hasRequiredScreenPermissions(report: ScreenBarPermissionsReport | undefined): boolean {
  if (report === undefined) return true
  if (report.status === 'unavailable') return false
  return report.permissions.every(entry => !entry.required || isPermissionSatisfied(entry.status))
}

function resolvePermissionEntries(report: ScreenBarPermissionsReport | undefined): readonly ScreenBarPermissionEntry[] {
  if (report === undefined) {
    return ORDERED_KINDS.map(kind => ({
      kind,
      status: 'unknown',
      required: kind === 'screen-recording' || kind === 'accessibility',
    }))
  }
  const byKind = new Map(report.permissions.map(entry => [entry.kind, entry]))
  return ORDERED_KINDS.map(kind => byKind.get(kind) ?? {
    kind,
    status: 'unknown',
    required: false,
  })
}

function reportNotice(report: ScreenBarPermissionsReport | undefined): string | undefined {
  if (report === undefined) return undefined
  switch (report.platform) {
    case 'linux':
      return report.notice
    case 'win32':
      return report.elevation?.uipiBlocked === true ? report.elevation.notice : undefined
    case 'unsupported':
      return report.message
    case 'darwin':
      return undefined
  }
}

/**
 * First-use onboarding and live OS permissions sheet shown before the first full-screen session
 * and reopenable via `"Show again"` from Settings or the bar menu.
 * @param props - Live permissions report, polling interval, and Settings/onboarding callbacks.
 * @returns Accessible onboarding dialog sheet.
 */
export function FirstUseSheet({
  agentName,
  permissionsReport,
  t,
  pollIntervalMs,
  onOpenPermissionSettings,
  onPromptPermission,
  onRefreshPermissions,
  onPollingActiveChange,
  onNotNow,
  onStart,
}: FirstUseSheetProps) {
  const startButtonRef = useRef<HTMLButtonElement | null>(null)
  const refreshRef = useRef(onRefreshPermissions)
  refreshRef.current = onRefreshPermissions

  useEffect(() => {
    onPollingActiveChange?.(true)
    refreshRef.current()
    const timer = window.setInterval(() => {
      refreshRef.current()
    }, pollIntervalMs)
    return () => {
      window.clearInterval(timer)
      onPollingActiveChange?.(false)
    }
  }, [onPollingActiveChange, pollIntervalMs])

  const entries = resolvePermissionEntries(permissionsReport)
  const canStart = hasRequiredScreenPermissions(permissionsReport)
  const notice = reportNotice(permissionsReport)

  return (
    <div
      className={css.introSheet}
      role="dialog"
      aria-modal="true"
      aria-label={t('intro.title')}
      data-screen-bar-first-use="true"
    >
      <div className={css.introHeader}>
        <h2 className={css.introTitle}>{t('intro.title')}</h2>
        <p className={css.introSubtitle}>{t('intro.subtitle', { agent: agentName })}</p>
      </div>

      <div className={css.permSectionHeader}>
        <h3 className={css.permHeading}>{t('intro.permissionsHeading')}</h3>
        <button
          type="button"
          className={css.actionButton}
          data-variant="ghost"
          onClick={onRefreshPermissions}
        >
          <RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />
          <span>{t('intro.action.recheck')}</span>
        </button>
      </div>

      <ul className={css.permList}>
        {entries.map((entry) => {
          const satisfied = isPermissionSatisfied(entry.status)
          const usesNativePrompt = entry.kind === 'accessibility' || entry.kind === 'microphone'
          return (
            <li key={entry.kind} className={css.permRow} data-permission-kind={entry.kind}>
              <div className={css.permInfo}>
                <span className={css.permName}>{t(PERMISSION_LABEL_KEYS[entry.kind])}</span>
                <span className={css.permWhy}>{t(PERMISSION_WHY_KEYS[entry.kind])}</span>
              </div>
              {satisfied ? (
                <span className={css.permStatus} data-ok="true">
                  <Check size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t(STATUS_KEYS[entry.status])}</span>
                </span>
              ) : (
                <div className={css.actionRow}>
                  <span className={css.permStatus} data-ok="false">
                    {t(STATUS_KEYS[entry.status])}
                  </span>
                  <button
                    type="button"
                    className={css.actionButton}
                    onClick={() => {
                      if (usesNativePrompt) {
                        onPromptPermission(entry.kind)
                      } else {
                        onOpenPermissionSettings(entry.kind)
                      }
                    }}
                  >
                    {!usesNativePrompt && <ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" />}
                    <span>{usesNativePrompt ? t('intro.action.allow') : t('intro.action.openSettings')}</span>
                  </button>
                </div>
              )}
            </li>
          )
        })}
      </ul>

      {notice !== undefined && (
        <div className={css.untrustedNotice} role="status">
          <span>{notice}</span>
        </div>
      )}

      <ul className={css.tipsList}>
        <li className={css.tipItem}>
          <Mic size={15} strokeWidth={1.6} className={css.tipIcon} aria-hidden="true" />
          <span>{t('intro.tip.voice')}</span>
        </li>
        <li className={css.tipItem}>
          <MousePointer2 size={15} strokeWidth={1.6} className={css.tipIcon} aria-hidden="true" />
          <span>{t('intro.tip.takeover')}</span>
        </li>
        <li className={css.tipItem}>
          <ShieldCheck size={15} strokeWidth={1.6} className={css.tipIcon} aria-hidden="true" />
          <span>{t('intro.tip.review')}</span>
        </li>
        <li className={css.tipItem}>
          <Keyboard size={15} strokeWidth={1.6} className={css.tipIcon} aria-hidden="true" />
          <span>{t('intro.tip.keys')}</span>
        </li>
      </ul>

      <p className={css.privacyLine}>{t('intro.privacy')}</p>

      {!canStart && (
        <div className={css.untrustedNotice} role="status">
          <span>{t('intro.missingRequiredNotice')}</span>
        </div>
      )}

      <div className={css.actionRow}>
        <span className={css.spacer} />
        <button
          type="button"
          className={css.actionButton}
          data-variant="ghost"
          onClick={onNotNow}
        >
          {t('intro.notNow')}
        </button>
        <button
          ref={startButtonRef}
          type="button"
          className={css.actionButton}
          data-variant="primary"
          disabled={!canStart}
          onClick={onStart}
        >
          {t('intro.start')}
        </button>
      </div>
    </div>
  )
}
