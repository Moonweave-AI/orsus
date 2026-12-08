/** Restrained shell update footer pill, release notes popover, and Settings-ready UpdateStatusCard. */

import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  IconCheckCircleOutlineRegular,
  IconCloseOutlineRegular,
  IconDownloadOutlineRegular,
  IconInfoOutlineRegular,
  IconLoadingOutlineRegular,
  IconRefreshOutlineRegular,
  IconRightUpOutlineRegular,
  IconWarningOutlineRegular,
  Tooltip,
  useAnchoredPosition,
  useDismissOnOutsidePointer,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SidebarKey } from './locales.ts'
import type { ShellUpdateFailureKind, ShellUpdatePresentation, ShellUpdateView } from './update-source.ts'
import css from './SidebarUpdatePill.module.css'

/** Typed translator for the `sidebar` locale namespace. */
export type SidebarUpdateTranslate = PropsLocale<'sidebar'>['t']

/** Registrant-private injected contract for the `sidebar.footer.action` update pill. */
export interface SidebarUpdateInjected {
  /** Trigger one-click download/verify/backup/restart (or open release page in Web/CLI). */
  readonly triggerUpdate: () => void
  /** Trigger an explicit update check. */
  readonly checkForUpdates: () => void
  /** Reactive shell update state bound to framework selector hooks. */
  readonly hooks: {
    readonly shellUpdate: {
      getSnapshot(): ShellUpdateView
      subscribe(listener: () => void): () => void
    }
  }
}

/** Props passed to {@link SidebarUpdatePill} through `sidebar.footer.action`. */
export type SidebarUpdatePillProps =
  PropsRuntime<'sidebar.footer.action'>
  & InjectFace<SidebarUpdateInjected>
  & PropsLocale<'sidebar'>

/** Props for the Settings-usable {@link UpdateStatusCard} component. */
export interface UpdateStatusCardProps {
  /** Current observable update snapshot. */
  readonly view: ShellUpdateView
  /** Sidebar locale translator. */
  readonly t: SidebarUpdateTranslate
  /** Trigger one-click update or open the release page. */
  readonly onUpdate: () => void
  /** Trigger a manual update check. */
  readonly onCheck: () => void
  /** Optional explicit installed version override. */
  readonly currentVersion?: string
  /** Optional additional class name on the root card element. */
  readonly className?: string
}

const PROGRESS_PHASES: ReadonlySet<ShellUpdatePresentation['phase']> = new Set([
  'downloading',
  'verifying',
  'installing',
])

const BUSY_PHASES: ReadonlySet<ShellUpdatePresentation['phase']> = new Set([
  'checking',
  'downloading',
  'verifying',
  'installing',
])

const FAILURE_KEY_MAP: Readonly<Record<ShellUpdateFailureKind, SidebarKey>> = {
  check: 'update.error.check',
  'check-network': 'update.error.check-network',
  download: 'update.error.download',
  'download-network': 'update.error.download-network',
  install: 'update.error.install',
  'install-network': 'update.error.install-network',
  'stop-failed': 'update.error.stop-failed',
  'tasks-changed': 'update.error.tasks-changed',
  'tasks-unavailable': 'update.error.tasks-unavailable',
}

function isSafeExternalUrl(url: string | undefined): url is string {
  if (url === undefined || url === '') return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch (_error) {
    // Reject non-HTTP URLs before rendering anchor links.
    return false
  }
}

function formatPublishedDate(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return undefined
  return parsed.toISOString().slice(0, 10)
}

