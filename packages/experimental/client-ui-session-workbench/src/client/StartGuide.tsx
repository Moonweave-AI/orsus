/**
 * New-tab page replacing `sidebar.right.tab.guide`: a search bar for files and addresses, the four tools, and
 * suggestions from the Session's running background tasks and working tree.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/StartGuide
 */

import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { FileCode2, Folder, GitCompareArrows, Globe, MessageSquare, Monitor, Search, SquareTerminal } from 'lucide-react'
import type { JobsSnapshot } from '@moonweaveai/orsus-api-job-controller/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-browser/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { JobView } from '@moonweaveai/orsus-jobs/view'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { fetchGitStatus, type WorkbenchFetch } from './api.ts'
import type { NS } from './locales.ts'
import css from './StartGuide.module.css'
import { Illustration, isComposingKey, SearchField } from '@moonweaveai/orsus-client-ui-primitives'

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

// Terminal color sequences start with the escape character.
const ANSI_SEQUENCE = /\u001b\[[0-9;]*m/g
const LOCAL_SITE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d+[^\s"'<>)\]]*/g

/**
 * The address a running background task last printed for a site served on this device.
 * @param output - printed output of the running tasks, in roster order.
 * @returns the last loopback address with a port, or `undefined` when no task printed one.
 */
export function runningSite(output: readonly string[]): string | undefined {
  for (let index = output.length - 1; index >= 0; index -= 1) {
    const found = output[index]?.replace(ANSI_SEQUENCE, '').match(LOCAL_SITE)?.at(-1)
    // A server that listens on every interface is reached through the loopback name.
    if (found !== undefined) return found.replace(/[.,;:]+$/, '').replace('//0.0.0.0', '//localhost')
  }
  return undefined
}

/** Services injected into the Start guide chain entry. */
export interface StartGuideInjected {
  /** Workspace paths matching a term, ranked by the Host's file search; empty when the search fails. */
  readonly searchFiles: (sessionId: SessionId, query: string, signal: AbortSignal) => Promise<readonly string[]>
  /** Keep the Session's background tasks current; returns the release. */
  readonly watchJobs: (sessionId: SessionId) => () => void
  /** Follow one task's printed output; returns the release. */
  readonly observeJob: (sessionId: SessionId, job: JobView['id']) => () => void
  /** Whether a tab type of this kind is installed, so no row opens nothing. */
  readonly hasTool: (kind: string) => boolean
  readonly hooks: {
    readonly jobs: ObservableSnapshot<JobsSnapshot>
    /** Changes whenever a tab type is added or removed. */
    readonly tabTypes: ObservableSnapshot<readonly unknown[]>
  }
  /** Optional HTTP carrier override for unit tests. */
  readonly fetcher?: WorkbenchFetch
}

/** Full props received by {@link StartGuide}. */
export type StartGuideProps =
  & PropsRuntime<'sidebar.right.tab.guide'>
  & PropsLocale<typeof NS>
  & InjectFace<StartGuideInjected>

const TOOLS = [
  { kind: 'browser', icon: Globe, label: 'guide.tool.browser' },
  { kind: 'files', icon: Folder, label: 'guide.tool.files' },
  { kind: 'terminal', icon: SquareTerminal, label: 'guide.tool.terminal' },
  { kind: 'review', icon: GitCompareArrows, label: 'guide.tool.review' },
  { kind: 'side-chat', icon: MessageSquare, label: 'guide.tool.sideChat' },
  { kind: 'environment', icon: Monitor, label: 'guide.tool.computer' },
] as const

/** Changed files suggested before anything is typed. */
const SUGGESTED_FILES = 2
/** Matching files listed for a term. */
const MATCHED_FILES = 8

/** One suggestion row: a glyph, a name, and what it is. */
function Suggestion({ icon: Icon, name, detail, launcher, open }: {
  readonly icon: typeof Folder
  readonly name: string
  readonly detail: string
  readonly launcher: string
  readonly open: () => void
}): ReactNode {
  return (
    <button type="button" className={css.suggestion} data-workbench-suggestion={launcher} onClick={open}>
      <Icon size={16} aria-hidden="true" />
      <span className={css.suggestionText}>{name}<small>{detail}</small></span>
    </button>
  )
}

/**
 * Render the new-tab page of the right sidebar.
 * @param props - Session and tab hooks, localized copy and the optional HTTP carrier.
 * @returns the search bar, tools and suggestions.
 */
export function StartGuide({
  sessionId, useTabInfo, searchFiles, watchJobs, observeJob, useJobs, useTabTypes, hasTool, fetcher, t,
}: StartGuideProps): ReactNode {
  const { tab } = useTabInfo()
  useTabTypes(types => types)
  useEffect(() => watchJobs(sessionId), [sessionId, watchJobs])
  const running = useJobs(snapshot => (snapshot.rows[sessionId] ?? [])
    .filter(job => job.status === 'running').map(job => job.id).join('\n'))
  useEffect(() => {
    const releases = running === '' ? [] : running.split('\n').map(id => observeJob(sessionId, id as JobView['id']))
    return () => { for (const release of releases) release() }
  }, [observeJob, running, sessionId])
  const site = useJobs(snapshot => runningSite(running.split('\n').map(id => snapshot.observed[id]?.text ?? '')))
  const [query, setQuery] = useState('')
  const [changed, setChanged] = useState<readonly string[]>([])

  useEffect(() => {
    const controller = new AbortController()
    setChanged([])
    fetchGitStatus(sessionId, controller.signal, fetcher).then((status) => {
      if (controller.signal.aborted || !status.ok || !status.isRepo) return
      const entries = [...status.unstaged, ...status.staged, ...status.untracked]
      setChanged([...new Set(entries.filter(entry => entry.status !== 'D').map(entry => entry.path))])
    }, (_unavailable: unknown) => {
      // Suggestions are optional: without a Git answer the page offers the tools alone.
    })
    return () => { controller.abort() }
  }, [sessionId, fetcher])

  const [found, setFound] = useState<{ readonly term: string; readonly paths: readonly string[] } | null>(null)

  const term = query.trim().toLowerCase()
  const pathTerm = term.replaceAll('\\', '/')
  const fileTerm = classifyStartQuery(query)?.kind === 'url' ? '' : query.trim().replaceAll('\\', '/')
  useEffect(() => {
    if (fileTerm === '') return
    const controller = new AbortController()
    searchFiles(sessionId, fileTerm, controller.signal).then((paths) => {
      if (!controller.signal.aborted) setFound({ term: fileTerm, paths })
    }, (_unavailable: unknown) => {
      // The changed files that match are still listed, and the Files tab can search the tree.
      if (!controller.signal.aborted) setFound({ term: fileTerm, paths: [] })
    })
    return () => { controller.abort() }
  }, [fileTerm, searchFiles, sessionId])
  const target = classifyStartQuery(query)
  const url = target?.kind === 'url' ? target.url : undefined
  const matches = found?.term === fileTerm ? found.paths : []
  const files = url !== undefined ? [] : term === '' ? changed.slice(0, SUGGESTED_FILES)
    : [...new Set([...changed.filter(path => path.toLowerCase().includes(pathTerm)), ...matches])].slice(0, MATCHED_FILES)
  const siteName = site === undefined ? '' : site.replace(/^https?:\/\//, '').replace(/\/$/, '')
  const shownSite = url === undefined && siteName.toLowerCase().includes(term) ? site : undefined

  const openFile = (path: string): void => { tab.actions.openTab('files', { replaceTab: true, params: { path } }) }
  const openAddress = (address: string): void => { tab.actions.openTab('browser', { replaceTab: true, params: { url: address } }) }
  const findFiles = (text: string): void => { tab.actions.openTab('files', { replaceTab: true, params: { query: text } }) }

  // The Enter that commits an input-method composition must not reach the field's submit.
  const holdComposing = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (isComposingKey(event)) event.stopPropagation()
  }
  const submit = (): void => {
    if (target === undefined) return
    if (target.kind === 'url') openAddress(target.url)
    else if (files[0] !== undefined) openFile(files[0])
    else if (shownSite !== undefined) openAddress(shownSite)
    else findFiles(target.query)
  }

  return (
    <div className={css.root} data-workbench-start="">
      <div className={css.launchpad}>
        {term === '' && <span className={css.drawing}><Illustration variant="folder" size={92} trim /></span>}
        <div onKeyDownCapture={holdComposing}
          ref={(node) => { node?.querySelector('input')?.setAttribute('data-workbench-start-input', '') }}>
          <SearchField className={css.omni ?? ''} value={query} onChange={setQuery} onSubmit={submit}
            ariaLabel={t('guide.search')} clearLabel={t('search.clear')} />
        </div>
        {term === '' && (
          <div className={css.tools} role="group" aria-label={t('guide.open')}>
            {TOOLS.filter(({ kind }) => hasTool(kind)).map(({ kind, icon: Icon, label }) => (
              <button key={kind} type="button" data-workbench-launcher={kind}
                onClick={() => { tab.actions.openTab(kind, { replaceTab: true }) }}>
                <Icon size={16} aria-hidden="true" />
                <span>{t(label)}</span>
                {kind === 'review' && changed.length > 0 && <small>{t('guide.badge.changes', { count: changed.length })}</small>}
              </button>
            ))}
          </div>
        )}
        {(term !== '' || files.length > 0 || shownSite !== undefined) && (
          <section className={css.suggested}>
            <h3>{t(term === '' ? 'guide.suggested' : 'guide.results')}</h3>
            {url !== undefined && (
              <Suggestion icon={Globe} launcher="address" name={url} detail={t('guide.openInBrowser')} open={() => { openAddress(url) }} />
            )}
            {shownSite !== undefined && (
              <Suggestion icon={Globe} launcher="site" name={siteName} detail={t('guide.website')}
                open={() => { openAddress(shownSite) }} />
            )}
            {files.map((path) => {
              const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
              return (
                <Suggestion key={path} icon={FileCode2} launcher="file" name={path.slice(slash + 1)}
                  detail={path.slice(0, slash + 1)} open={() => { openFile(path.replaceAll('\\', '/')) }} />
              )
            })}
            {url === undefined && files.length === 0 && shownSite === undefined && term !== '' && (
              <Suggestion icon={Search} launcher="find" name={t('guide.findInFiles', { query: query.trim() })}
                detail={t('guide.tool.files')} open={() => { findFiles(query.trim()) }} />
            )}
          </section>
        )}
      </div>
    </div>
  )
}
