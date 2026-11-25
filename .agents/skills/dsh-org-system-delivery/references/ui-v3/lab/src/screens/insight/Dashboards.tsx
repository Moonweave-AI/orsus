/**
 * Dashboards (G2): list, create, add and arrange cards (stat strip, line, bar, donut, heatmap), rewrite the summary,
 * share and delete with undo. Routes: /dashboards, /dashboards/new, /dashboards/:id.
 */
import { LayoutSkeleton } from '../../domain/client-ui-goals-dashboards/LayoutSkeleton.tsx'
import { useEffect, useMemo, useState } from 'react'
import { Avatar, BentoCell, BentoGrid, Button, Card, CardBody, CardHeader, Dialog, EmptyState, Field, IconAlertCircle, IconArrowDown, IconArrowUp, IconCheck, IconClose, IconCopy, IconEdit, IconGlobe, IconPlus, IconSparkle, IconTrash, KpiCard, Select, Switch, TextInput, Tooltip, toast } from '../../ds/index.ts'
import { Sparkline } from '../../ds/charts/index.ts'
import { actions, useStore, store, type DashCard, type DashChartKind, type Dashboard } from '../../store/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { clearForcedState } from '../../app/screenState.tsx'
import { toastUndo } from '../../app/undo.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { DashChart, chartKind, packSpans, preferredSpan, useCardFormat } from '../../domain/client-ui-goals-dashboards/DashCharts.tsx'
import { ActionMenu } from '../work/ActionMenu.tsx'
import { reportError } from '../automation/parts.tsx'
import './i18n.ts'
import './i18n2.ts'
import css from './dashboards.module.css'

type ChartKind = DashChartKind
const NAMES_EN = ['Warp', 'Spindle', 'Weft', 'Bobbin', 'Shuttle']
const NAMES_ZH = ['经线', '纱锭', '纬线', '梭芯', '飞梭']

/** Live workspace telemetry computed from the store so Dashboards stay 100% consistent with Org, Work, Goals & Signals. */
function useLiveMetrics() {
  const spaceId = useStore((s) => s.currentSpaceId)
  const tasks = useStore((s) => s.c.tasks)
  const residents = useStore((s) => s.c.residents)
  const stories = useStore((s) => s.c.stories)
  const objectives = useStore((s) => s.c.objectives)
  const automations = useStore((s) => s.c.automations)

  return useMemo(() => {
    const spTasks = tasks.filter((x) => x.spaceId === spaceId && !x.deletedAt)
    const tasksDone = spTasks.filter((x) => x.status === 'done').length
    const tasksOpen = spTasks.filter((x) => x.status !== 'done' && x.status !== 'cancelled').length

    const spRes = residents.filter((r) => r.spaceId === spaceId && !r.deletedAt && r.state !== 'archived')
    const agentSpend = Math.round(spRes.reduce((acc, r) => acc + r.stats.cost, 0))
    const agentBudget = Math.round(spRes.reduce((acc, r) => acc + r.budget, 0))

    const spStories = stories.filter((st) => st.spaceId === spaceId && !st.deletedAt)
    const urgentSignals = spStories.filter((st) => st.severity === 'urgent').length
    const linkedSignals = spStories.filter((st) => Boolean(st.taskId)).length

    const spGoals = objectives.filter((o) => o.spaceId === spaceId && !o.deletedAt)
    const krPcts = spGoals.flatMap((o) => o.krs.map((k) => {
      const span = k.target - k.start
      return span === 0 ? 0 : Math.max(0, Math.min(100, Math.round(((k.current - k.start) / span) * 100)))
    }))
    const goalsAvg = krPcts.length === 0 ? 0 : Math.round(krPcts.reduce((a, b) => a + b, 0) / krPcts.length)
    const goalsAtRisk = spGoals.filter((o) => o.confidence !== 'on-track').length

    const spAuto = automations.filter((a) => a.spaceId === spaceId && !a.deletedAt)
    const autoActive = spAuto.filter((a) => a.enabled).length

    return {
      tasksDone,
      tasksOpen,
      tasksTotal: spTasks.length,
      agentSpend,
      agentBudget,
      agentCount: spRes.length,
      agentNamesEn: spRes.slice(0, 5).map((r) => (typeof r.name === 'string' ? r.name : r.name.en)),
      agentNamesZh: spRes.slice(0, 5).map((r) => (typeof r.name === 'string' ? r.name : r.name.zh)),
      urgentSignals,
      totalSignals: spStories.length,
      linkedSignals,
      goalsAvg,
      goalsAtRisk,
      goalsTotal: spGoals.length,
      autoActive,
    }
  }, [spaceId, tasks, residents, stories, objectives, automations])
}

