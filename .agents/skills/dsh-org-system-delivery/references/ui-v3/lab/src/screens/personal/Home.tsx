/**
 * Home (C3 quick capture): greeting with the localized date, capture field (lands in the Inbox project), needs-you strip,
 * today's plan, agent activity with a running sheen, signals, and a first-run checklist while the Space is new.
 * Zero-value stats are hidden; an empty Space shows helpful first-run content instead.
 */
import { useMemo, useState } from 'react'
import { Avatar, Button, Card, Checkbox, EmptyState, IconArrowRight, IconCheck, IconPlus, IconRadar, IconSparkle, ProgressBar, Skeleton, StatStrip, StatusChip, TextInput, cx, toast, type StatItem } from '../../ds/index.ts'
import { actions, useCurrentSpace, usePeople, useStore } from '../../store/index.ts'
import { formatDate, loc, relativeTime, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate } from '../../app/router.ts'
import { clearForcedState, useScreenState } from '../../app/screenState.tsx'
import { openPalette } from '../../app/chrome.ts'
import { ROUTES } from '../../app/routes.ts'
import { KIND_ICON, effectiveState } from './model.ts'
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
    const stories = blank ? [] : c.stories.filter((x) => x.spaceId === spaceId && !x.deletedAt).sort((a, b) => b.relevance - a.relevance)
    const newStories = stories.filter((x) => now - x.at < 3 * 86400_000).length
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
    return { needs, brief, todayBlocks, proposals, dueTasks, agents, running, stories, newStories, done, checklist, tasks, today }
  }, [c, activity, meId, spaceId, blank])
}

function Section({ title, action, children, className }: { title: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return <section className={cx(css.section, className)}><header className={css.sectionHead}><h2>{title}</h2>{action}</header>{children}</section>
}

function HomeSkeleton() {
  return (
    <div className={css.cols} aria-busy="true">
      <div className={css.col}><Skeleton height={44} radius={12} /><Skeleton height={120} radius={12} /><Skeleton height={200} radius={12} /></div>
      <div className={css.col}><Skeleton height={160} radius={12} /><Skeleton height={140} radius={12} /></div>
    </div>
  )
}

const CHECK_ROUTES = { invite: ROUTES.members, folder: ROUTES.settings, project: ROUTES.work + '/project/new', agent: ROUTES.workforce } as const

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
            {!s.done && <Button size="sm" onClick={() => { if (s.id === 'task') onCapture(); else navigate(CHECK_ROUTES[s.id]) }}>{t('home.check.start')}</Button>}
          </li>
        ))}
      </ul>
    </Card>
  )
}

