/** B2 Space home (pages, databases, recent edits of the current Space) and the all-Spaces browser (switch, archived, create). */
import { useMemo, useState } from 'react'
import { cx, Avatar, Button, Card, EmptyState, FilterBar, IconPlus, IconSettings, IconUsers, ListRow, SkeletonRows, StatusChip } from '../../ds/index.ts'
import { IconComment, IconDatabase, IconFile } from '../../domain/ui-space/icons.tsx'
import { SpaceTile } from '../../domain/ui-space/SpaceParts.tsx'
import { actions, useCurrentSpace, usePeople, useStore } from '../../store/index.ts'
import { loc as locText, relativeTime, useFormat, useLang, useLoc, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { ROUTES_SPACE, createPageAndOpen, pageSnippet, reportError, useDatabases, useSpacePages, useSpaces } from './model.ts'
import './i18n.ts'
import css from './space.module.css'

export function SpaceHome() {
  const t = useT()
  const loc = useLoc()
  const lang = useLang()
  const space = useCurrentSpace()
  const { live, trashed } = useSpacePages()
  const dbs = useDatabases()
  const people = usePeople()
  const activity = useStore((s) => s.activity)
  const recent = useMemo(() => activity.filter((a) => a.spaceId === space?.id && (a.entityType === 'page' || a.entityType === 'database')).slice(0, 6), [activity, space?.id])
  const members = useStore((s) => s.c.members.filter((m) => m.spaceId === s.currentSpaceId && !m.deletedAt).length)
  if (!space) {
    return (
      <Page title={t('space.home.title')} width="content">
        <EmptyState icon={<IconPlus size={20} />} title={t('space.home.noSpace')} body={t('space.home.noSpaceBody')} primary={<Button variant="accent" onClick={() => { navigate(ROUTES.newSpace) }}>{t('shell.createSpace')}</Button>} />
      </Page>
    )
  }
  const who = (id: string): string => { const p = people.find((x) => x.id === id); return p ? loc(p.name) : '' }
  return (
    <Page width="wide" title={loc(space.name)} subtitle={loc(space.purpose) || t('space.home.noPurpose')}
      breadcrumb={[{ label: t('space.home.title'), onClick: () => { navigate(ROUTES_SPACE.all) } }, { label: loc(space.name) }]}
      actions={<>
        <Button icon={<IconUsers size={16} />} onClick={() => { navigate(ROUTES_SPACE.members) }}>{t('space.home.members', { n: members })}</Button>
        <Button iconOnly aria-label={t('space.settings.title')} icon={<IconSettings size={16} />} onClick={() => { navigate(ROUTES_SPACE.settings) }} />
        <Button variant="accent" icon={<IconPlus size={16} />} onClick={() => { void createPageAndOpen() }}>{t('space.pages.new')}</Button>
      </>}>
      <StateGate empty={null} skeleton={<SkeletonRows rows={7} label={t('common.loading')} />}>
        <div className={css.homeGrid}>
          <section aria-labelledby="h-pages" className={css.section}>
            <div className={css.sectionHead}><h2 id="h-pages">{t('space.home.pages')}</h2><Button variant="ghost" size="sm" onClick={() => { navigate(ROUTES_SPACE.pages) }}>{t('space.home.all', { n: live.length })}</Button></div>
            {live.length === 0
              ? <EmptyState compact icon={<IconFile size={20} />} title={t('space.pages.empty')} body={t('space.pages.emptyBody')} primary={<Button variant="accent" onClick={() => { void createPageAndOpen() }}>{t('space.pages.new')}</Button>} />
              : <div className={css.rows}>{live.slice(0, 6).map((p) => <ListRow key={p.id} leading={<span className={css.pageIcon}>{p.icon}</span>} title={loc(p.title) || t('space.page.untitled')} subtitle={pageSnippet(p, loc) || undefined} trailing={<span className={css.muted}>{relativeTime(p.updatedAt, lang)}</span>} onClick={() => { navigate(ROUTES_SPACE.page(p.id)) }} />)}</div>}
            {trashed.length > 0 && <Button variant="ghost" size="sm" className={css.sectionLink} onClick={() => { navigate(ROUTES_SPACE.trash) }}>{t('space.home.trash', { n: trashed.length })}</Button>}
          </section>
          <section aria-labelledby="h-dbs" className={css.section}>
            <div className={css.sectionHead}><h2 id="h-dbs">{t('space.home.databases')}</h2><Button variant="ghost" size="sm" onClick={() => { navigate(ROUTES_SPACE.databases) }}>{t('space.home.allDbs')}</Button></div>
            {dbs.length === 0
              ? <EmptyState compact icon={<IconDatabase size={20} />} title={t('space.db.empty')} body={t('space.db.emptyBody')} />
              : <div className={css.dbCards}>{dbs.map((d) => (
                <Card key={d.id} interactive className={cx(css.dbCard)} role="button" tabIndex={0} onClick={() => { navigate(ROUTES_SPACE.db(d.id)) }} onKeyDown={(e) => { if (e.key === 'Enter') navigate(ROUTES_SPACE.db(d.id)) }}>
                  <span className={css.pageIcon}>{d.icon}</span><strong>{loc(d.name)}</strong><span className={css.muted}>{t('space.db.meta', { rows: d.rows.length, views: d.views.length })}</span>
                </Card>))}</div>}
          </section>
        </div>
        <section aria-labelledby="h-recent" className={css.section}>
          <div className={css.sectionHead}><h2 id="h-recent">{t('space.home.recent')}</h2></div>
          {recent.length === 0 ? <p className={css.muted}>{t('space.home.recentEmpty')}</p> : (
            <div className={css.rows}>{recent.map((a) => (
              <ListRow key={a.id} leading={<Avatar kind={a.actorId.startsWith('a-') ? 'agent' : 'human'} name={who(a.actorId) || '?'} size={24} />}
                title={<><strong>{who(a.actorId)}</strong> {a.summary ? locText(a.summary, lang) : t(`space.verb.${a.verb}`)} <span className={css.entity}>{locText(a.title, lang)}</span></>}
                trailing={<span className={css.muted}>{relativeTime(a.at, lang)}</span>} onClick={() => { if (a.entityType === 'page') navigate(ROUTES_SPACE.page(a.entityId)) }} />))}
            </div>)}
        </section>
      </StateGate>
    </Page>
  )
}

/** All Spaces: switch, create, archived. */
export function AllSpaces() {
  const t = useT()
  const loc = useLoc()
  const fmt = useFormat()
  const { live, archived } = useSpaces()
  const current = useStore((s) => s.currentSpaceId)
  const members = useStore((s) => s.c.members)
  const [tab, setTab] = useState<'active' | 'archived'>('active')
  const [q, setQ] = useState('')
  const list = (tab === 'active' ? live : archived).filter((s) => !q.trim() || (loc(s.name) + loc(s.purpose)).toLowerCase().includes(q.trim().toLowerCase()))
  const open = async (id: string): Promise<void> => { try { await actions.space.switchSpace(id); navigate(ROUTES_SPACE.home) } catch (e) { reportError(e) } }
  const restore = async (id: string): Promise<void> => { try { await actions.space.setArchived(id, false) } catch (e) { reportError(e) } }
  return (
    <Page width="content" title={t('space.all.title')} subtitle={t('space.all.subtitle', { n: live.length })} actions={<Button variant="accent" icon={<IconPlus size={16} />} onClick={() => { navigate(ROUTES.newSpace) }}>{t('shell.createSpace')}</Button>}>
      <FilterBar filters={[{ id: 'active', label: t('space.all.active'), count: live.length }, { id: 'archived', label: t('space.all.archived'), count: archived.length }]} value={tab} onChange={(id) => { setTab(id as 'active' | 'archived') }}
        search={{ value: q, onChange: setQ, placeholder: t('space.all.search') }} />
      <StateGate empty={null} isEmpty={false}>
        {list.length === 0
          ? <EmptyState icon={<IconSettings size={20} />} title={q ? t('space.all.noMatch') : tab === 'archived' ? t('space.all.noArchived') : t('space.all.none')} body={q ? t('space.all.noMatchBody') : tab === 'archived' ? t('space.all.noArchivedBody') : undefined} />
          : <div className={css.rows}>{list.map((s) => {
            const n = members.filter((m) => m.spaceId === s.id && !m.deletedAt).length
            return (
              <ListRow key={s.id} leading={<SpaceTile icon={s.icon} accent={s.accent} size={32} />} selected={s.id === current}
                title={<span className={css.spaceName}>{loc(s.name)}{s.id === current && <StatusChip status="done" label={t('space.all.current')} />}{s.archivedAt && <StatusChip status="archived" label={t('space.all.archived')} />}</span>}
                subtitle={`${loc(s.purpose) || t('space.home.noPurpose')} · ${t('shell.spaceMeta', { plan: s.plan, n })} · ${t('space.all.created', { date: fmt.date(s.createdAt) })}`}
                {...(s.archivedAt ? {} : { onClick: () => { void open(s.id) } })}
                trailing={s.archivedAt ? <Button size="sm" onClick={() => { void restore(s.id) }}>{t('common.restore')}</Button> : <Button size="sm" variant="ghost" iconOnly aria-label={t('space.settings.title')} icon={<IconSettings size={16} />} onClick={() => { void actions.space.switchSpace(s.id).then(() => { navigate(ROUTES_SPACE.settings) }) }} />} />
            )
          })}</div>}
      </StateGate>
    </Page>
  )
}
