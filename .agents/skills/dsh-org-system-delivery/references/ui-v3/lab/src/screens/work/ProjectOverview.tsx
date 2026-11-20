/**
 * Project overview (C2): health, progress, milestones, people and roles (autosave with revision check), plus map,
 * timeline, graph and activity views. Archive has no Remote today (be-gap); it is a soft archive with undo.
 */
import { useEffect, useMemo, useState } from 'react'
import { Avatar, AvatarStack, Button, Card, CardBody, CardHeader, ConflictNotice, EmptyState, IconAlertCircle, IconArchive, IconCheck, IconClose, IconFlag, IconPlus, ListRow, MemberPicker, Notice, Segmented, Select, StatusChip, Tabs, TextArea, TextInput, Timeline, Checkbox, confirm, cx } from '../../ds/index.ts'
import { AreaChart, BarList, RadialProgress } from '../../ds/charts/index.ts'
import { actions, isRemoteError, useStore, type Project, type Task } from '../../store/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { clearForcedState } from '../../app/screenState.tsx'
import { toastUndo } from '../../app/undo.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { CHIP, HEALTH_CHIP, HEALTH_KEY, burnUp, catVars, effStatus, isOpen, projectStats, reportError, useProjectCat, usePersonName, usePersonOptions } from './model.ts'
import { ActionMenu } from './ActionMenu.tsx'
import { TimelineView } from './TimelineView.tsx'
import './i18n2.ts'
import './i18n3.ts'
import css from './projects.module.css'

const HEALTH_COLOR = { 'on-track': 'emerald', 'at-risk': 'amber', 'off-track': 'rose' } as const
type Tab = 'overview' | 'map' | 'timeline' | 'graph' | 'activity'
type Patch = Parameters<typeof actions.projectsExt.update>[1]

function useProjectSave(project: Project) {
  const [saved, setSaved] = useState(false)
  const [conflict, setConflict] = useState<Patch | null>(null)
  const save = async (patch: Patch, force = false): Promise<boolean> => {
    try {
      await actions.projectsExt.update(project.id, patch, force ? undefined : project.revision)
      setSaved(true); setTimeout(() => { setSaved(false) }, 1400)
      return true
    } catch (e) {
      if (isRemoteError(e) && e.kind === 'conflict') setConflict(patch)
      else reportError(e, () => { void save(patch) })
      return false
    }
  }
  return { save, saved, conflict, clearConflict: () => { setConflict(null) } }
}

function People({ project, save }: { project: Project; save: (p: Patch) => Promise<boolean> }) {
  const t = useT()
  const lang = useLang()
  const options = usePersonOptions()
  const [add, setAdd] = useState('')
  const rows = [project.ownerId, ...project.memberIds.filter((m) => m !== project.ownerId)]
  const by = (id: string) => options.find((o) => o.id === id)
  return (
    <div className={css.people}>
      <ul className={css.peopleList}>
        {rows.map((id) => {
          const o = by(id)
          if (!o) return null
          const isOwner = id === project.ownerId
          const role = isOwner ? 'owner' : (project.roles?.[id] ?? 'editor')
          return (
            <li key={id}>
              <Avatar kind={o.kind} name={o.name} size={28} />
              <span className={css.pName}><strong>{o.name}</strong><span className={css.muted}>{o.role}</span></span>
              {isOwner ? <span className={css.ownerTag}>{t('work.role.owner')}</span> : (
                <>
                  <Select aria-label={t('work.role.of', { name: o.name })} value={role} onChange={(v) => { void save({ roles: { ...(project.roles ?? {}), [id]: v as 'editor' | 'viewer' } }) }} options={[{ value: 'editor', label: t('work.role.editor') }, { value: 'viewer', label: t('work.role.viewer') }]} />
                  <Button size="sm" variant="ghost" iconOnly icon={<IconClose size={14} />} aria-label={t('work.people.remove', { name: o.name })} onClick={() => { const roles = { ...(project.roles ?? {}) }; delete roles[id]; void save({ memberIds: project.memberIds.filter((m) => m !== id), roles }) }} />
                </>
              )}
            </li>
          )
        })}
      </ul>
      <MemberPicker people={options.filter((o) => !rows.includes(o.id))} value={add} placeholder={t('work.people.add')} aria-label={t('work.people.add')} onChange={(v) => { setAdd(''); if (v) void save({ memberIds: [...project.memberIds, v] }) }} />
      <p className={css.muted}>{t('work.people.note', { n: rows.length })}</p>
      <span hidden>{lang}</span>
    </div>
  )
}

