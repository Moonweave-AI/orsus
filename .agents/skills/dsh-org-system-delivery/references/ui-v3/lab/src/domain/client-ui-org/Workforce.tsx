/**
 * Workforce: the hiring → probation → offboarding → archive pipeline (who is joining, being reviewed or leaving).
 * "Members & agents" answers who is here; this page answers what needs a decision.
 */
import { useEffect, useState } from 'react'
import { Avatar, BentoCell, BentoGrid, BoardColumn, Button, Card, CardBody, CardHeader, EmptyState, IconChevronRight, IconMore, IconPlus, KpiCard, ListRow, Menu, StatusChip, Tabs, cx } from '../../ds/index.ts'
import { Funnel, ProgressBar, RadarChart } from '../../ds/charts/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { ScreenIdContext, clearForcedState, useScreenId, useScreenState } from '../../app/screenState.tsx'
import { navigate } from '../../app/router.ts'
import { actions, store, usePeople, type Id } from '../../store/index.ts'
import { ASSEMBLY_STEPS } from '../../store/domains/org.ts'
import { RES_CHIP, circleColors, reportError, useNarrow, useOrgData } from './model.ts'
import { REQ_CHIP, isDue, useWorkforce, type Workforce as WF } from './workforceModel.ts'
import { OffboardingDetail, OffboardingWizard, ProbationDetail, RehireDialog, RequisitionDetail, RequisitionForm } from './WorkforceSheets.tsx'
import { BandSkeleton } from './skeletons.tsx'
import './i18n.ts'
import './i18nV4.ts'
import css from './org.module.css'

type Tab = 'hiring' | 'probation' | 'offboarding' | 'archived'
const TAB_ROUTE: Record<Tab, string> = { hiring: '/workforce', probation: '/workforce/probation', offboarding: '/workforce/offboarding', archived: '/workforce/archived' }

function useWho(): (id: Id) => string {
  const people = usePeople()
  const lang = useLang()
  return (id) => { const p = people.find((x) => x.id === id); return p ? loc(p.name, lang) : id }
}

function NeedsYou({ wf }: { wf: WF }) {
  const t = useT()
  const lang = useLang()
  const org = useOrgData()
  const items = wf.needsYou
  const resName = (id: Id | undefined): string => { const r = org.residents.find((x) => x.id === id); return r ? loc(r.name, lang) : '' }
  const info = (it: WF['needsYou'][number]): { title: string; go: string; action: string; agent: boolean; name: string } => {
    if (it.kind === 'requisition') { const r = wf.requisitions.find((x) => x.id === it.id); const n = r ? loc(r.roleName, lang) : ''; return { title: t('org.needs.requisition', { role: n }), go: `/workforce/requisition/${it.id}`, action: t('org.review'), agent: true, name: n } }
    if (it.kind === 'offboarding') return { title: t('org.needs.offboarding', { name: resName(it.residentId) }), go: `/workforce/offboarding/${it.id}`, action: t('org.review'), agent: true, name: resName(it.residentId) }
    if (it.kind === 'rehire') return { title: t('org.needs.rehire', { name: resName(it.residentId) }), go: '/workforce/archived', action: t('org.review'), agent: true, name: resName(it.residentId) }
    if (it.kind === 'probation') return { title: t('org.needs.probation', { name: resName(it.residentId) }), go: `/workforce/probation/${it.id}`, action: t('org.decide'), agent: true, name: resName(it.residentId) }
    return { title: t('org.needs.charter', { name: resName(it.residentId) }), go: `/resident/${it.residentId}?tab=charter`, action: t('org.review'), agent: true, name: resName(it.residentId) }
  }
  return (
    <BentoCell span={2} className={cx(css.needsCell)} aria-label={t('org.needs.title')}>
      <CardHeader title={t('org.needs.title')} subtitle={items.length > 0 ? undefined : t('org.wf.needsEmptyBody')} actions={items.length > 0 ? <span className={css.countPill}>{items.length}</span> : undefined} />
      {items.length === 0 ? <CardBody><EmptyState compact illustration="inbox-zero" title={t('org.wf.needsEmpty')} /></CardBody> : (
        <CardBody flush>
          <div className={css.needsRows}>
            {items.slice(0, 4).map((it) => { const i = info(it); return <ListRow key={`${it.kind}-${it.id}`} onClick={() => { navigate(i.go) }} leading={<Avatar kind="agent" name={i.name || '?'} size={32} />} title={i.title} trailing={<Button size="sm" variant="ghost" data-reveal onClick={(e) => { e.stopPropagation(); navigate(i.go) }}>{i.action}</Button>} /> })}
          </div>
          {items.length > 4 && <p className={css.moreNote}>{t('org.needs.more', { n: items.length - 4 })}</p>}
        </CardBody>
      )}
    </BentoCell>
  )
}