/** Metric sources a card can show; key workspace metrics pull live values from the store. */
const SOURCES: { id: string; en: string; zh: string; unit: string; base: number; stat: string; partsEn: string[]; partsZh: string[] }[] = [
  { id: 'tasks', en: 'Tasks done', zh: '已完成任务', unit: '', base: 6, stat: '9', partsEn: ['Atlas 2.0', 'Billing', 'Research', 'Q4 close', 'Growth'], partsZh: ['Atlas 2.0', '计费', '客户研究', 'Q4 结账', '增长'] },
  { id: 'spend', en: 'Agent spend', zh: '智能体开销', unit: '$', base: 40, stat: '$440', partsEn: NAMES_EN, partsZh: NAMES_ZH },
  { id: 'signals', en: 'Active signals', zh: '活跃信号', unit: '', base: 8, stat: '8', partsEn: ['Urgent', 'Watch', 'Info', 'Converted', 'Saved'], partsZh: ['紧急', '关注', '信息', '已转任务', '已收藏'] },
  { id: 'goals', en: 'Goal completion', zh: '目标平均进度', unit: '%', base: 62, stat: '62%', partsEn: ['On track', 'At risk', 'Off track', 'Completed', 'New'], partsZh: ['正常推进', '存在风险', '已偏离', '已完成', '新建'] },
  { id: 'signups', en: 'Qualified signups', zh: '合格注册', unit: '', base: 150, stat: '175', partsEn: ['Content', 'Partners', 'Direct', 'Referral', 'Paid'], partsZh: ['内容', '合作伙伴', '直接访问', '推荐', '付费'] },
]

function drillRouteForCard(title: string): string | undefined {
  if (/spend|cost|budget|开销|成本|预算/i.test(title)) return ROUTES.members
  if (/task|bug|build|任务|缺陷|构建/i.test(title)) return ROUTES.work
  if (/signal|alert|信号|告警/i.test(title)) return ROUTES.signals
  if (/goal|okr|target|目标/i.test(title)) return ROUTES.goals
  return undefined
}
const series = (base: number, n: number, seed: number): number[] => Array.from({ length: n }, (_, i) => Math.max(1, Math.round(base * (1 + Math.sin((i + seed) / 1.9) * 0.22 + (i / n) * 0.25 + ((i * 7 + seed) % 5) * 0.02))))