function Milestones({ project }: { project: Project }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const [title, setTitle] = useState('')
  const [due, setDue] = useState(() => { const d = new Date(); d.setDate(d.getDate() + 14); return d.toISOString().slice(0, 10) })
  const sorted = [...project.milestones].sort((a, b) => a.due.localeCompare(b.due))
  const add = async (): Promise<void> => { if (!title.trim()) return; try { await actions.projectsExt.addMilestone(project.id, title.trim(), due); setTitle('') } catch (e) { reportError(e) } }
  const today = new Date().toISOString().slice(0, 10)
  return (
    <div>
      {sorted.length === 0 && <p className={css.muted}>{t('work.ms.empty')}</p>}
      <ul className={css.ms}>
        {sorted.map((m, i) => {
          const late = !m.done && m.due < today
          const next = !m.done && sorted.findIndex((x) => !x.done) === i
          return (
            <li key={m.id} data-done={m.done || undefined} data-next={next || undefined} data-late={late || undefined}>
              <Checkbox checked={m.done} hideLabel label={loc(m.title, lang)} onChange={() => { void actions.projectsExt.toggleMilestone(project.id, m.id).catch((e: unknown) => { reportError(e) }) }} />
              <span className={css.msTitle}>{loc(m.title, lang)}</span>
              {next && <span className={css.msNext}>{t('work.ms.next')}</span>}
              <span className={cx(css.msDate, late && css.late)}>{f.date(m.due, 'monthDay')}</span>
            </li>
          )
        })}
      </ul>
      <form className={css.addMs} onSubmit={(e) => { e.preventDefault(); void add() }}>
        <TextInput value={title} onChange={(e) => { setTitle(e.target.value) }} placeholder={t('work.ms.add')} aria-label={t('work.ms.add')} />
        <Select aria-label={t('work.ms.due')} value={due} onChange={setDue} options={[7, 14, 30, 60].map((n) => { const d = new Date(); d.setDate(d.getDate() + n); const v = d.toISOString().slice(0, 10); return { value: v, label: `${t('work.due.days', { n })} · ${f.date(v, 'monthDay')}` } })} />
        <Button type="submit" size="sm" disabled={!title.trim()}>{t('common.add')}</Button>
      </form>
    </div>
  )
}

function MapView({ project, tasks }: { project: Project; tasks: Task[] }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const sorted = [...project.milestones].sort((a, b) => a.due.localeCompare(b.due))
  const lanes = sorted.map((m, i) => ({ m, items: tasks.filter((x) => x.due && x.due <= m.due && (i === 0 || x.due > (sorted[i - 1] as { due: string }).due)) }))
  const rest = tasks.filter((x) => !lanes.some((l) => l.items.includes(x)))
  const lane = (title: string, meta: string, items: Task[], done?: boolean) => (
    <section className={css.lane} data-done={done || undefined}>
      <header><h3>{title}</h3><span className={css.muted}>{meta}</span><span className={css.laneCount}>{items.filter((x) => effStatus(x) === 'done').length}/{items.length}</span></header>
      <div className={css.laneItems}>{items.length === 0 ? <span className={css.muted}>{t('work.map.none')}</span> : items.map((x) => <button key={x.id} type="button" data-status={effStatus(x)} onClick={() => { navigate(`${ROUTES.work}/task/${x.id}`) }}><code>{x.key}</code>{loc(x.title, lang)}</button>)}</div>
    </section>
  )
  return <div className={css.map}>{lanes.map((l) => <div key={l.m.id}>{lane(loc(l.m.title, lang), f.date(l.m.due, 'monthDay'), l.items, l.m.done)}</div>)}{rest.length > 0 && lane(t('work.map.later'), '', rest)}</div>
}