function formatTransferSpeed(bytesPerSecond: number | undefined): string | undefined {
  if (bytesPerSecond === undefined || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return undefined
  if (bytesPerSecond >= 1024 * 1024 * 1024) return `${(bytesPerSecond / (1024 * 1024 * 1024)).toFixed(1)} GB/s`
  if (bytesPerSecond >= 1024 * 1024) return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`
  if (bytesPerSecond >= 1024) return `${String(Math.round(bytesPerSecond / 1024))} KB/s`
  return `${String(Math.round(bytesPerSecond))} B/s`
}

function resolvePillLabel(view: ShellUpdateView, t: SidebarUpdateTranslate): string {
  const { presentation, failed, canOneClickUpdate } = view
  if (failed || presentation?.phase === 'error') return t('update.error')
  if (presentation === undefined) return ''
  switch (presentation.phase) {
    case 'checking':
      return t('update.checking')
    case 'available':
      return presentation.version === undefined
        ? t('update.checking')
        : t(canOneClickUpdate ? 'update.available.pill' : 'update.available.web', { version: presentation.version })
    case 'downloading':
      return t('update.downloading', { percent: Math.min(100, Math.max(0, Math.round(presentation.percent ?? 0))) })
    case 'verifying':
      return t('update.verifying')
    case 'installing':
      return t('update.installing')
    case 'ready':
      return t('update.ready', { version: presentation.version ?? '' })
    case 'idle':
      return ''
  }
}

function resolveProgressValue(presentation: ShellUpdatePresentation | undefined): number | undefined {
  if (presentation === undefined || !PROGRESS_PHASES.has(presentation.phase)) return undefined
  if (presentation.phase === 'verifying' || presentation.phase === 'installing') return 100
  return Math.min(100, Math.max(0, Math.round(presentation.percent ?? 0)))
}

function resolveFailureCopy(view: ShellUpdateView, t: SidebarUpdateTranslate): string | undefined {
  if (!view.failed && view.presentation?.phase !== 'error') return undefined
  const key = FAILURE_KEY_MAP[view.presentation?.failure ?? 'download']
  return t(key)
}

/**
 * Restrained sidebar footer update pill driven by `carrier.updates` (and optional
 * Host status endpoint on Web/CLI). Completely hidden when up-to-date.
 * @param props - Slot width state, update actions, observable update hook, and translator.
 * @returns The footer update pill, collapsed rail indicator, or `null` when up-to-date.
 */
export function SidebarUpdatePill({ wide, triggerUpdate, useShellUpdate, t }: SidebarUpdatePillProps) {
  const view = useShellUpdate(snapshot => snapshot)
  const [notesOpen, setNotesOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const titleId = useId()

  useDismissOnOutsidePointer(containerRef, notesOpen, setNotesOpen, popoverRef)
  useEffect(() => {
    if (!notesOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setNotesOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [notesOpen])

  const popoverPosition = useAnchoredPosition({
    open: notesOpen,
    anchorRef: containerRef,
    panelRef: popoverRef,
    side: 'top',
    align: 'start',
    gap: 8,
    margin: 12,
  })

  const { presentation, failed, busy, canOneClickUpdate } = view
  const visible = failed || (presentation !== undefined && presentation.phase !== 'idle')
  useEffect(() => {
    if (!visible && notesOpen) setNotesOpen(false)
  }, [visible, notesOpen])

  if (!visible) return null

  const isError = failed || presentation?.phase === 'error'
  const isBusy = busy || (presentation !== undefined && BUSY_PHASES.has(presentation.phase))
  const label = resolvePillLabel(view, t)
  const progress = resolveProgressValue(presentation)
  const failureDetail = resolveFailureCopy(view, t)
  const version = presentation?.version
  const publishedDate = formatPublishedDate(presentation?.publishedAt)
  const releaseUrl = presentation?.releaseUrl
  const notes = presentation?.notes ?? []
  const hasPopoverContent = version !== undefined || notes.length > 0 || isError || isSafeExternalUrl(releaseUrl)

  const icon = isError
    ? <IconRefreshOutlineRegular size={14} />
    : isBusy
      ? <IconLoadingOutlineRegular size={14} className={css.spinner} />
      : <IconDownloadOutlineRegular size={14} />

  if (!wide) {
    return (
      <Tooltip label={label} side="right" portal>
        <button
          type="button"
          className={css.railButton}
          data-update-pill="rail"
          data-error={isError || undefined}
          aria-label={label}
          aria-disabled={isBusy}
          onClick={() => { if (!isBusy) triggerUpdate() }}
        >
          {icon}
          <span className={css.railDot} aria-hidden="true" />
        </button>
      </Tooltip>
    )
  }

  return (
    <div
      ref={containerRef}
      className={css.pillContainer}
      data-update-pill="wide"
      data-phase={presentation?.phase ?? 'error'}
      data-error={isError || undefined}
    >
      <div className={css.pillRow}>
        <button
          type="button"
          className={css.pillAction}
          data-error={isError || undefined}
          aria-disabled={isBusy}
          onClick={() => { if (!isBusy) triggerUpdate() }}
        >
          <span className={css.pillIcon} aria-hidden="true">{icon}</span>
          <span className={css.pillLabel}>{label}</span>
        </button>
        {hasPopoverContent && (
          <Tooltip label={t('update.action.notes')} side="top" portal>
            <button
              type="button"
              className={css.notesButton}
              aria-label={t('update.action.notes')}
              aria-expanded={notesOpen}
              onClick={() => { setNotesOpen(open => !open) }}
            >
              <IconInfoOutlineRegular size={14} />
            </button>
          </Tooltip>
        )}
      </div>

      {progress !== undefined && (
        <div
          className={css.progressTrack}
          role="progressbar"
          aria-label={t('update.card.progressAria')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
        >
          <div className={css.progressFill} style={{ width: `${String(progress)}%` }} />
        </div>
      )}

      {notesOpen && typeof document !== 'undefined' && createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-labelledby={titleId}
          className={css.popover}
          style={popoverPosition ?? { visibility: 'hidden' }}
        >
          <div className={css.popoverHeader}>
            <div className={css.popoverTitleGroup}>
              <h3 id={titleId} className={css.popoverTitle}>
                {version === undefined ? t('update.card.title') : t('update.notes.title', { version })}
              </h3>
              {publishedDate !== undefined && <span className={css.popoverDate}>{publishedDate}</span>}
            </div>
            <button
              type="button"
              className={css.popoverClose}
              aria-label={t('update.action.close')}
              onClick={() => { setNotesOpen(false) }}
            >
              <IconCloseOutlineRegular size={14} />
            </button>
          </div>

          {failureDetail !== undefined && <p className={css.errorNotice}>{failureDetail}</p>}

          {notes.length > 0
            ? (
              <ul className={css.notesList}>
                {notes.map((line, index) => <li key={`${String(index)}-${line}`}>{line}</li>)}
              </ul>
            )
            : <p className={css.notesEmpty}>{t('update.notes.empty')}</p>}

          <div className={css.popoverFooter}>
            {isSafeExternalUrl(releaseUrl)
              ? (
                <a className={css.releaseLink} href={releaseUrl} target="_blank" rel="noopener noreferrer">
                  <span>{t('update.action.releasePage')}</span>
                  <IconRightUpOutlineRegular size={12} />
                </a>
              )
              : <span />}
            {canOneClickUpdate && (
              <button
                type="button"
                className={css.primaryButton}
                disabled={isBusy}
                onClick={() => {
                  setNotesOpen(false)
                  triggerUpdate()
                }}
              >
                {t(isError ? 'update.action.retry' : 'update.action.oneClick')}
              </button>
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}

/**
 * Reusable Settings status card displaying installed version, available update
 * release notes, live download/verify/restart progress, and one-click controls.
 * @param props - Reactive update snapshot, translator, and update/check callbacks.
 * @returns Styled Settings update status card.
 */
export function UpdateStatusCard({ view, t, onUpdate, onCheck, currentVersion, className }: UpdateStatusCardProps) {
  const { presentation, failed, busy, canOneClickUpdate } = view
  const installed = currentVersion ?? view.currentVersion
  const isError = failed || presentation?.phase === 'error'
  const isBusy = busy || (presentation !== undefined && BUSY_PHASES.has(presentation.phase))
  const progress = resolveProgressValue(presentation)
  const transferSpeed = presentation?.phase === 'downloading' ? formatTransferSpeed(presentation.bytesPerSecond) : undefined
  const failureDetail = resolveFailureCopy(view, t)
  const hasUpdate = presentation !== undefined && presentation.phase !== 'idle' && presentation.version !== undefined
  const publishedDate = formatPublishedDate(presentation?.publishedAt)
  const notes = presentation?.notes ?? []
  const releaseUrl = presentation?.releaseUrl

  const summary = isError
    ? failureDetail ?? t('update.error')
    : isBusy
      ? resolvePillLabel(view, t)
      : hasUpdate
        ? canOneClickUpdate
          ? t('update.card.available', { version: presentation.version ?? '' })
          : t('update.card.webHint')
        : t('update.card.upToDate')

  return (
    <section className={clsx(css.card, className)} data-update-status-card>
      <div className={css.cardHeader}>
        <div className={css.cardHeading}>
          <h4 className={css.cardTitle}>{t('update.card.title')}</h4>
          {installed !== undefined && (
            <p className={css.cardSubtitle}>{t('update.card.currentVersion', { version: installed })}</p>
          )}
        </div>
        <span aria-hidden="true">
          {isError
            ? <IconWarningOutlineRegular size={16} />
            : isBusy
              ? <IconLoadingOutlineRegular size={16} className={css.spinner} />
              : hasUpdate
                ? <IconDownloadOutlineRegular size={16} />
                : <IconCheckCircleOutlineRegular size={16} />}
        </span>
      </div>

      <p className={isError ? css.errorNotice : css.cardSubtitle}>{summary}</p>

      {progress !== undefined && (
        <div className={css.progressBlock}>
          <div
            className={css.progressTrack}
            role="progressbar"
            aria-label={t('update.card.progressAria')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
          >
            <div className={css.progressFill} style={{ width: `${String(progress)}%` }} />
          </div>
          <div className={css.progressMeta}>
            <span>{`${String(progress)}%`}</span>
            {transferSpeed !== undefined && <span>{transferSpeed}</span>}
          </div>
        </div>
      )}

      {hasUpdate && notes.length > 0 && (
        <div className={css.notesSection}>
          <div className={css.notesHeader}>
            <span className={css.notesTitle}>
              {t('update.notes.title', { version: presentation.version ?? '' })}
            </span>
            {publishedDate !== undefined && <span className={css.popoverDate}>{publishedDate}</span>}
          </div>
          <ul className={css.notesList}>
            {notes.map((line, index) => <li key={`${String(index)}-${line}`}>{line}</li>)}
          </ul>
        </div>
      )}

      <div className={css.cardActions}>
        {(hasUpdate || isError) && (canOneClickUpdate || isSafeExternalUrl(releaseUrl)) && (
          <button
            type="button"
            className={css.primaryButton}
            disabled={isBusy}
            onClick={onUpdate}
          >
            {t(isError ? 'update.action.retry' : canOneClickUpdate ? 'update.action.oneClick' : 'update.action.releasePage')}
          </button>
        )}
        <button
          type="button"
          className={css.secondaryButton}
          disabled={isBusy}
          onClick={onCheck}
        >
          {t('update.action.check')}
        </button>
        {canOneClickUpdate && hasUpdate && isSafeExternalUrl(releaseUrl) && (
          <a className={css.releaseLink} href={releaseUrl} target="_blank" rel="noopener noreferrer">
            <span>{t('update.action.releasePage')}</span>
            <IconRightUpOutlineRegular size={12} />
          </a>
        )}
      </div>
    </section>
  )
}
