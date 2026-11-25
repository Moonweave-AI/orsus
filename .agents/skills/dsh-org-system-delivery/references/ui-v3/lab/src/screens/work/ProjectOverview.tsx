/**
 * Project overview (C2): health, progress, milestones, people and roles (autosave with revision check), plus map,
 * timeline, graph and activity views. Archive has no Remote today (be-gap); it is a soft archive with undo.
 */
import { useEffect, useMemo, useState } from 'react'
import { Avatar, AvatarStack, Button, Card, CardBody, CardHeader, ConflictNotice, EmptyState, IconAlertCircle, IconArchive, IconCheck, IconClose, IconFlag, IconPlus, IconSparkle, ListRow, MemberPicker, Notice, Segmented, Select, SkeletonRows, StatusChip, Tabs, TextArea, TextInput, Timeline, Checkbox, confirm, cx, toast } from '../../ds/index.ts'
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
import { ProjectForceGraph } from './ProjectForceGraph.tsx'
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

const addDaysIso = (n: number): string => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10) }

/** Inline Agent Kickoff Planner: drafts milestones & initial tasks from the project goal and applies them in one click. */
function AgentKickoffPanel({ project, agentId, onClose }: { project: Project; agentId: string; onClose: () => void }) {
  const lang = useLang()
  const f = useFormat()
  const options = usePersonOptions()
  const agent = options.find((o) => o.id === agentId) ?? options.find((o) => o.kind === 'agent')
  const [phase, setPhase] = useState<'drafting' | 'ready'>('drafting')
  const [applying, setApplying] = useState(false)
  const pname = loc(project.name, lang)
  const pgoal = loc(project.goal, lang)

  const draftMilestones = useMemo(() => [
    { id: 'ms-1', title: lang === 'zh' ? `${pname} · 方案与边界确认` : `${pname} · Scope & spec lock`, due: addDaysIso(7) },
    { id: 'ms-2', title: lang === 'zh' ? `${pname} · 核心实现与联调` : `${pname} · Core implementation`, due: addDaysIso(21) },
    { id: 'ms-3', title: lang === 'zh' ? `${pname} · 验收发布与复盘` : `${pname} · QA, launch & retro`, due: addDaysIso(35) },
  ], [pname, lang])

  const draftTasks = useMemo(() => {
    const a1 = agent?.id
    const a2 = options.find((o) => o.kind === 'agent' && o.id !== a1)?.id ?? a1
    return [
      { id: 'tk-1', title: lang === 'zh' ? `梳理「${pname}」需求规格与风险清单` : `Draft spec and risk register for ${pname}`, priority: 'high' as const, due: addDaysIso(5), assigneeId: a1 },
      { id: 'tk-2', title: lang === 'zh' ? `搭建「${pname}」核心原型与验收基准` : `Build core prototype and acceptance checks for ${pname}`, priority: 'high' as const, due: addDaysIso(14), assigneeId: a2 },
      { id: 'tk-3', title: lang === 'zh' ? `完成关键路径测试与边界覆盖` : `Run end-to-end verification and edge-case audit`, priority: 'medium' as const, due: addDaysIso(24), assigneeId: a1 },
      { id: 'tk-4', title: lang === 'zh' ? `准备发布说明与上线监控看板` : `Prepare release notes and launch health dashboard`, priority: 'medium' as const, due: addDaysIso(32), assigneeId: a2 },
    ]
  }, [pname, lang, agent?.id, options])

  const [pickedMs, setPickedMs] = useState<string[]>(() => ['ms-1', 'ms-2', 'ms-3'])
  const [pickedTk, setPickedTk] = useState<string[]>(() => ['tk-1', 'tk-2', 'tk-3', 'tk-4'])

  useEffect(() => {
    const id = window.setTimeout(() => { setPhase('ready') }, 550)
    return () => { window.clearTimeout(id) }
  }, [project.id, agentId])

  const apply = async (): Promise<void> => {
    if (applying) return
    setApplying(true)
    try {
      for (const m of draftMilestones.filter((x) => pickedMs.includes(x.id))) {
        await actions.projectsExt.addMilestone(project.id, m.title, m.due)
      }
      for (const tk of draftTasks.filter((x) => pickedTk.includes(x.id))) {
        await actions.space.saveTask({
          draft: {
            title: tk.title,
            description: pgoal || (lang === 'zh' ? `由 ${agent?.name ?? '智能体'} 根据项目目标自动拆解。` : `Drafted by ${agent?.name ?? 'Agent'} from the project goal.`),
            projectId: project.id,
            priority: tk.priority,
            due: tk.due,
            ...(tk.assigneeId ? { assigneeId: tk.assigneeId } : {}),
          },
        })
      }
      toast({
        title: lang === 'zh'
          ? `已创建 ${pickedMs.length} 个里程碑与 ${pickedTk.length} 项任务`
          : `Added ${pickedMs.length} milestones & ${pickedTk.length} tasks`,
        tone: 'success',
      })
      onClose()
    } catch (e) { reportError(e) } finally { setApplying(false) }
  }

  return (
    <Card style={{ borderLeft: '3px solid var(--dsx-agent-ring)' }}>
      <CardHeader
        leading={agent ? <Avatar kind="agent" name={agent.name} size={28} status={phase === 'drafting' ? 'running' : 'online'} /> : <IconSparkle size={18} />}
        title={lang === 'zh' ? `${agent?.name ?? '智能体'} · 项目里程碑与任务规划` : `${agent?.name ?? 'Agent'} · Project Kickoff Plan`}
        subtitle={phase === 'drafting'
          ? (lang === 'zh' ? '正在分析项目目标并拆解阶段里程碑与可执行任务…' : 'Analyzing project goal to draft milestones and starter tasks…')
          : (lang === 'zh' ? '请勾选要落地的里程碑与首批任务，采纳后将直接写入项目并同步到看板与时间线。' : 'Select the milestones and starter tasks to add directly to this project.')}
        actions={<Button size="sm" variant="ghost" iconOnly icon={<IconClose size={14} />} aria-label={lang === 'zh' ? '关闭规划面板' : 'Dismiss planner'} onClick={onClose} />}
      />
      <CardBody>
        {phase === 'drafting' ? (
          <SkeletonRows rows={3} label={lang === 'zh' ? '正在生成规划…' : 'Drafting plan…'} />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 20 }}>
            <div>
              <h4 style={{ margin: '0 0 8px', font: 'var(--dsx-type-meta-strong)', color: 'var(--dsx-text-2)' }}>
                {lang === 'zh' ? `建议里程碑 (${pickedMs.length}/${draftMilestones.length})` : `Proposed milestones (${pickedMs.length}/${draftMilestones.length})`}
              </h4>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {draftMilestones.map((m) => (
                  <li key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 8, font: 'var(--dsx-type-ui-regular)' }}>
                    <Checkbox checked={pickedMs.includes(m.id)} hideLabel label={m.title} onChange={(on) => { setPickedMs((s) => (on ? [...s, m.id] : s.filter((x) => x !== m.id))) }} />
                    <span style={{ flex: 1 }}>{m.title}</span>
                    <span className={css.muted}>{f.date(m.due, 'monthDay')}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 style={{ margin: '0 0 8px', font: 'var(--dsx-type-meta-strong)', color: 'var(--dsx-text-2)' }}>
                {lang === 'zh' ? `首批可执行任务 (${pickedTk.length}/${draftTasks.length})` : `Starter tasks (${pickedTk.length}/${draftTasks.length})`}
              </h4>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {draftTasks.map((tk) => {
                  const who = options.find((o) => o.id === tk.assigneeId)
                  return (
                    <li key={tk.id} style={{ display: 'flex', alignItems: 'center', gap: 8, font: 'var(--dsx-type-ui-regular)' }}>
                      <Checkbox checked={pickedTk.includes(tk.id)} hideLabel label={tk.title} onChange={(on) => { setPickedTk((s) => (on ? [...s, tk.id] : s.filter((x) => x !== tk.id))) }} />
                      <span style={{ flex: 1 }}>{tk.title}</span>
                      {who && <Avatar kind={who.kind} name={who.name} size={20} />}
                    </li>
                  )
                })}
              </ul>
            </div>
          </div>
        )}
        {phase === 'ready' && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
            <Button size="sm" variant="ghost" onClick={() => { navigate(`/session/new?creator=agent&resident=${agentId}`) }}>
              {lang === 'zh' ? '在 DSH 原生会话中继续协作规划' : 'Continue in native DSH Conversation'}
            </Button>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button size="sm" variant="ghost" onClick={onClose}>{lang === 'zh' ? '暂不采用' : 'Dismiss'}</Button>
              <Button size="sm" variant="accent" icon={<IconCheck size={14} />} loading={applying} disabled={pickedMs.length === 0 && pickedTk.length === 0} onClick={() => { void apply() }}>
                {lang === 'zh' ? '一键采纳到项目' : 'Apply to project'}
              </Button>
            </div>
          </div>
        )}
      </CardBody>
    </Card>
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