/** Graph (graphOverview/Expand/Inspect): milestones, tasks and people as linked nodes; select a node to inspect it. */
function Graph({ project, tasks }: { project: Project; tasks: Task[] }) {
  const t = useT()
  const lang = useLang()
  const options = usePersonOptions()
  const [expanded, setExpanded] = useState(false)
  const [sel, setSel] = useState<string | null>(null)
  const open = tasks.filter(isOpen)
  const shownTasks = (expanded ? tasks : open).slice(0, expanded ? 40 : 10)
  const people = [project.ownerId, ...project.memberIds.filter((m) => m !== project.ownerId)].map((id) => options.find((o) => o.id === id)).filter((x): x is NonNullable<typeof x> => !!x)
  const ms = [...project.milestones].sort((a, b) => a.due.localeCompare(b.due))
  const H = Math.max(shownTasks.length, people.length, ms.length) * 44 + 40
  const y = (i: number, n: number) => (n <= 1 ? H / 2 : 28 + (i * (H - 56)) / (n - 1))
  const X = { ms: 90, task: 360, who: 630 }
  const nodes = {
    ms: ms.map((m, i) => ({ id: 'm:' + m.id, x: X.ms, y: y(i, ms.length), label: loc(m.title, lang), kind: 'ms' as const })),
    task: shownTasks.map((x, i) => ({ id: 't:' + x.id, x: X.task, y: y(i, shownTasks.length), label: x.key, kind: 'task' as const, task: x })),
    who: people.map((p, i) => ({ id: 'p:' + p.id, x: X.who, y: y(i, people.length), label: p.name, kind: p.kind })),
  }
  const pos = new Map([...nodes.ms, ...nodes.task, ...nodes.who].map((n) => [n.id, n]))
  const edges: [string, string][] = []
  for (const n of nodes.task) {
    if (n.task.assigneeId && pos.has('p:' + n.task.assigneeId)) edges.push([n.id, 'p:' + n.task.assigneeId])
    const m = ms.find((x) => n.task.due && n.task.due <= x.due)
    if (m) edges.push(['m:' + m.id, n.id])
  }
  const picked = sel ? pos.get(sel) : undefined
  const linked = sel ? new Set(edges.filter((e) => e.includes(sel)).flat()) : null
  return (
    <div className={css.graph}>
      <div className={css.graphBar}><span className={css.muted}>{t('work.graph.count', { tasks: shownTasks.length, people: people.length })}</span><Button size="sm" onClick={() => { setExpanded(!expanded) }}>{expanded ? t('work.graph.collapse') : t('work.graph.expand', { n: tasks.length })}</Button></div>
      <div className={css.graphScroll}>
        <svg viewBox={`0 0 720 ${H}`} role="img" aria-label={t('work.tab.graph')} className={css.svg}>
          {edges.map(([a, b], i) => { const p = pos.get(a), q = pos.get(b); if (!p || !q) return null; const hot = sel && (a === sel || b === sel); return <path key={i} d={`M${p.x} ${p.y} C${(p.x + q.x) / 2} ${p.y} ${(p.x + q.x) / 2} ${q.y} ${q.x} ${q.y}`} className={css.edge} data-hot={hot || undefined} data-dim={sel && !hot ? '' : undefined} />})}
          {[...nodes.ms, ...nodes.task, ...nodes.who].map((n) => (
            <g key={n.id} className={css.node} data-kind={n.kind} data-sel={sel === n.id || undefined} data-dim={linked && sel !== n.id && !linked.has(n.id) ? '' : undefined} transform={`translate(${n.x} ${n.y})`} tabIndex={0} role="button" aria-label={n.label} onClick={() => { setSel(sel === n.id ? null : n.id) }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(sel === n.id ? null : n.id) } }}>
              {n.kind === 'ms' ? <rect x={-70} y={-14} width={140} height={28} rx={8} /> : n.kind === 'task' ? <rect x={-34} y={-14} width={68} height={28} rx={6} /> : n.kind === 'agent' ? <rect x={-70} y={-14} width={140} height={28} rx={6} /> : <rect x={-70} y={-14} width={140} height={28} rx={14} />}
              <text textAnchor="middle" y={4}>{n.label.length > 16 ? n.label.slice(0, 15) + '…' : n.label}</text>
            </g>
          ))}
        </svg>
      </div>
      {picked && picked.kind === 'task' && 'task' in picked ? (
        <aside className={css.inspect} aria-live="polite"><strong>{loc(picked.task.title, lang)}</strong><StatusChip status={CHIP[effStatus(picked.task)]} label={t(`common.status_${effStatus(picked.task)}`)} /><Button size="sm" onClick={() => { navigate(`${ROUTES.work}/task/${picked.task.id}`) }}>{t('common.open')}</Button></aside>
      ) : picked ? <aside className={css.inspect} aria-live="polite"><strong>{picked.label}</strong><span className={css.muted}>{t('work.graph.links', { n: edges.filter((e) => e.includes(picked.id)).length })}</span></aside> : <p className={css.muted}>{t('work.graph.hint')}</p>}
    </div>
  )
}