function ReqCard({ r, wf, extra }: { r: WF['requisitions'][number]; wf: WF; extra?: React.ReactNode }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const org = useOrgData()
  const people = usePeople()
  const colors = circleColors(org.tree)
  const who = people.find((x) => x.id === r.requesterId)
  const open = (): void => { navigate(`/workforce/requisition/${r.id}`) }
  void wf
  return (
    <Card interactive className={css.reqCard} role="button" tabIndex={0} aria-label={loc(r.roleName, lang)} onClick={open} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open() } }}>
      <div className={css.reqTop}>
        <Avatar kind="agent" name={loc(r.roleName, lang)} size={32} />
        <span className={css.cellStack}><span className={css.cellTitle}>{loc(r.roleName, lang)}</span><span className={css.circleChip} style={{ '--nc': `var(--dsx-cat-${colors.get(r.circleId) ?? 'slate'})` } as React.CSSProperties}>{org.circleName(r.circleId)}</span></span>
      </div>
      <div className={css.reqMeta}><span className={css.tag}>{t(`org.kind.${r.kind}`)}</span><span className={css.num}>{t('org.wf.card.budget', { n: f.money(r.budget) })}</span></div>
      {extra}
      <div className={css.reqFoot}>
        <span className={css.reqBy}>{who && <Avatar kind={who.kind} name={loc(who.name, lang)} size={20} />}<span>{t('org.req.by', { who: who ? loc(who.name, lang) : '', when: relativeTime(r.createdAt, lang) })}</span></span>
        <StatusChip status={REQ_CHIP[r.state]} label={t(`org.req.state.${r.state}`)} />
      </div>
    </Card>
  )
}

function HiringTab({ wf }: { wf: WF }) {
  const t = useT()
  if (wf.requisitions.length === 0) return <Card><EmptyState illustration="agents" title={t('org.hiring.empty')} body={t('org.hiring.emptyBody')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate('/workforce/hire') }}>{t('org.hireAgent')}</Button>} /></Card>
  const none = <p className={css.boardEmpty}>{t('org.wf.board.empty')}</p>
  return (
    <div className={css.board}>
      <BoardColumn title={t('org.hiring.pending')} count={wf.pending.length}>{wf.pending.length === 0 ? none : wf.pending.map((r) => <ReqCard key={r.id} r={r} wf={wf} />)}</BoardColumn>
      <BoardColumn title={t('org.hiring.assembling')} count={wf.assembling.length}>
        {wf.assembling.length === 0 ? none : wf.assembling.map(({ req, run }) => <ReqCard key={req.id} r={req} wf={wf} extra={run && <ProgressBar value={(run.done / ASSEMBLY_STEPS.length) * 100} color={run.state === 'failed' ? 'rose' : 'violet'} to={run.state === 'failed' ? 'rose' : 'indigo'} size="sm" label={run.state === 'failed' ? t('org.assembly.failedShort') : `${run.done}/${ASSEMBLY_STEPS.length}`} ariaLabel={t('org.assembly.progress')} />} />)}
      </BoardColumn>
      <BoardColumn title={t('org.hiring.decided')} count={wf.decided.length}>{wf.decided.length === 0 ? none : wf.decided.map((r) => <ReqCard key={r.id} r={r} wf={wf} />)}</BoardColumn>
    </div>
  )
}

