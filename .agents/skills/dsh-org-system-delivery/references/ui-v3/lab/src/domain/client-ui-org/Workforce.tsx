/**
 * Workforce: the hiring → probation → offboarding → archive pipeline (who is joining, being reviewed or leaving).
 * "Members & agents" answers who is here; this page answers what needs a decision.
 */
import { Avatar, Button, EmptyState, IconBriefcase, IconChevronRight, IconPlus, ListRow, ProgressBar, SkeletonRows, StatStrip, StatusChip, Tabs, cx } from '../../ds/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { ScreenIdContext, clearForcedState, useScreenId } from '../../app/screenState.tsx'
import { navigate } from '../../app/router.ts'
import { actions, usePeople, type Id } from '../../store/index.ts'
import { ASSEMBLY_STEPS } from '../../store/domains/org.ts'
import { RES_CHIP, reportError, useNarrow, useOrgData } from './model.ts'
import { REQ_CHIP, isDue, useWorkforce, type Workforce as WF } from './workforceModel.ts'
import { OffboardingDetail, OffboardingWizard, ProbationDetail, RehireDialog, RequisitionDetail, RequisitionForm } from './WorkforceSheets.tsx'
import './i18n.ts'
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
  if (items.length === 0) return null
  const resName = (id: Id | undefined): string => { const r = org.residents.find((x) => x.id === id); return r ? loc(r.name, lang) : '' }
  const info = (it: WF['needsYou'][number]): { title: string; go: string; action: string } => {
    if (it.kind === 'requisition') { const r = wf.requisitions.find((x) => x.id === it.id); return { title: t('org.needs.requisition', { role: r ? loc(r.roleName, lang) : '' }), go: `/workforce/requisition/${it.id}`, action: t('org.review') } }
    if (it.kind === 'offboarding') return { title: t('org.needs.offboarding', { name: resName(it.residentId) }), go: `/workforce/offboarding/${it.id}`, action: t('org.review') }
    if (it.kind === 'rehire') return { title: t('org.needs.rehire', { name: resName(it.residentId) }), go: '/workforce/archived', action: t('org.review') }
    if (it.kind === 'probation') return { title: t('org.needs.probation', { name: resName(it.residentId) }), go: `/workforce/probation/${it.id}`, action: t('org.decide') }
    return { title: t('org.needs.charter', { name: resName(it.residentId) }), go: `/resident/${it.residentId}?tab=charter`, action: t('org.review') }
  }
  return (
    <section className={css.needs} aria-label={t('org.needs.title')}>
      <h2 className={css.needsTitle}><span className={css.needsDot} aria-hidden="true" />{t('org.needs.title')}<span className={css.count}>{items.length}</span></h2>
      <div className={css.needsRows}>
        {items.slice(0, 4).map((it) => { const i = info(it); return <ListRow key={`${it.kind}-${it.id}`} title={i.title} onClick={() => { navigate(i.go) }} trailing={<Button size="sm" onClick={() => { navigate(i.go) }}>{i.action}</Button>} /> })}
      </div>
      {items.length > 4 && <p className={css.muted}>{t('org.needs.more', { n: items.length - 4 })}</p>}
    </section>
  )
}

function HiringTab({ wf }: { wf: WF }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const who = useWho()
  const org = useOrgData()
  const row = (r: WF['requisitions'][number], extra?: React.ReactNode) => (
    <ListRow key={r.id} onClick={() => { navigate(`/workforce/requisition/${r.id}`) }}
      leading={<Avatar kind="agent" name={loc(r.roleName, lang)} size={32} />}
      title={loc(r.roleName, lang)}
      subtitle={`${org.circleName(r.circleId)} · ${t(`org.kind.${r.kind}`)} · ${t('org.perMonth', { n: f.money(r.budget) })} · ${t('org.req.by', { who: who(r.requesterId), when: relativeTime(r.createdAt, lang) })}`}
      trailing={<span className={css.dirTrail}>{extra}<StatusChip status={REQ_CHIP[r.state]} label={t(`org.req.state.${r.state}`)} /><IconChevronRight size={14} /></span>} />
  )
  if (wf.requisitions.length === 0) return <EmptyState icon={<IconBriefcase size={20} />} title={t('org.hiring.empty')} body={t('org.hiring.emptyBody')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate('/workforce/hire') }}>{t('org.hireAgent')}</Button>} />
  return (
    <div className={css.groups}>
      {wf.pending.length > 0 && <section><h2 className={css.groupHead}>{t('org.hiring.pending')}<span className={css.count}>{wf.pending.length}</span></h2><div className={css.rows}>{wf.pending.map((r) => row(r))}</div></section>}
      {wf.assembling.length > 0 && <section><h2 className={css.groupHead}>{t('org.hiring.assembling')}<span className={css.count}>{wf.assembling.length}</span></h2><div className={css.rows}>{wf.assembling.map(({ req, run }) => row(req, run && <span className={css.miniProgress}><ProgressBar value={(run.done / ASSEMBLY_STEPS.length) * 100} tone={run.state === 'failed' ? 'danger' : 'agent'} label={t('org.assembly.progress')} /><span className={css.num}>{run.state === 'failed' ? t('org.assembly.failedShort') : `${run.done}/${ASSEMBLY_STEPS.length}`}</span></span>))}</div></section>}
      {wf.decided.length > 0 && <section><h2 className={css.groupHead}>{t('org.hiring.decided')}<span className={css.count}>{wf.decided.length}</span></h2><div className={css.rows}>{wf.decided.map((r) => row(r))}</div></section>}
    </div>
  )
}

