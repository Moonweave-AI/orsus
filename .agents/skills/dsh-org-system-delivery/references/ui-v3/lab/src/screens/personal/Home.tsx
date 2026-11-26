/**
 * Home (C3 quick capture): greeting with the localized date, capture field (lands in the Inbox project), needs-you strip,
 * today's plan, agent activity with a running sheen, signals, and a first-run checklist while the Space is new.
 * Zero-value stats are hidden; an empty Space shows helpful first-run content instead.
 */
import { useMemo, useState } from 'react'
import { Avatar, AvatarStack, BentoCell, BentoGrid, Button, Card, CardHeader, Checkbox, EmptyState, IconArrowRight, IconCheck, IconPlus, IconSparkle, IconZap, Illustration, KpiCard, Kbd, ProgressBar, Skeleton, StatusChip, cx, toast } from '../../ds/index.ts'
import { AreaChart, RadialProgress, Sparkline } from '../../ds/charts/index.ts'
import { actions, useCurrentSpace, usePeople, useStore } from '../../store/index.ts'
import { formatDate, loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import pageCss from '../../app/Page.module.css'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { openPeek } from '../../app/SidePeek.tsx'
import { clearForcedState, useScreenState } from '../../app/screenState.tsx'
import { openPalette } from '../../app/chrome.ts'
import { ROUTES } from '../../app/routes.ts'
import { DECISION_KINDS, KIND_ICON, effectiveState } from './model.ts'
import { perDay, smooth, spread } from './series.ts'
import './i18n.ts'
import css from './home.module.css'

const ymd = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function useHomeData(blank: boolean) {
  const c = useStore((s) => s.c)
  const activity = useStore((s) => s.activity)
  const meId = useStore((s) => s.meId)
  const spaceId = useStore((s) => s.currentSpaceId)
  return useMemo(() => {
    const now = Date.now()
    const today = ymd(new Date())
    const start = new Date(); start.setHours(0, 0, 0, 0)
    const end = start.getTime() + 86400_000
    const inbox = blank ? [] : c.inbox.filter((i) => i.spaceId === spaceId && !i.deletedAt)
    const needs = inbox.filter((i) => effectiveState(i, now) === 'open' && i.needsYou).sort((a, b) => b.createdAt - a.createdAt)
    const brief = inbox.find((i) => i.kind === 'brief' && effectiveState(i, now) === 'open')
    const blocks = blank ? [] : (c.blocks ?? []).filter((b) => b.spaceId === spaceId && !b.deletedAt)
    const todayBlocks = blocks.filter((b) => b.state === 'scheduled' && b.start >= start.getTime() && b.start < end).sort((a, b) => a.start - b.start)
    const proposals = blocks.filter((b) => b.state === 'proposed').length
    const tasks = blank ? [] : c.tasks.filter((x) => x.spaceId === spaceId && !x.deletedAt)
    const blocked = new Set(todayBlocks.map((b) => b.taskId).filter(Boolean))
    const dueTasks = tasks.filter((x) => x.assigneeId === meId && x.due != null && x.due <= today && x.status !== 'done' && x.status !== 'cancelled' && !blocked.has(x.id)).sort((a, b) => (a.due ?? '').localeCompare(b.due ?? ''))
    const agents = blank ? [] : c.residents.filter((r) => r.spaceId === spaceId && (r.state === 'active' || r.state === 'probation' || r.state === 'improvement'))
    const running = tasks.filter((x) => x.run?.status === 'running')
    const automations = blank ? [] : c.automations.filter((a) => a.spaceId === spaceId && !a.deletedAt)
    const activeAutos = automations.filter((a) => a.enabled).length
    const autoRuns = blank ? [] : c.automationRuns.filter((r) => !r.deletedAt)
    const done = blank ? [] : activity.filter((a) => a.actorId.startsWith('a-') && (a.verb === 'updated' || a.verb === 'completed')).slice(0, 3)
    const space = c.spaces.find((x) => x.id === spaceId)
    const members = c.members.filter((m) => m.spaceId === spaceId && !m.deletedAt)
    const checklist = {
      invite: !blank && members.length > 1,
      folder: !blank && (space?.mounts.length ?? 0) > 0,
      project: !blank && c.projects.some((p) => p.spaceId === spaceId && !p.deletedAt && p.id !== 'p-inbox'),
      agent: !blank && c.residents.some((r) => r.spaceId === spaceId && r.state !== 'archived'),
      task: !blank && tasks.length > 0,
    }
    const objectives = blank ? [] : c.objectives.filter((o) => o.spaceId === spaceId && !o.deletedAt)
    const spend = agents.reduce((n, a) => n + a.stats.cost, 0)
    const newToday = inbox.filter((i) => i.needsYou && effectiveState(i, now) === 'open' && i.createdAt >= start.getTime()).length
    const trend = {
      needs: smooth(perDay(inbox.filter((i) => i.needsYou).map((i) => i.createdAt), 12, now), 2),
      autos: smooth(perDay(autoRuns.map((x) => x.at), 12, now), 2),
      activity: smooth(perDay(activity.filter((a) => a.actorId.startsWith('a-')).map((a) => a.at), 12, now), 2),
      due: smooth(Array.from({ length: 12 }, (_, i) => tasks.filter((x) => x.due != null && x.due === ymd(new Date(start.getTime() + (i - 4) * 86400_000))).length), 2),
    }
    return { needs, brief, todayBlocks, proposals, dueTasks, agents, running, automations, activeAutos, done, checklist, tasks, today, objectives, spend, trend, now, newToday }
  }, [c, activity, meId, spaceId, blank])
}


function HomeSkeleton() {
  return (
    <div className={css.skeleton} aria-busy="true">
      <Skeleton height={56} radius={16} />
      <div className={css.skelKpis}>{[0, 1, 2, 3].map((i) => <Skeleton key={i} height={132} radius={12} />)}</div>
      <div className={css.skelRow}><Skeleton height={260} radius={12} /><Skeleton height={260} radius={12} /></div>
    </div>
  )
}

const CHECK_ROUTES = { invite: ROUTES.org, folder: ROUTES.files, project: ROUTES.work + '/project/new', agent: ROUTES.org } as const
const HEALTH_TONE = { 'on-track': 'done', 'at-risk': 'needs-you', 'off-track': 'failed' } as const
const KIND_HUE: Record<string, string> = { task: 'indigo', event: 'sky', focus: 'violet' }

function Checklist({ data, space, onDismiss, onCapture }: { data: ReturnType<typeof useHomeData>['checklist']; space: string; onDismiss: () => void; onCapture: () => void }) {
  const t = useT()
  const steps = (['invite', 'folder', 'project', 'agent', 'task'] as const).map((id) => ({ id, done: data[id] }))
  const done = steps.filter((s) => s.done).length
  return (
    <Card className={css.checklist ?? ''} aria-label={t('home.check.title', { space })}>
      <header className={css.checkHead}>
        <div><h2>{t('home.check.title', { space })}</h2><p>{t('home.check.progress', { done, total: steps.length })}</p></div>
        <Button variant="ghost" size="sm" onClick={onDismiss}>{t('home.check.dismiss')}</Button>
      </header>
      <ProgressBar value={(done / steps.length) * 100} label={t('home.check.progress', { done, total: steps.length })} />
      <ul className={css.steps}>
        {steps.map((s) => (
          <li key={s.id} data-done={s.done || undefined}>
            <span className={css.stepGlyph} aria-hidden="true">{s.done && <IconCheck size={10} />}</span>
            <span className={css.stepText}><strong>{t(`home.check.${s.id}`)}</strong><span>{t(`home.check.${s.id}Body`)}</span></span>
            {!s.done && <Button size="sm" onClick={() => { if (s.id === 'task') onCapture(); else openPeek(CHECK_ROUTES[s.id]) }}>{t('home.check.start')}</Button>}
          </li>
        ))}
      </ul>
    </Card>
  )
}

export function HomeScreen() {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const state = useScreenState()
  const space = useCurrentSpace()
  const people = usePeople()
  const meId = useStore((s) => s.meId)
  const accountName = useStore((s) => s.account?.name)
  const blank = state === 'empty'
  const data = useHomeData(blank)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [hint, setHint] = useState<string | undefined>()
  const [dismissed, setDismissed] = useState(() => { try { return localStorage.getItem('cl-v3-home-checklist') === '1' } catch (e) { void e; return false } })
  const me = people.find((p) => p.id === meId)
  const first = me ? loc(me.name, lang).split(' ')[0] ?? '' : accountName?.split(' ')[0] ?? ''
  const hour = new Date().getHours()
  const greeting = t(hour < 12 ? 'home.greetMorning' : hour < 18 ? 'home.greetAfternoon' : 'home.greetEvening', { name: first })
  const who = (id: string) => people.find((p) => p.id === id)
  const spaceName = space ? loc(space.name, lang) : ''

  const capture = async (): Promise<void> => {
    const title = text.trim()
    if (!title) { setHint(t('home.captureEmpty')); return }
    if (busy) return
    setBusy(true)
    try {
      const task = await actions.homePage.capture(title)
      setText(''); setHint(undefined)
      toast({ title: t('home.captured', { key: task.key }), body: title, tone: 'success', durationMs: 8000, action: { label: t('home.captureOpen'), onClick: () => { openPeek(`/work/task/${task.id}`) } } })
    } catch (e) {
      toast({ title: t('home.captureFailed'), tone: 'danger', action: { label: t('inbox.retry'), onClick: () => { void capture() } } })
      void e
    } finally { setBusy(false) }
  }
  const markDone = async (id: string, key: string): Promise<void> => {
    try { await actions.space.transitionTask(id, 'done'); toast({ title: t('home.today.done', { key }), tone: 'success' }) } catch (e) { toast({ title: t('home.captureFailed'), tone: 'danger' }); void e }
  }
  const approve = async (id: string, title: string): Promise<void> => {
    try { await actions.inbox.decide(id, 'approve'); toast({ title: t('home.needs.approved', { title }), tone: 'success' }) } catch (e) { toast({ title: t('inbox.error.title'), tone: 'danger' }); void e }
  }
  const dismiss = (): void => { setDismissed(true); try { localStorage.setItem('cl-v3-home-checklist', '1') } catch (e) { void e /* storage unavailable: dismissal lasts for the session */ } }

  const checkDone = Object.values(data.checklist).every(Boolean)
  const showChecklist = !dismissed && !checkDone
  const noSpace = !space && state !== 'loading'
  const weekAhead = ymd(new Date(Date.now() + 7 * 86400_000))
  const dueSoon = data.tasks.filter((x) => x.due != null && x.due <= weekAhead && x.status !== 'done' && x.status !== 'cancelled').length
  const needsDelta = data.newToday

  const captureBar = (
    <form className={css.capture} onSubmit={(e) => { e.preventDefault(); void capture() }} role="search" aria-label={t('home.capture')} data-invalid={hint != null || undefined}>
      <span className={css.captureIcon} aria-hidden="true"><IconPlus size={18} /></span>
      <input className={css.captureInput} value={text} placeholder={t('home.capturePlaceholder')} aria-label={t('home.capture')} aria-invalid={hint != null || undefined}
        onChange={(e) => { setText(e.target.value); setHint(undefined) }} />
      <Button type="button" variant="ghost" icon={<IconSparkle size={14} />} onClick={() => { openPalette('ask') }} aria-label={t('home.askHint')}><span className={css.askLabel}>{t('home.ask')}</span><Kbd>⌘K</Kbd></Button>
      <Button type="submit" variant="accent" size="lg" loading={busy}>{t('home.captureAdd')}</Button>
      {hint && <p className={css.hint} role="alert">{hint}</p>}
    </form>
  )

  const planRows = [
    ...data.todayBlocks.map((b) => ({ id: b.id, start: b.start, time: formatDate(b.start, 'time'), range: `${formatDate(b.start, 'time')}–${formatDate(b.end, 'time')}`, title: loc(b.title, lang), kind: b.kind, taskId: b.taskId, overdue: false, past: b.end < data.now })),
    ...data.dueTasks.map((x) => ({ id: x.id, start: Number.MAX_SAFE_INTEGER, time: x.due != null && x.due < data.today ? t('home.today.overdue') : t('home.today.allDay'), range: x.due != null && x.due < data.today ? t('home.today.overdue') : t('home.today.allDay'), title: loc(x.title, lang), kind: 'task' as const, taskId: x.id, overdue: x.due != null && x.due < data.today, past: false })),
  ]
  const nowIndex = planRows.findIndex((r) => !r.past && r.start !== Number.MAX_SAFE_INTEGER)
  const goalPct = data.objectives.length === 0 ? 0 : Math.round(data.objectives.reduce((n, o) => n + (o.krs.length === 0 ? 0 : o.krs.reduce((m, k) => m + Math.max(0, Math.min(1, (k.current - k.start) / ((k.target - k.start) || 1))), 0) / o.krs.length), 0) / data.objectives.length * 100)
  const objPct = (o: (typeof data.objectives)[number]): number => (o.krs.length === 0 ? 0 : Math.round(o.krs.reduce((m, k) => m + Math.max(0, Math.min(1, (k.current - k.start) / ((k.target - k.start) || 1))), 0) / o.krs.length * 100))
  const days = Array.from({ length: 14 }, (_, i) => formatDate(Date.now() - (13 - i) * 86400_000, 'monthDay'))
  const costNow = spread(data.spend || 120, 14, 'now')
  const costPrev = spread((data.spend || 120) * 0.84, 14, 'prev')
  const costTotal = costNow.reduce((a, b) => a + b, 0)
  const working = data.agents.filter((a) => data.running.some((x) => x.assigneeId === a.id))
  const subline = data.needs.length > 0 ? t('home.sub.summary', { needs: data.needs.length, running: data.running.length }) : t('home.sub.calm')

  const content = (
    <>
      <header className={css.hero}>
        <div className={css.heroText}>
          <p className={css.date}>{formatDate(Date.now(), 'long')}</p>
          <h1 className={css.greeting}>{noSpace ? t('home.title') : greeting}</h1>
          {!noSpace && <p className={css.sub}>{subline}</p>}
        </div>
        {working.length > 0 && <div className={css.presence} aria-label={t('home.agents.working', { n: working.length })}><AvatarStack people={working.map((a) => ({ kind: 'agent' as const, name: loc(a.name, lang) }))} max={4} size={28} /><span className={css.live}><i />{t('home.agents.working', { n: working.length })}</span></div>}
      </header>
      {captureBar}
      {showChecklist && <Checklist data={data.checklist} space={spaceName} onDismiss={dismiss} onCapture={() => { document.querySelector<HTMLInputElement>('form[role=search] input')?.focus() }} />}
      {blank && <Card className={css.firstCard ?? ''}><Illustration variant="tasks" size={120} /><div><h2>{t('home.first.title', { space: spaceName })}</h2><p>{t('home.first.body')}</p></div></Card>}
      <BentoGrid>
        {!blank && (
          <>
            <KpiCard label={t('home.kpi.needs')} value={data.needs.length} icon={<IconCheck size={14} />} delta={{ text: needsDelta > 0 ? t('home.kpi.up', { n: needsDelta }) : t('home.kpi.flat'), tone: needsDelta > 0 ? 'bad' : 'neutral', ...(needsDelta > 0 ? { direction: 'up' as const } : {}) }} comparison={t('home.kpi.needsCmp')} chart={<Sparkline data={data.trend.needs} height={36} color="amber" />} onClick={() => { openPeek(ROUTES.inbox) }} />
            <KpiCard label={t('home.kpi.due')} value={dueSoon} comparison={t('home.kpi.dueCmp')} chart={<Sparkline data={data.trend.due} height={36} color="indigo" />} onClick={() => { openPeek(ROUTES.planner) }} />
            <KpiCard label={t('home.kpi.running')} value={data.running.length} comparison={t('home.kpi.runningCmp', { n: data.agents.length })} chart={<Sparkline data={data.trend.activity} height={36} color="violet" />} onClick={() => { openPeek(ROUTES.org) }} />
            <KpiCard label={lang === 'zh' ? '启用中自动化' : 'Active automations'} value={data.activeAutos} comparison={lang === 'zh' ? `共 ${data.automations.length} 条自动化` : `${data.automations.length} total`} chart={<Sparkline data={data.trend.autos} height={36} color="sky" />} onClick={() => { openPeek(ROUTES.automations) }} />
          </>
        )}

        <BentoCell span={2} bare>
          <Card className={css.fill ?? ''} padded={false}>
            <CardHeader title={t('home.needs.title')} subtitle={data.needs.length > 0 ? t('home.sub.summary', { needs: data.needs.length, running: data.running.length }) : undefined} leading={<IconCheck size={16} />}
              actions={data.needs.length > 0 ? <Button variant="ghost" size="sm" onClick={() => { openPeek(ROUTES.inbox) }}>{t('home.needs.all')}<IconArrowRight size={12} /></Button> : undefined} />
            {data.needs.length === 0 ? (
              <div className={css.cardPad}><EmptyState compact illustration="inbox-zero" title={t('home.needs.clear')} body={t('home.needs.clearBody')} /></div>
            ) : (
              <ul className={css.needs}>
                {data.needs.slice(0, 4).map((i) => {
                  const from = who(i.fromId)
                  const Icon = KIND_ICON[i.kind]
                  const title = loc(i.title, lang)
                  return (
                    <li key={i.id} className={css.needRow}>
                      <button type="button" className={css.needMainBtn} onClick={() => { openPeek(`/inbox/${i.id}`) }}>
                        <span className={css.needIcon}><Icon size={15} /></span>
                        <span className={css.needMain}><span className={css.needTitle}>{title}</span><span className={css.needSub}>{from ? `${loc(from.name, lang)} · ` : ''}{t('home.needs.waiting', { when: relativeTime(i.createdAt) })}</span></span>
                      </button>
                      {from && <Avatar kind={from.kind} name={loc(from.name, lang)} size={24} />}
                      {DECISION_KINDS.has(i.kind) ? <Button className={css.needAct ?? ''} size="sm" variant="ghost" onClick={() => { void approve(i.id, title) }}>{t('home.needs.approve')}</Button> : <Button className={css.needAct ?? ''} size="sm" variant="ghost" onClick={() => { openPeek(`/inbox/${i.id}`) }}>{t('home.needs.open')}</Button>}
                    </li>
                  )
                })}
              </ul>
            )}
            {data.needs.length > 4 && <p className={css.more}>{t('home.needs.more', { n: data.needs.length - 4 })}</p>}
          </Card>
        </BentoCell>

        <BentoCell span={2} bare>
          <Card className={css.fill ?? ''} padded={false}>
            <CardHeader title={t('home.today.title')} subtitle={t('home.today.count', { n: planRows.length })} leading={<IconSparkle size={16} />} actions={<Button variant="ghost" size="sm" onClick={() => { openPeek(ROUTES.planner) }}>{t('home.today.openPlanner')}<IconArrowRight size={12} /></Button>} />
            {data.brief && <button type="button" className={css.brief} onClick={() => { openPeek(`/inbox/${data.brief?.id ?? ''}`) }}><IconSparkle size={14} /><span><strong>{t('home.brief')}</strong> {loc(data.brief.summary, lang)}</span></button>}
            {planRows.length === 0 ? <div className={css.cardPad}><EmptyState compact illustration="tasks" title={t('home.today.empty')} body={t('home.today.emptyBody')} /></div> : (
              <ol className={css.timeline}>
                {planRows.map((r, idx) => (
                  <li key={r.id} data-overdue={r.overdue || undefined} data-past={r.past || undefined} data-hue={KIND_HUE[r.kind] ?? 'indigo'}>
                    {idx === nowIndex && <span className={css.nowMark} role="separator" aria-label={t('home.today.now')}><i />{t('home.today.now')}</span>}
                    <span className={css.time}>{r.time}</span>
                    <span className={css.rail} aria-hidden="true" />
                    <span className={css.slot}>
                      {r.kind === 'task' && r.taskId ? <Checkbox checked={false} hideLabel label={t('home.today.markDone')} onChange={() => { void markDone(r.taskId ?? '', data.tasks.find((x) => x.id === r.taskId)?.key ?? '') }} /> : null}
                      <button type="button" className={css.planTitle} onClick={() => { openPeek(r.taskId ? `/work/task/${r.taskId}` : ROUTES.planner) }}>{r.title}<span>{r.range}</span></button>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {data.proposals > 0 && <button type="button" className={css.proposal} onClick={() => { openPeek(ROUTES.planner) }}><IconSparkle size={14} />{t('home.today.proposals', { n: data.proposals })}</button>}
          </Card>
        </BentoCell>

        <BentoCell span={2} bare>
          <Card className={css.fill ?? ''} padded={false}>
            <CardHeader title={t('home.agents.title')} leading={<IconSparkle size={16} />} actions={<span className={css.live}><i />{t('home.agents.live')}</span>} />
            {data.agents.length === 0 ? <div className={css.cardPad}><EmptyState compact illustration="agents" title={t('home.agents.empty')} body={t('home.agents.emptyBody')} /></div> : (
              <ul className={css.agents}>
                {data.agents.slice(0, 5).map((a) => {
                  const task = data.running.find((x) => x.assigneeId === a.id)
                  const total = task?.run?.steps.length ?? 0
                  const step = task?.run ? Math.min(task.run.step + 1, total) : 0
                  return (
                    <li key={a.id} className={css.agent} data-running={task ? '' : undefined}>
                      <Avatar kind="agent" name={loc(a.name, lang)} size={32} status={task ? 'running' : 'online'} />
                      <span className={css.agentMain}>
                        <span className={css.agentName}>{loc(a.name, lang)}{a.state === 'probation' && <StatusChip status="probation" label={t('home.agents.probation')} />}</span>
                        {task && task.run ? (
                          <button type="button" className={css.agentTask} onClick={() => { openPeek(`/work/task/${task.id}`) }}><span className={css.agentTaskText}>{loc(task.title, lang)}</span><span className={css.step}>{t('home.agents.step', { n: step, total })}</span></button>
                        ) : <span className={css.agentIdle}>{t('home.agents.idle')}</span>}
                        {task && task.run && <ProgressBar value={(step / Math.max(1, total)) * 100} label={t('home.agents.step', { n: step, total })} />}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
            {data.done.length > 0 && (
              <div className={css.recent}>
                <h3>{t('home.agents.recent')}</h3>
                <ul>{data.done.map((d) => { const p = who(d.actorId); return <li key={d.id}>{p && <Avatar kind={p.kind} name={loc(p.name, lang)} size={20} />}<span>{loc(d.title, lang)}</span><span className={css.when}>{relativeTime(d.at)}</span></li> })}</ul>
              </div>
            )}
          </Card>
        </BentoCell>

        <BentoCell bare>
          <Card className={css.fill ?? ''} padded={false}>
            <CardHeader title={t('home.goals.title')} actions={<Button variant="ghost" size="sm" iconOnly aria-label={t('home.goals.all')} icon={<IconArrowRight size={14} />} onClick={() => { openPeek(ROUTES.goals) }} />} />
            {data.objectives.length === 0 ? <div className={css.cardPad}><EmptyState compact illustration="goals" title={t('home.goals.empty')} body={t('home.goals.emptyBody')} /></div> : (
              <div className={css.goals}>
                <RadialProgress value={goalPct} size={132} thickness={12} from="indigo" to="violet" caption={t('home.goals.avg')} ariaLabel={`${t('home.goals.title')}: ${goalPct}%`} />
                <ul className={css.goalList}>{data.objectives.slice(0, 3).map((o) => (
                  <li key={o.id}><span className={css.goalTitle}>{loc(o.title, lang)}</span><span className={css.goalPct}>{objPct(o)}%</span><StatusChip status={HEALTH_TONE[o.confidence]} label={t(`home.health.${o.confidence}`)} /></li>
                ))}</ul>
              </div>
            )}
          </Card>
        </BentoCell>

        <BentoCell bare>
          <Card className={css.fill ?? ''} padded={false}>
            <CardHeader title={lang === 'zh' ? '自动化' : 'Automations'} actions={<Button variant="ghost" size="sm" iconOnly aria-label={lang === 'zh' ? '查看自动化' : 'Open automations'} icon={<IconArrowRight size={14} />} onClick={() => { openPeek(ROUTES.automations) }} />} />
            {data.automations.length === 0 ? <div className={css.cardPad}><EmptyState compact illustration="automations" title={lang === 'zh' ? '暂无自动化' : 'No automations'} body={lang === 'zh' ? '创建定时任务或触发规则。' : 'Create scheduled or rule automations.'} /></div> : (
              <ul className={css.signals}>{data.automations.slice(0, 4).map((a) => (
                <li key={a.id}><button type="button" onClick={() => { openPeek(ROUTES.automations) }}><span className={css.sigIcon} data-sev={a.enabled ? 'info' : 'watch'}><IconZap size={13} /></span><span className={css.sigMain}><span className={css.sigTitle}>{loc(a.name, lang)}</span><span className={css.sigMeta}>{loc(a.when, lang)}</span></span></button></li>
              ))}</ul>
            )}
          </Card>
        </BentoCell>

        {!blank && (
          <BentoCell span={4} bare>
            <Card padded={false}>
              <CardHeader title={t('home.cost.title')} subtitle={t('home.cost.sub')} actions={<><span className={css.costTotal}>{t('home.cost.total', { v: f.money(Math.round(costTotal)) })}</span><Button variant="ghost" size="sm" onClick={() => { openPeek(ROUTES.dashboards) }}>{t('home.cost.open')}<IconArrowRight size={12} /></Button></>} />
              <div className={css.chartPad}>
                <AreaChart height={200} categories={days} series={[{ id: 'now', label: t('home.cost.this'), data: costNow, color: 'indigo' }, { id: 'prev', label: t('home.cost.prev'), data: costPrev, color: 'slate', dashed: true }]} format={(v) => f.money(Math.round(v))} axisFormat={(v) => f.money(Math.round(v))} legend="top" />
              </div>
            </Card>
          </BentoCell>
        )}
      </BentoGrid>
    </>
  )
  return (
    <div className={cx(pageCss.page, pageCss.wide, css.home)}>
      <div className={css.body}>
        <StateGate isEmpty={noSpace} skeleton={<HomeSkeleton />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
          empty={noSpace ? <EmptyState illustration="tasks" title={t('home.noSpace.title')} body={t('home.noSpace.body')} primary={<Button variant="accent" size="lg" onClick={() => { navigate(ROUTES.newSpace) }}>{t('home.noSpace.cta')}</Button>} /> : content}>
          {content}
        </StateGate>
      </div>
    </div>
  )
}