function ProbationTab({ wf }: { wf: WF }) {
  const t = useT()
  const lang = useLang()
  const org = useOrgData()
  if (wf.probation.length === 0) return <Card><EmptyState illustration="agents" title={t('org.prob.empty')} body={t('org.prob.emptyBody')} primary={<Button variant="accent" onClick={() => { navigate('/workforce/hire') }}>{t('org.hireAgent')}</Button>} /></Card>
  return (
    <div className={css.cards}>
      {wf.probation.map((r) => {
        const p = r.probation
        const due = isDue(r)
        const role = org.roleView(r.roleId)
        const improving = r.state === 'improvement'
        const plan = wf.org.improvement[r.id]
        const value = p ? Math.min(100, (p.day / p.total) * 100) : 0
        const open = (): void => { navigate(`/workforce/probation/${r.id}`) }
        const avg = p && p.scorecard.length > 0 ? Math.round(p.scorecard.reduce((a, x) => a + x.value, 0) / p.scorecard.length) : null
        return (
          <Card key={r.id} interactive className={css.probCard} data-due={due || undefined} role="button" tabIndex={0} aria-label={loc(r.name, lang)} onClick={open} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open() } }}>
            <div className={css.probHead}>
              <span className={css.avatarWrap} data-state={r.state}><Avatar kind="agent" name={loc(r.name, lang)} size={40} /></span>
              <span className={css.cellStack}><span className={css.cellTitle}>{loc(r.name, lang)}</span><span className={css.cellSub}>{role ? loc(role.role.name, lang) : ''} · {org.circleName(r.circleId)}</span></span>
              <StatusChip status={RES_CHIP[r.state]} label={t(`org.state.${r.state}`)} />
            </div>
            {improving && plan ? (
              <div className={css.cellStack}><span className={css.cellSub}>{t('org.prob.improveGoal')}</span><span className={css.clamp2}>{loc(plan.goal, lang)}</span><span className={css.cellSub}>{t('org.prob.until', { when: relativeTime(plan.until, lang) })}</span></div>
            ) : p ? (
                <div className={css.probBody}>
                  {p.scorecard.length >= 3 ? <div className={css.probRadar}><RadarChart axes={p.scorecard.map((x) => ({ id: loc(x.label, lang), label: loc(x.label, lang) }))} series={[{ id: 'score', label: t('org.wf.prob.score'), values: p.scorecard.map((x) => x.value) }]} max={100} legend={false} height={150} ariaLabel={t('org.wf.prob.radar')} /></div> : null}
                  <div className={css.probStats}>
                    <span className={css.cellSub}>{t('org.prob.avgScore')}</span>
                    <span className={css.bigNum}>{avg ?? '—'}</span>
                    <span className={css.cellSub}>{t('org.prob.tests', { pass: p.hiddenTests.pass, total: p.hiddenTests.total })}</span>
                  </div>
                </div>
            ) : null}
            {p ? (
              <>
                <div className={cx(css.dayRow, css.pinBottom)}><span className={css.num}>{t('org.prob.day', { n: p.day, total: p.total })}</span><span className={due ? css.warnText : css.muted}>{due ? t('org.prob.dueNow') : t('org.prob.dueIn', { when: relativeTime(p.decisionDueAt ?? Date.now(), lang) })}</span></div>
                <ProgressBar value={value} color={due ? 'amber' : 'violet'} to={due ? 'orange' : 'indigo'} size="md" ariaLabel={t('org.prob.dayLabel')} />
              </>
            ) : null}
          </Card>
        )
      })}
    </div>
  )
}

function OffboardingTab({ wf }: { wf: WF }) {
  const t = useT()
  const lang = useLang()
  const chip = { proposal: 'needs-you', executing: 'offboarding', stalled: 'failed', failed: 'failed', rejected: 'archived', done: 'archived' } as const
  if (wf.offboardings.length === 0) return <Card><EmptyState illustration="agents" title={t('org.off.empty')} body={t('org.off.emptyBody')} primary={<Button onClick={() => { navigate('/workforce/offboarding/new') }}>{t('org.off.start')}</Button>} /></Card>
  return (
    <Card padded={false} className={css.rowsCard}>
      {wf.offboardings.map((v) => (
        <ListRow key={v.o.id} onClick={() => { navigate(`/workforce/offboarding/${v.o.id}`) }}
          leading={<Avatar kind="agent" name={v.resident ? loc(v.resident.name, lang) : '?'} size={32} />}
          title={v.resident ? loc(v.resident.name, lang) : v.o.residentId}
          subtitle={loc(v.o.reason, lang)}
          trailing={<span className={css.dirTrail}>{v.phase !== 'rejected' && <span className={css.miniProgress}><ProgressBar value={(v.doneSteps / v.o.steps.length) * 100} color={v.phase === 'failed' || v.phase === 'stalled' ? 'rose' : v.phase === 'done' ? 'emerald' : 'violet'} size="sm" ariaLabel={t('org.off.progress')} /><span className={css.num}>{v.doneSteps}/{v.o.steps.length}</span></span>}<StatusChip status={chip[v.phase]} label={t(`org.off.phase.${v.phase}`)} /><IconChevronRight size={14} /></span>} />
      ))}
    </Card>
  )
}

