/**
 * Automations (F1 scheduled + F2 rule) in one page: merged list with a type filter, one "New" menu, sentence builder in a
 * sheet, dry run, enable/pause, run history, revisions and delete with undo. Routes: /automations, /automations/new, /automations/:id.
 */
import { LayoutSkeleton } from '../../domain/client-ui-goals-dashboards/LayoutSkeleton.tsx'
import kpiBand from '../../domain/client-ui-goals-dashboards/KpiBand.module.css'
import { useEffect, useMemo, useState } from 'react'
import { Avatar, BentoCell, BentoGrid, Button, ConflictNotice, DataTable, EmptyState, KpiCard, FilterBar, IconAlertCircle, IconChevronDown, IconHistory, IconPlay, IconPlus, IconRestore, IconTrash, IconZap, Menu, Select, Sheet, StatusChip, Switch, Tabs, Timeline, toast, type Column, type FilterChip } from '../../ds/index.ts'
import { actions, isRemoteError, useStore, usePeople, type Automation, type AutomationRun, type Revision } from '../../store/index.ts'
import type { AutomationSpec, DryRunResult } from '../../store/domains/work.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { clearForcedState } from '../../app/screenState.tsx'
import { toastUndo } from '../../app/undo.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { ProgressBar, RadialProgress, Sparkline, Tracker, type TrackerItem } from '../../ds/charts/index.ts'
import { AutomationBuilder, emptyBuilder, validateBuilder, type BuilderValue } from '../../domain/client-ui-goals-dashboards/AutomationBuilder.tsx'
import { reportError, SheetStates } from './parts.tsx'
import './i18n.ts'
import './i18n2.ts'
import css from './automation.module.css'

const RUN_CHIP = { ok: 'done', failed: 'failed', skipped: 'paused', 'needs-approval': 'needs-you' } as const

/** Initial builder value for an existing automation; seed automations without a spec are parsed from their sentence. */
function fromAutomation(a: Automation, lang: 'en' | 'zh'): BuilderValue {
  const when = loc(a.when, lang)
  const at = /(\d{1,2}:\d{2})/.exec(when)?.[1]
  const trigger = a.spec?.['trigger'] ?? (a.kind === 'rule' ? 'task-review' : /Monday|周一/.test(when) ? 'weekly' : /Weekday|工作日/.test(when) ? 'weekdays' : /Day 1|1 日/.test(when) ? 'monthly' : 'daily')
  const spec: AutomationSpec = { kind: a.kind, trigger, action: a.spec?.['action'] ?? loc(a.what, lang), ...(a.spec?.['at'] ? { at: a.spec['at'] } : at ? { at: at.padStart(5, '0') } : {}), ...(a.spec?.['condition'] ? { condition: a.spec['condition'] } : {}), ...(a.spec?.['channel'] ? { channel: a.spec['channel'] } : {}) }
  return { name: loc(a.name, lang), spec, whoId: a.whoId, needsApproval: a.needsApproval }
}

function RunsTab({ id }: { id: string }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const runs = useStore((s) => s.c.automationRuns.filter((r) => r.automationId === id && !r.deletedAt).sort((a, b) => b.at - a.at))
  const [busy, setBusy] = useState(false)
  const run = async (): Promise<void> => { setBusy(true); try { const r = await actions.automationsPage.runNow(id); toast({ title: t(r.status === 'ok' ? 'auto.run.ok' : 'auto.run.failed'), tone: r.status === 'ok' ? 'success' : 'danger' }) } catch (e) { reportError(e, () => { void run() }) } finally { setBusy(false) } }
  return (
    <div className={css.stack}>
      <div className={css.rowBetween}><span className={css.muted}>{t('auto.runs.count', { n: runs.length })}</span><Button size="sm" icon={<IconPlay size={14} />} loading={busy} onClick={() => { void run() }}>{t('auto.runNow')}</Button></div>
      {runs.length === 0 ? <EmptyState compact icon={<IconHistory size={20} />} title={t('auto.runs.empty')} body={t('auto.runs.emptyBody')} /> : (
        <Timeline items={runs.map((r: AutomationRun) => ({ id: r.id, status: r.status === 'failed' ? 'failed' as const : 'done' as const,
          title: <span className={css.runTitle}><StatusChip status={RUN_CHIP[r.status]} label={t('auto.runStatus.' + r.status)} /><span>{loc(r.summary, lang)}</span></span>, meta: `${f.date(r.at, 'datetime')} · ${(r.ms / 1000).toFixed(1)}s` }))} />
      )}
    </div>
  )
}

