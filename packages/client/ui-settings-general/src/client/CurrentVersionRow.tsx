/** Installed release version and inline update status card in General Settings for Web and Desktop. */
import {
  Button, formatPublishedDate, formatTransferSpeed, isUpdateBusy, isWebUrl, updateProgressPercent,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SidebarKey } from '@moonweaveai/orsus-client-ui-sidebar/client'
import type { DesktopUpdateFailureKind, DesktopUpdatePresentation, DesktopUpdateView } from '../types.ts'
import css from './CurrentVersionRow.module.css'

/** Rich update presentation fields carried by Desktop preload or Host `/api/updates/status`. */
export interface CurrentVersionUpdatePresentation extends DesktopUpdatePresentation {
  readonly bytesPerSecond?: number
  readonly transferred?: number
  readonly total?: number
  readonly size?: number
  readonly notes?: readonly string[]
  readonly publishedAt?: string
  readonly releaseUrl?: string
}

/** Combined Web/Desktop update status snapshot consumed by {@link CurrentVersionRow}. */
export interface SettingsUpdateView {
  readonly presentation?: CurrentVersionUpdatePresentation
  readonly currentVersion?: string
  readonly canOneClickUpdate: boolean
  readonly failed: boolean
  readonly failure?: DesktopUpdateFailureKind
  readonly checked?: boolean
  readonly busy: boolean
}

/** The native or Host updater supplies reactive status and update actions to General Settings. */
export interface CurrentVersionRowFace {
  hooks: {
    currentUpdate: HostObservable<DesktopUpdateView>
    hostUpdate: HostObservable<SettingsUpdateView>
  }
  openUpdate: () => void
  checkUpdate: () => void
  updateAndRestart: () => void
  translateUpdate: (key: SidebarKey, params?: Record<string, string | number>) => string
}

const SETTINGS_FAILURE_KEY_MAP = {
  check: 'desktop.update.checkFailed',
  'check-network': 'desktop.update.checkNetworkFailed',
  download: 'desktop.update.downloadFailed',
  'download-network': 'desktop.update.downloadNetworkFailed',
  install: 'desktop.update.installFailed',
  'install-network': 'desktop.update.installNetworkFailed',
  'stop-failed': 'desktop.update.stopFailed',
  'tasks-changed': 'desktop.update.tasksChanged',
  'tasks-unavailable': 'desktop.update.tasksUnavailable',
} as const satisfies Record<DesktopUpdateFailureKind, string>

/**
 * Render the installed version and inline update status card in General Settings.
 * Gracefully falls back to `/api/updates/status` when `ORSUS_CLIENT_VERSION` is unset
 * and never returns `null`, exposing manual update checks, release notes, live download
 * progress with transfer speed, and one-click update-and-restart controls.
 * @param props - Runtime slot flags, localized copy, and optional Desktop/Host update hooks.
 * @returns The General Settings version and update status surface.
 */
