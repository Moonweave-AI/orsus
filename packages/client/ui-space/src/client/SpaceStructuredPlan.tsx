/** Formal plan editing and current milestone acceptance. */
import { useRef, useState } from 'react'
import { Button, Input, Modal, StateDot, Tooltip, IconCloseOutlineRegular, IconPlusOutlineRegular,
  IconChevronDownOutlineRegular, IconTrashOutlineRegular, IconDeliverDocRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import { randomUUID } from '@moonweaveai/cantilune-util-crypto'
import type { PlanApplyRequest, ProjectOverview, StructuredPlan, StructuredPlanState } from '@moonweaveai/cantilune-space/types'
import type { SpaceInjected } from './index.ts'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import { SpaceTaskDraftKickoff, SpaceTaskDraftReview } from './SpaceTaskPlanning.tsx'
import css from './SpaceTeamWorkbench.module.css'
import editorCss from './SpaceStructuredPlan.module.css'

type PlanProps = Pick<SpaceInjected, 't' | 'actions'> & {
  readonly ownerPageId: string
  readonly defaultGoal: string
  readonly state: StructuredPlanState | undefined
  readonly editable: boolean
  readonly compact?: boolean
  readonly taskPlan?: boolean
  readonly taskPlanner?: {
    readonly plannerId: string
    readonly start: NonNullable<SpaceInjected['startTaskPlanning']>
    readonly openSession: SpaceInjected['openSession']
  }
  readonly overview?: Pick<ProjectOverview, 'phases' | 'milestones' | 'progress'>
  readonly tasks?: readonly { readonly id: string; readonly title: string }[]
}
const lines = (text: string): string[] => text.split('\n').map(line => line.trim()).filter(Boolean)

/**
 * Show accepted milestones separately from project health and execution output.
 * @param props - authorized immutable plan versions and explicit lifecycle commands.
 * @returns plan progress, draft editor, activation, and acceptance controls.
 */
export function SpaceStructuredPlan(props: PlanProps) {
  const { ownerPageId, defaultGoal, state, editable, overview, compact = false, taskPlan = false, taskPlanner, t, actions } = props
  const active = state?.versions.find(version => version.version === state.activeVersion)
  const draft = state?.versions.find(version => version.version === state.draftVersion)
  const agentDraft = taskPlan && draft?.source === 'task_agent' ? draft : undefined
  const taskSteps = taskPlan && active !== undefined && active.plan.phases.length > 0
    && active.plan.milestones.length === 0 && active.plan.taskBlueprints.length === 0
  const [editing, setEditing] = useState(false)
  const [editorBusy, setEditorBusy] = useState(false)
  const [accepting, setAccepting] = useState<string | null>(null)
  const [milestoneLimit, setMilestoneLimit] = useState(8)
  const [expandedMilestone, setExpandedMilestone] = useState<string | null>(null)
  const [basis, setBasis] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lifecycle = useRef<{ key: string; request: Omit<PlanApplyRequest, 'actorId'> } | null>(null)
  const draftReview = useRef<{ key: string; requestId: string } | null>(null)
  const acceptances = state?.milestoneAcceptances.filter(item => item.version === active?.version) ?? []
  const milestones = active?.plan.milestones ?? []
  const accepted = overview?.progress.accepted
    ?? milestones.filter(milestone => acceptances.some(item => item.milestoneId === milestone.id)).length
  const phase = overview?.phases.find(phase => phase.state !== 'completed') ?? overview?.phases.at(-1)
    ?? active?.plan.phases.find(phase => active.plan.milestones.some(milestone => milestone.phaseId === phase.id
    && !acceptances.some(item => item.milestoneId === milestone.id))) ?? active?.plan.phases[0]
  const change = (action: 'activate' | 'accept_milestone', milestoneId?: string): void => {
    setPending(true); setError(null)
    const key = JSON.stringify([action, milestoneId, basis])
    if (lifecycle.current?.key !== key) lifecycle.current = { key, request: {
      ownerPageId, requestId: randomUUID(), expectedRevision: state?.revision ?? 0, action,
      ...(milestoneId === undefined ? {} : { milestoneId, basis }) } }
    void actions.applyTeamPlan(lifecycle.current.request).then((success) => {
      if (success) { setAccepting(null); setBasis(''); lifecycle.current = null }
      else setError(t('teams.saveFailed'))
    }).finally(() => { setPending(false) })
  }
  const title = t(taskPlan ? 'work.task.formalPlan' : compact ? 'workbench.currentPlan' : 'workbench.progress')
  const commitDraft = (phaseIds: readonly string[]): Promise<boolean> => {
    if (agentDraft === undefined || state === undefined) return Promise.resolve(false)
    const key = JSON.stringify([state.revision, agentDraft.version, phaseIds])
    if (draftReview.current?.key !== key) draftReview.current = { key, requestId: randomUUID() }
    return actions.applyTeamPlan({ ownerPageId, requestId: draftReview.current.requestId, expectedRevision: state.revision,
      action: 'adopt_task_draft', taskSelection: { draftVersion: agentDraft.version, phaseIds } })
  }
  return <section className={css.section} aria-label={taskPlan ? title : t('workbench.progress')}>
    <div className={css.sectionHeading}><h2>{title}</h2>
      {editable ? <Button size="sm" variant="ghost" onClick={() => { setEditing(true) }}>{t(state === undefined ? 'workbench.planNew' : 'workbench.planEdit')}</Button> : null}</div>
    {!taskPlan || !editable || taskPlanner === undefined ? null : <SpaceTaskDraftKickoff key={taskPlanner.plannerId}
      taskId={ownerPageId} plannerId={taskPlanner.plannerId} revision={state?.revision ?? 0} canStart={draft === undefined}
      start={taskPlanner.start} openSession={taskPlanner.openSession} t={t} />}
    {active === undefined ? taskPlan && draft !== undefined ? null
      : <p className={css.secondary}>{t(taskPlan ? 'work.task.noFormalPlan' : 'workbench.noPlan')}</p>
      : compact ? null : taskSteps ? <TaskPlanContents plan={active.plan} t={t} adopted /> : <>
        {milestones.length === 0 ? null : <>
          <div className={css.progressSummary}>
            <span>{t(milestones.length === 1 ? 'workbench.acceptedProgress.one' : 'workbench.acceptedProgress',
              { accepted, planned: milestones.length })}</span>
          </div>
          <div className={css.progressBar} role="progressbar" aria-label={t('workbench.progress')} aria-valuemin={0} aria-valuemax={milestones.length} aria-valuenow={accepted}>
            {milestones.map(milestone => <span key={milestone.id} title={milestone.title}
              style={{ '--plan-fill': (overview === undefined
                ? acceptances.some(item => item.milestoneId === milestone.id)
                : overview.milestones.some(item => item.id === milestone.id && item.state === 'accepted')) ? '100%' : '0%' } as import('react').CSSProperties} />)}</div>
        </>}
        {phase === undefined ? null : <p className={css.secondary}>{t('workbench.currentPhase', { title: phase.title })}</p>}
        <p className={editorCss.automaticHint}>{t('workbench.automaticMilestones')}</p>
        <ol className={editorCss.stageGroups}>{[
          ...active.plan.phases.map(item => ({ id: item.id, title: item.title })),
          ...(milestones.some(item => item.phaseId === null) ? [{ id: null, title: t('workbench.planMilestones') }] : []),
        ].map((group) => {
          const projectedPhase = overview?.phases.find(item => item.id === group.id)
          const entries = milestones.filter(item => item.phaseId === group.id && milestones.indexOf(item) < milestoneLimit)
          if (entries.length === 0 && group.id === null) return null
          return <li className={editorCss.stageGroup} key={group.id ?? 'unassigned'}>
            <div className={editorCss.stageHeading}><h3>{group.title}</h3>
              {projectedPhase === undefined ? null : <span>{t(projectedPhase.taskCounts.total === 1 ? 'workbench.stageTasks.one' : 'workbench.stageTasks',
                projectedPhase.taskCounts)}
              <span className={editorCss.stageState}>{t(`workbench.stage.${projectedPhase.state}`)}</span></span>}</div>
            {entries.map((milestone) => {
              const acceptance = acceptances.find(item => item.milestoneId === milestone.id)
              const projected = overview?.milestones.find(item => item.id === milestone.id)
              const isAccepted = projected?.state === 'accepted' || overview === undefined && acceptance !== undefined
              const expanded = expandedMilestone === milestone.id
              return <div className={editorCss.milestoneEntry} key={milestone.id}>
                <button type="button" className={editorCss.milestoneToggle} aria-expanded={expanded}
                  onClick={() => { setExpandedMilestone(expanded ? null : milestone.id); setAccepting(null) }}>
                  <StateDot appearance="step" state={isAccepted ? 'done' : projected?.state === 'needs_attention' ? 'warning' : 'idle'} />
                  <span>{milestone.title}</span><small>{isAccepted ? t('teams.accepted') : projected?.state === 'needs_attention'
                    ? t('workbench.stage.needs_attention') : t('workbench.milestonePending')}</small>
                  <IconChevronDownOutlineRegular size={14} /></button>
                {!expanded ? null : <div className={editorCss.milestoneDetail}>
                  <p>{acceptance?.basis ?? milestone.acceptance.join(' · ')}</p>
                  {projected === undefined ? null : <p className={editorCss.automaticHint}>{t(projected.taskCounts.total === 1 ? 'workbench.stageTasks.one' : 'workbench.stageTasks',
                    projected.taskCounts)}</p>}
                  {!editable || isAccepted || acceptance !== undefined ? null : <Button size="sm" variant="ghost"
                    aria-expanded={accepting === milestone.id} onClick={() => {
                      lifecycle.current = null; setAccepting(accepting === milestone.id ? null : milestone.id); setBasis(''); setError(null)
                    }}>{t('native.manualAcceptance')}</Button>}
                  {accepting !== milestone.id ? null : <form className={editorCss.inlineAcceptance} aria-label={t('workbench.acceptMilestone')}
                    onSubmit={(event) => { event.preventDefault(); change('accept_milestone', milestone.id) }}>
                    <label>{t('workbench.acceptBasis')}<textarea required rows={2} value={basis}
                      onChange={(event) => { setBasis(event.target.value) }} /></label>
                    <Button type="submit" size="sm" disabled={pending || basis.trim() === ''}>{t('workbench.acceptMilestone')}</Button>
                  </form>}
                </div>}
              </div>
            })}
          </li>
        })}</ol>
        {milestones.length <= milestoneLimit ? null : <Button size="sm" variant="ghost" onClick={() => { setMilestoneLimit(value => value + 8) }}>{t('teams.more')}</Button>}
      </>}
    {draft === undefined ? null : <div className={css.planDraft}>
      <span>{t('workbench.planVersion', { version: draft.version, status: t('workbench.plan.draft') })}</span>
      {!editable || agentDraft !== undefined ? null : <Button size="sm" disabled={pending} onClick={() => { change('activate') }}>
        {t('workbench.planActivate')}</Button>}</div>}
    {agentDraft !== undefined
      ? <SpaceTaskDraftReview key={agentDraft.version} draft={agentDraft} editable={editable} t={t} commit={commitDraft} />
      : !taskPlan || draft === undefined ? null : <TaskPlanContents plan={draft.plan} t={t} />}
    {error === null ? null : <p className={css.notice} role="alert">{error}</p>}
    <Modal open={editing} headless title={t('workbench.planEdit')} onClose={() => { if (!editorBusy) setEditing(false) }}
      className={editorCss.dialog ?? ''}>
      {editing ? <PlanEditor {...props} plan={draft?.plan ?? active?.plan ?? {
        goal: defaultGoal, phases: [], milestones: [], acceptanceRules: [], taskBlueprints: [],
      }}
      onSaved={() => { setEditing(false) }} onCancel={() => { setEditing(false) }} onBusy={setEditorBusy} /> : null}</Modal>
  </section>
}

function TaskPlanContents({ plan, t, adopted = false }: { plan: StructuredPlan; t: PlanProps['t']; adopted?: boolean }) {
  const entries = [
    { name: adopted ? 'work.task.adoptedSteps' : 'workbench.planPhases', items: plan.phases },
    { name: 'workbench.planMilestones', items: plan.milestones },
    { name: 'workbench.planBlueprints', items: plan.taskBlueprints },
  ] as const
  return <div className={editorCss.taskDraftPreview}>
    <p>{plan.goal}</p>
    {entries.filter(entry => entry.items.length > 0).map(({ name, items }) =>
      <section key={name} aria-label={t(name)} className={editorCss.taskDraftGroup}>
        <h3>{t(name)}</h3>
        <ul>{items.map(item => <li key={item.id}>
          <StateDot appearance="step" state="idle" />
          <div><span>{item.title}</span>{item.acceptance.length === 0 ? null : <p>{item.acceptance.join(' · ')}</p>}</div>
        </li>)}</ul>
      </section>)}
    {plan.acceptanceRules.length === 0 ? null : <section className={editorCss.taskDraftGroup} aria-label={t('workbench.planAcceptance')}>
      <h3>{t('workbench.planAcceptance')}</h3><p>{plan.acceptanceRules.join(' · ')}</p></section>}
  </div>
}

function PlanEditor({ ownerPageId, state, plan: initial, tasks = [], t, actions, onSaved, onCancel, onBusy }:
PlanProps & { plan: StructuredPlan; onSaved: () => void; onCancel: () => void; onBusy: (busy: boolean) => void }) {
  const [plan, setPlan] = useState(initial)
  const [selected, setSelected] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submission = useRef({ requestId: randomUUID(), digest: '', expectedRevision: state?.revision ?? 0 })
  const invalid = plan.goal.trim() === '' || [...plan.phases, ...plan.milestones, ...plan.taskBlueprints].some(item => item.title.trim() === '')
  return <form className={editorCss.editor} onSubmit={(event) => {
    event.preventDefault(); setPending(true); onBusy(true); setError(null)
    const digest = JSON.stringify(plan)
    if (submission.current.digest !== digest) submission.current = {
      requestId: randomUUID(), digest, expectedRevision: state?.revision ?? 0,
    }
    void actions.applyTeamPlan({ ownerPageId, expectedRevision: submission.current.expectedRevision,
      requestId: submission.current.requestId,
      action: state?.draftVersion == null ? 'create_draft' : 'revise_draft', plan }).then((success) => {
      if (success) onSaved(); else setError(t('teams.saveFailed'))
    }).finally(() => { setPending(false); onBusy(false) })
  }}>
    <header className={editorCss.header}><div><h2>{t('workbench.planEdit')}</h2><p>{t('workbench.planEditorHint')}</p></div>
      <Tooltip label={t('confirm.cancel')}><Button size="sm" variant="ghost" disabled={pending} aria-label={t('confirm.cancel')} onClick={onCancel}>
        <IconCloseOutlineRegular size={16} /></Button></Tooltip>
    </header>
    <div className={editorCss.scroll}><fieldset disabled={pending} className={editorCss.body}>
      <label className={editorCss.goal}>{t('workbench.planGoal')}
        <textarea required rows={2} value={plan.goal} maxLength={8000} onChange={(event) => {
          setPlan({ ...plan, goal: event.target.value })
        }} />
      </label>
      <section className={editorCss.section}>
        <div className={editorCss.sectionHeading}><h3>{t('workbench.planPhases')} <span>{plan.phases.length}</span></h3>
          <Button size="sm" variant="ghost" onClick={() => {
            const id = randomUUID(); setPlan({ ...plan, phases: [...plan.phases, { id, title: '', dependsOn: [], acceptance: [], taskIds: [] }] }); setSelected(id)
          }}><IconPlusOutlineRegular size={14} />{t('workbench.addPhase')}</Button></div>
        {plan.phases.map((phase, index) => <div className={editorCss.entry} key={phase.id}>
          <PlanEntryHeader index={index + 1} title={phase.title || t('workbench.untitledPhase')}
            summary={t('workbench.phaseSummary', { milestones: plan.milestones.filter(item => item.phaseId === phase.id).length,
              criteria: phase.acceptance.length })}
            expanded={selected === phase.id} onToggle={() => { setSelected(selected === phase.id ? null : phase.id) }}
            removeLabel={t('workbench.removePhase')} onRemove={() => {
              setPlan({ ...plan, phases: plan.phases.filter(item => item.id !== phase.id)
                .map(item => ({ ...item, dependsOn: item.dependsOn.filter(id => id !== phase.id) })),
              milestones: plan.milestones.map(item => item.phaseId === phase.id ? { ...item, phaseId: null } : item) }); setSelected(null)
            }} />
          {selected !== phase.id ? null : <div className={editorCss.fields}>
            <label>{t('workbench.phaseTitle')}<Input className={editorCss.textInput ?? ''} required value={phase.title} maxLength={300} onChange={(event) => {
              setPlan({ ...plan, phases: plan.phases.map(item => item.id === phase.id ? { ...item, title: event.target.value } : item) })
            }} /></label>
            <PlanTaskMappings taskIds={phase.taskIds} tasks={tasks} pending={pending} t={t} onChange={(taskIds) => {
              setPlan({ ...plan, phases: plan.phases.map(item => item.id === phase.id ? { ...item, taskIds } : item) })
            }} />
            <label>{t('workbench.planAcceptance')}<PlanRules values={phase.acceptance} onChange={(acceptance) => {
              setPlan({ ...plan, phases: plan.phases.map(item => item.id === phase.id ? { ...item, acceptance } : item) })
            }} /></label>
            {plan.phases.length < 2 ? null : <fieldset className={editorCss.dependencies}>
              <legend>{t('workbench.phaseDependencies')}</legend>{plan.phases.filter(item => item.id !== phase.id).map(predecessor =>
                <label key={predecessor.id}><input type="checkbox" checked={phase.dependsOn.includes(predecessor.id)} onChange={(event) => {
                  setPlan({ ...plan, phases: plan.phases.map(item => item.id === phase.id ? { ...item,
                    dependsOn: event.target.checked ? [...item.dependsOn, predecessor.id]
                      : item.dependsOn.filter(id => id !== predecessor.id) } : item) })
                }} />{predecessor.title || t('workbench.untitledPhase')}</label>)}</fieldset>}
          </div>}
        </div>)}
      </section>
      <section className={editorCss.section}>
        <div className={editorCss.sectionHeading}><h3>{t('workbench.planMilestones')} <span>{plan.milestones.length}</span></h3>
          <Button size="sm" variant="ghost" onClick={() => {
            const id = randomUUID(); setPlan({ ...plan, milestones: [...plan.milestones, { id, title: '', phaseId: null, acceptance: [], taskIds: [] }] }); setSelected(id)
          }}><IconPlusOutlineRegular size={14} />{t('workbench.addMilestone')}</Button></div>
        {plan.milestones.map((milestone, index) => <div className={editorCss.entry} key={milestone.id}>
          <PlanEntryHeader index={index + 1} title={milestone.title || t('workbench.untitledMilestone')}
            summary={plan.phases.find(phase => phase.id === milestone.phaseId)?.title || t('workbench.noPhase')}
            expanded={selected === milestone.id} onToggle={() => { setSelected(selected === milestone.id ? null : milestone.id) }}
            removeLabel={t('workbench.removeMilestone')} onRemove={() => {
              setPlan({ ...plan, milestones: plan.milestones.filter(item => item.id !== milestone.id) }); setSelected(null)
            }} />
          {selected !== milestone.id ? null : <div className={editorCss.fields}>
            <div className={editorCss.pair}>
              <label>{t('workbench.milestoneTitle')}<Input className={editorCss.textInput ?? ''} required value={milestone.title} maxLength={300} onChange={(event) => {
                setPlan({ ...plan, milestones: plan.milestones.map(item => item.id === milestone.id
                  ? { ...item, title: event.target.value } : item) })
              }} /></label>
              <label>{t('workbench.milestonePhase')}<select value={milestone.phaseId ?? ''} onChange={(event) => {
                setPlan({ ...plan, milestones: plan.milestones.map(item => item.id === milestone.id
                  ? { ...item, phaseId: event.target.value || null } : item) })
              }}><option value="">{t('workbench.noPhase')}</option>{plan.phases.map(phase => <option key={phase.id} value={phase.id}>
                  {phase.title || t('workbench.untitledPhase')}</option>)}</select></label>
            </div>
            <label>{t('workbench.planAcceptance')}<PlanRules values={milestone.acceptance} onChange={(acceptance) => {
              setPlan({ ...plan, milestones: plan.milestones.map(item => item.id === milestone.id ? { ...item, acceptance } : item) })
            }} /></label>
            <PlanTaskMappings taskIds={milestone.taskIds} tasks={tasks} pending={pending} t={t} onChange={(taskIds) => {
              setPlan({ ...plan, milestones: plan.milestones.map(item => item.id === milestone.id ? { ...item, taskIds } : item) })
            }} />
            {milestone.phaseId === null || milestone.taskIds.length > 0 ? null
              : <p className={editorCss.mappingHint}>{t('workbench.inheritPhaseTasks')}</p>}
          </div>}
        </div>)}
      </section>
      <section className={editorCss.section}>
        <div className={editorCss.sectionHeading}><h3>{t('workbench.planBlueprints')} <span>{plan.taskBlueprints.length}</span></h3>
          <Button size="sm" variant="ghost" onClick={() => {
            const id = randomUUID(); setPlan({ ...plan, taskBlueprints: [...plan.taskBlueprints, { id, title: '', objective: '', acceptance: [] }] }); setSelected(id)
          }}><IconPlusOutlineRegular size={14} />{t('workbench.addBlueprint')}</Button></div>
        {plan.taskBlueprints.map((blueprint, index) => <div className={editorCss.entry} key={blueprint.id}>
          <PlanEntryHeader index={index + 1} title={blueprint.title || t('workbench.untitledBlueprint')}
            summary={blueprint.objective || t('workbench.blueprintObjective')}
            expanded={selected === blueprint.id} onToggle={() => { setSelected(selected === blueprint.id ? null : blueprint.id) }}
            removeLabel={t('workbench.removeBlueprint')} onRemove={() => {
              setPlan({ ...plan, taskBlueprints: plan.taskBlueprints.filter(item => item.id !== blueprint.id) }); setSelected(null)
            }} />
          {selected !== blueprint.id ? null : <div className={editorCss.fields}>
            <label>{t('workbench.blueprintTitle')}<Input className={editorCss.textInput ?? ''} required value={blueprint.title} maxLength={300} onChange={(event) => {
              setPlan({ ...plan, taskBlueprints: plan.taskBlueprints.map(item => item.id === blueprint.id
                ? { ...item, title: event.target.value } : item) })
            }} /></label>
            <label>{t('workbench.blueprintObjective')}<textarea rows={2} value={blueprint.objective} onChange={(event) => {
              setPlan({ ...plan, taskBlueprints: plan.taskBlueprints.map(item => item.id === blueprint.id
                ? { ...item, objective: event.target.value } : item) })
            }} /></label>
            <label>{t('workbench.planAcceptance')}<PlanRules values={blueprint.acceptance} onChange={(acceptance) => {
              setPlan({ ...plan, taskBlueprints: plan.taskBlueprints.map(item => item.id === blueprint.id
                ? { ...item, acceptance } : item) })
            }} /></label>
          </div>}
        </div>)}
      </section>
      <section className={editorCss.section}>
        <button type="button" className={editorCss.acceptanceToggle} aria-expanded={selected === 'acceptance'} onClick={() => {
          setSelected(selected === 'acceptance' ? null : 'acceptance')
        }}><span>{t('workbench.planCompletion')}</span><small>{t('workbench.criteriaCount', { count: plan.acceptanceRules.length })}</small>
          <IconChevronDownOutlineRegular size={14} /></button>
        {selected !== 'acceptance' ? null : <label className={editorCss.fields}>{t('workbench.planAcceptance')}
          <PlanRules values={plan.acceptanceRules} onChange={(acceptanceRules) => { setPlan({ ...plan, acceptanceRules }) }} /></label>}
      </section>
      {error === null ? null : <p className={editorCss.error} role="alert">{error}</p>}
    </fieldset></div>
    <footer className={editorCss.footer}><p>{t('workbench.planDraftHint')}</p><div>
      <Button size="sm" variant="ghost" disabled={pending} onClick={onCancel}>{t('confirm.cancel')}</Button>
      <Button size="sm" type="submit" variant="primary" disabled={pending || invalid}>{t('workbench.planSave')}</Button>
    </div></footer>
  </form>
}

function PlanEntryHeader({ index, title, summary, expanded, onToggle, onRemove, removeLabel }: {
  index: number
  title: string
  summary: string
  expanded: boolean
  onToggle: () => void
  onRemove: () => void
  removeLabel: string
}) {
  return <div className={editorCss.entryHeader}>
    <button type="button" className={editorCss.entryToggle} aria-expanded={expanded} onClick={onToggle}>
      <span className={editorCss.index} aria-hidden="true">{index}</span><span className={editorCss.entryText}>
        <strong>{title}</strong><small>{summary}</small></span><IconChevronDownOutlineRegular size={14} /></button>
    {!expanded ? null : <Tooltip label={removeLabel}><Button size="sm" variant="ghost" aria-label={removeLabel} onClick={onRemove}>
      <IconTrashOutlineRegular size={14} /></Button></Tooltip>}
  </div>
}

function PlanRules({ values, onChange }: { values: readonly string[]; onChange: (values: string[]) => void }) {
  const [text, setText] = useState(values.join('\n'))
  return <textarea rows={2} value={text} onChange={(event) => { setText(event.target.value); onChange(lines(event.target.value)) }} />
}

function PlanTaskMappings({ taskIds, tasks, pending, t, onChange }: Pick<PlanProps, 't'> & {
  readonly taskIds: readonly string[]
  readonly tasks: NonNullable<PlanProps['tasks']>
  readonly pending: boolean
  readonly onChange: (ids: string[]) => void
}) {
  return <fieldset className={editorCss.taskMappings}>
    <legend>{t('workbench.mappedTasks')}</legend>
    {taskIds.length > 0 ? <ul>{taskIds.map(id => <li key={id}>
      <span>{tasks.find(task => task.id === id)?.title ?? t('workbench.unavailableTask')}</span>
      <Tooltip label={t('workbench.removeMappedTask')}><Button size="sm" variant="ghost" disabled={pending}
        aria-label={t('workbench.removeMappedTask')} onClick={() => { onChange(taskIds.filter(taskId => taskId !== id)) }}>
        <IconCloseOutlineRegular size={14} /></Button></Tooltip>
    </li>)}</ul> : <p className={editorCss.mappingHint}>{t('workbench.noMappedTasks')}</p>}
    <SpaceValuePicker t={t} value="" label={t('workbench.addMappedTask')} locked={pending}
      options={tasks.filter(task => !taskIds.includes(task.id)).map(task => ({ id: task.id, label: task.title,
        icon: <IconDeliverDocRegular size={14} /> }))} onSelect={(id) => { onChange([...taskIds, id]) }} />
  </fieldset>
}