function RevisionsTab({ a }: { a: Automation }) {
  const t = useT()
  const lang = useLang()
  const revs = useStore((s) => s.revisions[a.id])
  const list = useMemo<Revision[]>(() => revs ?? [], [revs])
  const restore = async (r: Revision): Promise<void> => { try { await actions.automationsPage.restoreRevision(a.id, r.id); toast({ title: t('auto.rev.restored', { n: r.rev }), tone: 'success' }) } catch (e) { reportError(e, () => { void restore(r) }) } }
  if (list.length === 0) return <EmptyState compact icon={<IconHistory size={20} />} title={t('auto.rev.empty')} />
  return <Timeline items={list.map((r, i) => ({ id: r.id, status: i === 0 ? 'current' as const : 'done' as const, title: loc(r.summary, lang), meta: `${t('auto.rev.n', { n: r.rev })} · ${relativeTime(r.at)}`,
    body: i === 0 ? <span className={css.muted}>{t('auto.rev.current')}</span> : <Button size="sm" variant="ghost" icon={<IconRestore size={14} />} onClick={() => { void restore(r) }}>{t('auto.rev.restore')}</Button> }))} />
}

function Editor({ id, kind, open }: { id: string | undefined; kind: 'schedule' | 'rule'; open: boolean }) {
  const t = useT()
  const lang = useLang()
  const people = usePeople()
  const existing = useStore((s) => (id ? s.c.automations.find((x) => x.id === id) : undefined))
  const firstAgent = people.find((p) => p.kind === 'agent')?.id ?? ''
  const [value, setValue] = useState<BuilderValue>(() => existing ? fromAutomation(existing, lang) : emptyBuilder(kind, firstAgent))
  const [baseRev, setBaseRev] = useState(existing?.revision ?? 0)
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [dry, setDry] = useState<DryRunResult | null>(null)
  const [dryBusy, setDryBusy] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [tab, setTab] = useState<'edit' | 'runs' | 'history'>('edit')
  const lastExisting = existing
  useEffect(() => { setTab('edit'); setTouched(false); setDry(null); setConflict(false); if (existing) { setValue(fromAutomation(existing, lang)); setBaseRev(existing.revision) } else setValue(emptyBuilder(kind, firstAgent)) }, [id, kind, open])
  const close = (): void => { navigate(ROUTES.automations) }
  const errors = validateBuilder(value, t)
  const invalid = Object.keys(errors).length > 0
  const doDry = async (): Promise<void> => { setDryBusy(true); try { setDry(await actions.automationsPage.test({ spec: value.spec, whoId: value.whoId, needsApproval: value.needsApproval })) } catch (e) { reportError(e, () => { void doDry() }) } finally { setDryBusy(false) } }
  const save = async (force = false): Promise<void> => {
    setTouched(true)
    if (invalid || busy) return
    setBusy(true)
    try {
      const saved = await actions.automationsPage.save({ ...(id ? { id } : {}), name: value.name.trim(), spec: value.spec, whoId: value.whoId, needsApproval: value.needsApproval }, id && !force ? baseRev : undefined)
      toast({ title: t(id ? 'auto.saved' : 'auto.created', { name: value.name.trim() }), tone: 'success' })
      if (!id) navigate(`${ROUTES.automations}/${saved.id}`); else { setBaseRev(saved.revision); setConflict(false) }
    } catch (e) { if (isRemoteError(e) && e.kind === 'conflict') setConflict(true); else reportError(e, () => { void save() }) } finally { setBusy(false) }
  }
  const remove = async (): Promise<void> => {
    if (!id || !lastExisting) return
    try { const { undoToken } = await actions.automationsPage.deleteRule(id); close(); toastUndo(t('auto.deleted', { name: loc(lastExisting.name, lang) }), undoToken) } catch (e) { reportError(e, () => { void remove() }) }
  }
  const title = existing ? loc(existing.name, lang) : t(kind === 'rule' ? 'auto.new.rule' : 'auto.new.schedule')
  return (
    <Sheet open={open} onClose={close} title={title} subtitle={existing ? t('auto.kind.' + existing.kind) : t('auto.new.sub')} width={560}
      footer={tab === 'edit' ? <>{existing && <Button variant="ghost" iconOnly icon={<IconTrash size={14} />} aria-label={t('common.delete')} onClick={() => { void remove() }} />}<span className={css.grow} /><Button variant="ghost" onClick={close}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void save() }}>{existing ? t('auto.save') : t('auto.create')}</Button></> : undefined}>
      <SheetStates>
        {id && !existing ? <EmptyState icon={<IconAlertCircle size={20} />} title={t('auto.missing')} body={t('auto.missingBody')} primary={<Button onClick={close}>{t('auto.back')}</Button>} /> : (
          <div className={css.stack}>
            {existing && <Tabs value={tab} onChange={setTab} label={title} items={[{ value: 'edit', label: t('auto.tab.edit') }, { value: 'runs', label: t('auto.tab.runs') }, { value: 'history', label: t('auto.tab.history') }]} />}
            {conflict && <ConflictNotice title={t('common.conflictTitle')} body={t('auto.conflictBody')} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')} onReload={() => { clearForcedState(); setConflict(false); if (existing) { setValue(fromAutomation(existing, lang)); setBaseRev(existing.revision) } }} onKeepMine={() => { clearForcedState(); void save(true) }} />}
            {tab === 'edit' && <AutomationBuilder value={value} onChange={setValue} errors={errors} touched={touched} onDryRun={() => { void doDry() }} dryRun={dry} dryRunning={dryBusy} kindLocked={!!existing} />}
            {tab === 'runs' && id && <RunsTab id={id} />}
            {tab === 'history' && existing && <RevisionsTab a={existing} />}
          </div>
        )}
      </SheetStates>
    </Sheet>
  )
}

