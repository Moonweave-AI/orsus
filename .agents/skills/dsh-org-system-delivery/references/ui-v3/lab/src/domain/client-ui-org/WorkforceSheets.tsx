/** Workforce sheets and dialogs: hire form (E4), requisition decision and assembly, probation review (E5), offboarding (E7), rehire (E8). */
import { useEffect, useState } from 'react'
import { Avatar, Button, ConflictNotice, Dialog, EmptyState, Field, IconClose, IconPlus, MemberPicker, Notice, ProgressBar, RadioGroup, Segmented, Select, Sheet, SkeletonRows, Stepper, StatusChip, TextArea, TextInput, Timeline, toast } from '../../ds/index.ts'
import { RadarChart } from '../../ds/charts/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { navigate } from '../../app/router.ts'
import { actions, isRemoteError, usePeople, type Id, type Requisition, type Text } from '../../store/index.ts'
import { ASSEMBLY_STEPS, type OffboardingExtra } from '../../store/domains/org.ts'
import type { HireDraft } from '../../store/domains/conversation.ts'
import { RES_CHIP, reportError, useOrgData, usePersonOptions } from './model.ts'
import { REQ_CHIP, isDue, useWorkforce } from './workforceModel.ts'
import { RevisionList } from './Revisions.tsx'
import { AgentCapabilitySummary, AgentConfigEditor, type AgentConfigDraft } from './agentConfigEditor.tsx'
import './i18n.ts'
import css from './org.module.css'

const NEW_ROLE = '__new__'
const BUDGETS = [60, 120, 200, 300]
const search = (): URLSearchParams => new URLSearchParams(location.hash.split('?')[1] ?? '')

