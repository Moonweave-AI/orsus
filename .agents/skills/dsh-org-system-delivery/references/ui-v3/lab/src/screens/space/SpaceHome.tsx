/**
 * Notion-style Space Overview (`#/space`):
 * Strictly owns Space documents and structured databases — ZERO channels, ZERO agents, ZERO members/workforce clutter,
 * and ZERO orphan `/space/pages` or `/space/databases` list jumps.
 */
import { useState } from 'react'
import { cx, Button, Card, EmptyState, Field, FilterBar, IconCalendar, IconChevronRight, IconPlus, IconSettings, IconTrash, ListRow, Notice, Select, Sheet, Skeleton, StatusChip, TextInput, toast } from '../../ds/index.ts'
import { IconComment, IconDatabase, IconFile } from '../../domain/ui-space/icons.tsx'
import { PageTile, pageHue } from '../../domain/ui-space/PageTile.tsx'
import { SpaceTile } from '../../domain/ui-space/SpaceParts.tsx'
import { actions, useCurrentSpace, useStore } from '../../store/index.ts'
import { type DbDraft, type PropKind } from '../../store/domains/space.ts'
import { relativeTime, useFormat, useLang, useLoc, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { ROUTES_SPACE, createPageAndOpen, errorText, pageSnippet, reportError, useDatabases, useSpacePages, useSpaces } from './model.ts'
import './i18n.ts'
import './i18nV4.ts'
import css from './space.module.css'

const KINDS: PropKind[] = ['text', 'number', 'select', 'multiselect', 'date', 'checkbox', 'person', 'url']
const DB_ICONS = ['🗂️', '🗺️', '🎙️', '📊', '🧾', '🧪']

function QuickCard({ icon, title, hint, hue, onClick }: { icon: React.ReactNode; title: string; hint: string; hue: string; onClick: () => void }) {
  return (
    <Card interactive padded={false} className={cx(css.quick)} role="button" tabIndex={0} aria-label={title} onClick={onClick} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick() } }}>
      <span className={css.quickIcon} style={{ '--hue': `var(--dsx-cat-${hue})` } as React.CSSProperties}>{icon}</span>
      <span className={css.quickText}><strong>{title}</strong><span>{hint}</span></span>
    </Card>
  )
}

