/** Space landing: quick creation and one search over the Space's documents and databases. */
import { appLocale } from './format-locale.ts'
import { useState, type ReactNode } from 'react'
import { isProseLine } from '@moonweaveai/orsus-space/types'
import {
  Button,
  Menu,
  IconChecklistOutlineRegular,
  IconChevronRightOutlineRegular,
  IconDatabaseOutlineRegular,
  IconDeliverDocRegular,
  IconEllipsisOutlineRegular,
  IconNewChatOutlineRegular,
  IconPlusOutlineRegular,
  IconSettingsOutlineRegular,
  IconTrashOutlineRegular,
  type MenuEntry,
  relativeTimeFormat,
  EmptyState,
  SearchField,
  Skeleton,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceSnapshot } from '@moonweaveai/orsus-api-space-controller/types'
import type { SpaceActions } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { SpaceDestination } from './navigation.ts'
import { SpaceIconValue } from './SpaceIconPicker.tsx'
import { SpaceIdentityTile } from './SpaceSettings.tsx'
import { SpaceDatabaseDefine } from './SpaceDatabaseDefine.tsx'
import { spaceDirectory, type SpaceDirectoryPage } from './ordinary-navigation.ts'
import css from './SpaceLanding.module.css'

/** Items creatable directly from the Space landing. */
export type SpaceLandingCreate = 'page' | 'meeting' | 'plan'

/** Space surfaces the landing's overflow menu opens. */
const MORE = ['search', 'tasks', 'inbox', 'templates', 'external', 'project-management', 'mounts', 'help'] as const
const moreLabels = {
  search: 'search', tasks: 'task.overview', inbox: 'shell.inbox', templates: 'shell.templates', external: 'external.new',
  'project-management': 'project.attach', mounts: 'space.browseFiles', help: 'help.entry',
} as const

/**
 * Lay out a Space screen heading and its commands.
 * @param props - heading, optional leading mark and caption, and action controls.
 * @returns the visible header.
 */
export function SpaceLandingHeading({ title, mark, subtitle, actions }: {
  readonly title: string
  readonly mark?: ReactNode
  readonly subtitle?: string | undefined
  readonly actions?: ReactNode
}): ReactNode {
  return <header className={css.heading}>
    <div className={css.headingRow}><div className={css.headingTitle}>{mark}<h1>{title}</h1></div>
      {actions != null && <div className={css.actions}>{actions}</div>}</div>
    {subtitle && <p>{subtitle}</p>}
  </header>
}

function RecordIcon({ page }: { readonly page: SpaceDirectoryPage }): ReactNode {
  if (page.icon !== null) return <SpaceIconValue value={page.icon} size={18} />
  return page.organizationRole === 'database' ? <IconDatabaseOutlineRegular size={16} /> : <IconDeliverDocRegular size={16} />
}

function date(value: string): string {
  const instant = Date.parse(value)
  if (Number.isNaN(instant)) return value
  const elapsedHours = Math.round((instant - Date.now()) / 3_600_000)
  const hours = Math.abs(elapsedHours)
  const format = relativeTimeFormat(appLocale())
  if (hours < 24) return format(elapsedHours, 'hour')
  if (hours < 168) return format(Math.round(elapsedHours / 24), 'day')
  if (hours < 672) return format(Math.round(elapsedHours / 168), 'week')
  return new Intl.DateTimeFormat(appLocale(), { dateStyle: 'medium' }).format(instant)
}