function ProbationTab({ wf }: { wf: WF }) {
  const t = useT()
  const lang = useLang()
  const org = useOrgData()
  if (wf.probation.length === 0) return <EmptyState icon={<IconBriefcase size={20} />} title={t('org.prob.empty')} body={t('org.prob.emptyBody')} primary={<Button variant="accent" onClick={() => { navigate('/workforce/hire') }}>{t('org.hireAgent')}</Button>} />
  return (
    <div className={css.cards}>
      {wf.probation.map((r) => {
        const p = r.probation
        const due = isDue(r)
        const role = org.roleView(r.roleId)
        const improving = r.state === 'improvement'
        const plan = wf.org.improvement[r.id]
        const value = p ? Math.min(100, (p.day / p.total) * 100) : 0
        return (
          <button key={r.id} type="button" className={css.probCard} data-due={due || undefined} onClick={() => { navigate(`/workforce/probation/${r.id}`) }}>
            <span className={css.probHead}>
              <span className={css.avatarWrap} data-state={r.state}><Avatar kind="agent" name={loc(r.name, lang)} size={40} /></span>
              <span className={css.cellStack}><strong>{loc(r.name, lang)}</strong><span className={css.cellSub}>{role ? loc(role.role.name, lang) : ''} · {org.circleName(r.circleId)}</span></span>
              <StatusChip status={RES_CHIP[r.state]} label={t(`org.state.${r.state}`)} />
            </span>
            {improving && plan ? (
              <span className={css.cellStack}><span className={css.cellSub}>{t('org.prob.improveGoal')}</span><span className={css.clamp2}>{loc(plan.goal, lang)}</span><span className={css.cellSub}>{t('org.prob.until', { when: relativeTime(plan.until, lang) })}</span></span>
            ) : p ? (
              <>
                <span className={css.dayRow}><span className={css.num}>{t('org.prob.day', { n: p.day, total: p.total })}</span><span className={due ? css.warnText : css.muted}>{due ? t('org.prob.dueNow') : t('org.prob.dueIn', { when: relativeTime(p.decisionDueAt ?? Date.now(), lang) })}</span></span>
                <ProgressBar value={value} tone="agent" label={t('org.prob.dayLabel')} />
                <span className={css.dayRow}><span className={css.muted}>{t('org.prob.tests', { pass: p.hiddenTests.pass, total: p.hiddenTests.total })}</span><span className={css.muted}>{p.scorecard.length > 0 ? t('org.prob.avg', { n: Math.round(p.scorecard.reduce((a, x) => a + x.value, 0) / p.scorecard.length) }) : t('org.prob.noScore')}</span></span>
              </>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

function OffboardingTab({ wf }: { wf: WF }) {
  const t = useT()
  const lang = useLang()
  const chip = { proposal: 'needs-you', executing: 'offboarding', stalled: 'failed', failed: 'failed', rejected: 'archived', done: 'archived' } as const
  if (wf.offboardings.length === 0) return <EmptyState icon={<IconBriefcase size={20} />} title={t('org.off.empty')} body={t('org.off.emptyBody')} primary={<Button onClick={() => { navigate('/workforce/offboarding/new') }}>{t('org.off.start')}</Button>} />
  return (
    <div className={css.rows}>
      {wf.offboardings.map((v) => (
        <ListRow key={v.o.id} onClick={() => { navigate(`/workforce/offboarding/${v.o.id}`) }}
          leading={<Avatar kind="agent" name={v.resident ? loc(v.resident.name, lang) : '?'} size={32} />}
          title={v.resident ? loc(v.resident.name, lang) : v.o.residentId}
          subtitle={loc(v.o.reason, lang)}
          trailing={<span className={css.dirTrail}>{v.phase !== 'rejected' && <span className={css.miniProgress}><ProgressBar value={(v.doneSteps / v.o.steps.length) * 100} tone={v.phase === 'failed' || v.phase === 'stalled' ? 'danger' : v.phase === 'done' ? 'success' : 'agent'} label={t('org.off.progress')} /><span className={css.num}>{v.doneSteps}/{v.o.steps.length}</span></span>}<StatusChip status={chip[v.phase]} label={t(`org.off.phase.${v.phase}`)} /><IconChevronRight size={14} /></span>} />
      ))}
    </div>
  )
}

function ArchivedTab({ wf }: { wf: WF }) {
  const t = useT()
  const lang = useLang()
  const org = useOrgData()
  const decide = async (id: Id, ok: boolean): Promise<void> => { try { await actions.workforcePage.decideProposal(id, ok) } catch (e) { reportError(e) } }
  if (wf.archived.length === 0) return <EmptyState icon={<IconBriefcase size={20} />} title={t('org.arch.empty')} body={t('org.arch.emptyBody')} />
  return (
    <div className={css.rows}>
      {wf.archived.map((r) => {
        const ob = wf.offboardingFor(r.id)
        const pending = wf.rehires.find((x) => x.residentId === r.id && x.state === 'pending')
        const role = org.roleView(r.roleId)
        return (
          <ListRow key={r.id} leading={<Avatar kind="agent" name={loc(r.name, lang)} size={32} />} title={loc(r.name, lang)}
            subtitle={`${role ? loc(role.role.name, lang) : ''} · ${org.circleName(r.circleId)} · ${(Date.now() - (r.archivedAt ?? r.updatedAt) < 6e4 ? t('org.arch.archivedNow') : t('org.arch.archivedAt', { when: relativeTime(r.archivedAt ?? r.updatedAt, lang) }))}`}
            trailing={<span className={css.dirTrail}>
              {ob && <Button size="sm" variant="ghost" onClick={() => { navigate(`/workforce/offboarding/${ob.o.id}`) }}>{t('org.arch.receipt')}</Button>}
              {pending ? <><StatusChip status="needs-you" label={t('org.arch.rehirePending')} /><Button size="sm" variant="ghost" onClick={() => { void decide(pending.id, false) }}>{t('org.decline')}</Button><Button size="sm" variant="primary" onClick={() => { void decide(pending.id, true) }}>{t('org.approve')}</Button></> : <Button size="sm" onClick={() => { navigate(`/workforce/rehire/${r.id}`) }}>{t('org.arch.rehire')}</Button>}
            </span>} />
        )
      })}
    </div>
  )
}

/** Workforce screen. The route picks the tab and an optional detail sheet or dialog. */
export function WorkforceScreen({ path, params }: { path: string; params: Record<string, string> }) {
  const t = useT()
  const f = useFormat()
  const actualId = useScreenId()
  const wf = useWorkforce()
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
  const spent = wf.probation.length
  void spent
  return (
    <>
      <ScreenIdContext.Provider value="org.workforce">
        <Page title={t('org.wf.title')} subtitle={t('org.wf.subtitle')}
          actions={<><Button onClick={() => { navigate('/workforce/offboarding/new') }}>{t('org.off.start')}</Button><Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate('/workforce/hire') }}>{t('org.hireAgent')}</Button></>}
          tabs={<Tabs items={tabs} value={tab} onChange={(v) => { navigate(TAB_ROUTE[v]) }} label={t('org.wf.title')} />}>
          <StateGate isEmpty={empty} skeleton={<SkeletonRows rows={6} avatar label={t('common.loading')} />}
            empty={<EmptyState icon={<IconBriefcase size={20} />} title={t('org.wf.empty')} body={t('org.wf.emptyBody')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate('/workforce/hire') }}>{t('org.hireAgent')}</Button>} />}
            onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
            <StatStrip items={[
              { label: t('org.wf.stat.requisitions'), value: wf.pending.length },
              { label: t('org.wf.stat.assembling'), value: wf.assembling.length },
              { label: t('org.wf.stat.probation'), value: wf.probation.length, ...(wf.due.length > 0 ? { delta: { text: t('org.wf.stat.due', { n: wf.due.length }), tone: 'bad' as const } } : {}) },
              { label: t('org.wf.stat.offboarding'), value: wf.offboardings.filter((o) => o.phase === 'proposal' || o.phase === 'executing' || o.phase === 'stalled' || o.phase === 'failed').length },
            ]} />
            <NeedsYou wf={wf} />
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
