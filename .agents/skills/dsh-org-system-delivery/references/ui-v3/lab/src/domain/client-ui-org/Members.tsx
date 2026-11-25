/** Members & agents directory: who is in the Space (people and agents), filterable by kind, circle and status. */
import { useMemo, useState } from 'react'
import { Avatar, AvatarStack, BentoGrid, Button, Card, DataTable, EmptyState, FilterBar, IconChevronRight, IconPlus, IconUsers, KpiCard, ListRow, Notice, Select, Sheet, StatusChip, cx, type Column } from '../../ds/index.ts'
import { ProgressBar } from '../../ds/charts/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { ScreenIdContext, clearForcedState, useScreenId } from '../../app/screenState.tsx'
import { navigate } from '../../app/router.ts'
import { INVITE_ROUTE, RES_CHIP, circleColors, useOrgData } from './model.ts'
import { residentCapabilitiesOf } from '../../store/domains/org.ts'
import { AgentCapabilitySummary } from './agentConfigEditor.tsx'
import { BandSkeleton } from './skeletons.tsx'
import './i18n.ts'
import './i18nV4.ts'
import css from './org.module.css'

type Kind = 'all' | 'human' | 'agent'
type Status = 'all' | 'active' | 'probation' | 'attention' | 'offboarding' | 'archived'
interface Entry { id: string; kind: 'human' | 'agent'; name: string; title: string; circles: string[]; circleIds: string[]; status: Status; rank: number; lastAt: number; cost?: number; budget?: number; model?: string; resState?: keyof typeof RES_CHIP; spaceRole?: string; online: boolean; skills?: string[]; mcpServers?: string[]; plugins?: string[] }

function MemberPeek({ id, onClose }: { id: string | undefined; onClose: () => void }) {
  const t = useT()
  const lang = useLang()
  const data = useOrgData()
  const m = data.members.find((x) => x.id === id)
  const roles = data.roleViews.filter((r) => r.holders.some((h) => h.id === id))
  return (
    <Sheet open={id !== undefined} onClose={onClose} title={m ? loc(m.name, lang) : t('org.members.person')} subtitle={t('org.members.person')} width={440}>
      {m ? (
        <div className={css.detail}>
          <div className={css.peekHero}><Avatar kind="human" name={loc(m.name, lang)} size={72} status={Date.now() - m.lastSeenAt < 3600_000 ? 'online' : 'offline'} /><div className={css.holderCardText}><strong className={css.peekName}>{loc(m.name, lang)}</strong><span className={css.muted}>{loc(m.title, lang)}</span><span className={css.muted}>{m.email}</span></div></div>
          <div className={css.peekFacts}><span className={css.pill}>{t('org.members.spaceRole', { role: t(`org.members.role.${m.role}`) })}</span><span className={css.pill}>{t('org.members.seen', { when: relativeTime(m.lastSeenAt, lang) })}</span></div>
          <section><h3 className={css.h3}>{t('org.members.holds')}</h3>
            {roles.length === 0 ? <p className={css.muted}>{t('org.members.noRoles')}</p> : <Card padded={false} className={css.rowsCard}>{roles.map((r) => <ListRow key={r.role.id} onClick={() => { navigate(`/org/role/${r.role.id}`) }} title={loc(r.role.name, lang)} subtitle={data.circleName(r.role.circleId)} trailing={<IconChevronRight size={14} />} />)}</Card>}
          </section>
          <Notice tone="info">{t('org.members.manageHint')}</Notice>
          <div className={css.btnRow}><Button onClick={() => { navigate(INVITE_ROUTE) }}>{t('org.members.openSettings')}</Button></div>
        </div>
      ) : null}
    </Sheet>
  )
}

const CAT_FALLBACK = 'slate'

