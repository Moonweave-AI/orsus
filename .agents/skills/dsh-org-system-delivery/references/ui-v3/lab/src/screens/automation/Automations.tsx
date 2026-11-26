/**
 * Native DSH Automations (`ui-schedule/TaskManagerPage` style):
 * Unified catalog of Scheduled Tasks (`schedule.*`) and Trigger Rules (`automationsPage.*`) with native `<dl>` metrics strip,
 * segmented type tabs (`All | Scheduled | Rules`), search + status select, RunHistory tick bars, execution subject,
 * and in-place Detail/Editor Sheet (zero route jumps on create/edit).
 */
import { LayoutSkeleton } from '../../domain/client-ui-goals-dashboards/LayoutSkeleton.tsx'
import { useEffect, useMemo, useState } from 'react'
import { Avatar, Button, ConflictNotice, EmptyState, IconAlertCircle, IconChevronDown, IconClock, IconClose, IconHistory, IconPlay, IconPlus, IconRestore, IconSearch, IconTrash, IconZap, Menu, Select, Sheet, StatusChip, Switch, Tabs, Timeline, cx, toast } from '../../ds/index.ts'
import { actions, isRemoteError, useStore, usePeople, type Automation, type AutomationRun, type Revision } from '../../store/index.ts'
import type { AutomationSpec, DryRunResult } from '../../store/domains/work.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { clearForcedState } from '../../app/screenState.tsx'
import { toastUndo } from '../../app/undo.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { AutomationBuilder, emptyBuilder, validateBuilder, type BuilderValue } from '../../domain/client-ui-goals-dashboards/AutomationBuilder.tsx'
import { reportError, SheetStates } from './parts.tsx'
import './i18n.ts'
import './i18n2.ts'
import css from './automation.module.css'

const RUN_CHIP = { ok: 'done', failed: 'failed', skipped: 'paused', 'needs-approval': 'needs-you' } as const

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

type SheetState = { mode: 'new'; kind: 'schedule' | 'rule' } | { mode: 'edit'; id: string } | null