function ArchivedRow({ r, wf, decide }: { r: WF['archived'][number]; wf: WF; decide: (id: Id, ok: boolean) => Promise<void> }) {
  const t = useT()
  const lang = useLang()
  const org = useOrgData()
  const [menu, setMenu] = useState(false)
  const ob = wf.offboardingFor(r.id)
  const pending = wf.rehires.find((x) => x.residentId === r.id && x.state === 'pending')
  const role = org.roleView(r.roleId)
  const items = [
    ...(ob ? [{ id: 'receipt', label: t('org.arch.receipt') }] : []),
    ...(pending ? [{ id: 'decline', label: t('org.decline') }] : []),
  ]
  return (
    <ListRow leading={<Avatar kind="agent" name={loc(r.name, lang)} size={32} />} title={loc(r.name, lang)}
      subtitle={`${role ? loc(role.role.name, lang) : ''} · ${org.circleName(r.circleId)} · ${(Date.now() - (r.archivedAt ?? r.updatedAt) < 6e4 ? t('org.arch.archivedNow') : t('org.arch.archivedAt', { when: relativeTime(r.archivedAt ?? r.updatedAt, lang) }))}`}
      trailing={<span className={css.arcTrail}>
        {pending
          ? <><StatusChip status="needs-you" label={t('org.arch.rehirePending')} /><Button size="sm" variant="ghost" onClick={() => { void decide(pending.id, true) }}>{t('org.approve')}</Button></>
          : <Button size="sm" variant="ghost" onClick={() => { navigate(`/workforce/rehire/${r.id}`) }}>{t('org.arch.rehire')}</Button>}
        {items.length > 0 && (
          <Menu open={menu} onClose={() => { setMenu(false) }} portal align="end" items={items}
            onSelect={(x) => { setMenu(false); if (x === 'receipt' && ob) navigate(`/workforce/offboarding/${ob.o.id}`); else if (x === 'decline' && pending) void decide(pending.id, false) }}
            anchor={<Button iconOnly size="sm" variant="ghost" aria-label={t('org.arch.more')} aria-haspopup="menu" aria-expanded={menu} icon={<IconMore size={16} />} onClick={() => { setMenu(!menu) }} />} />
        )}
      </span>} />
  )
}

function ArchivedTab({ wf }: { wf: WF }) {
  const t = useT()
  const decide = async (id: Id, ok: boolean): Promise<void> => { try { await actions.workforcePage.decideProposal(id, ok) } catch (e) { reportError(e) } }
  if (wf.archived.length === 0) return <Card><EmptyState illustration="agents" title={t('org.arch.empty')} body={t('org.arch.emptyBody')} /></Card>
  return (
    <Card padded={false} className={css.rowsCard}>
      {wf.archived.map((r) => <ArchivedRow key={r.id} r={r} wf={wf} decide={decide} />)}
    </Card>
  )
}

/** KPI band, hiring funnel and the decisions waiting on the owner. Hidden for loading, empty, error and forbidden states. */
function Overview({ wf }: { wf: WF }) {
  const t = useT()
  const org = useOrgData()
  const state = useScreenState()
  if (state === 'loading' || state === 'empty' || state === 'error' || state === 'forbidden') return null
  const offActive = wf.offboardings.filter((o) => o.phase === 'proposal' || o.phase === 'executing' || o.phase === 'stalled' || o.phase === 'failed').length
  const active = org.residents.filter((r) => r.state === 'active').length
  const inProbation = wf.probation.length
  const reachedProbation = inProbation + active
  const reachedApproved = wf.assembling.length + reachedProbation
  const stages = [
    { id: 'requested', label: t('org.wf.stage.requested'), value: wf.pending.length + wf.requisitions.filter((r) => r.state === 'rejected').length + reachedApproved },
    { id: 'approved', label: t('org.wf.stage.approved'), value: reachedApproved },
    { id: 'probation', label: t('org.wf.stage.probation'), value: reachedProbation },
    { id: 'active', label: t('org.wf.stage.active'), value: active },
  ]
  return (
    <>
      <BentoGrid columns={4}>
        <KpiCard label={t('org.wf.stat.requisitions')} value={wf.pending.length} />
        <KpiCard label={t('org.wf.stat.assembling')} value={wf.assembling.length} />
        <KpiCard label={t('org.wf.stat.probation')} value={wf.probation.length} {...(wf.due.length > 0 ? { delta: { text: t('org.wf.stat.due', { n: wf.due.length }), tone: 'bad' as const } } : {})} />
        <KpiCard label={t('org.wf.stat.offboarding')} value={offActive} />
      </BentoGrid>
      <BentoGrid columns={4}>
        <BentoCell span={2}>
          <CardHeader title={t('org.wf.funnel')} subtitle={t('org.wf.funnelSub')} />
          <CardBody><Funnel stages={stages} height={220} ariaLabel={t('org.wf.funnel')} /></CardBody>
        </BentoCell>
        <NeedsYou wf={wf} />
      </BentoGrid>
    </>
  )
}

