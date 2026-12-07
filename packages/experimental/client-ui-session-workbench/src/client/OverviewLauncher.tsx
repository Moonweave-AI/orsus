/**
 * Invariant top-right Overview Panel trigger and portalled floating popover.
 * Anchors immediately left of the right-sidebar toggle without shifting layout,
 * offering instant access to Review (+added -removed), Files, Terminal, Browser,
 * Plugins, Subagents, Side Questions, and Background Tasks.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/OverviewLauncher
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronRight,
  Cpu,
  FileText,
  GitCompareArrows,
  Globe,
  Layers,
  MessageSquarePlus,
  Monitor,
  Puzzle,
  Terminal,
} from 'lucide-react'
import type { JobsSnapshot } from '@moonweaveai/orsus-api-job-controller/client'
import { formatReadableSessionTitle, type SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { SidebarRightOpenTab, TabId } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { SubagentAddress } from '@moonweaveai/orsus-subagent/client'
import { fetchGitStatus, type WorkbenchFetch } from './api.ts'
import type { NS } from './locales.ts'
import css from './Workbench.module.css'

/** Subagent summary row rendered inside the Overview popover. */
export interface OverviewSubagentEntry {
  readonly id: SessionId
  readonly parentSessionId: SessionId
  readonly label: string
  readonly mode: SubagentAddress['mode']
}

/** Plain callbacks and reactive sources injected into {@link OverviewLauncher}. */
export interface OverviewLauncherInjected {
  /** Toggle or set the Overview popover open state. */
  readonly setOpen: (open: boolean) => void
  /** Open a workbench tab kind in the active Session's right sidebar (provisioning a Session if needed). */
  readonly openWorkbenchTab: (kind: 'review' | 'files' | 'terminal' | 'browser' | 'environment' | 'side-chat' | 'guide') => Promise<void> | void
  /** Navigate to the Customize / Plugins panel. */
  readonly openPlugins: () => void
  /** Focus an existing right-sidebar tab inside the active Session. */
  readonly focusTab: (sessionId: SessionId, tabId: TabId) => void
  /** Open a child subagent session for inspection. */
  readonly openSubagent: (address: SubagentAddress) => void
  /** Optional HTTP carrier override for deterministic tests. */
  readonly fetcher?: WorkbenchFetch
  /** Reactive state subscribed through framework-bound hooks. */
  readonly hooks: {
    readonly open: ObservableSnapshot<boolean>
    readonly activeSessionId: ObservableSnapshot<SessionId | undefined>
    readonly openTabs: ObservableSnapshot<readonly SidebarRightOpenTab[]>
    readonly jobs: ObservableSnapshot<JobsSnapshot>
    readonly shortcuts: ObservableSnapshot<readonly ShortcutCatalogEntry[]>
  }
}

/** Full composed props of {@link OverviewLauncher}. */
export type OverviewLauncherProps =
  & PropsRuntime<'sidebar.right.chrome.leading'>
  & PropsLocale<typeof NS>
  & InjectFace<OverviewLauncherInjected>

interface DiffTotals {
  readonly added: number
  readonly deleted: number
  readonly files: number
}

interface PopoverAnchor {
  readonly top: number
  readonly right: number
  readonly maxHeight: number
}

/** Square 3-line Overview Panel glyph aligned with the adjacent right-sidebar glyph. */
function OverviewGlyph(): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" />
      <line x1="4.75" y1="5.75" x2="11.25" y2="5.75" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <line x1="4.75" y1="8.25" x2="11.25" y2="8.25" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <line x1="4.75" y1="10.75" x2="8.75" y2="10.75" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  )
}