export function HomeScreen() {
  const t = useT()
  const lang = useLang()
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
      toast({ title: t('home.captured', { key: task.key }), body: title, tone: 'success', durationMs: 8000, action: { label: t('home.captureOpen'), onClick: () => { navigate(`/work/task/${task.id}`) } } })
    } catch (e) {
      toast({ title: t('home.captureFailed'), tone: 'danger', action: { label: t('inbox.retry'), onClick: () => { void capture() } } })
      void e
    } finally { setBusy(false) }
  }
  const markDone = async (id: string, key: string): Promise<void> => {
    try { await actions.space.transitionTask(id, 'done'); toast({ title: t('home.today.done', { key }), tone: 'success' }) } catch (e) { toast({ title: t('home.captureFailed'), tone: 'danger' }); void e }
  }
  const dismiss = (): void => { setDismissed(true); try { localStorage.setItem('cl-v3-home-checklist', '1') } catch (e) { void e /* storage unavailable: dismissal lasts for the session */ } }

  const stats: StatItem[] = [
    { label: t('home.stat.needs'), value: data.needs.length },
    { label: t('home.stat.due'), value: data.dueTasks.length + data.todayBlocks.filter((b) => b.kind === 'task').length },
    { label: t('home.stat.running'), value: data.running.length },
    { label: t('home.stat.signals'), value: data.newStories },
  ].filter((s) => (s.value as number) > 0)
  const checkDone = Object.values(data.checklist).every(Boolean)
  const showChecklist = !dismissed && !checkDone
  const noSpace = !space && state !== 'loading'

  const captureBar = (
    <form className={css.capture} onSubmit={(e) => { e.preventDefault(); void capture() }} role="search" aria-label={t('home.capture')}>
      <TextInput block icon={<IconPlus size={14} />} value={text} placeholder={t('home.capturePlaceholder')} aria-label={t('home.capture')} invalid={hint != null} onChange={(e) => { setText(e.target.value); setHint(undefined) }} />
      <Button type="submit" variant="accent" loading={busy}>{t('home.captureAdd')}</Button>
      <Button type="button" variant="secondary" icon={<IconSparkle size={14} />} onClick={() => { openPalette('ask') }} aria-label={t('home.askHint')}><span className={css.askLabel}>{t('home.ask')}</span></Button>
      {hint && <p className={css.hint} role="alert">{hint}</p>}
    </form>
  )

  const planRows = [
    ...data.todayBlocks.map((b) => ({ id: b.id, time: `${formatDate(b.start, 'time')}–${formatDate(b.end, 'time')}`, title: loc(b.title, lang), kind: b.kind, taskId: b.taskId, overdue: false })),
    ...data.dueTasks.map((x) => ({ id: x.id, time: x.due != null && x.due < data.today ? t('home.today.overdue') : t('home.today.allDay'), title: loc(x.title, lang), kind: 'task' as const, taskId: x.id, overdue: x.due != null && x.due < data.today })),
  ]

  const content = (
    <>
        {captureBar}
        {stats.length > 0 && <StatStrip items={stats} />}
        {showChecklist && <Checklist data={data.checklist} space={spaceName} onDismiss={dismiss} onCapture={() => { document.querySelector<HTMLInputElement>('form[role=search] input')?.focus() }} />}
        {blank && <p className={css.firstBody}>{t('home.first.body')}</p>}
        <div className={css.cols}>
          <div className={css.col}>
            <Section title={t('home.needs.title')} action={data.needs.length > 0 ? <Button variant="ghost" size="sm" onClick={() => { navigate(ROUTES.inbox) }}>{t('home.needs.all')}<IconArrowRight size={12} /></Button> : undefined}>
              {data.needs.length === 0 ? (
                <p className={css.calm}><IconCheck size={14} />{t('home.needs.clear')}<span>{t('home.needs.clearBody')}</span></p>
              ) : (
                <>
                  <ul className={css.needs}>
                    {data.needs.slice(0, 3).map((i) => {
                      const f = who(i.fromId)
                      const Icon = KIND_ICON[i.kind]
                      return (
                        <li key={i.id}>
                          <button type="button" className={css.needRow} onClick={() => { navigate(`/inbox/${i.id}`) }}>
                            <span className={css.needIcon}><Icon size={14} /></span>
                            <span className={css.needMain}><span className={css.needTitle}>{loc(i.title, lang)}</span><span className={css.needSub}>{t('home.needs.waiting', { when: relativeTime(i.createdAt) })}</span></span>
                            {f && <Avatar kind={f.kind} name={loc(f.name, lang)} size={24} />}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                  {data.needs.length > 3 && <p className={css.more}>{t('home.needs.more', { n: data.needs.length - 3 })}</p>}
                </>
              )}
            </Section>
            <Section title={t('home.today.title')} action={<Button variant="ghost" size="sm" onClick={() => { navigate(ROUTES.planner) }}>{t('home.today.openPlanner')}<IconArrowRight size={12} /></Button>}>
              {data.brief && <button type="button" className={css.brief} onClick={() => { navigate(`/inbox/${data.brief?.id ?? ''}`) }}><IconSparkle size={14} /><span><strong>{t('home.brief')}</strong> {loc(data.brief.summary, lang)}</span></button>}
              {planRows.length === 0 ? <EmptyState compact title={t('home.today.empty')} body={t('home.today.emptyBody')} /> : (
                <ul className={css.plan}>
                  {planRows.map((r) => (
                    <li key={r.id} data-overdue={r.overdue || undefined}>
                      {r.kind === 'task' && r.taskId ? <Checkbox checked={false} hideLabel label={t('home.today.markDone')} onChange={() => { void markDone(r.taskId ?? '', data.tasks.find((x) => x.id === r.taskId)?.key ?? '') }} /> : <span className={css.dot} data-kind={r.kind} aria-hidden="true" />}
                      <span className={css.time}>{r.time}</span>
                      <button type="button" className={css.planTitle} onClick={() => { navigate(r.taskId ? `/work/task/${r.taskId}` : ROUTES.planner) }}>{r.title}</button>
                    </li>
                  ))}
                </ul>
              )}
              {data.proposals > 0 && <button type="button" className={css.proposal} onClick={() => { navigate(ROUTES.planner) }}><IconSparkle size={14} />{t('home.today.proposals', { n: data.proposals })}</button>}
            </Section>
          </div>
          <div className={css.col}>
            <Section title={t('home.agents.title')}>
              {data.agents.length === 0 ? <EmptyState compact title={t('home.agents.empty')} body={t('home.agents.emptyBody')} /> : (
                <ul className={css.agents}>
                  {data.agents.slice(0, 5).map((a) => {
                    const task = data.running.find((x) => x.assigneeId === a.id)
                    const step = task?.run ? Math.min(task.run.step + 1, task.run.steps.length) : 0
                    return (
                      <li key={a.id} className={css.agent} data-running={task ? '' : undefined}>
                        <Avatar kind="agent" name={loc(a.name, lang)} size={28} status={task ? 'running' : undefined} />
                        <span className={css.agentMain}>
                          <span className={css.agentName}>{loc(a.name, lang)}{a.state === 'probation' && <StatusChip status="probation" label={t('home.agents.probation')} />}</span>
                          {task && task.run ? (
                            <button type="button" className={css.agentTask} onClick={() => { navigate(`/work/task/${task.id}`) }}>{loc(task.title, lang)}<span className={css.sheen} aria-label={t('home.a11y.running')} /><span className={css.step}>{t('home.agents.step', { n: step, total: task.run.steps.length })}</span></button>
                          ) : <span className={css.agentIdle}>{t('home.agents.idle')}</span>}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
              {data.done.length > 0 && (
                <div className={css.recent}>
                  <h3>{t('home.agents.recent')}</h3>
                  <ul>{data.done.map((d) => { const f = who(d.actorId); return <li key={d.id}>{f && <Avatar kind={f.kind} name={loc(f.name, lang)} size={20} />}<span>{loc(d.title, lang)}</span><span className={css.when}>{relativeTime(d.at)}</span></li> })}</ul>
                </div>
              )}
            </Section>
            <Section title={t('home.signals.title')} action={<Button variant="ghost" size="sm" onClick={() => { navigate(ROUTES.signals) }}>{t('home.signals.all')}<IconArrowRight size={12} /></Button>}>
              {data.stories.length === 0 ? <EmptyState compact icon={<IconRadar size={20} />} title={t('home.signals.empty')} body={t('home.signals.emptyBody')} /> : (
                <ul className={css.signals}>{data.stories.slice(0, 3).map((s) => (
                  <li key={s.id}><button type="button" onClick={() => { navigate(ROUTES.signals) }}><span className={css.sigTitle}>{loc(s.title, lang)}</span><span className={css.sigMeta}>{s.source} · {t('home.signals.relevance', { n: s.relevance })}</span></button></li>
                ))}</ul>
              )}
            </Section>
          </div>
        </div>
    </>
  )
  return (
    <Page title={noSpace ? t('home.title') : greeting} subtitle={formatDate(Date.now(), 'long')} width="wide">
      <StateGate isEmpty={noSpace} skeleton={<HomeSkeleton />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        empty={noSpace ? <EmptyState icon={<IconSparkle size={20} />} title={t('home.noSpace.title')} body={t('home.noSpace.body')} primary={<Button variant="accent" onClick={() => { navigate(ROUTES.newSpace) }}>{t('home.noSpace.cta')}</Button>} /> : content}>
        {content}
      </StateGate>
    </Page>
  )
}