// ---------------- requisition form (create and revise) ----------------
/** Hire form values reviewed in a Creator session; "Edit details" there opens this form and returns the edited draft. */
interface DraftMode { initial: HireDraft; onSave: (d: HireDraft) => void }
function RequisitionBody({ req, draft, onDone, onCancel }: { req?: Requisition; draft?: DraftMode; onDone: (r: Requisition) => void; onCancel: () => void }) {
  const t = useT()
  const lang = useLang()
  const data = useOrgData()
  const wf = useWorkforce()
  const q = search()
  const extra = req ? wf.org.requisitionExtra[req.id] : undefined
  const init = draft?.initial
  const [circleId, setCircleId] = useState(init?.circleId ?? req?.circleId ?? q.get('circle') ?? '')
  const [roleId, setRoleId] = useState(init ? (init.roleId ?? NEW_ROLE) : req ? (extra?.roleId ?? NEW_ROLE) : q.get('role') ?? '')
  const [roleName, setRoleName] = useState(init ? loc(init.roleName, lang) : req ? loc(req.roleName, lang) : '')
  const [kind, setKind] = useState<'standing' | 'temporary'>(init?.kind ?? req?.kind ?? 'standing')
  const [purpose, setPurpose] = useState(init ? loc(init.purpose, lang) : req ? loc(req.purpose, lang) : '')
  const [duties, setDuties] = useState<string[]>(init ? init.duties.map((d) => loc(d, lang)) : req ? req.duties.map((d) => loc(d, lang)) : [])
  const [duty, setDuty] = useState('')
  const [budget, setBudget] = useState(String(init?.budget ?? req?.budget ?? 120))
  const [autonomy, setAutonomy] = useState<'ask' | 'notify' | 'auto'>(init?.autonomy ?? req?.autonomy ?? 'ask')
  const [probation, setProbation] = useState(String(init?.probationDays ?? extra?.probationDays ?? 30))
  const [agentCfg, setAgentCfg] = useState<AgentConfigDraft>(() => ({
    model: init?.model ?? req?.model ?? 'DeepSeek-V4.1',
    systemPrompt: init?.systemPrompt ? loc(init.systemPrompt, lang) : req?.systemPrompt ? loc(req.systemPrompt, lang) : '',
    skills: init?.skills ? [...init.skills] : req?.skills ? [...req.skills] : ['doc-sync'],
    mcpServers: init?.mcpServers ? [...init.mcpServers] : req?.mcpServers ? [...req.mcpServers] : ['notion'],
    plugins: init?.plugins ? [...init.plugins] : req?.plugins ? [...req.plugins] : ['dsh-fs', 'dsh-web'],
  }))
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState(false)
  const vacant = data.roleViews.filter((r) => r.role.circleId === circleId && r.vacant)
  const chosenRole = data.roleViews.find((r) => r.role.id === roleId)
  const newRole = roleId === NEW_ROLE || roleId === ''
  const amount = Number(budget)
  const errs = {
    circle: touched && circleId === '' ? t('org.hire.circleError') : undefined,
    role: touched && newRole && roleName.trim() === '' ? t('org.hire.roleError') : undefined,
    purpose: touched && purpose.trim() === '' ? t('org.hire.purposeError') : undefined,
    duties: touched && duties.length === 0 && duty.trim() === '' ? t('org.hire.dutiesError') : undefined,
    budget: touched && !(amount > 0) ? t('org.hire.budgetError') : undefined,
  }
  const addDuty = (): void => { const v = duty.trim(); if (v) setDuties([...duties, v]); setDuty('') }
  useEffect(() => { if (!req && chosenRole && roleName === '') setRoleName(loc(chosenRole.role.name, lang)) }, [chosenRole, req, roleName, lang])
  const submit = async (force = false): Promise<void> => {
    setTouched(true)
    const all = duty.trim() ? [...duties, duty.trim()] : duties
    if (circleId === '' || (newRole && roleName.trim() === '') || purpose.trim() === '' || all.length === 0 || !(amount > 0) || busy) return
    setBusy(true)
    try {
      const name: Text = chosenRole && !newRole ? chosenRole.role.name : roleName.trim()
      const capFields = {
        model: agentCfg.model,
        ...(agentCfg.systemPrompt.trim() ? { systemPrompt: agentCfg.systemPrompt.trim() } : {}),
        skills: agentCfg.skills,
        mcpServers: agentCfg.mcpServers,
        plugins: agentCfg.plugins,
      }
      if (draft) {
        const keep = (cur: string, was: Text): Text => (cur === loc(was, lang) ? was : cur)
        draft.onSave({ roleName: chosenRole && !newRole ? name : keep(roleName.trim(), draft.initial.roleName), circleId, circleName: data.circleName(circleId), purpose: keep(purpose.trim(), draft.initial.purpose), kind, duties: all.map((d, i) => (draft.initial.duties[i] && loc(draft.initial.duties[i], lang) === d ? draft.initial.duties[i] as Text : d)), autonomy, budget: amount, probationDays: kind === 'temporary' ? 0 : Number(probation), ...capFields, ...(chosenRole && !newRole ? { roleId: chosenRole.role.id } : {}) })
        return
      }
      if (req) {
        const r = await actions.workforcePage.reviseRequisition(req.id, { roleName: roleName.trim() === loc(req.roleName, lang) ? req.roleName : roleName.trim(), circleId, purpose: purpose.trim() === loc(req.purpose, lang) ? req.purpose : purpose.trim(), kind, duties: all, budget: amount, autonomy, probationDays: Number(probation), ...capFields }, force ? undefined : req.revision)
        toast({ title: t('org.hire.revised'), tone: 'success' })
        onDone(r)
      } else {
        const r = await actions.workforcePage.createRequisition({ roleName: name, circleId, purpose: purpose.trim(), kind, duties: all, budget: amount, autonomy, probationDays: kind === 'temporary' ? 0 : Number(probation), ...capFields, ...(chosenRole && !newRole ? { roleId: chosenRole.role.id } : {}) })
        toast({ title: t('org.hire.submitted'), body: t('org.hire.submittedBody'), tone: 'success', durationMs: 8000, action: { label: t('common.open'), onClick: () => { navigate(`/workforce/requisition/${r.id}`) } } })
        onDone(r)
      }
    } catch (e) { if (isRemoteError(e) && e.kind === 'conflict') setConflict(true); else reportError(e, () => { void submit() }) } finally { setBusy(false) }
  }
  return (
    <form className={css.form} noValidate onSubmit={(e) => { e.preventDefault(); void submit() }}>
      {conflict && <ConflictNotice title={t('common.conflictTitle')} body={t('org.hire.conflictBody')} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')} onReload={() => { setConflict(false); onCancel() }} onKeepMine={() => { setConflict(false); void submit(true) }} />}
      <div className={css.twoCol}>
        <Field label={t('org.hire.circle')} required error={errs.circle}>
          <Select value={circleId} onChange={(v) => { setCircleId(v); setRoleId('') }} placeholder={t('org.role.pickCircle')} options={data.circles.map((c) => ({ value: c.id, label: loc(c.name, lang) }))} />
        </Field>
        <Field label={t('org.hire.role')} help={t('org.hire.roleHelp')}>
          <Select value={roleId === '' ? NEW_ROLE : roleId} onChange={(v) => { setRoleId(v); if (v === NEW_ROLE) setRoleName('') }} disabled={circleId === ''} options={[{ value: NEW_ROLE, label: t('org.hire.newRole') }, ...vacant.map((r) => ({ value: r.role.id, label: `${loc(r.role.name, lang)} · ${t('org.vacant')}` })), ...(chosenRole && !chosenRole.vacant ? [{ value: chosenRole.role.id, label: loc(chosenRole.role.name, lang) }] : [])]} />
        </Field>
      </div>
      {newRole && <Field label={t('org.hire.roleName')} required error={errs.role}><TextInput value={roleName} placeholder={t('org.hire.roleNamePh')} onChange={(e) => { setRoleName(e.target.value) }} /></Field>}
      <Field label={t('org.hire.kind')}>
        <RadioGroup name="kind" label={t('org.hire.kind')} orientation="horizontal" appearance="card" value={kind} onChange={(v) => { setKind(v as 'standing' | 'temporary') }} options={[{ value: 'standing', label: t('org.kind.standing'), description: t('org.hire.standingHelp') }, { value: 'temporary', label: t('org.kind.temporary'), description: t('org.hire.temporaryHelp') }]} />
      </Field>
      <Field label={t('org.hire.purpose')} required error={errs.purpose} help={t('org.hire.purposeHelp')}><TextArea rows={3} value={purpose} onChange={(e) => { setPurpose(e.target.value) }} /></Field>
      <Field label={t('org.hire.duties')} required error={errs.duties} help={t('org.hire.dutiesHelp')}>
        <div className={css.dutyEdit}>
          {duties.map((d, i) => <span key={`${d}-${i}`} className={css.dutyRow}><span>{d}</span><button type="button" aria-label={t('org.remove', { name: d })} onClick={() => { setDuties(duties.filter((_, j) => j !== i)) }}><IconClose size={12} /></button></span>)}
          <span className={css.dutyAdd}><TextInput value={duty} placeholder={t('org.hire.dutyPh')} onChange={(e) => { setDuty(e.target.value) }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addDuty() } }} aria-label={t('org.hire.duties')} /><Button icon={<IconPlus size={14} />} onClick={addDuty} disabled={duty.trim() === ''}>{t('common.add')}</Button></span>
        </div>
      </Field>
      <Field label={t('org.hire.budget')} required error={errs.budget} help={t('org.hire.budgetHelp')}>
        <div className={css.budgetRow}>
          <TextInput type="number" min={1} inputMode="numeric" value={budget} onChange={(e) => { setBudget(e.target.value) }} icon={<span aria-hidden="true">$</span>} />
          <Segmented value={BUDGETS.includes(amount) ? String(amount) : ''} onChange={setBudget} label={t('org.hire.budgetPresets')} options={BUDGETS.map((b) => ({ value: String(b), label: `$${b}` }))} />
        </div>
      </Field>
      <Field label={t('org.hire.autonomy')} help={t('org.hire.autonomyHelp')}>
        <RadioGroup name="autonomy" label={t('org.hire.autonomy')} appearance="card" value={autonomy} onChange={(v) => { setAutonomy(v as 'ask' | 'notify' | 'auto') }} options={(['ask', 'notify', 'auto'] as const).map((x) => ({ value: x, label: t(`org.autonomy.${x}`), description: t(`org.autonomy.${x}.help`) }))} />
      </Field>
      <Field label={t('org.hire.probation')} help={kind === 'temporary' ? t('org.hire.probationTemp') : t('org.hire.probationHelp')}>
        <Segmented value={kind === 'temporary' ? '0' : probation} onChange={setProbation} disabled={kind === 'temporary'} label={t('org.hire.probation')} options={kind === 'temporary' ? [{ value: '0', label: t('org.hire.noProbation') }] : [14, 30, 60].map((d) => ({ value: String(d), label: t('org.hire.days', { n: d }) }))} />
      </Field>
      <AgentConfigEditor
        compact
        value={agentCfg}
        onChange={setAgentCfg}
        onGeneratePrompt={() => {
          const rn = chosenRole && !newRole ? loc(chosenRole.role.name, lang) : roleName.trim() || (lang === 'zh' ? '新岗位智能体' : 'New Specialist Agent')
          const allDuties = duty.trim() ? [...duties, duty.trim()] : duties
          return lang === 'zh'
            ? `你是担任「${rn}」的智能体。\n\n岗位目标：\n${purpose.trim() || '协助团队高质量完成所属圈子的核心目标。'}\n\n主要职责：\n${allDuties.length > 0 ? allDuties.map((d) => `- ${d}`).join('\n') : '- 响应分配的任务与周期性检查'}\n\n权限与红线：\n- 当前自主级别：${t(`org.autonomy.${autonomy}`)}；越界操作前必须提交审批。\n- 所有外部影响动作需留痕并附带验证证据。`
            : `You are the ${rn} agent.\n\nPurpose:\n${purpose.trim() || 'Deliver high-quality outcomes for your circle.'}\n\nKey Duties:\n${allDuties.length > 0 ? allDuties.map((d) => `- ${d}`).join('\n') : '- Execute assigned tasks and scheduled checks'}\n\nBoundaries:\n- Autonomy level: ${t(`org.autonomy.${autonomy}`)}; ask for approval before exceeding scope.\n- Cite evidence and log every external action.`
        }}
      />
      <div className={css.formActions}>
        {!req && !draft && (
          <Button variant="ghost" style={{ marginRight: 'auto' }} onClick={() => { onCancel(); navigate('/session/new?creator=hire') }}>
            {lang === 'zh' ? '在 DSH 原生会话中对话起草' : 'Draft in native DSH Conversation'}
          </Button>
        )}
        <Button variant="ghost" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button variant="primary" type="submit" loading={busy}>{draft ? t('org.hire.saveDraft') : req ? t('org.hire.saveRevision') : t('org.hire.submit')}</Button>
      </div>
    </form>
  )
}

