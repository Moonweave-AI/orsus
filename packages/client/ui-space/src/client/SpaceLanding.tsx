/** Space overview and document directories backed by the authorized snapshot. */
import { useId, useRef, useState, type ReactNode } from 'react'
import {
  Avatar, AvatarStack, Button, Input, Menu, SegmentedTabs, Sheet, IconChecklistOutlineRegular, IconChevronRightOutlineRegular,
  IconDatabaseOutlineRegular, IconDeliverDocRegular, IconNewChatOutlineRegular, IconPlusOutlineRegular,
  IconSearchOutlineRegular, IconSettingsOutlineRegular, IconTrashOutlineRegular, IconUsersOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import type { SpaceSnapshot } from '@moonweaveai/dsh-api-space-controller/types'
import type { SpaceActions } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { SpaceDestination } from './navigation.ts'
import { SpaceIconValue } from './SpaceIconPicker.tsx'
import { ordinaryNavigationPages } from './ordinary-navigation.ts'
import css from './SpaceLanding.module.css'

type RecordPage = SpaceSnapshot['pages'][number]
/** Items creatable directly from the Space dashboard and directories. */
export type SpaceLandingCreate = 'page' | 'meeting' | 'plan'

interface LandingProps {
  readonly snapshot: SpaceSnapshot | null
  readonly t: SpaceTranslate
  readonly onOpen: (pageId: string) => void
  readonly onNavigate: (destination: SpaceDestination) => void
  readonly onCreate: (kind: SpaceLandingCreate) => Promise<void>
}

/**
 * Lay out the Space screen breadcrumb, heading and commands.
 * @param props - heading, optional caption and navigation or action controls.
 * @returns the visible header.
 */
export function SpaceLandingHeading({ title, subtitle, breadcrumb, actions }: {
  readonly title: string
  readonly subtitle?: string | undefined
  readonly breadcrumb?: ReactNode
  readonly actions?: ReactNode
}): ReactNode {
  return <header className={css.heading}>
    {breadcrumb}
    <div className={css.headingRow}><h1>{title}</h1>{actions != null && <div className={css.actions}>{actions}</div>}</div>
    {subtitle && <p>{subtitle}</p>}
  </header>
}

function getPages(snapshot: SpaceSnapshot | null) {
  const pages = ordinaryNavigationPages(snapshot).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  const databases = pages.filter(page => page.organizationRole === 'database')
  const databaseIds = new Set(databases.map(page => page.id))
  const documents = pages.filter(page => page.kind === 'content' && page.organizationRole !== 'database'
    && (page.parentId === null || !databaseIds.has(page.parentId)))
  return { pages, documents, databases }
}

function RecordIcon({ page }: { readonly page: RecordPage }): ReactNode {
  if (page.icon !== null) return <SpaceIconValue value={page.icon} size={20} />
  return page.organizationRole === 'database' ? <IconDatabaseOutlineRegular size={18} /> : <IconDeliverDocRegular size={18} />
}

function date(value: string): string {
  const instant = Date.parse(value)
  if (Number.isNaN(instant)) return value
  const elapsedHours = Math.round((instant - Date.now()) / 3_600_000)
  const hours = Math.abs(elapsedHours)
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  if (hours < 24) return format.format(elapsedHours, 'hour')
  if (hours < 168) return format.format(Math.round(elapsedHours / 24), 'day')
  if (hours < 672) return format.format(Math.round(elapsedHours / 168), 'week')
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(value))
}

function DocumentTile({ page, snapshot, onOpen }: {
  readonly page: RecordPage
  readonly snapshot: SpaceSnapshot | null
  readonly onOpen: LandingProps['onOpen']
}): ReactNode {
  const head = snapshot?.revisions.find(revision => revision.id === page.headRevisionId)
  const snippet = head?.text?.trim().split(/\n/u).find(line => line.trim() !== '')?.trim()
  return <button type="button" className={css.tile} onClick={() => { onOpen(page.id) }}>
    <span className={css.tileIcon}><RecordIcon page={page} /></span>
    <span className={css.tileText}><strong>{page.title}</strong>
      {snippet && <span className={css.snippet}>{snippet}</span>}
      <time className={css.muted} dateTime={page.updatedAt}>{date(page.updatedAt)}</time>
    </span>
  </button>
}