/** One directory card: avatar with presence, name, title, circle chips, and a footer with status, heartbeat or last seen and spend. */
function PersonCard({ e, colors, onOpen }: { e: Entry; colors: Map<string, string>; onOpen: () => void }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const isAgent = e.kind === 'agent'
  return (
    <Card interactive className={css.person} onClick={onOpen} role="button" tabIndex={0} aria-label={e.name}
      onKeyDown={(ev) => { if (ev.target === ev.currentTarget && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); onOpen() } }}>
      <div className={css.personTop}>
        <span className={css.avatarWrap} data-state={e.resState}><Avatar kind={e.kind} name={e.name} size={56} status={e.online ? 'online' : 'offline'} /></span>
        <span className={css.personTag}>
          {isAgent && e.resState ? <StatusChip status={RES_CHIP[e.resState]} label={t(`org.state.${e.resState}`)} /> : e.spaceRole ? <span className={css.pill}>{e.spaceRole}</span> : null}
        </span>
      </div>
      <div className={css.personName}>{e.name}{isAgent && <span className={css.tag}>{t('org.agent')}</span>}</div>
      <div className={css.personTitle}>{e.title || t('org.members.noRole')}</div>
      <div className={css.circleChips}>
        {e.circleIds.length === 0 ? <span className={css.muted}>—</span> : [...new Set(e.circleIds)].slice(0, 3).map((id, i) => <span key={id} className={css.circleChip} style={{ '--nc': `var(--dsx-cat-${colors.get(id) ?? CAT_FALLBACK})` } as React.CSSProperties}>{e.circles[i] ?? ''}</span>)}
      </div>
      <div className={css.personFoot}>
        {isAgent ? (
          <>
            {e.skills && e.mcpServers && e.plugins && <AgentCapabilitySummary skills={e.skills} mcpServers={e.mcpServers} plugins={e.plugins} />}
            <span className={css.footRow}><span className={css.muted}>{e.model}</span><span className={css.num}>{f.money(Math.round(e.cost ?? 0))}</span></span>
            <ProgressBar value={e.budget ? ((e.cost ?? 0) / e.budget) * 100 : 0} color="violet" to="indigo" size="sm" ariaLabel={t('org.col.cost')} />
          </>
        ) : (
          <span className={css.footRow}><span className={css.presence} data-on={e.online || undefined}><span aria-hidden="true" />{e.online ? t('org.members.online') : t('org.members.seen', { when: relativeTime(e.lastAt, lang) })}</span></span>
        )}
      </div>
    </Card>
  )
}

