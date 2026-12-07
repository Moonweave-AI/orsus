/**
 * Antigravity-style `Start` Workbench Home replacing `sidebar.right.tab.guide`.
 * Provides the unified URL/file search bar, six-entry workbench launcher, and live Session context sections.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/StartGuide
 */

import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import {
  FileCode2,
  GitCompareArrows,
  Globe,
  MessageSquarePlus,
  Puzzle,
  Search,
  Terminal,
  Cpu,
  Layers,
} from 'lucide-react'
import { formatReadableSessionTitle } from '@moonweaveai/orsus-api-session-controller/client'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-browser/client'
import type { SidebarRightOpenTab, TabId } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { SubagentAddress } from '@moonweaveai/orsus-subagent/client'
import type { JobsSnapshot } from '@moonweaveai/orsus-api-job-controller/client'
import { fetchGitStatus, type WorkbenchFetch } from './api.ts'
import type { NS } from './locales.ts'
import css from './Workbench.module.css'

const WEB_TLD_PATTERN = /\.(?:com|org|net|io|dev|ai|app|co|gov|edu|local|me|xyz|gg|sh|so|cloud|tech|site|page)(?:\/|$)/i
const CODE_EXT_PATTERN = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|css|scss|html|yml|yaml|toml|py|rs|go|java|rb|sh|sql|txt)$/i

/** Classification of a Start bar query as either a Browser URL or a workspace file filter. */
export type StartQueryTarget =
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'file'; readonly query: string }

/**
 * Classify a Start search bar entry into a Browser URL or a workspace file filter query.
 * @param raw - raw text entered in the Start input.
 * @returns parsed target, or `undefined` when blank.
 */
export function classifyStartQuery(raw: string): StartQueryTarget | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  if (/^https?:\/\//i.test(trimmed)) {
    return { kind: 'url', url: trimmed }
  }
  if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/.*)?$/i.test(trimmed)) {
    return { kind: 'url', url: `http://${trimmed}` }
  }
  if (
    !trimmed.includes(' ')
    && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/.*)?$/i.test(trimmed)
    && WEB_TLD_PATTERN.test(trimmed)
    && !CODE_EXT_PATTERN.test(trimmed)
  ) {
    return { kind: 'url', url: `https://${trimmed}` }
  }
  return { kind: 'file', query: trimmed }
}

/** Services injected into the Start guide chain entry. */
export interface StartGuideInjected {
  /** Navigate to the Customize / Plugins panel. */
  readonly openPlugins: () => void
  /** Focus an existing right-sidebar tab inside the active Session. */
  readonly focusTab: (sessionId: SessionId, tabId: TabId) => void
  /** Open a child subagent session for inspection. */
  readonly openSubagent: (address: SubagentAddress) => void
  /** Optional HTTP carrier override for unit tests. */
  readonly fetcher?: WorkbenchFetch
  /** Reactive sidebar tab inventory and optional background job snapshot. */
  readonly hooks: {
    readonly openTabs: ObservableSnapshot<readonly SidebarRightOpenTab[]>
    readonly jobs: ObservableSnapshot<JobsSnapshot>
  }
}

/** Full props received by {@link StartGuide}. */
export type StartGuideProps =
  & PropsRuntime<'sidebar.right.tab.guide'>
  & PropsLocale<typeof NS>
  & InjectFace<StartGuideInjected>

/**
 * Render the Session right-sidebar Start workbench home.
 * @param props - runtime Session/tab hooks, localized copy, and workbench callbacks.
 * @returns the Start launcher and live Session context sections.
 */