function DatabaseRow({ page, pages, snapshot, onOpen, t }: Pick<LandingProps, 't' | 'snapshot' | 'onOpen'> & {
  readonly page: RecordPage
  readonly pages: readonly RecordPage[]
}): ReactNode {
  return <button type="button" className={css.record} onClick={() => { onOpen(page.id) }}>
    <span className={css.tileIcon}><RecordIcon page={page} /></span>
    <span className={css.tileText}><strong>{page.title}</strong>
      <span className={css.muted}>{t('space.homeDatabaseCounts', {
        rows: pages.filter(row => row.parentId === page.id).length,
        views: snapshot?.views.filter(view => view.databasePageId === page.id).length ?? 0,
      })}</span>
    </span>
    <IconChevronRightOutlineRegular size={14} />
  </button>
}

/**
 * Summarize the selected Space and expose its document and database directories.
 * @param props - authorized snapshot and navigation and creation commands.
 * @returns the Space dashboard.
 */
export function SpaceLanding({ snapshot, t, onOpen, onNavigate, onCreate }: LandingProps): ReactNode {
  const { pages, documents, databases } = getPages(snapshot)
  const members = snapshot?.members.filter(member => member.status === 'active').flatMap((member) => {
    const principal = snapshot.principals.find(item => item.id === member.principalId)
    return principal === undefined ? [] : [{ name: principal.displayName, kind: 'human' as const }]
  }) ?? []
  const memberCount = snapshot?.members.filter(member => member.status === 'active').length ?? 0
  const trashedCount = snapshot?.pages.filter(page => page.lifecycle === 'trashed').length ?? 0
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
  const records = [...documents, ...databases].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  const rowCount = databases.reduce((count, database) => count + pages.filter(page => page.parentId === database.id).length, 0)
  const quick = [
    { kind: 'page', title: 'space.blankPage', hint: 'space.blankHint', icon: <IconDeliverDocRegular size={18} /> },
    { kind: 'meeting', title: 'space.meetingPage', hint: 'space.meetingHint', icon: <IconNewChatOutlineRegular size={18} /> },
    { kind: 'plan', title: 'space.planPage', hint: 'space.planHint', icon: <IconChecklistOutlineRegular size={18} /> },
    { kind: 'database', title: 'space.homeDatabases', hint: 'space.databaseHint', icon: <IconDatabaseOutlineRegular size={18} /> },
  ] as const
  return <section className={css.wide}>
    <SpaceLandingHeading title={snapshot?.space.title ?? t('space.label')} subtitle={snapshot?.space.settings.purpose || t('space.noPurpose')}
      breadcrumb={<nav className={css.crumb} aria-label={t('tree.label')}>
        <button type="button" onClick={() => { onNavigate('all') }}>{t('space.label')}</button>
        <IconChevronRightOutlineRegular size={12} /><span>{snapshot?.space.title}</span>
      </nav>}
      actions={<>
        <Button size="sm" variant="ghost" icon={<IconUsersOutlineRegular size={16} />}
          onClick={() => { onNavigate('members') }}>{t('space.memberCount', { count: memberCount })}</Button>
        <Button size="sm" variant="ghost" aria-label={t('settings.heading')} icon={<IconSettingsOutlineRegular size={16} />}
          onClick={() => { onNavigate('settings') }} />
        {snapshot?.canCreateRoot && <Button size="sm" variant="accent" icon={<IconPlusOutlineRegular size={16} />}
          onClick={() => { void onCreate('page') }}>{t('space.newPage')}</Button>}
      </>} />
    <section className={css.quickRow} aria-label={t('space.homeQuick')}>
      {quick.map(item => <button key={item.kind} className={css.quick} data-kind={item.kind} type="button"
        disabled={!snapshot?.canCreateRoot && item.kind !== 'database'}
        onClick={() => {
          if (item.kind === 'database') onNavigate('databases')
          else void onCreate(item.kind)
        }}>
        <span className={css.tileIcon}>{item.icon}</span>
        <span className={css.tileText}><strong>{t(item.title)}</strong><span className={css.muted}>{t(item.hint)}</span></span>
      </button>)}
    </section>
    <dl className={css.stats}>
      <div><dt>{t('space.homePages')}</dt><dd>{documents.length}</dd>
        <dd className={css.statHint}>{documents[0] === undefined ? t('space.noPages') : t('space.lastEdited', { date: date(documents[0].updatedAt) })}</dd></div>
      <div><dt>{t('space.homeDatabases')}</dt><dd>{databases.length}</dd><dd className={css.statHint}>{t('space.totalRows', { count: rowCount })}</dd></div>
      <div><dt>{t('space.homeMembers')}</dt><dd className={css.membersStat}>{memberCount}
        {members.length > 0 && <AvatarStack people={members} size={28} />}
      </dd></div>
      <div><dt>{t('space.homeEdits')}</dt><dd>{records.filter(page => Date.parse(page.updatedAt) >= cutoff).length}</dd>
        <dd className={css.statHint}><EditSparkline records={records} /></dd></div>
    </dl>
    <div className={css.homeGrid}>
      <section className={css.documents} aria-label={t('space.homePages')}>
        <div className={css.subheading}><div><h2>{t('space.homePages')}</h2><p>{t('space.recentlyEdited')}</p></div>
          <Button size="sm" variant="ghost" onClick={() => { onNavigate('pages') }}>{t('space.allPages', { count: documents.length })}</Button>
        </div>
        <div className={css.gallery}>{documents.slice(0, 6).map(page => (
          <DocumentTile key={page.id} page={page} snapshot={snapshot} onOpen={onOpen} />
        ))}</div>
        {documents.length === 0 && <p className={css.muted}>{t('space.noPages')}</p>}
        {trashedCount > 0 && <Button size="sm" variant="ghost" onClick={() => { onNavigate('trash') }}>{t('space.homeTrash', { count: trashedCount })}</Button>}
      </section>
      <section>
        <div className={css.subheading}><div><h2>{t('space.homeDatabases')}</h2><p>{t('space.databaseSubtitle')}</p></div>
          <Button size="sm" variant="ghost" onClick={() => { onNavigate('databases') }}>{t('space.allDatabases')}</Button>
        </div>
        {databases.map(page => <DatabaseRow key={page.id} page={page} pages={pages} snapshot={snapshot} t={t} onOpen={onOpen} />)}
        {databases.length === 0 && <p className={css.muted}>{t('space.homeNoDatabase')}</p>}
      </section>
      <section>
        <div className={css.subheading}><div><h2>{t('space.recentActivity')}</h2><p>{t('space.activitySubtitle')}</p></div></div>
        {records.slice(0, 7).map((page) => {
          const head = snapshot?.revisions.find(revision => revision.id === page.headRevisionId)
          const author = snapshot?.principals.find(principal => principal.id === head?.authorPrincipalId)
          return <button key={page.id} type="button" className={css.record} onClick={() => { onOpen(page.id) }}>
            <Avatar kind={author?.kind === 'agent' ? 'agent' : 'human'} name={author?.displayName ?? page.title} size={28} />
            <span className={css.tileText}>{author?.displayName === undefined ? page.title : t('space.activityEdited', { author: author.displayName, title: page.title })}</span>
            <time className={css.muted} dateTime={page.updatedAt}>{date(page.updatedAt)}</time>
          </button>
        })}
        {records.length === 0 && <p className={css.muted}>{t('space.noPages')}</p>}
      </section>
    </div>
  </section>
}