/** "Edit details" of a charter review (E4): the requisition form in a drawer, returning the edited draft instead of filing it. */
export function RequisitionDraftSheet({ open, initial, onSave, onClose }: { open: boolean; initial: HireDraft; onSave: (d: HireDraft) => void; onClose: () => void }) {
  const t = useT()
  return (
    <Sheet open={open} onClose={onClose} title={t('org.hire.title')} subtitle={t('org.hire.draftSubtitle')} width={640}>
      {open && <RequisitionBody draft={{ initial, onSave }} onDone={onClose} onCancel={onClose} />}
    </Sheet>
  )
}

/** Hire an agent (E4): the requisition form; Creator sessions use it only as "Edit details". */
export function RequisitionForm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT()
  return (
    <Sheet open={open} onClose={onClose} title={t('org.hire.title')} subtitle={t('org.hire.subtitle')} width={640}>
      {open && <RequisitionBody onDone={(r) => { navigate(`/workforce/requisition/${r.id}`) }} onCancel={onClose} />}
    </Sheet>
  )
}

// ---------------- assembly ----------------
function AssemblyProgress({ residentId }: { residentId: Id }) {
  const t = useT()
  const lang = useLang()
  const wf = useWorkforce()
  const run = wf.org.assembly[residentId]
  if (!run) return null
  const items = run.steps.map((s, i) => ({ id: String(i), title: loc(s, lang), status: i < run.done ? 'done' as const : i === run.done ? (run.state === 'failed' ? 'failed' as const : 'current' as const) : 'pending' as const }))
  return (
    <div className={css.assembly}>
      <ProgressBar value={run.state === 'done' ? 100 : (run.done / run.steps.length) * 100} tone={run.state === 'failed' ? 'danger' : 'agent'} label={t('org.assembly.progress')} />
      <Timeline items={items} />
      {run.state === 'failed' && <Notice tone="danger" title={t('org.assembly.failed')} action={<Button size="sm" onClick={() => { void actions.workforcePage.retryAssembly(residentId).catch((e: unknown) => { reportError(e) }) }}>{t('common.retry')}</Button>}>{run.failedReason ? loc(run.failedReason, lang) : ''}</Notice>}
    </div>
  )
}