function collectSubagents(
  byId: Readonly<Record<string, SessionSummary>>,
  activeSessionId: SessionId | undefined,
  fallbackLabel: string,
): readonly OverviewSubagentEntry[] {
  const entries: OverviewSubagentEntry[] = []
  for (const summary of Object.values(byId)) {
    if (summary.id.startsWith('resident-')) continue
    if (summary.origin !== 'subagent' || summary.parentId === undefined) continue
    if (activeSessionId !== undefined && summary.parentId !== activeSessionId) continue
    entries.push({
      id: summary.id,
      parentSessionId: summary.parentId,
      label: formatReadableSessionTitle(summary.displayTitle, fallbackLabel),
      mode: 'unknown',
    })
  }
  return entries
}

function measurePopoverAnchor(trigger: HTMLElement | null): PopoverAnchor {
  const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
  if (trigger === null) {
    return { top: 52, right: 12, maxHeight: Math.max(240, viewportHeight - 68) }
  }
  const rect = trigger.getBoundingClientRect()
  const top = Math.min(Math.max(12, Math.round(rect.bottom + 8)), Math.max(12, viewportHeight - 180))
  const right = Math.max(12, Math.min(Math.round(viewportWidth - rect.right - 36), viewportWidth - 280))
  return {
    top,
    right: Math.max(12, right),
    maxHeight: Math.max(220, viewportHeight - top - 16),
  }
}

/**
 * Render the Overview Panel toggle button and its portalled floating popover.
 * @param props - injected open state, active session, workbench tab inventory, jobs, shortcuts, and callbacks.
 * @returns the fixed-slot Overview trigger and optional floating popover.
 */