function EditSparkline({ records }: { readonly records: readonly RecordPage[] }): ReactNode {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const values = Array.from({ length: 14 }, (_, index) => {
    const date = new Date(today)
    date.setDate(today.getDate() - 13 + index)
    const next = new Date(date)
    next.setDate(date.getDate() + 1)
    return records.filter(page => Date.parse(page.updatedAt) >= date.getTime() && Date.parse(page.updatedAt) < next.getTime()).length
  })
  const max = Math.max(1, ...values)
  const points = values.map((value, index) => ({ x: 2 + index * 19.6, y: 32 - value / max * 24 }))
  const last = points.at(-1)
  return <svg className={css.sparkline} viewBox="0 0 260 36" aria-hidden="true" preserveAspectRatio="none">
    <polyline points={points.map(point => `${point.x},${point.y}`).join(' ')} fill="none" stroke="currentColor" strokeWidth="1.6"
      vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    {last !== undefined && <circle cx={last.x} cy={last.y} r={2.5} fill="currentColor" />}
  </svg>
}

type Layout = 'gallery' | 'list'

/**
 * Show pages or databases in the selected Space without guessing beyond the current authorized snapshot.
 * @param props - selected directory and authorized records.
 * @returns the directory and its search and creation controls.
 */
export function SpaceDirectory({ kind, snapshot, t, onOpen, onNavigate, onCreate, onCreateDatabase }: LandingProps & {
  readonly kind: 'pages' | 'databases'
  readonly onCreateDatabase: SpaceActions['createDatabaseDraft']
}): ReactNode {
  const tabs = useId()
  const [query, setQuery] = useState('')
  const [layout, setLayout] = useState<Layout>('gallery')
  const [createOpen, setCreateOpen] = useState(false)
  const { pages, documents, databases } = getPages(snapshot)
  const isPages = kind === 'pages'
  const visible = documents.filter(page => page.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const trashCount = snapshot?.pages.filter(page => page.lifecycle === 'trashed').length ?? 0
  return <section className={isPages ? css.content : css.wide}>
    <SpaceLandingHeading title={t(isPages ? 'space.homePages' : 'space.homeDatabases')}
      subtitle={t(isPages ? 'space.pageCount' : 'space.databaseListSubtitle', { count: documents.length })}
      actions={<>
        {isPages && <Button size="sm" variant="ghost" icon={<IconTrashOutlineRegular size={16} />}
          onClick={() => { onNavigate('trash') }}>{t('space.homeTrash', { count: trashCount })}</Button>}
        {snapshot?.canCreateRoot && (isPages ? <Menu open={createOpen} onClose={() => { setCreateOpen(false) }} portal align="end"
          items={[{ id: 'page', label: t('space.blankPage') }, { id: 'meeting', label: t('space.meetingPage') }, { id: 'plan', label: t('space.planPage') }]}
          onSelect={(id) => {
            setCreateOpen(false)
            if (id === 'page' || id === 'meeting' || id === 'plan') void onCreate(id)
          }}
          anchor={<Button size="sm" variant="accent" aria-expanded={createOpen} icon={<IconPlusOutlineRegular size={16} />}
            onClick={() => { setCreateOpen(open => !open) }}>{t('space.newPage')}</Button>} />
          : <Button size="sm" variant="accent" icon={<IconPlusOutlineRegular size={16} />}
            onClick={() => { setCreateOpen(true) }}>{t('database.new')}</Button>)}
      </>} />
    {isPages ? <>
      <div className={css.filters}>
        <Input type="search" value={query} onChange={(event) => { setQuery(event.target.value) }}
          aria-label={t('space.searchPages')} placeholder={t('space.searchPages')} icon={<IconSearchOutlineRegular size={16} />} />
        <SegmentedTabs<Layout> label={t('space.layout')} appearance="line" value={layout} onChange={setLayout}
          items={[{ value: 'gallery', label: t('space.gallery'), id: `${tabs}-gallery`, panelId: tabs },
            { value: 'list', label: t('space.list'), id: `${tabs}-list`, panelId: tabs }]} />
      </div>
      <div role="tabpanel" id={tabs} aria-labelledby={`${tabs}-${layout}`} className={layout === 'gallery' ? css.directoryGallery : css.list}>
        {visible.map(page => <DocumentTile key={page.id} page={page} snapshot={snapshot} onOpen={onOpen} />)}
        {visible.length === 0 && <p className={css.muted}>{t(query.trim() ? 'space.noMatchingPages' : 'space.noPages')}</p>}
      </div>
    </> : <div className={css.databaseList}>
      {databases.map(page => <button key={page.id} type="button" className={css.databaseCard} onClick={() => { onOpen(page.id) }}>
        <RecordIcon page={page} /><strong>{page.title}</strong><span className={css.muted}>{t('space.homeDatabaseCounts', {
          rows: pages.filter(row => row.parentId === page.id).length,
          views: snapshot?.views.filter(view => view.databasePageId === page.id).length ?? 0,
        })}</span>
      </button>)}
      {databases.length === 0 && <p className={css.muted}>{t('space.homeNoDatabase')}</p>}
    </div>}
    {!isPages && createOpen && <DefineDatabase t={t} create={onCreateDatabase} onClose={() => { setCreateOpen(false) }} />}
  </section>
}


type PropertyType = Parameters<SpaceActions['createDatabaseDraft']>[1][number]['type']
const databasePropertyTypes = ['text', 'number', 'select', 'date', 'person', 'checkbox'] as const satisfies readonly PropertyType[]
type PropertyDraft = { id: string; name: string; type: PropertyType }

function DefineDatabase({ t, create, onClose }: {
  readonly t: SpaceTranslate
  readonly create: SpaceActions['createDatabaseDraft']
  readonly onClose: () => void
}): ReactNode {
  const form = useId()
  const [title, setTitle] = useState('')
  const [properties, setProperties] = useState<PropertyDraft[]>(() => [{ id: randomUUID(), name: '', type: 'select' }])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const pending = useRef(false)
  const request = useRef<{ fingerprint: string; id: string }>()
  const updateProperty = (id: string, patch: Partial<Pick<PropertyDraft, 'name' | 'type'>>): void => {
    setProperties(items => items.map(item => item.id === id ? { ...item, ...patch } : item))
  }
  const submit = async (): Promise<void> => {
    if (pending.current || !title.trim()) return
    const definitions = properties.filter(property => property.name.trim()).map(({ name, type }) => ({ name: name.trim(), type }))
    const fingerprint = JSON.stringify([title.trim(), definitions])
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: randomUUID() }
    pending.current = true
    setBusy(true)
    setFailed(false)
    try {
      if (!await create(title.trim(), definitions, t('view.table'), request.current.id)) setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return <Sheet open title={t('space.defineDatabase')} description={t('space.defineDatabaseHelp')}
    closeLabel={t('confirm.cancel')} onClose={() => { if (!pending.current) onClose() }}
    footer={<><Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t('confirm.cancel')}</Button>
      <Button type="submit" form={form} size="sm" variant="accent" disabled={busy || !title.trim()}>{t('create.action')}</Button></>}>
    <form className={css.settingsForm} id={form} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <label htmlFor={`${form}-title`}>{t('space.databaseName')}</label>
      <Input data-modal-autofocus id={`${form}-title`} value={title} onChange={(event) => { setTitle(event.target.value) }} required
        maxLength={300} disabled={busy} />
      <fieldset className={css.databaseProperties} disabled={busy}>
        <legend>{t('space.databaseProperties')}</legend>
        {properties.map(property => <div className={css.databaseProperty} key={property.id}>
          <Input aria-label={t('property.name')} placeholder={t('property.name')} maxLength={120} value={property.name}
            onChange={(event) => { updateProperty(property.id, { name: event.target.value }) }} />
          <select aria-label={t('property.type')} value={property.type} onChange={(event) => {
            const type = databasePropertyTypes.find(value => value === event.target.value)
            if (type !== undefined) updateProperty(property.id, { type })
          }}>{databasePropertyTypes.map(type => <option key={type} value={type}>{t(`property.type.${type}`)}</option>)}</select>
          <Button size="sm" variant="ghost" aria-label={t('space.removeProperty')} icon={<IconTrashOutlineRegular size={16} />}
            onClick={() => { setProperties(items => items.filter(item => item.id !== property.id)) }} />
        </div>)}
        <Button size="sm" variant="ghost" icon={<IconPlusOutlineRegular size={15} />} onClick={() => {
          setProperties(items => [...items, { id: randomUUID(), name: '', type: 'text' }])
        }}>{t('property.add')}</Button>
      </fieldset>
      {failed && <p className={css.error} role="alert">{t('space.actionError')}</p>}
    </form>
  </Sheet>
}