// ---------------- requisition detail ----------------
/** Requisition detail: timeline, owner decision, assembly progress, revise, withdraw, revision history. */
export function RequisitionDetail({ id, onClose }: { id: Id | undefined; onClose: () => void }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const wf = useWorkforce()
  const data = useOrgData()
  const people = usePeople()
  const [revising, setRevising] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  const [conflict, setConflict] = useState<'approve' | 'reject' | null>(null)
  const req = wf.requisitions.find((r) => r.id === id)
  const resident = req ? wf.residentFor(req) : undefined
  const extra = req ? wf.org.requisitionExtra[req.id] : undefined
  useEffect(() => { setRevising(false); setNote('') }, [id])
  const who = (pid: Id): string => { const p = people.find((x) => x.id === pid); return p ? loc(p.name, lang) : pid }
  const decide = async (approve: boolean, force = false): Promise<void> => {
    if (!req) return
    setBusy(approve ? 'approve' : 'reject')
    try {
      await actions.workforcePage.decideRequisition(req.id, approve, note.trim() ? note.trim() : undefined, force ? undefined : req.revision)
      toast({ title: approve ? t('org.req.approvedToast', { role: loc(req.roleName, lang) }) : t('org.req.rejectedToast'), tone: 'success' })
    } catch (e) { if (isRemoteError(e) && e.kind === 'conflict') setConflict(approve ? 'approve' : 'reject'); else reportError(e) } finally { setBusy(null) }
  }
  const withdraw = async (): Promise<void> => { if (!req) return; try { await actions.workforcePage.cancelRequisition(req.id); toast({ title: t('org.req.withdrawn'), tone: 'info' }); onClose() } catch (e) { reportError(e) } }
  const timeline = req ? [
    { id: 'req', title: t('org.req.tl.requested'), meta: `${who(req.requesterId)} · ${relativeTime(req.createdAt, lang)}`, status: 'done' as const },
    { id: 'dec', title: req.state === 'pending' ? t('org.req.tl.waiting') : req.state === 'rejected' ? t('org.req.tl.rejected') : req.state === 'cancelled' ? t('org.req.tl.cancelled') : t('org.req.tl.approved'), meta: req.decisionNote ? loc(req.decisionNote, lang) : undefined, status: req.state === 'pending' ? 'current' as const : req.state === 'rejected' || req.state === 'cancelled' ? 'failed' as const : 'done' as const },
    ...(req.state === 'rejected' || req.state === 'cancelled' ? [] : [
      { id: 'asm', title: t('org.req.tl.assembly'), status: req.state === 'assembling' ? 'current' as const : req.state === 'approved' ? 'done' as const : 'pending' as const },
      { id: 'prob', title: req.kind === 'temporary' ? t('org.req.tl.active') : t('org.req.tl.probation', { n: extra?.probationDays ?? 30 }), status: resident && (resident.state === 'probation' || resident.state === 'active') && req.state === 'approved' ? 'current' as const : 'pending' as const },
    ]),
  ] : []
  return (
    <Sheet open={id !== undefined} onClose={onClose} title={req ? loc(req.roleName, lang) : t('org.req.title')} subtitle={req ? `${data.circleName(req.circleId)} · ${t(`org.kind.${req.kind}`)}` : t('org.req.title')} width={520}
      footer={req && req.state === 'pending' && !revising ? <><Button variant="secondary" loading={busy === 'reject'} onClick={() => { void decide(false) }}>{t('org.reject')}</Button><Button variant="primary" loading={busy === 'approve'} onClick={() => { void decide(true) }}>{t('org.req.approveStart')}</Button></> : undefined}>
      <StateGate skeleton={<SkeletonRows rows={6} label={t('common.loading')} />} empty={<EmptyState compact title={t('org.req.gone')} body={t('org.req.goneBody')} primary={<Button onClick={onClose}>{t('common.close')}</Button>} />} isEmpty={id !== undefined && !req} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
        {req && (revising ? <RequisitionBody req={req} onDone={() => { setRevising(false) }} onCancel={() => { setRevising(false) }} /> : (
          <div className={css.detail}>
            <div className={css.titleRow}><StatusChip status={REQ_CHIP[req.state]} label={t(`org.req.state.${req.state}`)} />{req.state === 'pending' && <span className={css.muted}>{t('org.req.canRevise')}</span>}</div>
            {conflict && <ConflictNotice title={t('common.conflictTitle')} body={t('org.req.conflictBody')} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')} onReload={() => { setConflict(null); clearForcedState() }} onKeepMine={() => { const a = conflict === 'approve'; setConflict(null); void decide(a, true) }} />}
            <section><h3 className={css.h3}>{t('org.req.progress')}</h3><Timeline items={timeline} /></section>
            {resident && req.state === 'assembling' && <section><h3 className={css.h3}>{t('org.assembly.title')}</h3><AssemblyProgress residentId={resident.id} /></section>}
            {resident && req.state === 'approved' && <Notice tone="success" title={t('org.req.hired', { name: loc(resident.name, lang) })} action={<Button size="sm" onClick={() => { navigate(`/resident/${resident.id}`) }}>{t('org.openProfile')}</Button>}>{t(`org.state.${resident.state}`)}</Notice>}
            <section>
              <h3 className={css.h3}>{t('org.req.details')}</h3>
              <dl className={css.facts}>
                <dt>{t('org.hire.purpose')}</dt><dd>{loc(req.purpose, lang)}</dd>
                <dt>{t('org.hire.duties')}</dt><dd><ul className={css.list}>{req.duties.map((d, i) => <li key={i}>{loc(d, lang)}</li>)}</ul></dd>
                <dt>{t('org.hire.budget')}</dt><dd className={css.num}>{t('org.perMonth', { n: f.money(req.budget) })}</dd>
                <dt>{t('org.hire.autonomy')}</dt><dd>{t(`org.autonomy.${req.autonomy}`)}</dd>
                <dt>{t('org.hire.probation')}</dt><dd>{req.kind === 'temporary' ? t('org.hire.noProbation') : t('org.hire.days', { n: extra?.probationDays ?? 30 })}</dd>
                <dt>{lang === 'zh' ? '基础模型' : 'Model'}</dt><dd>{req.model ?? 'DeepSeek-V4.1'}</dd>
                {req.systemPrompt && <><dt>{lang === 'zh' ? '系统提示词' : 'System Prompt'}</dt><dd style={{ whiteSpace: 'pre-wrap', fontSize: '12px' }}>{loc(req.systemPrompt, lang)}</dd></>}
              </dl>
            </section>
            <section>
              <h3 className={css.h3}>{lang === 'zh' ? '接入能力（Skills / MCP / Plugins）' : 'Capabilities (Skills / MCP / Plugins)'}</h3>
              <AgentCapabilitySummary
                showNames
                skills={req.skills ?? ['doc-sync']}
                mcpServers={req.mcpServers ?? ['notion']}
                plugins={req.plugins ?? ['dsh-fs', 'dsh-web']}
              />
            </section>
            {req.state === 'pending' && (
              <section>
                <h3 className={css.h3}>{t('org.req.decision')}</h3>
                <Field label={t('org.req.note')} help={t('org.req.noteHelp')}><TextArea rows={2} value={note} onChange={(e) => { setNote(e.target.value) }} /></Field>
                <div className={css.btnRow}><Button onClick={() => { setRevising(true) }}>{t('org.req.revise')}</Button><Button variant="ghost" onClick={() => { void withdraw() }}>{t('org.req.withdraw')}</Button></div>
              </section>
            )}
            <section><h3 className={css.h3}>{t('org.history')}</h3><RevisionList id={req.id} fields={{ roleName: t('org.hire.role'), circleId: t('org.hire.circle'), purpose: t('org.hire.purpose'), duties: t('org.hire.duties'), budget: t('org.hire.budget'), autonomy: t('org.hire.autonomy'), kind: t('org.hire.kind'), state: t('org.status') }} /></section>
          </div>
        ))}
      </StateGate>
    </Sheet>
  )
}

// ---------------- probation ----------------
type Decision = 'pass' | 'extend' | 'improve' | 'end'
/** Probation review (E5): day counter, scorecard, hidden tests, decision log and the four outcomes. */
export function ProbationDetail({ id, onClose }: { id: Id | undefined; onClose: () => void }) {
  const t = useT()
  const lang = useLang()
  const wf = useWorkforce()
  const data = useOrgData()
  const [choice, setChoice] = useState<Decision>('pass')
  const [days, setDays] = useState('14')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const r = data.residents.find((x) => x.id === id)
  const p = r?.probation
  const plan = r ? wf.org.improvement[r.id] : undefined
  const log = wf.org.probationLog.filter((x) => x.residentId === id)
  const improving = r?.state === 'improvement'
  useEffect(() => { setChoice('pass'); setNote('') }, [id])
  const due = r ? isDue(r) : false
  const go = async (): Promise<void> => {
    if (!r) return
    setBusy(true)
    try {
      if (improving) await actions.workforcePage.decideImprovement(r.id, choice === 'end' ? 'end' : 'pass', note.trim() || undefined)
      else await actions.workforcePage.decideProbation(r.id, choice, { ...(note.trim() ? { note: note.trim() } : {}), ...(choice === 'extend' ? { days: Number(days) } : {}) })
      toast({ title: t(`org.prob.done.${choice}`, { name: loc(r.name, lang) }), tone: 'success' })
      if (choice === 'end') navigate('/workforce/offboarding'); else onClose()
    } catch (e) { reportError(e) } finally { setBusy(false) }
  }
  const options = improving
    ? [{ value: 'pass', label: t('org.prob.opt.met'), description: t('org.prob.opt.metHelp') }, { value: 'end', label: t('org.prob.opt.end'), description: t('org.prob.opt.endHelp') }]
    : [{ value: 'pass', label: t('org.prob.opt.pass'), description: t('org.prob.opt.passHelp') }, { value: 'extend', label: t('org.prob.opt.extend'), description: t('org.prob.opt.extendHelp') }, { value: 'improve', label: t('org.prob.opt.improve'), description: t('org.prob.opt.improveHelp') }, { value: 'end', label: t('org.prob.opt.end'), description: t('org.prob.opt.endHelp') }]
  const timeline = p ? [
    { id: 'a', title: t('org.prob.tl.assembled'), status: 'done' as const },
    { id: 'b', title: t('org.prob.tl.day', { n: p.day, total: p.total }), meta: p.scorecard.length ? t('org.prob.tl.scored') : t('org.prob.noScore'), status: 'current' as const },
    { id: 'c', title: t('org.prob.tl.review'), meta: relativeTime(p.decisionDueAt ?? Date.now(), lang), status: due ? 'current' as const : 'pending' as const },
    { id: 'd', title: t('org.prob.tl.decision'), status: 'pending' as const },
  ] : []
  return (
    <Sheet open={id !== undefined} onClose={onClose} title={r ? loc(r.name, lang) : t('org.prob.title')} subtitle={t('org.prob.title')} width={520}
      footer={r ? <><Button variant="ghost" onClick={() => { navigate(`/resident/${r.id}`) }}>{t('org.openProfile')}</Button>{choice === 'end' ? <Button variant="danger" holdToConfirm loading={busy} onConfirm={() => { void go() }}>{t('org.prob.holdEnd')}</Button> : <Button variant="primary" loading={busy} onClick={() => { void go() }}>{t('org.prob.record')}</Button>}</> : undefined}>
      <StateGate skeleton={<SkeletonRows rows={6} label={t('common.loading')} />} empty={<EmptyState compact title={t('org.prob.gone')} primary={<Button onClick={onClose}>{t('common.close')}</Button>} />} isEmpty={id !== undefined && !r} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
        {r && (
          <div className={css.detail}>
            <div className={css.holderCard}><span className={css.avatarWrap} data-state={r.state}><Avatar kind="agent" name={loc(r.name, lang)} size={40} /></span><div className={css.holderCardText}><strong>{loc(r.name, lang)}</strong><span className={css.muted}>{data.roleView(r.roleId) ? loc(data.roleView(r.roleId)?.role.name ?? '', lang) : ''} · {data.circleName(r.circleId)}</span></div><StatusChip status={RES_CHIP[r.state]} label={t(`org.state.${r.state}`)} /></div>
            {improving && plan ? <Notice tone="warn" title={t('org.prob.improveGoal')}>{loc(plan.goal, lang)} {t('org.prob.until', { when: relativeTime(plan.until, lang) })}</Notice> : p && (
              <>
                <section className={css.probHero}><h3 className={css.h3}>{t('org.prob.hero')}</h3><div className={css.probHeroRow}><span className={css.probDay}>{t('org.prob.dayOf', { n: p.day, total: p.total })}</span>{p.scorecard.length > 0 && <span className={css.probAvg}>{t('org.prob.avgScore')} <strong>{Math.round(p.scorecard.reduce((a, x) => a + x.value, 0) / p.scorecard.length)}</strong></span>}</div><ProgressBar value={Math.min(100, (p.day / p.total) * 100)} tone="agent" label={t('org.prob.dayLabel')} /></section>
                <section><h3 className={css.h3}>{t('org.prob.timeline')}</h3><Timeline items={timeline} /></section>
                <section>
                  <h3 className={css.h3}>{t('org.prob.scorecard')}</h3>
                  {p.scorecard.length >= 3 && <div className={css.probRadarLg}><RadarChart axes={p.scorecard.map((x) => ({ id: loc(x.label, lang), label: loc(x.label, lang) }))} series={[{ id: 'score', label: t('org.wf.prob.score'), values: p.scorecard.map((x) => x.value) }]} max={100} legend={false} height={200} ariaLabel={t('org.wf.prob.radar')} /></div>}
                  {p.scorecard.length === 0 ? <p className={css.muted}>{t('org.prob.noScoreBody')}</p> : <div className={css.scores}>{p.scorecard.map((s, i) => <div key={i} className={css.score}><span>{loc(s.label, lang)}</span><ProgressBar value={s.value} tone={s.value >= 85 ? 'success' : s.value >= 75 ? 'agent' : 'warn'} label={loc(s.label, lang)} /><span className={css.num}>{s.value}</span></div>)}</div>}
                  <h3 className={css.h3}>{t('org.prob.testsTitle')}</h3>
                  <p className={css.muted}>{t('org.prob.tests', { pass: p.hiddenTests.pass, total: p.hiddenTests.total })} · {t('org.prob.testsHidden')}</p>
                </section>
              </>
            )}
            {(r.state === 'probation' || improving) && (
              <section>
                <h3 className={css.h3}>{t('org.prob.decide')}</h3>
                {!due && !improving && <Notice tone="info">{t('org.prob.early')}</Notice>}
                <RadioGroup name="prob" label={t('org.prob.decide')} appearance="card" value={choice} onChange={(v) => { setChoice(v as Decision) }} options={options} />
                {choice === 'extend' && <Field label={t('org.prob.extendBy')}><Segmented value={days} onChange={setDays} label={t('org.prob.extendBy')} options={['7', '14', '30'].map((d) => ({ value: d, label: t('org.hire.days', { n: d }) }))} /></Field>}
                <Field label={choice === 'improve' ? t('org.prob.improveGoal') : t('org.prob.note')} help={choice === 'improve' ? t('org.prob.improveHelp') : t('org.req.noteHelp')}><TextArea rows={2} value={note} onChange={(e) => { setNote(e.target.value) }} /></Field>
              </section>
            )}
            {log.length > 0 && <section><h3 className={css.h3}>{t('org.prob.log')}</h3><Timeline items={log.map((l) => ({ id: l.id, title: t(`org.prob.opt.${l.decision === 'pass' ? 'pass' : l.decision}`), meta: relativeTime(l.at, lang), ...(l.note ? { body: loc(l.note, lang) } : {}) }))} /></section>}
          </div>
        )}
      </StateGate>
    </Sheet>
  )
}

// ---------------- offboarding ----------------
/** Offboarding wizard (E7): impact preview → reason → duty handoff → proposal for the owner. */
export function OffboardingWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT()
  const lang = useLang()
  const data = useOrgData()
  const people = usePersonOptions({ agents: false })
  const [step, setStep] = useState(0)
  const [residentId, setResidentId] = useState('')
  const [kind, setKind] = useState<NonNullable<OffboardingExtra['reasonKind']>>('obsolete')
  const [reason, setReason] = useState('')
  const [handoff, setHandoff] = useState('')
  const [impact, setImpact] = useState<Awaited<ReturnType<typeof actions.workforcePage.previewOffboarding>> | null>(null)
  const [busy, setBusy] = useState(false)
  const [touched, setTouched] = useState(false)
  const candidates = data.residents.filter((r) => r.state === 'active' || r.state === 'probation' || r.state === 'improvement' || r.state === 'dormant')
  useEffect(() => { if (open) { setStep(0); setResidentId(search().get('resident') ?? ''); setReason(''); setHandoff(''); setTouched(false); setKind('obsolete') } }, [open])
  useEffect(() => { setImpact(null); if (!open || !residentId) return; let live = true; void actions.workforcePage.previewOffboarding(residentId).then((x) => { if (live) setImpact(x) }).catch((e: unknown) => { reportError(e) }); return () => { live = false } }, [open, residentId])
  const res = data.residents.find((r) => r.id === residentId)
  const needsHandoff = (impact?.duties ?? 0) + (impact?.openTasks ?? 0) + (impact?.roles ?? 0) > 0
  const steps = [{ id: 'who', label: t('org.off.step.who') }, { id: 'reason', label: t('org.off.step.reason') }, { id: 'handoff', label: t('org.off.step.handoff') }, { id: 'review', label: t('org.off.step.review') }]
  const err = { who: touched && !residentId ? t('org.off.whoError') : undefined, reason: touched && reason.trim() === '' ? t('org.off.reasonError') : undefined, handoff: touched && needsHandoff && handoff === '' ? t('org.off.handoffError') : undefined }
  const next = (): void => {
    setTouched(true)
    if (step === 0 && (!residentId || !impact)) return
    if (step === 1 && reason.trim() === '') return
    if (step === 2 && needsHandoff && handoff === '') return
    setTouched(false)
    setStep(step + 1)
  }
  const submit = async (): Promise<void> => {
    setBusy(true)
    try {
      const o = await actions.workforcePage.startOffboarding(residentId, reason.trim(), handoff || undefined, kind)
      toast({ title: t('org.off.proposed'), body: t('org.off.proposedBody'), tone: 'success' })
      navigate(`/workforce/offboarding/${o.id}`)
    } catch (e) { reportError(e, () => { void submit() }) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={onClose} title={t('org.off.title')} subtitle={t('org.off.subtitle')} width={540}
      footer={<><Button variant="ghost" onClick={step === 0 ? onClose : () => { setStep(step - 1) }}>{step === 0 ? t('common.cancel') : t('common.back')}</Button>{step < 3 ? <Button variant="primary" onClick={next}>{t('common.next')}</Button> : <Button variant="primary" loading={busy} onClick={() => { void submit() }}>{t('org.off.propose')}</Button>}</>}>
      <div className={css.detail}>
        <div className={css.stepHead}><span className={css.stepKicker}>{t('org.off.stepOf', { n: step + 1, total: steps.length })}</span><h3 className={css.stepTitle}>{steps[step]?.label}</h3><p className={css.muted}>{t(`org.off.stepHint.${steps[step]?.id ?? 'who'}`)}</p></div>
        <Stepper steps={steps} current={step} />
        {step === 0 && (
          <>
            <Field label={t('org.off.who')} required error={err.who}><Select value={residentId} onChange={setResidentId} placeholder={t('org.off.pickAgent')} options={candidates.map((c) => ({ value: c.id, label: `${loc(c.name, lang)} · ${t(`org.state.${c.state}`)}` }))} /></Field>
            {residentId !== '' && !impact && <SkeletonRows rows={3} label={t('common.loading')} />}
            {impact && res && (
              <section>
                <h3 className={css.h3}>{t('org.off.impact', { name: loc(res.name, lang) })}</h3>
                <div className={css.impact}>
                  {([['duties', impact.duties], ['openTasks', impact.openTasks], ['automations', impact.automations], ['roles', impact.roles], ['threads', impact.threads]] as const).map(([k, n]) => <div key={k} className={css.impactCell} data-zero={n === 0 || undefined}><span className={css.impactNum}>{n}</span><span className={css.muted}>{t(`org.off.impact.${k}`)}</span></div>)}
                </div>
                <p className={css.muted}>{t('org.off.impactHint')}</p>
              </section>
            )}
          </>
        )}
        {step === 1 && (
          <>
            <Field label={t('org.off.reasonKind')}><RadioGroup name="rk" label={t('org.off.reasonKind')} value={kind} onChange={(v) => { setKind(v as typeof kind) }} options={(['obsolete', 'performance', 'cost', 'other'] as const).map((k) => ({ value: k, label: t(`org.off.kind.${k}`) }))} /></Field>
            <Field label={t('org.off.reason')} required error={err.reason} help={t('org.off.reasonHelp')}><TextArea rows={4} autoFocus value={reason} onChange={(e) => { setReason(e.target.value) }} /></Field>
          </>
        )}
        {step === 2 && (
          <>
            <Field label={t('org.off.handoff')} required={needsHandoff} error={err.handoff} help={needsHandoff ? t('org.off.handoffHelp') : t('org.off.handoffNone')}><MemberPicker people={people} value={handoff} onChange={setHandoff} placeholder={t('org.role.pickHolder')} aria-label={t('org.off.handoff')} /></Field>
            {impact && <Notice tone="info">{t('org.off.handoffNote', { duties: impact.duties, tasks: impact.openTasks, roles: impact.roles })}</Notice>}
          </>
        )}
        {step === 3 && res && (
          <section>
            <dl className={css.facts}>
              <dt>{t('org.off.who')}</dt><dd>{loc(res.name, lang)}</dd>
              <dt>{t('org.off.reasonKind')}</dt><dd>{t(`org.off.kind.${kind}`)}</dd>
              <dt>{t('org.off.reason')}</dt><dd>{reason}</dd>
              <dt>{t('org.off.handoff')}</dt><dd>{handoff ? loc(people.find((x) => x.id === handoff)?.name ?? handoff, lang) : t('org.off.noHandoff')}</dd>
            </dl>
            <Notice tone="warn" title={t('org.off.reviewTitle')}>{t('org.off.reviewBody')}</Notice>
          </section>
        )}
      </div>
    </Sheet>
  )
}

/** Offboarding detail: owner decision (hold to confirm), execution progress, resume after failure, archived receipt. */
export function OffboardingDetail({ id, onClose }: { id: Id | undefined; onClose: () => void }) {
  const t = useT()
  const lang = useLang()
  const wf = useWorkforce()
  const people = usePeople()
  const v = wf.offboardings.find((x) => x.o.id === id)
  const [busy, setBusy] = useState(false)
  const act = async (fn: () => Promise<unknown>, ok?: string): Promise<void> => { setBusy(true); try { await fn(); if (ok) toast({ title: ok, tone: 'success' }) } catch (e) { reportError(e) } finally { setBusy(false) } }
  const name = v?.resident ? loc(v.resident.name, lang) : ''
  const handoff = v?.o.handoffToId ? people.find((p) => p.id === v.o.handoffToId) : undefined
  const failedIdx = v ? v.o.steps.findIndex((x) => !x.done) : -1
  return (
    <Sheet open={id !== undefined} onClose={onClose} title={v ? t('org.off.detailTitle', { name }) : t('org.off.title')} subtitle={t('org.off.title')} width={520}
      footer={v && v.phase === 'proposal' ? <><Button variant="secondary" loading={busy} onClick={() => { void act(() => actions.workforcePage.decideProposal(v.o.id, false), t('org.off.rejectedToast', { name })) }}>{t('org.reject')}</Button><Button variant="danger" holdToConfirm loading={busy} onConfirm={() => { void act(() => actions.workforcePage.decideProposal(v.o.id, true), t('org.off.approvedToast', { name })) }}>{t('org.off.holdApprove')}</Button></> : v && (v.phase === 'failed' || v.phase === 'stalled') ? <Button variant="primary" loading={busy} onClick={() => { void act(() => actions.workforcePage.resumeOffboarding(v.o.id)) }}>{t('org.off.resume')}</Button> : v?.phase === 'done' ? <Button variant="primary" onClick={() => { navigate(`/workforce/rehire/${v.o.residentId}`) }}>{t('org.arch.rehire')}</Button> : undefined}>
      <StateGate skeleton={<SkeletonRows rows={6} label={t('common.loading')} />} empty={<EmptyState compact title={t('org.off.gone')} primary={<Button onClick={onClose}>{t('common.close')}</Button>} />} isEmpty={id !== undefined && !v} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
        {v && (
          <div className={css.detail}>
            <div className={css.holderCard}><Avatar kind="agent" name={name} size={40} /><div className={css.holderCardText}><strong>{name}</strong><span className={css.muted}>{loc(v.o.reason, lang)}</span></div></div>
            {v.phase === 'proposal' && <Notice tone="warn" title={t('org.off.awaiting')}>{t('org.off.awaitingBody')}</Notice>}
            {(v.phase === 'failed' || v.phase === 'stalled') && <Notice tone="danger" title={v.phase === 'failed' ? t('org.off.failedTitle') : t('org.off.stalledTitle')}>{failedIdx >= 0 ? t('org.off.failedAt', { step: loc(v.o.steps[failedIdx]?.title ?? '', lang) }) : ''} {t('org.off.resumeHint')}</Notice>}
            {v.phase === 'rejected' && <Notice tone="info" title={t('org.off.rejectedTitle')}>{t('org.off.rejectedBody', { name })}</Notice>}
            {v.phase === 'done' && <Notice tone="success" title={t('org.off.receiptTitle')}>{t(Date.now() - (v.extra.completedAt ?? v.o.updatedAt) < 6e4 ? 'org.off.receiptBodyNow' : 'org.off.receiptBody', { name, when: relativeTime(v.extra.completedAt ?? v.o.updatedAt, lang) })}</Notice>}
            <section>
              <h3 className={css.h3}>{t('org.off.steps')}</h3>
              <Timeline items={v.o.steps.map((s, i) => ({ id: s.id, title: loc(s.title, lang), status: s.done ? 'done' as const : (v.phase === 'failed' || v.phase === 'stalled') && i === failedIdx ? 'failed' as const : v.phase === 'executing' && i === failedIdx ? 'current' as const : 'pending' as const }))} />
            </section>
            <dl className={css.facts}>
              <dt>{t('org.off.reasonKind')}</dt><dd>{v.extra.reasonKind ? t(`org.off.kind.${v.extra.reasonKind}`) : '—'}</dd>
              <dt>{t('org.off.handoff')}</dt><dd>{handoff ? loc(handoff.name, lang) : t('org.off.noHandoff')}</dd>
            </dl>
            <section><h3 className={css.h3}>{t('org.history')}</h3><RevisionList id={v.o.id} fields={{ state: t('org.status'), steps: t('org.off.steps') }} /></section>
          </div>
        )}
      </StateGate>
    </Sheet>
  )
}

/** Rehire dialog (E8): propose bringing an archived agent back on probation; the owner decides in the Archived tab or Inbox. */
export function RehireDialog({ id, onClose }: { id: Id | undefined; onClose: () => void }) {
  const t = useT()
  const lang = useLang()
  const data = useOrgData()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const r = data.residents.find((x) => x.id === id)
  const role = r ? data.roleView(r.roleId) : undefined
  useEffect(() => { setNote('') }, [id])
  const go = async (): Promise<void> => {
    if (!r) return
    setBusy(true)
    try { await actions.workforcePage.proposeRehire(r.id, note.trim() || t('org.rehire.defaultNote')); toast({ title: t('org.rehire.proposed', { name: loc(r.name, lang) }), tone: 'success' }); onClose() } catch (e) { reportError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={id !== undefined && !!r} onClose={onClose} title={t('org.rehire.title', { name: r ? loc(r.name, lang) : '' })} description={t('org.rehire.body')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void go() }}>{t('org.rehire.propose')}</Button></>}>
      <div className={css.detail}>
        {role && <Notice tone={role.vacant ? 'info' : 'warn'}>{role.vacant ? t('org.rehire.roleVacant', { role: loc(role.role.name, lang) }) : t('org.rehire.roleFilled', { role: loc(role.role.name, lang) })}</Notice>}
        <Field label={t('org.rehire.note')} help={t('org.rehire.noteHelp')}><TextArea rows={3} value={note} onChange={(e) => { setNote(e.target.value) }} /></Field>
      </div>
    </Dialog>
  )
}