/** Graph (graphOverview/Expand/Inspect): Neo4j-style force-directed graph of project, milestones, tasks, people, agents and sessions. */
function Graph({ project, tasks }: { project: Project; tasks: Task[] }) {
  return <ProjectForceGraph project={project} tasks={tasks} />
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
  const planAgent = query.get('planAgent')
  const defaultAgentId = optionsAll.find((o) => o.kind === 'agent')?.id
  return (
    <Page title={loc(project.name, lang)} breadcrumb={[{ label: t('work.tab.projects'), onClick: back }, { label: project.key }]}
      subtitle={<span className={css.sub}><StatusChip status={HEALTH_CHIP[project.health]} label={t(HEALTH_KEY[project.health])} />{project.archivedAt && <StatusChip status="archived" label={t('work.pf.archived')} />}<span>{t('work.project.meta', { open: st.open, done: st.done })}</span></span>}
      tabs={<Tabs value={tab} label={t('work.tab.projects')} onChange={(v) => { setQuery('tab', v === 'overview' ? null : v, { replace: true }) }} items={tabs} />}
      actions={<>
        {defaultAgentId && !project.archivedAt && !planAgent && (
          <Button variant="ghost" icon={<IconSparkle size={14} />} onClick={() => { setQuery('planAgent', defaultAgentId, { replace: true }) }}>
            {lang === 'zh' ? '智能体规划' : 'Plan with agent'}
          </Button>
        )}
        {project.archivedAt ? <Button onClick={() => { void actions.projectsExt.restore(project.id) }}>{t('common.restore')}</Button> : <ActionMenu label={t('common.more')} items={[{ id: 'archive', label: t('work.archive.confirm'), icon: <IconArchive size={14} />, onSelect: () => { void archive() } }]} />}
        <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { navigate(`${ROUTES.work}/new?project=${project.id}`) }}>{t('work.newTask')}</Button>
      </>}>
      <StateGate skeleton={<div className={css.skel} aria-busy="true"><i data-k="band" /><div className={css.skelCols}><div><i /><i /></div><div><i /><i /></div></div></div>} empty={<EmptyState title={t('work.project.missing')} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}>
        {conflict && <ConflictNotice title={t('common.conflictTitle')} body={t('common.conflictBody')} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')} onReload={clearConflict} onKeepMine={() => { const p = conflict; clearConflict(); void save(p, true) }} />}
        {project.archivedAt && <Notice tone="warn" title={t('work.pf.archived')}>{t('work.archive.note')}</Notice>}
        {tab === 'overview' && (
          <div className={css.overview}>
            {planAgent && <AgentKickoffPanel project={project} agentId={planAgent} onClose={() => { setQuery('planAgent', null, { replace: true }) }} />}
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