function AddCard({ open, onClose, onAdd }: { open: boolean; onClose: () => void; onAdd: (c: DashCard) => Promise<void> }) {
  const t = useT()
  const lang = useLang()
  const live = useLiveMetrics()
  const [type, setType] = useState<'stat' | ChartKind>('area')
  const [src, setSrc] = useState('tasks')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setType('area'); setSrc('tasks'); setTitle('') } }, [open])
  const baseSource = SOURCES.find((x) => x.id === src) ?? (SOURCES[0] as (typeof SOURCES)[number])
  const source = useMemo(() => {
    if (baseSource.id === 'tasks') return { ...baseSource, stat: String(live.tasksDone), base: Math.max(2, live.tasksDone) }
    if (baseSource.id === 'spend') return { ...baseSource, stat: `$${live.agentSpend}`, base: Math.max(10, Math.round(live.agentSpend / 10)), partsEn: live.agentNamesEn.length ? live.agentNamesEn : NAMES_EN, partsZh: live.agentNamesZh.length ? live.agentNamesZh : NAMES_ZH }
    if (baseSource.id === 'signals') return { ...baseSource, stat: String(live.totalSignals), base: Math.max(2, live.totalSignals) }
    if (baseSource.id === 'goals') return { ...baseSource, stat: `${live.goalsAvg}%`, base: Math.max(10, live.goalsAvg) }
    return baseSource
  }, [baseSource, live])
  const submit = async (): Promise<void> => {
    setBusy(true)
    const name = title.trim() || (lang === 'zh' ? source.zh : source.en)
    const wavy = (base: number, n: number, seedv: number): number[] => series(base, n, seedv)
    const parts = lang === 'zh' ? source.partsZh : source.partsEn
    const donutData = [41, 28, 17, 9, 5].map((v) => Math.round((v * source.base) / 10))
    const draft: Omit<DashCard, 'id'> = type === 'stat'
      ? { kind: 'stat', title: name, value: source.stat, delta: '+8%', data: wavy(source.base, 14, src.length) }
      : { kind: 'chart', chart: type, title: name, value: source.stat, ...(source.unit ? { unit: source.unit } : {}),
        data: type === 'donut' || type === 'barlist' || type === 'funnel' ? (type === 'funnel' ? [100, 72, 48, 31, 20].map((v) => Math.round((v * source.base) / 10)) : donutData)
          : type === 'radial' || type === 'gauge' ? [Math.min(96, 55 + src.length * 7)]
          : type === 'radar' ? [4.2, 3.6, 4.4, 3.1, 3.9]
          : type === 'tracker' ? Array.from({ length: 30 }, (_, i) => (i % 11 === 6 ? 2 : i % 7 === 3 ? 1 : 0))
          : type === 'heatmap' ? wavy(source.base / 10, 98, src.length) : type === 'bar' ? wavy(source.base, 7, src.length) : wavy(source.base, 21, src.length),
        ...(type === 'donut' || type === 'barlist' || type === 'funnel' ? { labels: source.partsEn, labelsZh: source.partsZh } : {}),
        ...(type === 'radar' ? { labels: ['Reach', 'Quality', 'Speed', 'Cost', 'Retention'], labelsZh: ['触达', '质量', '速度', '成本', '留存'] } : {}),
        ...(type === 'bar' ? { labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], labelsZh: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] } : {}),
        ...(type === 'stacked' ? { data: [], labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], labelsZh: ['周一', '周二', '周三', '周四', '周五'], series: parts.slice(0, 3).map((p, i) => ({ id: 's' + i, label: p, data: wavy(source.base / (i + 1.5), 5, i + src.length) })) } : {}) }
    const card = actions.dashboardExt.newCard(draft)
    try { await onAdd(card); onClose() } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onClose={onClose} title={t('dash.add.title')} description={t('dash.add.sub')} size="md"
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void submit() }}>{t('dash.add.confirm')}</Button></>}>
      <div className={css.form}>
        <fieldset className={css.kinds2}>
          <legend>{t('dash.add.type')}</legend>
          {(['stat', 'area', 'line', 'bar', 'stacked', 'donut', 'barlist', 'radial', 'funnel', 'radar', 'heatmap', 'tracker'] as const).map((k) => (
            <label key={k} className={css.kindOpt}><input type="radio" name="card-type" value={k} checked={type === k} onChange={() => { setType(k) }} /><span>{t('dash.type.' + k)}</span></label>
          ))}
        </fieldset>
        <Field label={t('dash.add.source')}><Select value={src} onChange={setSrc} options={SOURCES.map((s) => ({ value: s.id, label: lang === 'zh' ? s.zh : s.en }))} /></Field>
        <Field label={t('dash.add.name')} help={t('dash.add.nameHelp')}><TextInput value={title} placeholder={lang === 'zh' ? source.zh : source.en} onChange={(e) => { setTitle(e.target.value) }} /></Field>
      </div>
    </Dialog>
  )
}