export function OverviewLauncher(props: OverviewLauncherProps): ReactNode {
  const {
    useOpen,
    useActiveSessionId,
    useOpenTabs,
    useJobs,
    useShortcuts,
    useSessions,
    setOpen,
    openWorkbenchTab,
    openPlugins,
    focusTab,
    openSubagent,
    fetcher,
    t,
  } = props

  const open = useOpen(value => value)
  const activeSessionId = useActiveSessionId(value => value)
  const allOpenTabs = useOpenTabs(entries => entries)
  const jobRows = useJobs(snapshot => activeSessionId === undefined ? [] : (snapshot.rows[activeSessionId] ?? []))
  const shortcut = useShortcuts(entries => entries.find(entry => entry.id === 'sidebar.overview.toggle'))
  const byId = useSessions(state => state.byId)

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const [anchor, setAnchor] = useState<PopoverAnchor>(() => measurePopoverAnchor(null))
  const [diffTotals, setDiffTotals] = useState<DiffTotals | null>(null)

  const sessionTabs = activeSessionId === undefined
    ? []
    : allOpenTabs.filter(entry => entry.sessionId === activeSessionId)
  const sideChatTabs = sessionTabs.filter(entry => entry.kind === 'side-chat')
  const terminalTabs = sessionTabs.filter(entry => entry.kind === 'terminal')
  const subagents = collectSubagents(byId, activeSessionId, t('overview.subagentFallback'))
  const backgroundTaskCount = terminalTabs.length + jobRows.length

  useLayoutEffect(() => {
    if (!open) return
    const update = (): void => { setAnchor(measurePopoverAnchor(triggerRef.current)) }
    update()
    window.addEventListener('resize', update)
    return () => { window.removeEventListener('resize', update) }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null
      if (target === null) return
      if (popoverRef.current?.contains(target) === true) return
      if (triggerRef.current?.contains(target) === true) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, setOpen])

  useEffect(() => {
    if (!open || activeSessionId === undefined) {
      setDiffTotals(null)
      return
    }
    const controller = new AbortController()
    void fetchGitStatus(activeSessionId, controller.signal, fetcher)
      .then((status) => {
        if (!status.ok || !status.isRepo) {
          setDiffTotals(null)
          return
        }
        const entries = [...status.staged, ...status.unstaged, ...status.untracked]
        const unique = new Set(entries.map(entry => entry.path))
        let added = 0
        let deleted = 0
        for (const entry of entries) {
          added += entry.added
          deleted += entry.deleted
        }
        setDiffTotals({ added, deleted, files: unique.size })
      })
      .catch(() => {
        // Non-repo or aborted requests quietly omit the diff summary.
      })
    return () => { controller.abort() }
  }, [open, activeSessionId, fetcher])

  const runAndClose = (action: () => Promise<void> | void): void => {
    setOpen(false)
    void Promise.resolve(action()).catch((error: unknown) => {
      console.error('Overview workbench action failed:', error)
    })
  }

  const renderTabFocusRow = (entry: SidebarRightOpenTab, icon: ReactNode, label: string) => (
    <button
      key={entry.tabId}
      type="button"
      className={css.overviewRow}
      onClick={() => { runAndClose(() => { focusTab(entry.sessionId, entry.tabId) }) }}
    >
      {icon}
      <span className={css.overviewRowLabel}>{label}</span>
    </button>
  )

  const popover = open && typeof document !== 'undefined'
    ? createPortal(
      <div
        ref={popoverRef}
        className={css.overviewPopover}
        role="dialog"
        aria-label={t('overview.title')}
        data-workbench-overview-panel=""
        style={{ top: anchor.top, right: anchor.right, maxHeight: anchor.maxHeight }}
      >
        <div className={css.overviewSection}>
          <div className={css.overviewHeader}>{t('overview.title')}</div>
          <button
            type="button"
            className={css.overviewRow}
            data-workbench-overview-item="review"
            onClick={() => { runAndClose(() => openWorkbenchTab('review')) }}
          >
            <GitCompareArrows size={15} className={css.overviewRowIcon} aria-hidden="true" />
            <span className={css.overviewRowLabel}>{t('overview.review')}</span>
            {diffTotals !== null && (diffTotals.added > 0 || diffTotals.deleted > 0) && (
              <span className={css.overviewDiffStats} data-workbench-overview-diff="">
                <span className={css.overviewDiffAdd}>{t('review.stat.added', { count: diffTotals.added })}</span>
                <span className={css.overviewDiffDel}>{t('review.stat.deleted', { count: diffTotals.deleted })}</span>
              </span>
            )}
            {diffTotals !== null && diffTotals.added === 0 && diffTotals.deleted === 0 && diffTotals.files > 0 && (
              <span className={css.overviewCountPill}>{diffTotals.files}</span>
            )}
          </button>

          <button
            type="button"
            className={css.overviewRow}
            data-workbench-overview-item="files"
            onClick={() => { runAndClose(() => openWorkbenchTab('files')) }}
          >
            <FileText size={15} className={css.overviewRowIcon} aria-hidden="true" />
            <span className={css.overviewRowLabel}>{t('overview.files')}</span>
          </button>

          <button
            type="button"
            className={css.overviewRow}
            data-workbench-overview-item="terminal"
            onClick={() => { runAndClose(() => openWorkbenchTab('terminal')) }}
          >
            <Terminal size={15} className={css.overviewRowIcon} aria-hidden="true" />
            <span className={css.overviewRowLabel}>{t('overview.terminal')}</span>
          </button>

          <button
            type="button"
            className={css.overviewRow}
            data-workbench-overview-item="browser"
            onClick={() => { runAndClose(() => openWorkbenchTab('browser')) }}
          >
            <Globe size={15} className={css.overviewRowIcon} aria-hidden="true" />
            <span className={css.overviewRowLabel}>{t('overview.browser')}</span>
          </button>

          <button
            type="button"
            className={css.overviewRow}
            data-workbench-overview-item="environment"
            onClick={() => { runAndClose(() => openWorkbenchTab('environment')) }}
          >
            <Monitor size={15} className={css.overviewRowIcon} aria-hidden="true" />
            <span className={css.overviewRowLabel}>{t('overview.environment')}</span>
          </button>

          <button
            type="button"
            className={css.overviewRow}
            data-workbench-overview-item="plugins"
            onClick={() => { runAndClose(() => { openPlugins() }) }}
          >
            <Puzzle size={15} className={css.overviewRowIcon} aria-hidden="true" />
            <span className={css.overviewRowLabel}>{t('overview.plugins')}</span>
            <ChevronRight size={14} className={css.overviewChevron} aria-hidden="true" />
          </button>
        </div>

        <div className={css.overviewDivider} />

        <div className={css.overviewSection} data-workbench-overview-section="subagents">
          <div className={css.overviewSectionHead}>
            <span>{t('overview.subagents')}</span>
            <span className={css.overviewCountPill}>{subagents.length}</span>
          </div>
          {subagents.slice(0, 4).map(entry => (
            <button
              key={entry.id}
              type="button"
              className={css.overviewRow}
              onClick={() => {
                runAndClose(() => {
                  openSubagent({
                    parentSessionId: entry.parentSessionId,
                    childSessionId: entry.id,
                    mode: entry.mode,
                  })
                })
              }}
            >
              <Cpu size={14} className={css.overviewRowIcon} aria-hidden="true" />
              <span className={css.overviewRowLabel}>{entry.label}</span>
            </button>
          ))}
        </div>

        <div className={css.overviewDivider} />

        <div className={css.overviewSection} data-workbench-overview-section="side-questions">
          <div className={css.overviewSectionHead}>
            <span>{t('overview.sideQuestions')}</span>
            <span className={css.overviewCountPill}>{sideChatTabs.length}</span>
          </div>
          {sideChatTabs.length > 0
            ? sideChatTabs.slice(0, 4).map((entry, idx) => renderTabFocusRow(
              entry,
              <MessageSquarePlus size={14} className={css.overviewRowIcon} aria-hidden="true" />,
              `${t('tab.sideChat')} #${idx + 1}`,
            ))
            : (
              <button
                type="button"
                className={css.overviewRow}
                data-workbench-overview-item="side-chat"
                onClick={() => { runAndClose(() => openWorkbenchTab('side-chat')) }}
              >
                <MessageSquarePlus size={14} className={css.overviewRowIcon} aria-hidden="true" />
                <span className={css.overviewRowLabel}>{t('overview.newSideQuestion')}</span>
              </button>
            )}
        </div>

        <div className={css.overviewDivider} />

        <div className={css.overviewSection} data-workbench-overview-section="background-tasks">
          <div className={css.overviewSectionHead}>
            <span>{t('overview.backgroundTasks')}</span>
            <span className={css.overviewCountPill}>{backgroundTaskCount}</span>
          </div>
          {terminalTabs.slice(0, 2).map((entry, idx) => renderTabFocusRow(
            entry,
            <Terminal size={14} className={css.overviewRowIcon} aria-hidden="true" />,
            `${t('guide.task.terminal')} #${idx + 1}`,
          ))}
          {jobRows.slice(0, 3).map(job => (
            <button
              key={job.id}
              type="button"
              className={css.overviewRow}
              onClick={() => { runAndClose(() => openWorkbenchTab('terminal')) }}
            >
              <Layers size={14} className={css.overviewRowIcon} aria-hidden="true" />
              <span className={css.overviewRowLabel}>{job.label || t('guide.task.job')}</span>
            </button>
          ))}
          <button
            type="button"
            className={css.overviewSeeAll}
            data-workbench-overview-see-all=""
            onClick={() => { runAndClose(() => openWorkbenchTab('guide')) }}
          >
            {t('overview.seeAll')}
          </button>
        </div>
      </div>,
      document.body,
    )
    : null

  return (
    <>
      <Tooltip label={t('overview.toggle')} shortcutKeys={shortcut?.keys} side="bottom" delayMs={500}>
        <button
          ref={triggerRef}
          type="button"
          className={css.overviewTrigger}
          aria-label={t('overview.toggle')}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-keyshortcuts={shortcut?.aria}
          data-active={open ? 'true' : undefined}
          data-workbench-overview-toggle=""
          onClick={() => { setOpen(!open) }}
        >
          <OverviewGlyph />
        </button>
      </Tooltip>
      {popover}
    </>
  )
}