/** The first line of prose, without the marks of headings, lists, quotes, links and emphasis; block markers are left out. */
function snippetOf(text: string | null | undefined): string | undefined {
  return text?.split(/\r?\n/u)
    .filter(isProseLine)
    .map(line => line.replace(/^\s*(?:#+|>|[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/u, '').replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
      .replace(/[*~`]+/gu, '').trim())
    .find(line => line !== '')
}

function PageTile({ page, snapshot, onOpen, t }: {
  readonly page: SpaceDirectoryPage
  readonly snapshot: SpaceSnapshot
  readonly onOpen: (pageId: string) => void
  readonly t: SpaceTranslate
}): ReactNode {
  const head = snapshot.revisions.find(revision => revision.id === page.headRevisionId)
  const snippet = snippetOf(head?.text ?? head?.preview)
  const audience = snapshot.pageMeta.find(item => item.pageId === page.id)?.audience ?? 'space'
  return <button type="button" className={css.tile} onClick={() => { onOpen(page.id) }}>
    <span className={css.tileIcon}><RecordIcon page={page} /></span>
    <span className={css.tileText}><strong>{page.title}</strong>
      {snippet !== undefined && <span className={css.snippet}>{snippet}</span>}
      <span className={css.tileMeta}><time dateTime={page.updatedAt}>{date(page.updatedAt)}</time>
        {audience !== 'space' && <span className={css.audience}>{t(`audience.${audience}`)}</span>}</span>
    </span>
  </button>
}

/**
 * Show the selected Space's documents and databases from the authorized snapshot.
 * @param props - authorized snapshot, navigation and creation commands.
 * @returns the Space landing, or its loading state while no snapshot is available.
 */
export function SpaceLanding({ snapshot, t, onOpen, onNavigate, onBrowseFiles, onCreate, onCreateDatabase }: {
  readonly snapshot: SpaceSnapshot | null
  readonly t: SpaceTranslate
  readonly onOpen: (pageId: string) => void
  readonly onNavigate: (destination: SpaceDestination | 'project-management') => void
  readonly onBrowseFiles?: (() => void) | undefined
  readonly onCreate: (kind: SpaceLandingCreate) => Promise<void>
  readonly onCreateDatabase: SpaceActions['createDatabaseDraft']
}): ReactNode {
  const [query, setQuery] = useState('')
  const [defining, setDefining] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  if (snapshot === null) return <section className={css.wide} role="status" aria-busy="true" aria-label={t('space.loading')}>
    <div className={css.skeletonRow}>{[0, 1, 2, 3].map(index => <Skeleton key={index} height={64} />)}</div>
    <Skeleton height={240} />
  </section>
  const { pages, documents, databases } = spaceDirectory(snapshot)
  const needle = query.trim().toLocaleLowerCase()
  const matches = (page: SpaceDirectoryPage): boolean => needle === '' || page.title.toLocaleLowerCase().includes(needle)
  const visiblePages = documents.filter(matches)
  const visibleDatabases = databases.filter(matches)
  const trashed = snapshot.pages.filter(page => page.lifecycle === 'trashed').length
  const canCreate = snapshot.canCreateRoot
  const quick = [
    { kind: 'page', title: 'space.blankPage', hint: 'space.blankHint', icon: <IconDeliverDocRegular size={16} /> },
    { kind: 'meeting', title: 'space.meetingPage', hint: 'space.meetingHint', icon: <IconNewChatOutlineRegular size={16} /> },
    { kind: 'plan', title: 'space.planPage', hint: 'space.planHint', icon: <IconChecklistOutlineRegular size={16} /> },
    { kind: 'database', title: 'space.homeDatabases', hint: 'space.databaseHint', icon: <IconDatabaseOutlineRegular size={16} /> },
  ] as const
  const moreItems: MenuEntry[] = MORE.map(id => ({ id, label: t(moreLabels[id]) }))
  return <section className={css.wide}>
    <SpaceLandingHeading title={snapshot.space.title}
      mark={<SpaceIdentityTile icon={snapshot.space.settings.icon} accent={snapshot.space.settings.accent} size={20} />}
      subtitle={snapshot.space.settings.purpose || t('space.noPurpose')}
      actions={<>
        {trashed > 0 && <Button size="sm" variant="ghost" icon={<IconTrashOutlineRegular size={16} />}
          onClick={() => { onNavigate('trash') }}>{t('space.homeTrash', { count: trashed })}</Button>}
        <Button size="sm" variant="ghost" aria-label={t('settings.heading')} icon={<IconSettingsOutlineRegular size={16} />}
          onClick={() => { onNavigate('settings') }} />
        <Menu portal compact dense align="end" open={moreOpen} onClose={() => { setMoreOpen(false) }} items={moreItems}
          onSelect={(id) => {
            setMoreOpen(false)
            if (id === 'mounts' && onBrowseFiles !== undefined) {
              onBrowseFiles()
              return
            }
            onNavigate(id as (typeof MORE)[number])
          }}
          anchor={<Button size="sm" variant="ghost" aria-label={t('space.more')} aria-haspopup="menu" aria-expanded={moreOpen}
            icon={<IconEllipsisOutlineRegular size={16} />} onClick={() => { setMoreOpen(open => !open) }} />} />
        {canCreate && <Button variant="secondary" size="sm" onClick={() => { setDefining(true) }}>{t('database.new')}</Button>}
        {canCreate && <Button size="sm" variant="primary" icon={<IconPlusOutlineRegular size={16} />}
          onClick={() => { void onCreate('page') }}>{t('space.newPage')}</Button>}
      </>} />
    <section className={css.quickRow} aria-label={t('space.homeQuick')}>
      {quick.map(item => <button key={item.kind} className={css.quick} data-kind={item.kind} type="button" disabled={!canCreate}
        onClick={() => { if (item.kind === 'database') setDefining(true); else void onCreate(item.kind) }}>
        <span className={css.tileIcon}>{item.icon}</span>
        <span className={css.tileText}><strong>{t(item.title)}</strong><span className={css.muted}>{t(item.hint)}</span></span>
      </button>)}
    </section>
    <SearchField className={css.search} value={query} onChange={setQuery} ariaLabel={t('space.searchAll')} clearLabel={t('space.clearSearch')} />
    {visiblePages.length === 0 && visibleDatabases.length === 0 ? needle === ''
      ? <EmptyState illustration="docs" title={t('space.noPages')} body={t('space.noPagesBody')}
        {...canCreate ? { action: <Button size="md" variant="primary" onClick={() => { void onCreate('page') }}>{t('space.newPage')}</Button> } : {}} />
      : <EmptyState illustration="search-none" title={t('space.noMatches')} body={t('space.noMatchesBody')}
        action={<Button size="md" variant="secondary" onClick={() => { setQuery('') }}>{t('space.clearSearch')}</Button>} />
      : <div className={css.results}>
        {visiblePages.length > 0 && <div className={css.pageGrid}>
          {visiblePages.map(page => <PageTile key={page.id} page={page} snapshot={snapshot} t={t} onOpen={onOpen} />)}
        </div>}
        {visibleDatabases.length > 0 && <div className={css.databaseRows}>
          {visibleDatabases.map(page => <button key={page.id} type="button" className={css.record} onClick={() => { onOpen(page.id) }}>
            <span className={css.tileIcon}><RecordIcon page={page} /></span>
            <span className={css.tileText}><strong>{page.title}</strong>
              <span className={css.muted}>{databaseCounts(t, pages.filter(row => row.parentId === page.id).length,
                snapshot.views.filter(view => view.databasePageId === page.id).length)}</span>
            </span>
            <IconChevronRightOutlineRegular size={14} />
          </button>)}
        </div>}
      </div>}
    {defining && <SpaceDatabaseDefine t={t} create={async (...input) => {
      const created = await onCreateDatabase(...input)
      if (created) setDefining(false)
      return created
    }} onClose={() => { setDefining(false) }} />}
  </section>
}

function databaseCounts(t: SpaceTranslate, rows: number, views: number): string {
  return [t(rows === 1 ? 'db.rows.one' : 'db.rows', { count: rows }),
    t(views === 1 ? 'space.viewCount.one' : 'space.viewCount', { count: views })].join(' · ')
}