function ShareDialog({ d, open, onClose }: { d: Dashboard; open: boolean; onClose: () => void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const link = `https://space.cantilune.app/d/${d.id}`
  const set = async (shared: boolean): Promise<void> => { setBusy(true); try { await actions.dashboardPage.save(d.id, { shared }); toast({ title: t(shared ? 'dash.share.on' : 'dash.share.off'), tone: 'info' }) } catch (e) { reportError(e) } finally { setBusy(false) } }
  return (
    <Dialog open={open} onClose={onClose} title={t('dash.share.title')} description={t('dash.share.sub')} size="sm" footer={<Button variant="primary" onClick={onClose}>{t('common.done')}</Button>}>
      <div className={css.form}>
        <Switch checked={d.shared} disabled={busy} onChange={(v) => { void set(v) }} label={t('dash.share.switch')} description={t('dash.share.switchHelp')} />
        {d.shared && <div className={css.linkRow}><TextInput readOnly aria-label={t('dash.share.link')} value={link} onFocus={(e) => { e.currentTarget.select() }} /><Button icon={<IconCopy size={14} />} onClick={() => { try { void navigator.clipboard.writeText(link) } catch (e) { void e /* clipboard unavailable: the link stays selectable */ } toast({ title: t('common.copied'), tone: 'success' }) }}>{t('common.copy')}</Button></div>}
      </div>
    </Dialog>
  )
}

/** One dashboard cell: a KPI card for stats, otherwise a chart card with title, kind chip and arrange controls. */
function DashCell({ c, i, span, actions, arrange }: { c: DashCard; i: number; span: 1 | 2 | 3 | 4; actions: React.ReactNode; arrange: boolean }) {
  const t = useT()
  const lang = useLang()
  const fmt = useCardFormat(c.unit)
  if (c.kind === 'stat') {
    const lowerIsBetter = /bug|缺陷|time|耗时|cost|成本/i.test(loc(c.title, lang))
    const up = c.delta?.startsWith('+') === true
    const bad = lowerIsBetter ? up : !up
    const dir = up ? 'up' as const : 'down' as const
    return (
      <BentoCell bare span={span} className={css.statCell ?? ''}>
        <KpiCard label={loc(c.title, lang)} value={c.value} {...(c.unit && c.unit !== '$' ? { unit: c.unit } : {})} {...(c.delta ? { delta: { text: c.delta, tone: bad ? 'bad' as const : 'good' as const, direction: dir } } : {})}
          comparison={t('dash.vsPrior')} chart={<Sparkline data={c.data} height={36} tone={bad ? 'bad' : 'good'} />} />
        {arrange && <span className={css.statArr}>{actions}</span>}
      </BentoCell>
    )
  }
  const kind = chartKind(c)
  const drillTo = drillRouteForCard(loc(c.title, lang))
  return (
    <BentoCell bare span={span} className={css.chartCell ?? ''} data-kind={kind} data-i={i}>
      <Card className={css.chartCard}>
        <CardHeader
          title={loc(c.title, lang)}
          actions={arrange ? actions : (
            <span className={css.cardHeadRight}>
              {drillTo && <Button size="sm" variant="ghost" onClick={() => { navigate(drillTo) }}>{lang === 'zh' ? '下钻查看' : 'Drill down'}</Button>}
              <span className={css.kindChip}>{t('dash.type.' + kind)}</span>
            </span>
          )}
        />
        <CardBody className={css.chartBody ?? ''}><DashChart card={c} index={i} /></CardBody>
      </Card>
      <span hidden>{fmt(0)}</span>
    </BentoCell>
  )
}

function Detail({ id }: { id: string }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const d = useStore((s) => s.c.dashboards.find((x) => x.id === id))
  const live = useLiveMetrics()
  const [arrange, setArrange] = useState(false)
  const [adding, setAdding] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [name, setName] = useState('')
  useEffect(() => { if (d) setName(loc(d.name, lang)) }, [d?.revision, d?.id, lang])
  const back = (): void => { navigate(ROUTES.dashboards) }
  if (!d) return <Page title={t('dash.title')}><EmptyState icon={<IconAlertCircle size={20} />} title={t('dash.missing')} body={t('dash.missingBody')} primary={<Button onClick={back}>{t('dash.back')}</Button>} /></Page>
  const run = async (key: string, fn: () => Promise<unknown>): Promise<void> => { setBusy(key); try { await fn() } catch (e) { reportError(e, () => { void run(key, fn) }) } finally { setBusy(null) } }
  const saveCards = (cards: DashCard[]): Promise<unknown> => actions.dashboardPage.save(d.id, { cards })
  const syncLiveCards = (): void => {
    const next = d.cards.map((c) => {
      if (c.kind !== 'stat') return c
      const label = loc(c.title, lang)
      if (/spend|cost|开销|成本/i.test(label)) return { ...c, value: `$${live.agentSpend}` }
      if (/task|任务/i.test(label)) return { ...c, value: String(live.tasksDone) }
      if (/signal|信号/i.test(label)) return { ...c, value: String(live.totalSignals) }
      if (/goal|目标/i.test(label)) return { ...c, value: `${live.goalsAvg}%` }
      return c
    })
    void run('sync', async () => {
      await saveCards(next)
      toast({ title: lang === 'zh' ? '已同步空间实时指标' : 'Synced live workspace metrics', tone: 'success' })
    })
  }
  const move = (i: number, dir: -1 | 1): void => { const cards = [...d.cards]; const j = i + dir; if (j < 0 || j >= cards.length) return; [cards[i], cards[j]] = [cards[j] as DashCard, cards[i] as DashCard]; void run('move', () => saveCards(cards)) }
  const remove = (c: DashCard): void => { const prev = d.cards; void run('rm', async () => { await saveCards(d.cards.filter((x) => x.id !== c.id)); toast({ title: t('dash.card.removed'), tone: 'info', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void actions.dashboardPage.save(d.id, { cards: prev }) } } }) }) }
  const del = async (): Promise<void> => { try { const { undoToken } = await actions.dashboardExt.remove(d.id); back(); toastUndo(t('dash.deleted', { name: loc(d.name, lang) }), undoToken) } catch (e) { reportError(e, () => { void del() }) } }
  const spans = packSpans(d.cards.map(preferredSpan))
  /* A compact chart (donut, radial, gauge) alone in a row keeps two columns instead of stretching across the row. */
  for (let i = 0, col = 0; i < spans.length; i++) {
    const loneInRow = col === 0 && (col + (spans[i] as number) >= 4)
    const k = d.cards[i]?.kind === 'stat' ? 'stat' : chartKind(d.cards[i] as DashCard)
    if (loneInRow && spans[i] === 4 && (k === 'donut' || k === 'radial' || k === 'gauge')) spans[i] = 2
    col = (col + (spans[i] as number)) % 4
  }
  const cardActions = (c: DashCard, i: number) => arrange && (
    <span className={css.arr}>
      <Button size="sm" variant="ghost" iconOnly icon={<IconArrowUp size={14} />} aria-label={t('dash.card.up', { name: loc(c.title, lang) })} disabled={i === 0} onClick={() => { move(i, -1) }} />
      <Button size="sm" variant="ghost" iconOnly icon={<IconArrowDown size={14} />} aria-label={t('dash.card.down', { name: loc(c.title, lang) })} disabled={i === d.cards.length - 1} onClick={() => { move(i, 1) }} />
      <Button size="sm" variant="ghost" iconOnly icon={<IconClose size={14} />} aria-label={t('dash.card.remove', { name: loc(c.title, lang) })} onClick={() => { remove(c) }} />
    </span>
  )
  return (
    <Page title={loc(d.name, lang)} breadcrumb={[{ label: t('dash.title'), onClick: back }, { label: loc(d.name, lang) }]}
      subtitle={<span className={css.sub}>{d.shared ? <span className={css.shared}><IconGlobe size={12} />{t('dash.shared')}</span> : <span>{t('dash.private')}</span>}<span>{t('dash.updated', { when: relativeTime(d.updatedAt, f.lang) })}</span></span>}
      actions={<>
        {arrange && <Button variant="ghost" icon={<IconCheck size={14} />} onClick={() => { setArrange(false) }}>{t('common.done')}</Button>}
        {d.cards.length > 0 && <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { setAdding(true) }}>{t('dash.add')}</Button>}
        <ActionMenu label={t('common.more')} items={[
          { id: 'share', label: t('dash.share'), icon: <IconGlobe size={14} />, onSelect: () => { setSharing(true) } },
          ...(arrange || d.cards.length === 0 ? [] : [{ id: 'arrange', label: t('dash.arrange'), icon: <IconEdit size={14} />, onSelect: () => { setArrange(true) } }]),
          { id: 'del', label: t('dash.delete'), icon: <IconTrash size={14} />, danger: true, separatorBefore: true, onSelect: () => { void del() } },
        ]} />
      </>}>
      <StateGate isEmpty={false} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} empty={null}>
        <section className={css.summary} aria-label={t('dash.summary')}>
          <Avatar kind="agent" name="Weft" size={24} />
          <p>{loc(d.summary, lang) || t('dash.summary.empty')}</p>
          <Button size="sm" variant="ghost" loading={busy === 'sync'} onClick={syncLiveCards}>{lang === 'zh' ? '同步实时数据' : 'Sync live data'}</Button>
          <Tooltip label={t('dash.summary.hint')}><span><Button size="sm" variant="ghost" icon={<IconSparkle size={14} />} loading={busy === 'sum'} onClick={() => { void run('sum', () => actions.dashboardPage.rewriteSummary(d.id)) }}>{t('dash.rewrite')}</Button></span></Tooltip>
        </section>
        {arrange && <p className={css.muted}>{t('dash.arrange.hint')}</p>}
        {d.cards.length === 0 ? (
          <EmptyState illustration="dashboards" title={t('dash.empty.cards')} body={t('dash.empty.cardsBody')} primary={<Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { setAdding(true) }}>{t('dash.add')}</Button>} />
        ) : (
          <BentoGrid>
            {d.cards.map((c, i) => <DashCell key={c.id} c={c} i={i} span={spans[i] as 1 | 2 | 3 | 4} actions={cardActions(c, i)} arrange={arrange} />)}
          </BentoGrid>
        )}
      </StateGate>
      <AddCard open={adding} onClose={() => { setAdding(false) }} onAdd={async (c) => { try { await saveCards([...d.cards, c]); toast({ title: t('dash.card.added'), tone: 'success' }) } catch (e) { reportError(e); throw e } }} />
      <ShareDialog d={d} open={sharing} onClose={() => { setSharing(false) }} />
      <span hidden>{name}</span>
    </Page>
  )
}