function Activity({ project, tasks }: { project: Project; tasks: Task[] }) {
  const t = useT()
  const lang = useLang()
  const name = usePersonName()
  const activity = useStore((s) => s.activity)
  const ids = useMemo(() => new Set([project.id, ...tasks.map((x) => x.id)]), [project, tasks])
  const items = activity.filter((a) => ids.has(a.entityId)).slice(0, 30)
  if (items.length === 0) return <EmptyState compact title={t('work.activity.empty')} />
  return <Timeline items={items.map((a) => ({ id: a.id, status: 'done' as const, title: <span><strong>{name(a.actorId)}</strong> {t('work.verb.' + (['created', 'updated', 'completed', 'commented', 'deleted', 'restored', 'archived', 'ran', 'planned', 'cancelled', 'reopened', 'stopped', 'enabled', 'paused'].includes(a.verb) ? a.verb : 'updated'))} {loc(a.title, lang)}</span>, meta: relativeTime(a.at), ...(a.summary ? { body: loc(a.summary, lang) } : {}) }))} />
}

export function ProjectOverview({ params, query }: ScreenProps) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const id = params['id'] ?? ''
  const project = useStore((s) => s.c.projects.find((p) => p.id === id))
  const allTasks = useStore((s) => s.c.tasks)
  const tab = (query.get('tab') ?? 'overview') as Tab
  const tasks = useMemo(() => allTasks.filter((x) => x.projectId === id && !x.deletedAt), [allTasks, id])
  const { save, saved, conflict, clearConflict } = useProjectSave(project ?? ({ id, revision: 0 } as Project))
  const [goal, setGoal] = useState('')
  const [name, setName] = useState('')
  useEffect(() => { if (project) { setGoal(loc(project.goal, lang)); setName(loc(project.name, lang)) } }, [project?.revision, project?.id, lang])
  const st = useMemo(() => projectStats(tasks), [tasks])
  const back = (): void => { navigate(ROUTES.work + '/projects') }
  const cat = useProjectCat()
  const burn = useMemo(() => burnUp(tasks), [tasks])
  const optionsAll = usePersonOptions()
  const peopleRows = [project?.ownerId ?? '', ...(project?.memberIds ?? []).filter((m) => m !== project?.ownerId)].map((pid) => optionsAll.find((o) => o.id === pid)).filter((x): x is NonNullable<typeof x> => !!x)
  const load = peopleRows.map((o) => ({ id: o.id, label: o.name, value: tasks.filter((x) => x.assigneeId === o.id && isOpen(x)).length, hint: o.role, leading: <Avatar kind={o.kind} name={o.name} size={20} /> })).filter((r) => r.value > 0)
  if (!project) return <Page title={t('work.title')} breadcrumb={[{ label: t('work.tab.projects'), onClick: back }, { label: t('work.project.missing') }]}><EmptyState icon={<IconAlertCircle size={20} />} title={t('work.project.missing')} body={t('work.project.missingBody')} primary={<Button onClick={back}>{t('work.backToProjects')}</Button>} /></Page>
  const archive = async (): Promise<void> => {
    const ok = await confirm({ title: t('work.archive.title'), body: t('work.archive.body', { name: loc(project.name, lang) }), confirmLabel: t('work.archive.confirm') })
    if (!ok) return
    try { const { undoToken } = await actions.projectsExt.archive(project.id); back(); toastUndo(t('work.archive.done', { name: loc(project.name, lang) }), undoToken) } catch (e) { reportError(e) }
  }
  const dueNext = project.milestones.filter((m) => !m.done).sort((a, b) => a.due.localeCompare(b.due))[0]
  const tabs: { value: Tab; label: string; count?: number }[] = [{ value: 'overview', label: t('work.tab.overview') }, { value: 'map', label: t('work.tab.map') }, { value: 'timeline', label: t('work.tab.timeline') }, { value: 'graph', label: t('work.tab.graph') }, { value: 'activity', label: t('work.tab.activity') }]
  return (
    <Page title={loc(project.name, lang)} breadcrumb={[{ label: t('work.tab.projects'), onClick: back }, { label: project.key }]}
      subtitle={<span className={css.sub}><StatusChip status={HEALTH_CHIP[project.health]} label={t(HEALTH_KEY[project.health])} />{project.archivedAt && <StatusChip status="archived" label={t('work.pf.archived')} />}<span>{t('work.project.meta', { open: st.open, done: st.done })}</span></span>}
      tabs={<Tabs value={tab} label={t('work.tab.projects')} onChange={(v) => { setQuery('tab', v === 'overview' ? null : v, { replace: true }) }} items={tabs} />}
      actions={<>
        {project.archivedAt ? <Button onClick={() => { void actions.projectsExt.restore(project.id) }}>{t('common.restore')}</Button> : <ActionMenu label={t('common.more')} items={[{ id: 'archive', label: t('work.archive.confirm'), icon: <IconArchive size={14} />, onSelect: () => { void archive() } }]} />}
        <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(`${ROUTES.work}/new?project=${project.id}`) }}>{t('work.newTask')}</Button>
      </>}>
      <StateGate skeleton={<div className={css.skel} aria-busy="true"><i data-k="band" /><div className={css.skelCols}><div><i /><i /></div><div><i /><i /></div></div></div>} empty={<EmptyState title={t('work.project.missing')} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}>
        {conflict && <ConflictNotice title={t('common.conflictTitle')} body={t('common.conflictBody')} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')} onReload={clearConflict} onKeepMine={() => { const p = conflict; clearConflict(); void save(p, true) }} />}
        {project.archivedAt && <Notice tone="warn" title={t('work.pf.archived')}>{t('work.archive.note')}</Notice>}
        {tab === 'overview' && (
          <div className={css.overview}>
            <Card className={css.band} style={catVars(cat(project.id))}>
              <div className={css.bandRing}><RadialProgress value={st.progress} size={104} thickness={10} from={HEALTH_COLOR[project.health]} to={HEALTH_COLOR[project.health]} caption={t('work.progress')} ariaLabel={t('work.progress')} /></div>
              <div className={css.bandMain}>
                <p className={css.bandGoal}>{loc(project.goal, lang) || t('work.project.goalHelp')}</p>
                <div className={css.bandMeta}>
                  <Segmented value={project.health} label={t('work.health')} onChange={(v) => { void save({ health: v }) }} options={(['on-track', 'at-risk', 'off-track'] as const).map((h) => ({ value: h, label: t(HEALTH_KEY[h]) }))} />
                  <span className={css.bandPeople}><AvatarStack people={peopleRows.map((o) => ({ kind: o.kind, name: o.name }))} size={28} max={5} /><span className={css.muted}>{t('work.band.people', { n: peopleRows.length })}</span></span>
                  {dueNext && <span className={css.bandChip}><IconFlag size={12} />{t('work.nextMs', { title: loc(dueNext.title, lang), when: f.date(dueNext.due, 'monthDay') })}</span>}
                </div>
              </div>
              <dl className={css.bandStats}>
                <div><dt>{t('work.stat.openTasks')}</dt><dd>{f.num(st.open)}</dd></div>
                <div><dt>{t('work.stat.inReview')}</dt><dd>{f.num(st.review)}</dd></div>
                <div data-bad={st.overdue > 0 || undefined}><dt>{t('work.stat.overdueTasks')}</dt><dd>{f.num(st.overdue)}</dd></div>
                <div><dt>{t('work.stat.doneTasks')}</dt><dd>{f.num(st.done)}</dd></div>
              </dl>
            </Card>
            <div className={css.cols}>
              <div className={css.col}>
                <Card>
                  <CardHeader title={t('work.burn.title')} subtitle={t('work.burn.sub')} />
                  <CardBody>{tasks.length === 0 ? <p className={css.muted}>{t('work.noOpen')}</p> : <AreaChart height={190} categories={burn.labels.map((d) => f.date(d, 'monthDay'))} series={[{ id: 'scope', label: t('work.burn.scope'), data: burn.scope, color: 'slate', dashed: true }, { id: 'done', label: t('work.burn.done'), data: burn.done, color: cat(project.id) }]} ariaLabel={t('work.burn.title')} />}</CardBody>
                </Card>
                <Card>
                  <CardHeader title={t('work.milestones')} subtitle={dueNext ? t('work.nextMs', { title: loc(dueNext.title, lang), when: f.date(dueNext.due, 'monthDay') }) : undefined} />
                  <CardBody><Milestones project={project} /></CardBody>
                </Card>
                <Card>
                  <CardHeader title={t('work.tab.tasks')} subtitle={t('work.project.meta', { open: st.open, done: st.done })} actions={<Button size="sm" variant="ghost" onClick={() => { navigate(`${ROUTES.work}?project=${project.id}`) }}>{t('work.viewAll')}</Button>} />
                  <CardBody flush>
                    <div className={css.taskRows}>{tasks.filter(isOpen).slice(0, 6).map((x) => <ListRow key={x.id} onClick={() => { navigate(`${ROUTES.work}/task/${x.id}`) }} leading={<StatusChip status={CHIP[effStatus(x)]} label={t(`common.status_${effStatus(x)}`)} />} title={loc(x.title, lang)} subtitle={x.key} />)}{st.open === 0 && <p className={css.muted}>{t('work.noOpen')}</p>}</div>
                  </CardBody>
                </Card>
              </div>
              <div className={css.col}>
                <Card>
                  <CardHeader title={t('work.wl.title')} subtitle={t('work.wl.sub')} />
                  <CardBody>{load.length === 0 ? <p className={css.muted}>{t('work.noOpen')}</p> : <BarList items={load} limit={6} color={cat(project.id)} format={(v) => t('work.wl.n', { n: v })} onItemClick={(i) => { navigate(`${ROUTES.work}?project=${project.id}&assignee=${i.id}`) }} />}</CardBody>
                </Card>
                <Card>
                  <CardHeader title={t('work.people')} />
                  <CardBody><People project={project} save={save} /></CardBody>
                </Card>
                <Card>
                  <CardHeader title={t('work.project.nameGoal')} />
                  <CardBody>
                    <TextInput aria-label={t('work.project.name')} value={name} onChange={(e) => { setName(e.target.value) }} onBlur={() => { if (name.trim() && name !== loc(project.name, lang)) void save({ name: name.trim() }); else setName(loc(project.name, lang)) }} />
                    <TextArea className={css.gap} rows={3} aria-label={t('work.project.goal')} value={goal} placeholder={t('work.project.goalHelp')} onChange={(e) => { setGoal(e.target.value) }} onBlur={() => { if (goal !== loc(project.goal, lang)) void save({ goal }) }} />
                    <p className={css.saveLine} role="status" aria-live="polite">{saved ? <><IconCheck size={12} />{t('work.savedField')}</> : <span className={css.muted}>{t('work.project.autosave')}</span>}</p>
                  </CardBody>
                </Card>
              </div>
            </div>
          </div>
        )}
        {tab === 'map' && <MapView project={project} tasks={tasks} />}
        {tab === 'timeline' && <TimelineView tasks={tasks} milestones={project.milestones} groupBy="none" />}
        {tab === 'graph' && <Graph project={project} tasks={tasks} />}
        {tab === 'activity' && <Activity project={project} tasks={tasks} />}
      </StateGate>
    </Page>
  )
}
