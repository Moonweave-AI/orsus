/** Members & agents directory: who is in the Space (people and agents), filterable by kind, circle and status. */
import { useMemo, useState } from 'react'
import { Avatar, Button, EmptyState, FilterBar, IconChevronRight, IconPlus, IconUsers, ListRow, Notice, Select, Sheet, SkeletonRows, StatusChip, cx } from '../../ds/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { ScreenIdContext, clearForcedState, useScreenId } from '../../app/screenState.tsx'
import { navigate } from '../../app/router.ts'
import { INVITE_ROUTE, RES_CHIP, hireRoute, useOrgData } from './model.ts'
import './i18n.ts'
import css from './org.module.css'

type Kind = 'all' | 'human' | 'agent'
type Status = 'all' | 'active' | 'probation' | 'attention' | 'offboarding' | 'archived'
interface Entry { id: string; kind: 'human' | 'agent'; name: string; title: string; circles: string[]; circleIds: string[]; status: Status; rank: number; lastAt: number; cost?: number; resState?: keyof typeof RES_CHIP; role?: string; online: boolean }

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
          <div className={css.holderCard}><Avatar kind="human" name={loc(m.name, lang)} size={56} /><div className={css.holderCardText}><strong>{loc(m.name, lang)}</strong><span className={css.muted}>{loc(m.title, lang)}</span><span className={css.muted}>{m.email}</span></div></div>
          <p className={css.muted}>{t('org.members.spaceRole', { role: t(`org.members.role.${m.role}`) })} · {t('org.members.seen', { when: relativeTime(m.lastSeenAt, lang) })}</p>
          <section><h3 className={css.h3}>{t('org.members.holds')}</h3>
            {roles.length === 0 ? <p className={css.muted}>{t('org.members.noRoles')}</p> : <div className={css.rows}>{roles.map((r) => <ListRow key={r.role.id} onClick={() => { navigate(`/org/role/${r.role.id}`) }} title={loc(r.role.name, lang)} subtitle={data.circleName(r.role.circleId)} trailing={<IconChevronRight size={14} />} />)}</div>}
          </section>
          <Notice tone="info">{t('org.members.manageHint')}</Notice>
          <div className={css.btnRow}><Button onClick={() => { navigate(INVITE_ROUTE) }}>{t('org.members.openSettings')}</Button></div>
        </div>
      ) : null}
    </Sheet>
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
  const entries = useMemo<Entry[]>(() => {
    const people = data.members.map((m): Entry => {
      const rv = data.roleViews.filter((r) => r.holders.some((h) => h.id === m.id))
      const online = Date.now() - m.lastSeenAt < 3600_000
      return { id: m.id, kind: 'human', name: loc(m.name, lang), title: loc(m.title, lang), circles: [...new Set(rv.map((r) => data.circleName(r.role.circleId)))], circleIds: rv.map((r) => r.role.circleId), status: 'active', rank: m.role === 'owner' ? 0 : 1, lastAt: m.lastSeenAt, online }
    })
    const agents = data.residents.map((r): Entry => {
      const rv = data.roleViews.find((x) => x.role.id === r.roleId)
      const st: Status = r.state === 'archived' ? 'archived' : r.state === 'probation' ? 'probation' : r.state === 'offboarding' ? 'offboarding' : r.state === 'improvement' || r.state === 'assembly' || r.state === 'dormant' ? 'attention' : 'active'
      return { id: r.id, kind: 'agent', name: loc(r.name, lang), title: rv ? loc(rv.role.name, lang) : '', circles: [data.circleName(r.circleId)], circleIds: [r.circleId], status: st, rank: 2, lastAt: r.heartbeatAt, cost: r.stats.cost, resState: r.state, online: Date.now() - r.heartbeatAt < 3600_000 && !r.paused }
    })
    return [...people, ...agents]
  }, [data, lang])
  const filtered = entries.filter((e) => (kind === 'all' || e.kind === kind) && (circle === '' || e.circleIds.includes(circle)) && (status === 'all' ? e.status !== 'archived' : e.status === status) && (search === '' || `${e.name} ${e.title} ${e.circles.join(' ')}`.toLowerCase().includes(search.toLowerCase()))).sort((a, b) => a.rank - b.rank || b.lastAt - a.lastAt)
  const base = entries.filter((e) => e.status !== 'archived')
  const counts = { all: base.length, human: base.filter((e) => e.kind === 'human').length, agent: base.filter((e) => e.kind === 'agent').length }
  const filtering = kind !== 'all' || circle !== '' || status !== 'all' || search !== ''
  const clear = (): void => { setKind('all'); setCircle(''); setStatus('all'); setSearch('') }
  const peekId = params['id']
  return (
    <>
      <ScreenIdContext.Provider value="org.members">
        <Page title={t('org.members.title')} subtitle={t('org.members.subtitle', { people: counts.human, agents: counts.agent })}
          actions={<><Button onClick={() => { navigate('/workforce/hire') }}>{t('org.hireAgent')}</Button><Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(INVITE_ROUTE) }}>{t('org.members.invite')}</Button></>}>
          <FilterBar filters={(['all', 'human', 'agent'] as const).map((id) => ({ id, label: t(`org.members.kind.${id}`), count: counts[id] }))} value={kind} onChange={(id) => { setKind(id as Kind) }} search={{ value: search, onChange: setSearch, placeholder: t('org.members.search') }}
            primary={<span className={css.filterSelects}>
              <Select aria-label={t('org.members.circle')} value={circle} onChange={setCircle} options={[{ value: '', label: t('org.members.allCircles') }, ...data.circles.map((c) => ({ value: c.id, label: loc(c.name, lang) }))]} />
              <Select aria-label={t('org.members.status')} value={status} onChange={(v) => { setStatus(v as Status) }} options={(['all', 'active', 'probation', 'attention', 'offboarding', 'archived'] as const).map((s) => ({ value: s, label: t(`org.members.status.${s}`) }))} />
            </span>} />
          <StateGate isEmpty={entries.length === 0} skeleton={<SkeletonRows rows={8} avatar label={t('common.loading')} />}
            empty={<EmptyState icon={<IconUsers size={20} />} title={t('org.members.empty')} body={t('org.members.emptyBody')} primary={<Button variant="accent" onClick={() => { navigate(INVITE_ROUTE) }}>{t('org.members.invite')}</Button>} />}
            onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
            {filtered.length === 0 ? (
              <EmptyState compact title={t('org.empty.filtered')} body={t('org.empty.filteredBody')} primary={filtering ? <Button onClick={clear}>{t('org.clearFilters')}</Button> : undefined} />
            ) : (
              <div className={cx(css.rows, css.directory)}>
                {filtered.map((e) => (
                  <ListRow key={e.id} onClick={() => { navigate(e.kind === 'agent' ? `/resident/${e.id}` : `/members/person/${e.id}`) }}
                    leading={<span className={css.avatarWrap} data-state={e.resState}><Avatar kind={e.kind} name={e.name} size={32} status={e.online ? 'online' : 'offline'} /></span>}
                    title={<span className={css.dirTitle}>{e.name}{e.kind === 'agent' && <span className={css.tag}>{t('org.agent')}</span>}</span>}
                    subtitle={[e.title, e.circles.join(' · ')].filter(Boolean).join(' · ') || t('org.members.noRole')}
                    trailing={<span className={css.dirTrail}>
                      {e.kind === 'agent' && e.resState ? <StatusChip status={RES_CHIP[e.resState]} label={t(`org.state.${e.resState}`)} /> : <span className={css.muted}>{e.online ? t('org.members.online') : t('org.members.seen', { when: relativeTime(e.lastAt, lang) })}</span>}
                      {e.cost !== undefined && <span className={css.num}>{f.money(Math.round(e.cost))}</span>}
                      <IconChevronRight size={14} />
                    </span>} />
                ))}
              </div>
            )}
          </StateGate>
        </Page>
      </ScreenIdContext.Provider>
      <ScreenIdContext.Provider value={actualId}><MemberPeek id={peekId} onClose={() => { navigate('/members') }} /></ScreenIdContext.Provider>
    </>
  )
}