export function CurrentVersionRow({
  t,
  useCurrentUpdate,
  useHostUpdate,
  openUpdate,
  checkUpdate,
  updateAndRestart,
  translateUpdate,
  fullPage,
}: PropsRuntime<'settings.general.item'> & PropsLocale<'settings'> & Partial<InjectFace<CurrentVersionRowFace>>) {
  const desktopUpdate = useCurrentUpdate?.(state => state)
  const hostUpdate = useHostUpdate?.(state => state)
  const envVersion = process.env.ORSUS_CLIENT_VERSION?.trim()
  const version = (envVersion !== undefined && envVersion !== '' ? envVersion : undefined)
    ?? hostUpdate?.currentVersion

  const desktopPresentation = desktopUpdate?.presentation
  const presentation: CurrentVersionUpdatePresentation | undefined = hostUpdate?.presentation ?? desktopPresentation
  const canOneClickUpdate = hostUpdate !== undefined
    ? hostUpdate.canOneClickUpdate
    : desktopPresentation !== undefined
  const isError = desktopUpdate?.failed === true || hostUpdate?.failed === true || presentation?.phase === 'error'
  const isBusy = desktopUpdate?.opening === true
    || hostUpdate?.busy === true
    || (presentation !== undefined && isUpdateBusy(presentation.phase))
  const progress = updateProgressPercent(presentation)
  const transferSpeed = presentation?.phase === 'downloading'
    ? formatTransferSpeed(presentation.bytesPerSecond)
    : undefined
  const hasUpdate = presentation !== undefined && presentation.phase !== 'idle' && presentation.version !== undefined
  const notes = presentation?.notes ?? []
  const publishedDate = formatPublishedDate(presentation?.publishedAt)
  const releaseUrl = presentation?.releaseUrl

  const tSide = (key: SidebarKey, fallback: string, params?: Record<string, string | number>): string => {
    if (translateUpdate !== undefined) {
      const translated = translateUpdate(key, params)
      if (translated !== key) return translated
    }
    return fallback
  }

  const failureKind: DesktopUpdateFailureKind | undefined = hostUpdate?.failure ?? presentation?.failure
  const failureText = isError
    ? (failureKind === undefined
      ? tSide('update.error.generic', t('desktop.update.genericFailed'))
      : tSide(`update.error.${failureKind}`, t(SETTINGS_FAILURE_KEY_MAP[failureKind])))
    : undefined

  const resolvePhaseSummary = (): string | undefined => {
    if (isError) return failureText
    if (presentation === undefined) return undefined
    switch (presentation.phase) {
      case 'checking':
        return tSide('update.checking', t('desktop.update.checking'))
      case 'downloading': {
        const pct = Math.min(100, Math.max(0, Math.round(presentation.percent ?? 0)))
        return tSide('update.downloading', t('desktop.update.progress', { percent: pct }), { percent: pct })
      }
      case 'verifying':
        return tSide('update.verifying', t('desktop.update.verifying'))
      case 'installing':
        return tSide('update.installing', t('desktop.update.installing'))
      case 'ready':
        return tSide(
          'update.ready',
          t('desktop.update.ready'),
          { version: presentation.version ?? '' },
        )
      case 'available':
        return canOneClickUpdate
          ? tSide(
            'update.card.available',
            t('desktop.update.versionDetail', {
              label: t('desktop.update.available'),
              version: presentation.version ?? '',
            }),
            { version: presentation.version ?? '' },
          )
          : tSide(
            'update.card.webHint',
            t('desktop.update.versionDetail', {
              label: t('desktop.update.available'),
              version: presentation.version ?? '',
            }),
          )
      case 'idle':
        return hostUpdate?.checked === true && translateUpdate !== undefined ? tSide('update.card.upToDate', '') : undefined
    }
  }

  const summary = resolvePhaseSummary()
  const onCheck = checkUpdate ?? (desktopPresentation !== undefined ? openUpdate : undefined)
  const onPrimaryUpdate = updateAndRestart ?? openUpdate
  const showCheckButton = onCheck !== undefined
  const showOneClickButton = (hasUpdate || isError) && canOneClickUpdate && onPrimaryUpdate !== undefined
  const showReleaseLink = hasUpdate && isWebUrl(releaseUrl)

  const actions = (showOneClickButton || showCheckButton || showReleaseLink) && (
    <div className={css.versionActions}>
      {showOneClickButton && (
        <Button size="sm" variant="primary" disabled={isBusy} onClick={onPrimaryUpdate}>
          {isError
            ? tSide('update.action.retry', t('desktop.update.retry'))
            : tSide('update.action.oneClick', t('desktop.update.ready'))}
        </Button>
      )}
      {showCheckButton && (
        <Button size="sm" variant="secondary" disabled={isBusy} onClick={onCheck}>
          {t('general.checkUpdate')}
        </Button>
      )}
      {showReleaseLink && (
        <a
          href={releaseUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={css.releaseLink}
        >
          {tSide('update.action.releasePage', releaseUrl)}
        </a>
      )}
    </div>
  )

  const hasDetailContent = (summary !== undefined && summary !== '') || progress !== undefined || (hasUpdate && notes.length > 0)

  const headerRow = fullPage
    ? (
      <div className={css.pageRow} style={hasDetailContent ? { borderBottom: 'none', paddingBottom: 0 } : undefined}>
        <span>{t('general.versionTitle')}</span>
        <div className={css.versionActions}>
          {version !== undefined && <span className={css.version}>{version}</span>}
          {actions}
        </div>
      </div>
    )
    : (
      <div className={css.row} style={hasDetailContent ? { paddingBottom: 'var(--dsw-space-2)' } : undefined}>
        <span>{version !== undefined ? t('general.currentVersion', { version }) : t('general.versionTitle')}</span>
        {actions}
      </div>
    )

  return (
    <div
      data-update-status-card=""
      style={fullPage && hasDetailContent ? { borderBottom: 'var(--dsw-border-width) solid var(--dsw-border-subtle)', paddingBottom: 'var(--dsw-space-3)' } : undefined}
    >
      {headerRow}
      {summary !== undefined && summary !== '' && (
        <p
          style={{
            margin: '4px 0 0',
            fontSize: 'var(--dsw-font-size-12)',
            lineHeight: '18px',
            color: isError ? 'var(--dsw-danger-fg, var(--dsw-text-1))' : 'var(--dsw-text-3)',
          }}
        >
          {summary}
        </p>
      )}
      {progress !== undefined && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '8px' }}>
          <div
            role="progressbar"
            aria-label={tSide('update.card.progressAria', t('desktop.update.progress', { percent: progress }))}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
            style={{
              width: '100%',
              height: '4px',
              overflow: 'hidden',
              borderRadius: '999px',
              background: 'var(--dsw-border-subtle)',
            }}
          >
            <div
              style={{
                width: `${String(progress)}%`,
                height: '100%',
                borderRadius: 'inherit',
                background: 'var(--dsw-accent, var(--dsw-alias-state-business-primary))',
              }}
            />
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: '8px',
              fontSize: 'var(--dsw-font-size-12)',
              color: 'var(--dsw-text-3)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <span>{`${String(progress)}%`}</span>
            {transferSpeed !== undefined && <span>{transferSpeed}</span>}
          </div>
        </div>
      )}
      {hasUpdate && notes.length > 0 && (
        <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--dsw-font-size-12)', fontWeight: 500, color: 'var(--dsw-text-1)' }}>
              {tSide(
                'update.notes.title',
                t('desktop.update.versionDetail', {
                  label: t('desktop.update.available'),
                  version: presentation.version ?? '',
                }),
                { version: presentation.version ?? '' },
              )}
            </span>
            {publishedDate !== undefined && (
              <span style={{ fontSize: 'var(--dsw-font-size-12)', color: 'var(--dsw-text-3)' }}>{publishedDate}</span>
            )}
          </div>
          <ul
            style={{
              margin: 0,
              paddingLeft: '16px',
              display: 'flex',
              flexDirection: 'column',
              gap: '2px',
              fontSize: 'var(--dsw-font-size-12)',
              lineHeight: '18px',
              color: 'var(--dsw-text-2)',
            }}
          >
            {notes.map((line, index) => <li key={`${String(index)}-${line}`}>{line}</li>)}
          </ul>
        </div>
      )}
    </div>
  )
}