type Type = 'all' | 'schedule' | 'rule'

export function Automations({ params, query }: ScreenProps) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const people = usePeople()
  const all = useStore((s) => s.c.automations)
  const allRuns = useStore((s) => s.c.automationRuns)
  const spaceId = useStore((s) => s.currentSpaceId)
  const list = useMemo(() => all.filter((a) => a.spaceId === spaceId && !a.deletedAt), [all, spaceId])
  const [search, setSearch] = useState('')
  const [menu, setMenu] = useState(false)
  const type = (query.get('type') ?? 'all') as Type
  const status = query.get('status') ?? 'all'
  const isNew = location.hash.includes('/automations/new')
  const editId = params['id'] && !isNew ? params['id'] : undefined
  const newKind = query.get('kind') === 'rule' ? 'rule' : 'schedule'
  const counts = { all: list.length, schedule: list.filter((a) => a.kind === 'schedule').length, rule: list.filter((a) => a.kind === 'rule').length }
  const chips: FilterChip[] = [{ id: 'all', label: t('auto.type.all'), count: counts.all }, { id: 'schedule', label: t('auto.type.schedule'), count: counts.schedule }, { id: 'rule', label: t('auto.type.rule'), count: counts.rule }]
  const rows = list.filter((a) => (type === 'all' || a.kind === type) && (status === 'all' || (status === 'on' ? a.enabled : !a.enabled)) && (!search.trim() || (loc(a.name, lang) + loc(a.when, lang) + loc(a.what, lang)).toLowerCase().includes(search.trim().toLowerCase())))
  const who = (id: string) => people.find((p) => p.id === id)
  const toggle = async (a: Automation, on: boolean): Promise<void> => { try { await actions.automationsPage.setEnabled(a.id, on); toast({ title: t(on ? 'auto.enabledToast' : 'auto.pausedToast', { name: loc(a.name, lang) }), tone: 'info' }) } catch (e) { reportError(e, () => { void toggle(a, on) }) } }
  const newMenu = (
    <Menu open={menu} onClose={() => { setMenu(false) }} align="end"
      anchor={<Button variant="accent" icon={<IconPlus size={14} />} aria-haspopup="menu" aria-expanded={menu} onClick={() => { setMenu((m) => !m) }}>{t('auto.new')}<IconChevronDown size={14} /></Button>}
      items={[{ id: 'schedule', label: t('auto.new.schedule'), icon: <IconPlay size={14} /> }, { id: 'rule', label: t('auto.new.rule'), icon: <IconZap size={14} /> }]}
      onSelect={(id) => { setMenu(false); navigate(`/session/new?creator=automation&kind=${id}`) }} />
  )
  const runsBy = useMemo(() => {
    const m = new Map<string, AutomationRun[]>()
    for (const r of allRuns) if (!r.deletedAt) m.set(r.automationId, [...(m.get(r.automationId) ?? []), r])
    for (const v of m.values()) v.sort((x, y) => x.at - y.at)
    return m
  }, [allRuns])
  const kpi = useMemo(() => {
    const runs = allRuns.filter((r) => !r.deletedAt && list.some((a) => a.id === r.automationId))
    const week = runs.filter((r) => r.at > Date.now() - 7 * 864e5)
    const done = runs.filter((r) => r.status === 'ok' || r.status === 'failed')
    const rate = done.length === 0 ? 100 : (done.filter((r) => r.status === 'ok').length / done.length) * 100
    const perDay = Array.from({ length: 14 }, (_, i) => runs.filter((r) => Math.floor((Date.now() - r.at) / 864e5) === 13 - i).length)
    const rateSeries = Array.from({ length: 10 }, (_, i) => { const upto = runs.filter((r) => r.at <= Date.now() - (9 - i) * 864e5 * 1.5 && (r.status === 'ok' || r.status === 'failed')); return upto.length === 0 ? 100 : (upto.filter((r) => r.status === 'ok').length / upto.length) * 100 })
    return { rate, week: week.length, perDay, rateSeries, approvals: list.filter((a) => a.lastStatus === 'needs-approval').length, failed: week.filter((r) => r.status === 'failed').length }
  }, [allRuns, list])
  const tracker = (a: Automation): TrackerItem[] => {
    const runs = (runsBy.get(a.id) ?? []).slice(-14)
    const items: TrackerItem[] = runs.map((r) => ({ status: r.status === 'ok' ? 'ok' : r.status === 'failed' ? 'down' : r.status === 'needs-approval' ? 'warn' : 'none', label: f.date(r.at, 'datetime'), detail: t('auto.runStatus.' + r.status) }))
    return [...Array.from({ length: 14 - items.length }, () => ({ status: 'none' as const, label: t('auto.tracker.norun') })), ...items]
  }
  const allColumns: Column<Automation>[] = [
    { key: 'name', header: t('auto.col.name'), strong: true, render: (a) => <span className={css.nameCell}><span className={css.kindTile} data-k={a.kind} aria-hidden="true">{a.kind === 'schedule' ? <IconPlay size={14} /> : <IconZap size={14} />}</span><span className={css.nameText}><span className={css.nameMain}>{loc(a.name, lang)}</span><span className={css.sentence}>{loc(a.when, lang)} → {loc(a.what, lang)}</span></span></span> },
    { key: 'type', header: t('auto.col.type'), width: 104, hideBelow: 860, render: (a) => <span className={css.kind} data-k={a.kind}>{t('auto.kind.' + a.kind)}</span> },
    { key: 'who', header: t('auto.col.agent'), width: 150, hideBelow: 700, render: (a) => { const p = who(a.whoId); return p ? <span className={css.who}><Avatar kind={p.kind} name={loc(p.name, lang)} size={24} />{loc(p.name, lang)}</span> : '—' } },
    { key: 'runs', header: t('auto.col.runs'), width: 176, hideBelow: 780, render: (a) => <span className={css.tracker}><Tracker items={tracker(a)} height={22} ariaLabel={t('auto.tracker.label', { name: loc(a.name, lang) })} /></span> },
    { key: 'last', header: t('auto.col.last'), width: 140, hideBelow: 620, render: (a) => a.lastStatus ? <StatusChip status={RUN_CHIP[a.lastStatus === 'needs-approval' ? 'needs-approval' : a.lastStatus]} label={t('auto.runStatus.' + a.lastStatus)} /> : '—' },
    { key: 'next', header: t('auto.col.next'), width: 120, hideBelow: 960, render: (a) => a.enabled && a.nextRunAt ? <span className={css.muted}>{relativeTime(a.nextRunAt, f.lang)}</span> : <span className={css.muted}>{a.kind === 'rule' && a.enabled ? t('auto.onEvent') : '—'}</span> },
    { key: 'on', header: t('auto.col.on'), width: 72, align: 'end', render: (a) => <span onClick={(e) => { e.stopPropagation() }}><Switch hideLabel checked={a.enabled} label={t('auto.toggle', { name: loc(a.name, lang) })} onChange={(v) => { void toggle(a, v) }} /></span> },
  ]
  const columns = allColumns
  const noMatch = <EmptyState compact illustration="search-none" title={t('auto.empty.filtered')} body={t('auto.empty.filteredBody')} primary={<Button onClick={() => { setSearch(''); navigate(ROUTES.automations) }}>{t('work.clearFilters')}</Button>} />
  return (
    <Page title={t('auto.title')} subtitle={t('auto.subtitle', { on: list.filter((a) => a.enabled).length, n: list.length })} actions={newMenu}>
      <StateGate isEmpty={list.length === 0} skeleton={<LayoutSkeleton kpis={4} blocks={[]} rows={6} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        empty={<EmptyState illustration="automations" title={t('auto.empty.title')} body={t('auto.empty.body')} primary={newMenu} />}>
        <BentoGrid className={kpiBand.band ?? ''}>
          <BentoCell bare><KpiCard label={t('auto.kpi.success')} value={kpi.rate} decimals={1} unit="%" delta={kpi.failed > 0 ? { text: t('auto.kpi.failedN', { n: kpi.failed }), tone: 'bad' } : { text: t('auto.kpi.noFail'), tone: 'good' }} chartPlacement="end" chart={<RadialProgress value={kpi.rate} size={72} thickness={8} from={kpi.rate >= 90 ? 'emerald' : 'amber'} to={kpi.rate >= 90 ? 'teal' : 'orange'} ariaLabel={t('auto.kpi.success')} />} /></BentoCell>
          <BentoCell bare><KpiCard label={t('auto.kpi.runs')} value={kpi.week} comparison={t('auto.kpi.last7')} chart={<Sparkline data={kpi.perDay} height={32} />} /></BentoCell>
          <BentoCell bare><KpiCard label={t('auto.kpi.active')} value={list.filter((a) => a.enabled).length} unit={`/ ${list.length}`} chart={<ProgressBar value={list.filter((a) => a.enabled).length} max={Math.max(1, list.length)} color="indigo" to="violet" size="sm" ariaLabel={t('auto.kpi.active')} />} /></BentoCell>
          <BentoCell bare><KpiCard label={t('auto.kpi.approvals')} value={kpi.approvals} comparison={kpi.approvals > 0 ? t('auto.kpi.approvalsBody') : t('auto.kpi.approvalsNone')} chart={<Sparkline data={kpi.rateSeries} height={32} tone={kpi.rate >= 90 ? 'good' : 'neutral'} />} /></BentoCell>
        </BentoGrid>
        <FilterBar filters={chips} value={type} onChange={(id) => { setQuery('type', id === 'all' ? null : id, { replace: true }) }} search={{ value: search, onChange: setSearch, placeholder: t('auto.search') }}
          primary={<Select className={css.filterMenu} aria-label={t('auto.col.on')} value={status} onChange={(v) => { setQuery('status', v === 'all' ? null : v, { replace: true }) }} options={[{ value: 'all', label: t('auto.status.all') }, { value: 'on', label: t('auto.status.on') }, { value: 'off', label: t('auto.status.off') }]} />} />
        {rows.length === 0 ? noMatch : <DataTable className={css.autoTable ?? ''} columns={columns} rows={rows} caption={t('auto.title')} onRowClick={(a) => { navigate(`${ROUTES.automations}/${a.id}`) }} />}
      </StateGate>
      <Editor id={editId} kind={newKind} open={isNew || editId !== undefined} />
    </Page>
  )
}