function Editor({
  sheet,
  onClose,
  onSavedNew,
}: {
  sheet: SheetState
  onClose: () => void
  onSavedNew: (id: string) => void
}) {
  const t = useT()
  const lang = useLang()
  const people = usePeople()
  const id = sheet?.mode === 'edit' ? sheet.id : undefined
  const kind = sheet?.mode === 'new' ? sheet.kind : 'schedule'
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

  useEffect(() => {
    setTab('edit')
    setTouched(false)
    setDry(null)
    setConflict(false)
    if (existing) {
      setValue(fromAutomation(existing, lang))
      setBaseRev(existing.revision)
    } else {
      setValue(emptyBuilder(kind, firstAgent))
    }
  }, [id, kind, sheet !== null, existing?.revision, lang, firstAgent])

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
      if (!id) onSavedNew(saved.id)
      else { setBaseRev(saved.revision); setConflict(false) }
    } catch (e) { if (isRemoteError(e) && e.kind === 'conflict') setConflict(true); else reportError(e, () => { void save() }) } finally { setBusy(false) }
  }
  const remove = async (): Promise<void> => {
    if (!id || !lastExisting) return
    try { const { undoToken } = await actions.automationsPage.deleteRule(id); onClose(); toastUndo(t('auto.deleted', { name: loc(lastExisting.name, lang) }), undoToken) } catch (e) { reportError(e, () => { void remove() }) }
  }
  const title = existing ? loc(existing.name, lang) : t(kind === 'rule' ? 'auto.new.rule' : 'auto.new.schedule')
  return (
    <Sheet open={sheet !== null} onClose={onClose} title={title} subtitle={existing ? t('auto.kind.' + existing.kind) : t('auto.new.sub')} width={560}
      footer={tab === 'edit' ? <>{existing && <Button variant="ghost" iconOnly icon={<IconTrash size={14} />} aria-label={t('common.delete')} onClick={() => { void remove() }} />}<span className={css.grow} /><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void save() }}>{existing ? t('auto.save') : t('auto.create')}</Button></> : undefined}>
      <SheetStates>
        {id && !existing ? <EmptyState icon={<IconAlertCircle size={20} />} title={t('auto.missing')} body={t('auto.missingBody')} primary={<Button onClick={onClose}>{t('auto.back')}</Button>} /> : (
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

type TypeFilter = 'all' | 'schedule' | 'rule'

export function Automations({ params, query }: ScreenProps) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const f = useFormat()
  const people = usePeople()
  const all = useStore((s) => s.c.automations)
  const allRuns = useStore((s) => s.c.automationRuns)
  const spaceId = useStore((s) => s.currentSpaceId)
  const list = useMemo(() => all.filter((a) => a.spaceId === spaceId && !a.deletedAt), [all, spaceId])

  const [search, setSearch] = useState('')
  const [menu, setMenu] = useState(false)
  const [typeFilter, setTypeFilter] = useState<TypeFilter>(() => (query.get('type') === 'schedule' || query.get('type') === 'rule' ? (query.get('type') as TypeFilter) : 'all'))
  const [statusFilter, setStatusFilter] = useState<'all' | 'on' | 'off'>('all')

  const routeSheet: SheetState = location.hash.includes('/automations/new')
    ? { mode: 'new', kind: query.get('kind') === 'rule' ? 'rule' : 'schedule' }
    : params['id']
      ? { mode: 'edit', id: params['id'] }
      : null
  const [localSheet, setLocalSheet] = useState<SheetState>(null)
  const activeSheet = localSheet ?? routeSheet
  const closeSheet = (): void => {
    setLocalSheet(null)
    if (routeSheet !== null) navigate(ROUTES.automations, { replace: true })
  }

  const counts = {
    all: list.length,
    schedule: list.filter((a) => a.kind === 'schedule').length,
    rule: list.filter((a) => a.kind === 'rule').length,
  }
  const rows = list.filter((a) => (typeFilter === 'all' || a.kind === typeFilter) && (statusFilter === 'all' || (statusFilter === 'on' ? a.enabled : !a.enabled)) && (!search.trim() || (loc(a.name, lang) + loc(a.when, lang) + loc(a.what, lang)).toLowerCase().includes(search.trim().toLowerCase())))
  const who = (id: string) => people.find((p) => p.id === id)
  const toggle = async (a: Automation, on: boolean): Promise<void> => { try { await actions.automationsPage.setEnabled(a.id, on); toast({ title: t(on ? 'auto.enabledToast' : 'auto.pausedToast', { name: loc(a.name, lang) }), tone: 'info' }) } catch (e) { reportError(e, () => { void toggle(a, on) }) } }

  const newMenu = (
    <Menu
      open={menu}
      onClose={() => { setMenu(false) }}
      align="end"
      anchor={
        <Button variant="accent" icon={<IconPlus size={14} />} aria-haspopup="menu" aria-expanded={menu} onClick={() => { setMenu((m) => !m) }}>
          {t('auto.new')}<IconChevronDown size={14} />
        </Button>
      }
      items={[
        { id: 'schedule', label: zh ? '新建定时任务（编辑器）' : 'New scheduled task', icon: <IconClock size={14} /> },
        { id: 'rule', label: zh ? '新建触发规则（编辑器）' : 'New event rule', icon: <IconZap size={14} /> },
        { type: 'separator', id: 'sep' },
        { id: 'conv-schedule', label: zh ? '在工作会话中对话创建' : 'Create in Work Session', icon: <IconPlay size={14} /> },
      ]}
      onSelect={(id) => {
        setMenu(false)
        if (id === 'schedule') setLocalSheet({ mode: 'new', kind: 'schedule' })
        else if (id === 'rule') setLocalSheet({ mode: 'new', kind: 'rule' })
        else navigate('/session/new?creator=automation&kind=schedule')
      }}
    />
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
    const rate = done.length === 0 ? 100 : Math.round((done.filter((r) => r.status === 'ok').length / done.length) * 100)
    return { rate, week: week.length, approvals: list.filter((a) => a.lastStatus === 'needs-approval').length }
  }, [allRuns, list])

  const activeCount = list.filter((a) => a.enabled).length

  return (
    <Page title={t('auto.title')} subtitle={t('auto.subtitle', { on: activeCount, n: list.length })} actions={newMenu}>
      <StateGate isEmpty={list.length === 0} skeleton={<LayoutSkeleton kpis={4} blocks={[]} rows={6} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        empty={<EmptyState illustration="automations" title={t('auto.empty.title')} body={t('auto.empty.body')} primary={newMenu} />}>
        <dl className={css.metrics}>
          <div className={css.metricItem}>
            <dt>{t('auto.kpi.success')}</dt>
            <dd>{kpi.rate}<small>%</small></dd>
            <span>{zh ? '最近观测结果' : 'Recent observed runs'}</span>
          </div>
          <div className={css.metricItem}>
            <dt>{t('auto.kpi.runs')}</dt>
            <dd>{kpi.week}</dd>
            <span>{t('auto.kpi.last7')}</span>
          </div>
          <div className={css.metricItem}>
            <dt>{t('auto.kpi.active')}</dt>
            <dd>{activeCount}<small>/ {list.length}</small></dd>
            <span>{zh ? '当前生效的定时与规则' : 'Active schedules & rules'}</span>
          </div>
          <div className={css.metricItem}>
            <dt>{t('auto.kpi.approvals')}</dt>
            <dd>{kpi.approvals}</dd>
            <span>{kpi.approvals > 0 ? t('auto.kpi.approvalsBody') : t('auto.kpi.approvalsNone')}</span>
          </div>
        </dl>

        <div className={css.catalogTools}>
          <div className={css.filterTabs} role="group" aria-label={zh ? '类型筛选' : 'Filter by type'}>
            {([
              ['all', t('auto.type.all'), counts.all],
              ['schedule', t('auto.type.schedule'), counts.schedule],
              ['rule', t('auto.type.rule'), counts.rule],
            ] as const).map(([val, label, cnt]) => (
              <button
                key={val}
                type="button"
                className={cx(css.filterTab, typeFilter === val && css.filterTabActive)}
                aria-pressed={typeFilter === val}
                onClick={() => { setTypeFilter(val) }}
              >
                <span>{label}</span>
                <span className={css.filterCount}>{cnt}</span>
              </button>
            ))}
          </div>

          <div className={css.rightTools}>
            <div className={css.searchBox}>
              <IconSearch size={14} />
              <input
                type="search"
                value={search}
                placeholder={t('auto.search')}
                aria-label={t('auto.search')}
                onChange={(e) => { setSearch(e.target.value) }}
              />
              {search && (
                <button type="button" onClick={() => { setSearch('') }} style={{ all: 'unset', cursor: 'pointer', display: 'grid', placeItems: 'center' }} aria-label={t('common.clear')}>
                  <IconClose size={13} />
                </button>
              )}
            </div>
            <Select
              className={css.filterMenu}
              aria-label={t('auto.col.on')}
              value={statusFilter}
              onChange={(v) => { setStatusFilter(v as 'all' | 'on' | 'off') }}
              options={[
                { value: 'all', label: t('auto.status.all') },
                { value: 'on', label: t('auto.status.on') },
                { value: 'off', label: t('auto.status.off') },
              ]}
            />
          </div>
        </div>

        {rows.length === 0 ? (
          <EmptyState compact illustration="search-none" title={t('auto.empty.filtered')} body={t('auto.empty.filteredBody')} primary={<Button onClick={() => { setSearch(''); setTypeFilter('all'); setStatusFilter('all') }}>{t('work.clearFilters')}</Button>} />
        ) : (
          <div className={css.list}>
            <div className={css.listHeader} aria-hidden="true">
              <span>{t('auto.col.name')}</span>
              <span>{t('auto.col.type')}</span>
              <span>{t('auto.col.agent')}</span>
              <span>{t('auto.col.runs')}</span>
              <span>{t('auto.col.next')}</span>
              <span>{t('auto.col.last')}</span>
              <span style={{ textAlign: 'right' }}>{t('auto.col.on')}</span>
            </div>
            <ul className={css.listRows} aria-label={t('auto.title')}>
              {rows.map((a) => {
                const p = who(a.whoId)
                const recent = (runsBy.get(a.id) ?? []).slice(-12)
                const padded = [...Array.from({ length: Math.max(0, 12 - recent.length) }, () => 'none' as const), ...recent.map((r) => (r.status === 'ok' ? 'ok' as const : r.status === 'failed' ? 'failed' as const : 'warn' as const))]
                return (
                  <li
                    key={a.id}
                    className={css.listEntry}
                    data-paused={!a.enabled || undefined}
                    onClick={() => { setLocalSheet({ mode: 'edit', id: a.id }) }}
                  >
                    <span className={css.rowPrimary}>
                      <span className={css.rowGlyph} data-kind={a.kind}>
                        {a.kind === 'schedule' ? <IconClock size={15} /> : <IconZap size={15} />}
                      </span>
                      <span className={css.rowText}>
                        <span className={css.rowTitle}>{loc(a.name, lang)}</span>
                        <span className={css.rowSummary}>{loc(a.when, lang)} → {loc(a.what, lang)}</span>
                      </span>
                    </span>
                    <span className={cx(css.kindTag, css.hideMid)} data-kind={a.kind}>{t('auto.kind.' + a.kind)}</span>
                    <span className={cx(css.subjectCell, css.hideMid)}>
                      {p ? <><Avatar kind={p.kind} name={loc(p.name, lang)} size={20} /><span>{loc(p.name, lang)}</span></> : '—'}
                    </span>
                    <span className={cx(css.historyTicks, css.hideMid)} aria-label={t('auto.col.runs')}>
                      {padded.map((st, idx) => <i key={idx} className={css.runTick} data-outcome={st} />)}
                    </span>
                    <span className={cx(css.muted, css.hideMid)}>
                      {a.enabled && a.nextRunAt ? relativeTime(a.nextRunAt, f.lang) : a.kind === 'rule' && a.enabled ? t('auto.onEvent') : '—'}
                    </span>
                    <span>
                      {a.lastStatus ? <StatusChip status={RUN_CHIP[a.lastStatus]} label={t('auto.runStatus.' + a.lastStatus)} /> : '—'}
                    </span>
                    <span style={{ justifySelf: 'end' }} onClick={(e) => { e.stopPropagation() }}>
                      <Switch hideLabel checked={a.enabled} label={t('auto.toggle', { name: loc(a.name, lang) })} onChange={(v) => { void toggle(a, v) }} />
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </StateGate>
      <Editor sheet={activeSheet} onClose={closeSheet} onSavedNew={(nid) => { setLocalSheet({ mode: 'edit', id: nid }) }} />
    </Page>
  )
}