function NewDashboard({ open }: { open: boolean }) {
  const t = useT()
  const [name, setName] = useState('')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const close = (): void => { navigate(ROUTES.dashboards) }
  const submit = async (): Promise<void> => {
    setTouched(true)
    if (!name.trim() || busy) return
    setBusy(true)
    try { const d = await actions.dashboardPage.create(name.trim()); setName(''); setTouched(false); toast({ title: t('dash.created', { name: d.name as string }), tone: 'success' }); navigate(`${ROUTES.dashboards}/${d.id}`) } catch (e) { reportError(e, () => { void submit() }) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onClose={close} title={t('dash.new')} description={t('dash.new.sub')} size="sm" footer={<><Button variant="ghost" onClick={close}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void submit() }}>{t('dash.new.create')}</Button></>}>
      <form className={css.form} onSubmit={(e) => { e.preventDefault(); void submit() }} noValidate>
        <Field label={t('dash.new.name')} required error={touched && !name.trim() ? t('dash.new.nameError') : undefined}><TextInput autoFocus value={name} placeholder={t('dash.new.namePh')} onChange={(e) => { setName(e.target.value) }} /></Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

export function Dashboards({ params }: ScreenProps) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const all = useStore((s) => s.c.dashboards)
  const spaceId = useStore((s) => s.currentSpaceId)
  const live = useLiveMetrics()
  const zh = lang === 'zh'
  const list = useMemo(() => all.filter((d) => d.spaceId === spaceId && !d.deletedAt), [all, spaceId])
  const isNew = location.hash.includes('/dashboards/new')
  const id = params['id'] && !isNew ? params['id'] : undefined
  void store
  if (id) return <Detail id={id} />
  const newBtn = <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(ROUTES.dashboards + '/new') }}>{t('dash.new')}</Button>
  return (
    <Page title={t('dash.title')} subtitle={t('dash.subtitle', { n: list.length })} {...(list.length > 0 ? { actions: newBtn } : {})}>
      <StateGate isEmpty={list.length === 0} skeleton={<LayoutSkeleton kpis={0} blocks={[1, 1, 1, 1]} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        empty={<EmptyState illustration="dashboards" title={t('dash.empty.title')} body={t('dash.empty.body')} primary={newBtn} />}>
        <section className={css.liveSection} aria-label={zh ? '实时运营总览' : 'Live operations pulse'}>
          <div className={css.liveHead}>
            <span className={css.liveTitle}>{zh ? '空间实时指标（点击下钻）' : 'Live workspace pulse (click to drill down)'}</span>
            <span className={css.liveHint}>{zh ? '与工作、组织、目标和信号数据实时同步' : 'Synced live with Work, Org, Goals & Signals'}</span>
          </div>
          <BentoGrid columns={4}>
            <BentoCell bare>
              <button type="button" className={css.drillCard} onClick={() => { navigate(ROUTES.work) }}>
                <KpiCard label={zh ? '任务完成进度' : 'Tasks completed'} value={live.tasksDone} unit={`/ ${live.tasksTotal}`} comparison={zh ? `${live.tasksOpen} 项进行中 · 点击查看工作` : `${live.tasksOpen} open · Open Work`} />
              </button>
            </BentoCell>
            <BentoCell bare>
              <button type="button" className={css.drillCard} onClick={() => { navigate(ROUTES.members) }}>
                <KpiCard label={zh ? '智能体月度开销' : 'Agent monthly spend'} value={f.money(live.agentSpend)} comparison={zh ? `预算上限 ${f.money(live.agentBudget)} · ${live.agentCount} 名智能体` : `Budget ${f.money(live.agentBudget)} · ${live.agentCount} agents`} />
              </button>
            </BentoCell>
            <BentoCell bare>
              <button type="button" className={css.drillCard} onClick={() => { navigate(ROUTES.goals) }}>
                <KpiCard label={zh ? '目标平均进度' : 'Goal completion'} value={live.goalsAvg} unit="%" delta={live.goalsAtRisk > 0 ? { text: zh ? `${live.goalsAtRisk} 项有风险` : `${live.goalsAtRisk} at risk`, tone: 'bad' } : { text: zh ? '全部正常' : 'All on track', tone: 'good' }} comparison={zh ? `共 ${live.goalsTotal} 项季度目标` : `${live.goalsTotal} objectives`} />
              </button>
            </BentoCell>
            <BentoCell bare>
              <button type="button" className={css.drillCard} onClick={() => { navigate(ROUTES.signals) }}>
                <KpiCard label={zh ? '紧急信号待处理' : 'Urgent signals'} value={live.urgentSignals} unit={`/ ${live.totalSignals}`} delta={live.urgentSignals > 0 ? { text: zh ? '需关注' : 'Needs triage', tone: 'bad' } : { text: zh ? '平稳' : 'Calm', tone: 'good' }} comparison={zh ? `${live.linkedSignals} 条已转任务` : `${live.linkedSignals} converted to tasks`} />
              </button>
            </BentoCell>
          </BentoGrid>
        </section>
        <ul className={css.list}>
          {list.map((d, di) => {
            const stats = d.cards.filter((c) => c.kind === 'stat')
            const firstChart = d.cards.find((c) => c.kind !== 'stat' && ['line', 'area', 'bar'].includes(chartKind(c)))
            const spark = firstChart?.data.length ? firstChart.data : stats[0]?.data ?? []
            const kinds = [...new Set(d.cards.filter((c) => c.kind !== 'stat').map(chartKind))]
            const cover = (['indigo', 'emerald', 'amber', 'sky', 'violet', 'rose'] as const)[di % 6]
            return (
              <li key={d.id}>
                <button type="button" className={css.listCard} style={{ '--cat': `var(--dsx-cat-${cover})`, '--cat-tint': `var(--dsx-cat-${cover}-tint)`, '--cat-text': `var(--dsx-cat-${cover}-text)` } as React.CSSProperties} onClick={() => { navigate(`${ROUTES.dashboards}/${d.id}`) }}>
                  <span className={css.cover} aria-hidden="true">{spark.length > 1 && <Sparkline data={spark} height={72} color={cover} bare />}</span>
                  <span className={css.listTop}><strong>{loc(d.name, lang)}</strong>{d.shared && <span className={css.shared}><IconGlobe size={12} />{t('dash.shared')}</span>}</span>
                  <span className={css.listSummary}>{loc(d.summary, lang) || t('dash.summary.empty')}</span>
                  <span className={css.kinds}>{kinds.slice(0, 6).map((k) => <span key={k} className={css.kindChip}>{t('dash.type.' + k)}</span>)}</span>
                  <span className={css.listFoot}>{t('dash.cards', { n: d.cards.length })} · {t('dash.updated', { when: relativeTime(d.updatedAt, f.lang) })}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </StateGate>
      <NewDashboard open={isNew} />
    </Page>
  )
}