/** Directory screen; `/members/person/:id` opens the person peek. */
export function MembersScreen({ params }: { params: Record<string, string> }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const actualId = useScreenId()
  const data = useOrgData()
  const [kind, setKind] = useState<Kind>('all')
  const [circle, setCircle] = useState('')
  const [status, setStatus] = useState<Status>('all')
  const [search, setSearch] = useState('')
  const [layout, setLayout] = useState<'cards' | 'table'>('cards')
  const colors = useMemo(() => circleColors(data.tree), [data.tree])
  const entries = useMemo<Entry[]>(() => {
    const people = data.members.map((m): Entry => {
      const rv = data.roleViews.filter((r) => r.holders.some((h) => h.id === m.id))
      const online = Date.now() - m.lastSeenAt < 3600_000
      const ids = [...new Set(rv.map((r) => r.role.circleId))]
      return { id: m.id, kind: 'human', name: loc(m.name, lang), title: loc(m.title, lang), circles: ids.map((id) => data.circleName(id)), circleIds: ids, status: 'active', rank: m.role === 'owner' ? 0 : 1, lastAt: m.lastSeenAt, online, spaceRole: t(`org.members.role.${m.role}`) }
    })
    const agents = data.residents.map((r): Entry => {
      const rv = data.roleViews.find((x) => x.role.id === r.roleId)
      const caps = residentCapabilitiesOf(r)
      const st: Status = r.state === 'archived' ? 'archived' : r.state === 'probation' ? 'probation' : r.state === 'offboarding' ? 'offboarding' : r.state === 'improvement' || r.state === 'assembly' || r.state === 'dormant' ? 'attention' : 'active'
      return { id: r.id, kind: 'agent', name: loc(r.name, lang), title: rv ? loc(rv.role.name, lang) : '', circles: [data.circleName(r.circleId)], circleIds: [r.circleId], status: st, rank: 2, lastAt: r.heartbeatAt, cost: r.stats.cost, budget: r.budget, model: caps.model, resState: r.state, online: Date.now() - r.heartbeatAt < 3600_000 && !r.paused, skills: caps.skills, mcpServers: caps.mcpServers, plugins: caps.plugins }
    })
    return [...people, ...agents]
  }, [data, lang, t])
  const filtered = entries.filter((e) => (kind === 'all' || e.kind === kind) && (circle === '' || e.circleIds.includes(circle)) && (status === 'all' ? e.status !== 'archived' : e.status === status) && (search === '' || `${e.name} ${e.title} ${e.circles.join(' ')}`.toLowerCase().includes(search.toLowerCase()))).sort((a, b) => a.rank - b.rank || b.lastAt - a.lastAt)
  const base = entries.filter((e) => e.status !== 'archived')
  const counts = { all: base.length, human: base.filter((e) => e.kind === 'human').length, agent: base.filter((e) => e.kind === 'agent').length }
  const agentsLive = base.filter((e) => e.kind === 'agent')
  const spend = agentsLive.reduce((a, e) => a + (e.cost ?? 0), 0)
  const budget = agentsLive.reduce((a, e) => a + (e.budget ?? 0), 0)
  const filtering = kind !== 'all' || circle !== '' || status !== 'all' || search !== ''
  const clear = (): void => { setKind('all'); setCircle(''); setStatus('all'); setSearch('') }
  const open = (e: Entry): void => { navigate(e.kind === 'agent' ? `/resident/${e.id}` : `/members/person/${e.id}`) }
  const peekId = params['id']
  const cols: Column<Entry>[] = [
    { key: 'name', header: t('org.dir.col.name'), render: (e) => <span className={css.nameCell}><span className={css.avatarWrap} data-state={e.resState}><Avatar kind={e.kind} name={e.name} size={32} status={e.online ? 'online' : 'offline'} /></span><span className={css.cellStack}><span className={css.cellTitle}>{e.name}{e.kind === 'agent' && <span className={css.tag}>{t('org.agent')}</span>}</span><span className={css.cellSub}>{e.title || t('org.members.noRole')}</span></span></span> },
    { key: 'circles', header: t('org.dir.col.circles'), hideBelow: 760, render: (e) => <span className={css.circleChips}>{[...new Set(e.circleIds)].slice(0, 2).map((id, i) => <span key={id} className={css.circleChip} style={{ '--nc': `var(--dsx-cat-${colors.get(id) ?? CAT_FALLBACK})` } as React.CSSProperties}>{e.circles[i] ?? ''}</span>)}</span> },
    { key: 'status', header: t('org.dir.col.status'), render: (e) => e.kind === 'agent' && e.resState ? <StatusChip status={RES_CHIP[e.resState]} label={t(`org.state.${e.resState}`)} /> : <span className={css.presence} data-on={e.online || undefined}><span aria-hidden="true" />{e.online ? t('org.members.online') : t('org.members.active')}</span> },
    { key: 'active', header: t('org.dir.col.active'), hideBelow: 900, render: (e) => <span className={css.muted}>{relativeTime(e.lastAt, lang)}</span> },
    { key: 'spend', header: t('org.dir.col.spend'), numeric: true, hideBelow: 900, render: (e) => e.kind === 'agent' ? <span className={css.costCell}><span className={css.num}>{f.money(Math.round(e.cost ?? 0))}</span><ProgressBar value={e.budget ? ((e.cost ?? 0) / e.budget) * 100 : 0} color="violet" size="sm" ariaLabel={t('org.dir.col.spend')} /></span> : <span className={css.muted}>—</span> },
  ]
  return (
    <>
      <ScreenIdContext.Provider value="org.members">
        <Page title={t('org.members.title')} subtitle={t('org.members.subtitle', { people: counts.human, agents: counts.agent })}
          actions={<><Button onClick={() => { navigate('/workforce/hire') }}>{t('org.hireAgent')}</Button><Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(INVITE_ROUTE) }}>{t('org.members.invite')}</Button></>}>
          <StateGate isEmpty={entries.length === 0} skeleton={<BandSkeleton label={t('common.loading')} height={360} />}
            empty={<EmptyState illustration="people" title={t('org.members.empty')} body={t('org.members.emptyBody')} primary={<Button variant="accent" onClick={() => { navigate(INVITE_ROUTE) }}>{t('org.members.invite')}</Button>} />}
            onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
            <BentoGrid columns={4}>
                <KpiCard icon={<IconUsers size={16} />} label={t('org.dir.everyone')} value={counts.all} chartPlacement="end" chart={<AvatarStack people={base.slice(0, 6).map((e) => ({ kind: e.kind, name: e.name }))} max={4} size={28} />} />
                <KpiCard label={t('org.dir.people')} value={counts.human} comparison={t('org.dir.onlineNow', { n: base.filter((e) => e.kind === 'human' && e.online).length })} />
                <KpiCard label={t('org.dir.agents')} value={counts.agent} comparison={`${t('org.dir.working', { n: agentsLive.filter((e) => e.online).length })} · ${t('org.dir.onProbation', { n: agentsLive.filter((e) => e.status === 'probation').length })}`} />
                <KpiCard label={t('org.dir.spend')} value={f.money(Math.round(spend))} comparison={t('org.dir.spendOf', { n: f.money(budget) })} chart={<ProgressBar value={budget > 0 ? (spend / budget) * 100 : 0} color="violet" to="indigo" size="sm" ariaLabel={t('org.dir.spend')} />} />
            </BentoGrid>
            <FilterBar className={cx(css.dirBar)} filters={(['all', 'human', 'agent'] as const).map((id) => ({ id, label: t(`org.members.kind.${id}`), count: counts[id] }))} value={kind} onChange={(id) => { setKind(id as Kind) }} search={{ value: search, onChange: setSearch, placeholder: t('org.members.search') }}
              views={{ options: [{ value: 'cards', label: t('org.dir.cards') }, { value: 'table', label: t('org.dir.table') }], value: layout, onChange: (v) => { setLayout(v as 'cards' | 'table') }, label: t('org.dir.view') }}
              primary={<span className={css.filterSelects}>
                <Select aria-label={t('org.members.circle')} value={circle} onChange={setCircle} options={[{ value: '', label: t('org.members.allCircles') }, ...data.circles.map((c) => ({ value: c.id, label: loc(c.name, lang) }))]} />
                <Select aria-label={t('org.members.status')} value={status} onChange={(v) => { setStatus(v as Status) }} options={(['all', 'active', 'probation', 'attention', 'offboarding', 'archived'] as const).map((s) => ({ value: s, label: t(`org.members.status.${s}`) }))} />
              </span>} />
            {filtered.length === 0 ? (
              <Card><EmptyState compact illustration="search-none" title={t('org.empty.filtered')} body={t('org.empty.filteredBody')} primary={filtering ? <Button onClick={clear}>{t('org.clearFilters')}</Button> : undefined} /></Card>
            ) : layout === 'cards' ? (
              <div className={cx(css.people, css.directory)}>{filtered.map((e) => <PersonCard key={e.id} e={e} colors={colors} onOpen={() => { open(e) }} />)}</div>
            ) : (
              <Card padded={false} className={css.tableCard}><DataTable columns={cols} rows={filtered} onRowClick={open} caption={t('org.members.title')} /></Card>
            )}
          </StateGate>
        </Page>
      </ScreenIdContext.Provider>
      <ScreenIdContext.Provider value={actualId}><MemberPeek id={peekId} onClose={() => { navigate('/members') }} /></ScreenIdContext.Provider>
    </>
  )
}