/** Workforce screen. The route picks the tab and an optional detail sheet or dialog. */
export function WorkforceScreen({ path, params }: { path: string; params: Record<string, string> }) {
  const t = useT()
  const lang = useLang()
  const actualId = useScreenId()
  const wf = useWorkforce()
  useEffect(() => {
    // Hire and offboarding start as Creator conversations; the forms stay behind "Edit details".
    const q = new URLSearchParams(location.hash.split('?')[1] ?? '')
    if (path === '/workforce/hire') { const role = q.get('role'); const seed = role ? loc(store.state.c.roles.find((r) => r.id === role)?.name ?? '', lang) : ''; navigate(`/session/new?creator=hire${seed ? `&seed=${encodeURIComponent(seed)}` : ''}`, { replace: true }) }
    else if (path === '/workforce/offboarding/new') { const res = q.get('resident'); navigate(`/session/new?creator=offboard${res ? `&resident=${res}` : ''}`, { replace: true }) }
  }, [path, lang])
  const tab: Tab = path.startsWith('/workforce/probation') ? 'probation' : path.startsWith('/workforce/offboarding') ? 'offboarding' : path.startsWith('/workforce/archived') || path.startsWith('/workforce/rehire') ? 'archived' : 'hiring'
  const empty = wf.requisitions.length === 0 && wf.probation.length === 0 && wf.offboardings.length === 0 && wf.archived.length === 0
  const closeTo = TAB_ROUTE[tab]
  const id = params['id']
  const tight = useNarrow(480)
  const allTabs: { value: Tab; label: string; count: number }[] = [
    { value: 'hiring', label: t('org.tab.hiring'), count: wf.pending.length + wf.assembling.length },
    { value: 'probation', label: t('org.tab.probation'), count: wf.probation.length },
    { value: 'offboarding', label: t('org.tab.offboarding'), count: wf.offboardings.filter((o) => o.phase !== 'done' && o.phase !== 'rejected').length },
    { value: 'archived', label: t('org.tab.archived'), count: wf.archived.length },
  ]
  const tabs: { value: Tab; label: string; count?: number }[] = allTabs.map((x) => (tight && x.value !== tab ? { value: x.value, label: x.label } : x))
  return (
    <>
      <ScreenIdContext.Provider value="org.workforce">
        <Page title={t('org.wf.title')} subtitle={t('org.wf.subtitle')}
          actions={<><Button onClick={() => { navigate('/workforce/offboarding/new') }}>{t('org.off.start')}</Button><Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate('/workforce/hire') }}>{t('org.hireAgent')}</Button></>}
          tabs={<Tabs items={tabs} value={tab} onChange={(v) => { navigate(TAB_ROUTE[v]) }} label={t('org.wf.title')} />}>
          <StateGate isEmpty={empty} skeleton={<BandSkeleton label={t('common.loading')} height={320} />}
            empty={<EmptyState illustration="agents" title={t('org.wf.empty')} body={t('org.wf.emptyBody')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate('/workforce/hire') }}>{t('org.hireAgent')}</Button>} />}
            onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
            {tab === 'hiring' && <Overview wf={wf} />}
            <div role="tabpanel" className={cx(css.panel)} aria-label={tabs.find((x) => x.value === tab)?.label}>
              {tab === 'hiring' && <HiringTab wf={wf} />}
              {tab === 'probation' && <ProbationTab wf={wf} />}
              {tab === 'offboarding' && <OffboardingTab wf={wf} />}
              {tab === 'archived' && <ArchivedTab wf={wf} />}
            </div>
          </StateGate>
        </Page>
      </ScreenIdContext.Provider>
      <ScreenIdContext.Provider value={actualId}>
        <RequisitionForm open={path === '/workforce/hire'} onClose={() => { navigate('/workforce') }} />
        <RequisitionDetail id={path.startsWith('/workforce/requisition/') ? id : undefined} onClose={() => { navigate('/workforce') }} />
        <ProbationDetail id={path.startsWith('/workforce/probation/') ? id : undefined} onClose={() => { navigate('/workforce/probation') }} />
        <OffboardingWizard open={path === '/workforce/offboarding/new'} onClose={() => { navigate('/workforce/offboarding') }} />
        <OffboardingDetail id={path.startsWith('/workforce/offboarding/') && path !== '/workforce/offboarding/new' ? id : undefined} onClose={() => { navigate('/workforce/offboarding') }} />
        <RehireDialog id={path.startsWith('/workforce/rehire/') ? id : undefined} onClose={() => { navigate('/workforce/archived') }} />
      </ScreenIdContext.Provider>
    </>
  )
}