export function StartGuide(props: StartGuideProps): ReactNode {
  const {
    sessionId,
    useTabInfo,
    useOpenTabs,
    useJobs,
    useProjection,
    openPlugins,
    focusTab,
    openSubagent,
    fetcher,
    t,
  } = props

  const { tab } = useTabInfo()
  const openTabs = useOpenTabs(tabs => tabs.filter(entry => entry.sessionId === sessionId))
  const jobRows = useJobs(snapshot => snapshot.rows[sessionId] ?? [])
  const subagentCatalog = useProjection('subagentCatalog')
  const [query, setQuery] = useState('')
  const [changedCount, setChangedCount] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void fetchGitStatus(sessionId, controller.signal, fetcher)
      .then((status) => {
        if (!status.ok || !status.isRepo) {
          setChangedCount(0)
          return
        }
        const unique = new Set<string>([
          ...status.staged.map(item => item.path),
          ...status.unstaged.map(item => item.path),
          ...status.untracked.map(item => item.path),
        ])
        setChangedCount(unique.size)
      })
      .catch(() => {
        // Non-repo or aborted requests quietly omit the badge count.
      })
    return () => { controller.abort() }
  }, [sessionId, fetcher])

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const target = classifyStartQuery(query)
    if (target === undefined) return
    if (target.kind === 'url') {
      tab.actions.openTab('browser', { replaceTab: true, params: { url: target.url } })
    } else {
      tab.actions.openTab('files', { replaceTab: true, params: { query: target.query } })
    }
  }

  const sideChatTabs = openTabs.filter(entry => entry.kind === 'side-chat')
  const terminalTabs = openTabs.filter(entry => entry.kind === 'terminal')
  const subagentEntries = Array.isArray(subagentCatalog) ? subagentCatalog : []

  return (
    <div className={css.startRoot} data-workbench-start="">
      <form className={css.searchForm} onSubmit={handleSubmit} role="search">
        <Search size={15} className={css.searchIcon} aria-hidden="true" />
        <input
          type="text"
          className={css.searchInput}
          value={query}
          onChange={(event) => { setQuery(event.target.value) }}
          placeholder={t('guide.searchPlaceholder')}
          aria-label={t('guide.searchAria')}
          data-workbench-start-input=""
        />
      </form>

      <div className={css.launcherList} role="list" aria-label={t('guide.launcherAria')}>
        <button
          type="button"
          className={css.launcherRow}
          data-workbench-launcher="review"
          onClick={() => { tab.actions.openTab('review', { replaceTab: true }) }}
        >
          <span className={css.launcherIcon} aria-hidden="true"><GitCompareArrows size={16} /></span>
          <span className={css.launcherText}>
            <span className={css.launcherTitle}>{t('guide.review.title')}</span>
            <span className={css.launcherDesc}>{t('guide.review.description')}</span>
          </span>
          {changedCount > 0 && (
            <span className={css.badge} data-workbench-review-badge="">
              {t('guide.badge.changes', { count: changedCount })}
            </span>
          )}
        </button>

        <button
          type="button"
          className={css.launcherRow}
          data-workbench-launcher="files"
          onClick={() => { tab.actions.openTab('files', { replaceTab: true }) }}
        >
          <span className={css.launcherIcon} aria-hidden="true"><FileCode2 size={16} /></span>
          <span className={css.launcherText}>
            <span className={css.launcherTitle}>{t('guide.files.title')}</span>
            <span className={css.launcherDesc}>{t('guide.files.description')}</span>
          </span>
        </button>

        <button
          type="button"
          className={css.launcherRow}
          data-workbench-launcher="terminal"
          onClick={() => { tab.actions.openTab('terminal', { replaceTab: true }) }}
        >
          <span className={css.launcherIcon} aria-hidden="true"><Terminal size={16} /></span>
          <span className={css.launcherText}>
            <span className={css.launcherTitle}>{t('guide.terminal.title')}</span>
            <span className={css.launcherDesc}>{t('guide.terminal.description')}</span>
          </span>
        </button>

        <button
          type="button"
          className={css.launcherRow}
          data-workbench-launcher="browser"
          onClick={() => { tab.actions.openTab('browser', { replaceTab: true }) }}
        >
          <span className={css.launcherIcon} aria-hidden="true"><Globe size={16} /></span>
          <span className={css.launcherText}>
            <span className={css.launcherTitle}>{t('guide.browser.title')}</span>
            <span className={css.launcherDesc}>{t('guide.browser.description')}</span>
          </span>
        </button>

        <button
          type="button"
          className={css.launcherRow}
          data-workbench-launcher="side-chat"
          onClick={() => { tab.actions.openTab('side-chat', { replaceTab: true }) }}
        >
          <span className={css.launcherIcon} aria-hidden="true"><MessageSquarePlus size={16} /></span>
          <span className={css.launcherText}>
            <span className={css.launcherTitle}>{t('guide.sideChat.title')}</span>
            <span className={css.launcherDesc}>{t('guide.sideChat.description')}</span>
          </span>
        </button>

        <button
          type="button"
          className={css.launcherRow}
          data-workbench-launcher="plugins"
          onClick={() => { openPlugins() }}
        >
          <span className={css.launcherIcon} aria-hidden="true"><Puzzle size={16} /></span>
          <span className={css.launcherText}>
            <span className={css.launcherTitle}>{t('guide.plugins.title')}</span>
            <span className={css.launcherDesc}>{t('guide.plugins.description')}</span>
          </span>
        </button>
      </div>

      {subagentEntries.length > 0 && (
        <section className={css.section} data-workbench-section="subagents">
          <h3 className={css.sectionHeading}>{t('guide.section.subagents')}</h3>
          <div className={css.contextList}>
            {subagentEntries.map(entry => (
              <button
                key={entry.id}
                type="button"
                className={css.contextItem}
                title={t('guide.inspectSubagent')}
                onClick={() => {
                  openSubagent({
                    parentSessionId: sessionId,
                    childSessionId: entry.id,
                    mode: entry.mode === 'external' ? 'unknown' : entry.mode,
                  })
                }}
              >
                <Cpu size={14} aria-hidden="true" />
                <span className={css.contextItemLabel}>{formatReadableSessionTitle(entry.label, t('overview.subagentFallback'))}</span>
                <span className={css.contextItemMeta}>{entry.mode}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {sideChatTabs.length > 0 && (
        <section className={css.section} data-workbench-section="side-questions">
          <h3 className={css.sectionHeading}>{t('guide.section.sideQuestions')}</h3>
          <div className={css.contextList}>
            {sideChatTabs.map((entry, idx) => (
              <button
                key={entry.tabId}
                type="button"
                className={css.contextItem}
                title={t('guide.openTab')}
                onClick={() => { focusTab(sessionId, entry.tabId) }}
              >
                <MessageSquarePlus size={14} aria-hidden="true" />
                <span className={css.contextItemLabel}>
                  {`${t('tab.sideChat')} #${idx + 1}`}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {(terminalTabs.length > 0 || jobRows.length > 0) && (
        <section className={css.section} data-workbench-section="background-tasks">
          <h3 className={css.sectionHeading}>{t('guide.section.backgroundTasks')}</h3>
          <div className={css.contextList}>
            {terminalTabs.map((entry, idx) => (
              <button
                key={entry.tabId}
                type="button"
                className={css.contextItem}
                title={t('guide.openTab')}
                onClick={() => { focusTab(sessionId, entry.tabId) }}
              >
                <Terminal size={14} aria-hidden="true" />
                <span className={css.contextItemLabel}>
                  {`${t('guide.task.terminal')} #${idx + 1}`}
                </span>
              </button>
            ))}
            {jobRows.map(job => (
              <button
                key={job.id}
                type="button"
                className={css.contextItem}
                onClick={() => { tab.actions.openTab('terminal') }}
              >
                <Layers size={14} aria-hidden="true" />
                <span className={css.contextItemLabel}>{job.label || t('guide.task.job')}</span>
                <span className={css.contextItemMeta}>
                  {job.status === 'running' ? t('guide.status.running') : t('guide.status.idle')}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