export function SpaceHome() {
  const t = useT()
  const loc = useLoc()
  const lang = useLang()
  const zh = lang === 'zh'
  const space = useCurrentSpace()
  const { live, trashed } = useSpacePages()
  const dbs = useDatabases()
  const [search, setSearch] = useState('')
  const [newDbOpen, setNewDbOpen] = useState(false)
  const [dbName, setDbName] = useState('')
  const [dbIcon, setDbIcon] = useState(DB_ICONS[0]!)
  const [dbProps, setDbProps] = useState<{ name: string; kind: PropKind; options: string }[]>([{ name: '', kind: 'select', options: '' }])
  const [dbErr, setDbErr] = useState('')
  const [dbBusy, setDbBusy] = useState(false)

  if (!space) {
    return (
      <Page title={t('space.home.title')} width="content">
        <EmptyState illustration="docs" title={t('space.home.noSpace')} body={t('space.home.noSpaceBody')} primary={<Button variant="accent" onClick={() => { navigate(ROUTES.newSpace) }}>{t('shell.createSpace')}</Button>} />
      </Page>
    )
  }

  const q = search.trim().toLowerCase()
  const filteredPages = live.filter((p) => !q || loc(p.title).toLowerCase().includes(q))
  const filteredDbs = dbs.filter((d) => !q || loc(d.name).toLowerCase().includes(q))

  const createDb = async (): Promise<void> => {
    if (!dbName.trim()) { setDbErr(t('space.db.nameRequired')); return }
    setDbBusy(true); setDbErr('')
    const draft: DbDraft = {
      name: dbName.trim(),
      icon: dbIcon,
      props: dbProps.filter((p) => p.name.trim()).map((p) => ({
        name: p.name.trim(),
        kind: p.kind,
        ...(p.options.trim() ? { options: p.options.split(',').map((o) => o.trim()).filter(Boolean) } : {}),
      })),
    }
    try {
      const created = await actions.spaceExt.defineDatabase(draft)
      setNewDbOpen(false); setDbName(''); setDbProps([{ name: '', kind: 'select', options: '' }])
      toast({ title: t('space.db.created'), tone: 'success' })
      navigate(ROUTES_SPACE.db(created.id))
    } catch (e) { setDbErr(errorText(e)) } finally { setDbBusy(false) }
  }

  return (
    <Page
      width="wide"
      title={`${space.icon} ${loc(space.name)}`}
      subtitle={loc(space.purpose) || t('space.home.noPurpose')}
      actions={
        <>
          {trashed.length > 0 && (
            <Button variant="ghost" icon={<IconTrash size={15} />} onClick={() => { navigate(ROUTES_SPACE.trash) }}>
              {t('space.home.trash', { n: trashed.length })}
            </Button>
          )}
          <Button iconOnly aria-label={t('space.settings.title')} icon={<IconSettings size={16} />} onClick={() => { navigate(ROUTES_SPACE.settings) }} />
          <Button onClick={() => { setNewDbOpen(true) }}>{zh ? '新建数据库' : 'New database'}</Button>
          <Button variant="accent" icon={<IconPlus size={16} />} onClick={() => { void createPageAndOpen() }}>{t('space.pages.new')}</Button>
        </>
      }
    >
      <StateGate empty={null} skeleton={<HomeSkeleton label={t('common.loading')} />}>
        <section aria-label={t('space.home.quick')} className={css.quickRow}>
          <QuickCard icon={<IconFile size={18} />} hue="indigo" title={t('space.home.quick.page')} hint={t('space.home.quick.pageHint')} onClick={() => { void createPageAndOpen() }} />
          <QuickCard icon={<IconComment size={18} />} hue="teal" title={t('space.home.quick.meeting')} hint={t('space.home.quick.meetingHint')} onClick={() => { void createPageAndOpen('meeting') }} />
          <QuickCard icon={<IconCalendar size={18} />} hue="amber" title={t('space.home.quick.plan')} hint={t('space.home.quick.planHint')} onClick={() => { void createPageAndOpen('plan') }} />
          <QuickCard icon={<IconDatabase size={18} />} hue="violet" title={t('space.home.quick.db')} hint={t('space.home.quick.dbHint')} onClick={() => { setNewDbOpen(true) }} />
        </section>

        <FilterBar
          search={{
            value: search,
            onChange: setSearch,
            placeholder: zh ? '搜索当前 Space 中的文档与多维表…' : 'Search documents & databases in this Space…',
          }}
        />

        {filteredPages.length === 0 && filteredDbs.length === 0 ? (
          <EmptyState compact illustration="docs" title={t('space.pages.empty')} body={t('space.pages.emptyBody')} primary={<Button variant="accent" onClick={() => { void createPageAndOpen() }}>{t('space.pages.new')}</Button>} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            {filteredPages.length > 0 && (
              <div className={css.pageGrid}>
                {filteredPages.map((p) => (
                  <PageTile key={p.id} page={p} snippet={pageSnippet(p, loc)} onOpen={() => { navigate(ROUTES_SPACE.page(p.id)) }} />
                ))}
              </div>
            )}

            {filteredDbs.length > 0 && (
              <Card padded={false}>
                <div className={css.dbRows}>
                  {filteredDbs.map((d, i) => (
                    <ListRow
                      key={d.id}
                      onClick={() => { navigate(ROUTES_SPACE.db(d.id)) }}
                      leading={<span className={css.dbIcon} style={{ '--hue': `var(--dsx-cat-${pageHue(d.id + i)})` } as React.CSSProperties}>{d.icon}</span>}
                      title={loc(d.name)}
                      subtitle={`${loc(d.description)} · ${t('space.home.rowsViews', { rows: d.rows.length, views: d.views.length })}`}
                      trailing={<IconChevronRight size={14} />}
                    />
                  ))}
                </div>
              </Card>
            )}
          </div>
        )}
      </StateGate>

      <Sheet
        open={newDbOpen}
        onClose={() => { setNewDbOpen(false); setDbErr('') }}
        title={t('space.db.defineTitle')}
        subtitle={t('space.db.defineSubtitle')}
        width={480}
        footer={
          <>
            <Button variant="ghost" onClick={() => { setNewDbOpen(false) }}>{t('common.cancel')}</Button>
            <Button variant="accent" loading={dbBusy} onClick={() => { void createDb() }}>{t('common.create')}</Button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {dbErr && <Notice tone="danger">{dbErr}</Notice>}
          <Field label={t('space.db.name')} required>
            <TextInput value={dbName} autoFocus onChange={(e) => { setDbName(e.target.value) }} />
          </Field>
          <Field label={t('space.new.icon')}>
            <Select value={dbIcon} onChange={setDbIcon} options={DB_ICONS.map((i) => ({ value: i, label: i }))} />
          </Field>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>{t('space.db.props')}</strong>
            {dbProps.map((p, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 130px auto', gap: 8, alignItems: 'center' }}>
                <TextInput value={p.name} placeholder={t('space.db.propName')} onChange={(e) => { setDbProps(dbProps.map((x, k) => (k === i ? { ...x, name: e.target.value } : x))) }} />
                <Select value={p.kind} onChange={(v) => { setDbProps(dbProps.map((x, k) => (k === i ? { ...x, kind: v as PropKind } : x))) }} options={KINDS.map((k) => ({ value: k, label: t(`space.kind.${k}`) }))} />
                <Button iconOnly variant="ghost" aria-label={t('space.db.removeProp')} icon={<IconTrash size={14} />} onClick={() => { setDbProps(dbProps.filter((_, k) => k !== i)) }} />
              </div>
            ))}
            <div>
              <Button size="sm" icon={<IconPlus size={14} />} onClick={() => { setDbProps([...dbProps, { name: '', kind: 'text', options: '' }]) }}>{t('space.db.addProp')}</Button>
            </div>
          </div>
        </div>
      </Sheet>
    </Page>
  )
}

function HomeSkeleton({ label }: { label: string }) {
  return (
    <div className={css.homeSkeleton} role="status" aria-busy="true" aria-label={label}>
      <div className={css.quickRow}>{[0, 1, 2, 3].map((i) => <Card key={i}><Skeleton width="60%" height={14} /><div className={css.skelGap} /><Skeleton width="40%" height={10} /></Card>)}</div>
      <Card><Skeleton height={240} radius={12} /></Card>
    </div>
  )
}

/** All Spaces: switch, create, archived. */
export function AllSpaces() {
  const t = useT()
  const loc = useLoc()
  const fmt = useFormat()
  const { live, archived } = useSpaces()
  const current = useStore((s) => s.currentSpaceId)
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
          : <div className={css.rows}>{list.map((s) => (
            <ListRow key={s.id} leading={<SpaceTile icon={s.icon} accent={s.accent} size={32} />} selected={s.id === current}
              title={<span className={css.spaceName}>{loc(s.name)}{s.id === current && <StatusChip status="done" label={t('space.all.current')} />}{s.archivedAt && <StatusChip status="archived" label={t('space.all.archived')} />}</span>}
              subtitle={`${loc(s.purpose) || t('space.home.noPurpose')} · ${s.plan} · ${t('space.all.created', { date: fmt.date(s.createdAt) })}`}
              {...(s.archivedAt ? {} : { onClick: () => { void open(s.id) } })}
              trailing={s.archivedAt ? <Button size="sm" onClick={(e) => { e.stopPropagation(); void restore(s.id) }}>{t('common.restore')}</Button> : <Button size="sm" variant="ghost" iconOnly aria-label={t('space.settings.title')} icon={<IconSettings size={16} />} onClick={(e) => { e.stopPropagation(); void actions.space.switchSpace(s.id).then(() => { navigate(ROUTES_SPACE.settings) }) }} />} />
          ))}</div>}
      </StateGate>
    </Page>
  )
}
void relativeTime
