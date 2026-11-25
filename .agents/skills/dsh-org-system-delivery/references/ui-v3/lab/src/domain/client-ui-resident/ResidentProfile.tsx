/**
 * Resident profile (E6): identity card with stats, then Charter (draft → approval, revision history), Duties,
 * Autonomy matrix and budget, Memory facts (correct) and Threads. Pause / resume and offboarding start here.
 */
import { useEffect, useState } from 'react'
import { Avatar, BentoCell, BentoGrid, Button, Card, CardBody, CardHeader, ConflictNotice, EmptyState, IconPause, IconPlay, KpiCard, Menu, Notice, ProgressBar, Skeleton, StatusChip, Tabs, TextArea, TextInput, Timeline, confirm, toast, IconMore, Field, Select } from '../../ds/index.ts'
import { AreaChart, Gauge, Heatmap, Sparkline, Tracker, ProgressBar as BarChartProgress } from '../../ds/charts/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { cx } from '../../ds/index.ts'
import { actions, isRemoteError, store, useStore, type Fact, type Id, type Resident, type Text } from '../../store/index.ts'
import { charterHistoryOf, getOrg, residentCapabilitiesOf, type CharterProposal } from '../../store/domains/org.ts'
import { AgentCapabilitySummary, AgentConfigEditor, type AgentConfigDraft } from '../client-ui-org/agentConfigEditor.tsx'
import { RES_CHIP, reportError, useNarrow, useOrgData } from '../client-ui-org/model.ts'
import '../client-ui-org/i18n.ts'
import './i18n.ts'
import './i18nV4.ts'
import { activityFor } from './activity.ts'
import css from './resident.module.css'

type Tab = 'charter' | 'config' | 'duties' | 'autonomy' | 'memory' | 'threads'
const TABS: Tab[] = ['charter', 'config', 'duties', 'autonomy', 'memory', 'threads']

// ---------------- agent config (model, system prompt, skills, mcp, plugins) ----------------
function ConfigTab({ r, roleName }: { r: Resident; roleName: string }) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const resolved = residentCapabilitiesOf(r)
  const initialDraft = (): AgentConfigDraft => ({
    model: resolved.model,
    systemPrompt: loc(resolved.systemPrompt, lang),
    skills: [...resolved.skills],
    mcpServers: [...resolved.mcpServers],
    plugins: [...resolved.plugins],
  })
  const [draft, setDraft] = useState<AgentConfigDraft>(initialDraft)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const cur = residentCapabilitiesOf(r)
    setDraft({
      model: cur.model,
      systemPrompt: loc(cur.systemPrompt, lang),
      skills: [...cur.skills],
      mcpServers: [...cur.mcpServers],
      plugins: [...cur.plugins],
    })
  }, [r.id, r.revision, lang])

  const dirty =
    draft.model !== resolved.model ||
    draft.systemPrompt !== loc(resolved.systemPrompt, lang) ||
    draft.skills.join(',') !== resolved.skills.join(',') ||
    draft.mcpServers.join(',') !== resolved.mcpServers.join(',') ||
    draft.plugins.join(',') !== resolved.plugins.join(',')

  const generatePrompt = (): string => {
    const name = loc(r.name, lang)
    const dutiesText = r.duties.map((d) => `- ${loc(d.title, lang)} (${loc(d.cadence, lang)})`).join('\n')
    return zh
      ? `你是智能体「${name}」，担任「${roleName || '专项智能体'}」。\n\n核心章程：\n${loc(r.charter.text, lang)}\n\n常规职责：\n${dutiesText || '- 按需响应团队指派的任务'}\n\n边界与协作原则：\n- 所有重要结论需附带来源与验证证据。\n- 超出自主权限等级（ask/notify）的操作必须先请求负责人确认。`
      : `You are ${name}, serving as ${roleName || 'a specialist agent'}.\n\nCharter:\n${loc(r.charter.text, lang)}\n\nDuties:\n${dutiesText || '- Respond to assigned workspace tasks on demand'}\n\nGuardrails:\n- Cite sources and verification evidence for every decision.\n- Escalate any action exceeding your autonomy level before executing.`
  }

  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      await actions.residentProfile.updateCapabilities(r.id, {
        model: draft.model,
        systemPrompt: draft.systemPrompt.trim() === loc(resolved.systemPrompt, lang) ? resolved.systemPrompt : draft.systemPrompt.trim(),
        skills: draft.skills,
        mcpServers: draft.mcpServers,
        plugins: draft.plugins,
      })
      toast({ title: zh ? '已保存智能体配置' : 'Agent configuration saved', tone: 'success' })
    } catch (e) {
      reportError(e, () => { void save() })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={css.tab}>
      <AgentConfigEditor value={draft} onChange={setDraft} onGeneratePrompt={generatePrompt} />
      <div className={css.btnRow}>
        <Button variant="ghost" disabled={!dirty || busy} onClick={() => { setDraft(initialDraft()) }}>
          {zh ? '重置修改' : 'Reset'}
        </Button>
        <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => { void save() }}>
          {zh ? '保存智能体配置' : t('common.save')}
        </Button>
      </div>
    </div>
  )
}

// ---------------- charter ----------------
function CharterTab({ r }: { r: Resident }) {
  const t = useT()
  const lang = useLang()
  const org = useStore((s) => s.org ?? getOrg())
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState<CharterProposal | null>(null)
  const pending = org.charterProposals.find((p) => p.residentId === r.id && p.status === 'pending')
  const history = charterHistoryOf(r)
  const past = org.charterProposals.filter((p) => p.residentId === r.id && p.status !== 'pending')
  const startEdit = (seed?: Text): void => { setText(loc(seed ?? pending?.text ?? r.charter.text, lang)); setNote(''); setEditing(true) }
  const submit = async (): Promise<void> => {
    if (text.trim() === '') return
    setBusy(true)
    try { await actions.residentProfile.draftCharter(r.id, text.trim(), note.trim() || undefined); toast({ title: t('resident.charter.submitted'), body: t('resident.charter.submittedBody'), tone: 'success' }); setEditing(false) } catch (e) { reportError(e, () => { void submit() }) } finally { setBusy(false) }
  }
  const decide = async (p: CharterProposal, approve: boolean, force = false): Promise<void> => {
    setBusy(true)
    try { await actions.residentProfile.decideCharter(r.id, p.id, approve, force ? undefined : p.baseVersion); toast({ title: approve ? t('resident.charter.approved', { n: r.charter.version + 1 }) : t('resident.charter.rejected'), tone: 'success' }) } catch (e) { if (isRemoteError(e) && e.kind === 'conflict') setConflict(p); else reportError(e) } finally { setBusy(false) }
  }
  return (
    <div className={css.tab}>
      {conflict && <ConflictNotice title={t('common.conflictTitle')} body={t('resident.charter.conflict')} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')} onReload={() => { setConflict(null); clearForcedState() }} onKeepMine={() => { const p = conflict; setConflict(null); void decide(p, true, true) }} />}
      {pending && !editing && (
        <section className={css.draft}>
          <div className={css.draftHead}><StatusChip status="draft" label={t('resident.charter.draft')} /><span className={css.muted}>{t('resident.charter.draftBy', { when: relativeTime(pending.at, lang) })}</span><Button size="sm" variant="ghost" className={css.draftEdit} onClick={() => { startEdit() }}>{t('resident.charter.editDraft')}</Button></div>
          {pending.note && <p className={css.quote}>{loc(pending.note, lang)}</p>}
          <div className={css.compare}>
            <div><h4 className={css.h4}>{t('resident.charter.current', { n: r.charter.version })}</h4><p className={css.body}>{loc(r.charter.text, lang)}</p></div>
            <div><h4 className={css.h4}>{t('resident.charter.proposed')}</h4><p className={css.body}>{loc(pending.text, lang)}</p></div>
          </div>
          <div className={css.btnRow}><Button loading={busy} onClick={() => { void decide(pending, false) }}>{t('resident.charter.reject')}</Button><Button variant="primary" loading={busy} onClick={() => { void decide(pending, true) }}>{t('resident.charter.approve')}</Button></div>
        </section>
      )}
      {editing ? (
        <section className={css.editor}>
          <Field label={t('resident.charter.editTitle')} help={t('resident.charter.editHelp')}><TextArea rows={7} autoFocus value={text} onChange={(e) => { setText(e.target.value) }} /></Field>
          <Field label={t('resident.charter.why')} help={t('resident.charter.whyHelp')}><TextInput value={note} onChange={(e) => { setNote(e.target.value) }} /></Field>
          <div className={css.btnRow}><Button variant="ghost" onClick={() => { setEditing(false) }}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} disabled={text.trim() === ''} onClick={() => { void submit() }}>{t('resident.charter.submit')}</Button></div>
        </section>
      ) : (
        <section>
          <div className={css.sectionHead}><h3 className={css.h3}>{t('resident.charter.title')}<span className={css.version}>{t('resident.charter.version', { n: r.charter.version })}</span></h3><Button onClick={() => { navigate(`/session/new?creator=charter&resident=${r.id}`) }}>{t('resident.charter.propose')}</Button></div>
          <p className={css.charter}>{loc(r.charter.text, lang)}</p>
        </section>
      )}
      <section>
        <h3 className={css.h3}>{t('resident.charter.history')}</h3>
        <Timeline items={[
          ...history.map((v, i) => ({ id: `v${v.version}`, status: i === 0 ? 'current' as const : 'done' as const, title: t('resident.charter.versionTitle', { n: v.version }), meta: relativeTime(v.at, lang), body: (
            <span className={css.histBody}><span className={css.clamp}>{loc(v.text, lang)}</span>{i > 0 && <Button size="sm" variant="ghost" onClick={() => { startEdit(v.text) }}>{t('resident.charter.proposeAgain')}</Button>}</span>) })),
          ...past.filter((p) => p.status === 'rejected').slice(0, 2).map((p) => ({ id: p.id, status: 'failed' as const, title: t('resident.charter.rejectedDraft'), meta: relativeTime(p.decidedAt ?? p.at, lang), body: <span className={css.clamp}>{loc(p.text, lang)}</span> })),
        ]} />
      </section>
    </div>
  )
}

// ---------------- duties ----------------
function DutiesTab({ r }: { r: Resident }) {
  const t = useT()
  const lang = useLang()
  const [title, setTitle] = useState('')
  const [cadence, setCadence] = useState('daily')
  const canEdit = store.hasMethod('residentProfile.addDuty')
  const add = async (): Promise<void> => {
    if (title.trim() === '') return
    try { await actions.residentProfile.addDuty(r.id, title.trim(), t(`resident.cadence.${cadence}`)); setTitle('') } catch (e) { reportError(e) }
  }
  const remove = async (id: Id): Promise<void> => {
    const d = r.duties.find((x) => x.id === id)
    if (!d) return
    try { await actions.residentProfile.removeDuty(r.id, id); toast({ title: t('resident.duties.removed'), tone: 'success', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void actions.residentProfile.addDuty(r.id, d.title, d.cadence) } } }) } catch (e) { reportError(e) }
  }
  return (
    <div className={css.tab}>
      {r.duties.length === 0 ? <EmptyState compact title={t('resident.duties.empty')} body={t('resident.duties.emptyBody')} /> : (
        <div className={css.rows}>{r.duties.map((d) => <div key={d.id} className={`${css.rowLine} ${css.dutyRow}`}><span className={css.rowMain}>{loc(d.title, lang)}</span><span className={css.muted}>{loc(d.cadence, lang)}</span>{canEdit && <span className={css.dutyDel}><Button size="sm" variant="ghost" onClick={() => { void remove(d.id) }}>{t('common.delete')}</Button></span>}</div>)}</div>
      )}
      {canEdit ? (
        <div className={css.addRow}>
          <TextInput value={title} placeholder={t('resident.duties.placeholder')} aria-label={t('resident.duties.placeholder')} onChange={(e) => { setTitle(e.target.value) }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add() } }} />
          <Select aria-label={t('resident.duties.cadence')} value={cadence} onChange={setCadence} options={(['ondemand', 'daily', 'weekly', 'monthly'] as const).map((c) => ({ value: c, label: t(`resident.cadence.${c}`) }))} />
          <Button disabled={title.trim() === ''} onClick={() => { void add() }}>{t('common.add')}</Button>
        </div>
      ) : <Notice tone="info">{t('common.missingMethod')}</Notice>}
    </div>
  )
}

// ---------------- autonomy ----------------
function AutonomyTab({ r }: { r: Resident }) {
  const t = useT()
  const f = useFormat()
  const [budget, setBudget] = useState(String(r.budget))
  useEffect(() => { setBudget(String(r.budget)) }, [r.budget])
  const change = async (cap: string, level: 'ask' | 'notify' | 'auto'): Promise<void> => {
    const cur = r.autonomy.find((a) => a.capability === cap)
    if (!cur || cur.level === level) return
    const raise = ['ask', 'notify', 'auto'].indexOf(level) > ['ask', 'notify', 'auto'].indexOf(cur.level)
    if (raise && level === 'auto') {
      const ok = await confirm({ title: t('resident.autonomy.raiseTitle', { cap: t(`resident.cap.${cap}`) }), body: t('resident.autonomy.raiseBody'), confirmLabel: t('resident.autonomy.raise'), tone: 'danger' })
      if (!ok) return
    }
    try { await actions.residentProfile.setAutonomy(r.id, cap, level); toast({ title: t('common.saved'), tone: 'success', durationMs: 2500 }) } catch (e) { reportError(e) }
  }
  const saveBudget = async (): Promise<void> => { const n = Number(budget); if (!(n > 0)) return; try { await actions.residentProfile.setBudget(r.id, n); toast({ title: t('common.saved'), tone: 'success', durationMs: 2500 }) } catch (e) { reportError(e) } }
  const pct = r.budget > 0 ? (r.stats.cost / r.budget) * 100 : 0
  return (
    <div className={css.tab}>
      <section>
        <h3 className={css.h3}>{t('resident.autonomy.matrix')}</h3>
        <p className={css.muted}>{t('resident.autonomy.help')}</p>
        <div className={css.matrix} role="table" aria-label={t('resident.autonomy.matrix')}>
          <div className={css.matrixHead} role="row"><span role="columnheader">{t('resident.autonomy.capability')}</span><span role="columnheader">{t('resident.autonomy.level')}</span><span role="columnheader" className={css.capCol}>{t('resident.autonomy.cap')}</span></div>
          {r.autonomy.map((a) => (
            <div key={a.capability} className={css.matrixRow} role="row">
              <span role="cell" className={css.cellStack}><span>{t(`resident.cap.${a.capability}`)}</span><code className={css.code}>{a.capability}</code></span>
              <span role="cell" className={css.levelCell}><Select value={a.level} onChange={(v) => { void change(a.capability, v as 'ask' | 'notify' | 'auto') }} aria-label={t(`resident.cap.${a.capability}`)} options={(['ask', 'notify', 'auto'] as const).map((l) => ({ value: l, label: t(`org.autonomy.${l}`) }))} /></span>
              <span role="cell" className={css.capCol}>{a.cap ? a.cap.replace(/\s*\/\s*day$/, t('resident.perDay')) : '—'}</span>
            </div>
          ))}
        </div>
      </section>
      <section>
        <h3 className={css.h3}>{t('resident.budget.title')}</h3>
        <ProgressBar value={pct} tone={pct > 90 ? 'danger' : pct > 70 ? 'warn' : 'agent'} label={t('resident.budget.title')} />
        <p className={css.muted}>{t('resident.budget.spent', { spent: f.money(Math.round(r.stats.cost)), budget: f.money(r.budget) })}</p>
        <div className={css.addRow}><TextInput type="number" min={1} value={budget} aria-label={t('resident.budget.title')} icon={<span aria-hidden="true">$</span>} onChange={(e) => { setBudget(e.target.value) }} /><Button disabled={!(Number(budget) > 0) || Number(budget) === r.budget} onClick={() => { void saveBudget() }}>{t('common.save')}</Button></div>
      </section>
    </div>
  )
}

// ---------------- memory ----------------
function FactRow({ r, fact }: { r: Resident; fact: Fact }) {
  const t = useT()
  const lang = useLang()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(loc(fact.text, lang))
  const [busy, setBusy] = useState(false)
  const save = async (): Promise<void> => {
    if (text.trim() === '') return
    setBusy(true)
    try { await actions.residentProfile.correctFact(r.id, fact.id, text.trim() === loc(fact.text, lang) ? fact.text : text.trim()); toast({ title: t('resident.memory.corrected'), tone: 'success' }); setEditing(false) } catch (e) { reportError(e, () => { void save() }) } finally { setBusy(false) }
  }
  return (
    <div className={css.fact}>
      {editing ? (
        <>
          <TextArea rows={2} autoFocus value={text} aria-label={t('resident.memory.correct')} onChange={(e) => { setText(e.target.value) }} />
          <div className={css.btnRow}><Button size="sm" variant="ghost" onClick={() => { setEditing(false); setText(loc(fact.text, lang)) }}>{t('common.cancel')}</Button><Button size="sm" variant="primary" loading={busy} onClick={() => { void save() }}>{t('common.save')}</Button></div>
        </>
      ) : (
        <>
          <div className={css.factMain}><span>{loc(fact.text, lang)}</span>{fact.corrected && <StatusChip status="done" label={t('resident.memory.correctedChip')} />}</div>
          <div className={css.factMeta}><span className={css.muted}>{t('resident.memory.source', { source: loc(fact.source, lang), when: relativeTime(fact.at, lang) })}</span><Button size="sm" variant="ghost" onClick={() => { setEditing(true) }}>{t('resident.memory.correct')}</Button></div>
        </>
      )}
    </div>
  )
}
function MemoryTab({ r }: { r: Resident }) {
  const t = useT()
  if (r.facts.length === 0) return <EmptyState compact title={t('resident.memory.empty')} body={t('resident.memory.emptyBody')} />
  return <div className={css.tab}><p className={css.muted}>{t('resident.memory.help')}</p><div className={css.rows}>{r.facts.map((f) => <FactRow key={f.id} r={r} fact={f} />)}</div></div>
}

// ---------------- threads ----------------
function ThreadsTab({ r }: { r: Resident }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const org = useStore((s) => s.org ?? getOrg())
  const sessions = useStore((s) => s.c.sessions)
  const threads = org.threads[r.id] ?? []
  if (threads.length === 0) return <EmptyState compact title={t('resident.threads.empty')} body={t('resident.threads.emptyBody')} primary={<Button onClick={() => { navigate(ROUTES.newSession) }}>{t('resident.chat')}</Button>} />
  return (
    <div className={css.rows}>
      {threads.map((th) => {
        const sid = th.sessionIndex !== undefined ? sessions[th.sessionIndex]?.id : undefined
        return (
          <div key={th.id} className={css.rowLine} data-clickable={sid ? true : undefined} role={sid ? 'button' : undefined} tabIndex={sid ? 0 : undefined} onClick={() => { if (sid) navigate(ROUTES.session(sid)) }} onKeyDown={(e) => { if (sid && e.key === 'Enter') navigate(ROUTES.session(sid)) }}>
            <span className={css.rowMain}>{loc(th.title, lang)}</span>
            <span className={css.muted}>{relativeTime(th.at, lang)}</span>
            <span className={css.num}>{f.money(th.cost)}</span>
            <StatusChip status={th.status === 'idle' ? 'done' : th.status === 'running' ? 'running' : 'needs-you'} label={t(`resident.thread.${th.status}`)} />
          </div>
        )
      })}
    </div>
  )
}

/** Hero card: large agent avatar, status and model chips, facts and the budget gauge. */
function Hero({ r, role, circle }: { r: Resident; role: string; circle: string }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const name = loc(r.name, lang)
  const caps = residentCapabilitiesOf(r)
  const pct = r.budget > 0 ? Math.min(100, (r.stats.cost / r.budget) * 100) : 0
  const hot = pct > 85
  return (
    <Card padded={false} className={css.hero}>
      <div className={css.heroBand} aria-hidden="true" />
      <div className={css.heroBody}>
        <span className={css.avatarWrap} data-state={r.state}><Avatar kind="agent" name={name} size={72} status={r.paused ? 'away' : Date.now() - r.heartbeatAt < 3600_000 ? 'online' : 'offline'} /></span>
        <div className={css.heroText}>
          <div className={css.chips}>
            <StatusChip status={r.paused ? 'paused' : RES_CHIP[r.state]} label={r.paused ? t('org.paused') : t(`org.state.${r.state}`)} />
            <span className={css.modelChip}>{caps.model}</span>
            {r.probation && r.state === 'probation' && <span className={css.modelChip}>{t('org.prob.day', { n: r.probation.day, total: r.probation.total })}</span>}
          </div>
          <dl className={css.heroFacts}>
            <div><dt>{t('resident.hero.owner')}</dt><dd>{role || '—'}</dd></div>
            <div><dt>{t('resident.hero.circle')}</dt><dd>{circle}</dd></div>
            <div><dt>{t('resident.hero.autonomy')}</dt><dd>{(() => { const lead = r.autonomy.find((a) => a.capability === 'space.write') ?? r.autonomy[0]; return lead ? t(`org.autonomy.${lead.level}`) : '—' })()}</dd></div>
          </dl>
          <AgentCapabilitySummary skills={caps.skills} mcpServers={caps.mcpServers} plugins={caps.plugins} />
          <span className={css.muted}>{t('resident.heartbeat', { when: relativeTime(r.heartbeatAt, lang) })} · {t('resident.hero.joined', { when: relativeTime(r.createdAt, lang) })}</span>
        </div>
        <div className={css.heroGauge}>
          <Gauge value={pct} size={168} from={hot ? 'amber' : 'indigo'} to={hot ? 'rose' : 'violet'} label={`${Math.round(pct)}%`} caption={t('resident.hero.budget')} ariaLabel={t('resident.hero.budget')} />
          <span className={css.gaugeNote}>{t('resident.hero.budgetCaption', { spent: f.money(Math.round(r.stats.cost)), budget: f.money(r.budget) })}</span>
        </div>
        {r.state === 'probation' && <Button size="sm" className={cx(css.heroAction)} onClick={() => { navigate(`/workforce/probation/${r.id}`) }}>{t('resident.review')}</Button>}
      </div>
    </Card>
  )
}

/** KPI band plus activity heatmap, cost area chart and run tracker. */
function Insights({ r }: { r: Resident }) {
  const t = useT()
  const f = useFormat()
  const lang = useLang()
  const a = activityFor(r)
  const totalHeat = a.heat.reduce((s, x) => s + x.value, 0)
  const rate = a.runs.filter((x) => x.status !== 'none')
  const ok = rate.filter((x) => x.status === 'ok').length
  const cats = a.cost.map((x) => f.date(x.at, 'monthDay'))
  void lang
  return (
    <>
      <BentoGrid columns={4}>
        <KpiCard label={t('resident.stat.tasks')} value={r.stats.tasksDone} chart={<Sparkline data={a.tasks14} height={36} color="indigo" labels={a.tasks14.map((_, i) => t('resident.stat.spark') + ' ' + (i + 1))} />} />
        <KpiCard label={t('resident.stat.cost')} value={f.money(Math.round(r.stats.cost))} comparison={t('resident.stat.ofBudget', { n: f.money(r.budget) })} chart={<Sparkline data={a.cost.map((x) => x.value)} height={36} color="violet" />} />
        <KpiCard label={t('resident.stat.uptime')} value={r.stats.uptime} decimals={1} unit="%" chart={<BarChartProgress value={r.stats.uptime} color="emerald" size="sm" ariaLabel={t('resident.stat.uptime')} />} />
        <KpiCard label={t('resident.stat.accept')} value={r.stats.accept} unit="%" chart={<BarChartProgress value={r.stats.accept} color="sky" to="indigo" size="sm" ariaLabel={t('resident.stat.accept')} />} />
      </BentoGrid>
      <BentoGrid columns={4}>
        <BentoCell span={2}>
          <CardHeader title={t('resident.activity.title')} subtitle={t('resident.activity.sub')} actions={<span className={css.pill}>{t('resident.activity.total', { n: totalHeat })}</span>} />
          <CardBody><Heatmap data={a.heat} weeks={13} color="indigo" format={(n) => t('resident.activity.tasks', { n })} ariaLabel={t('resident.activity.title')} /></CardBody>
        </BentoCell>
        <BentoCell span={2}>
          <CardHeader title={t('resident.cost.title')} subtitle={t('resident.cost.sub')} />
          <CardBody><AreaChart height={176} legend={false} categories={cats} series={[{ id: 'cost', label: t('resident.cost.series'), data: a.cost.map((x) => x.value), color: 'violet' }]} format={(n) => f.money(n)} axisFormat={(n) => f.money(n)} ariaLabel={t('resident.cost.title')} /></CardBody>
        </BentoCell>
        <BentoCell span={4}>
          <CardHeader title={t('resident.runs.title')} subtitle={t('resident.runs.sub')} actions={rate.length > 0 ? <span className={css.pill}>{t('resident.runs.rate', { n: Math.round((ok / rate.length) * 100) })}</span> : undefined} />
          <CardBody><Tracker height={40} items={a.runs.map((x) => ({ status: x.status, label: f.date(x.at, 'monthDay'), detail: t(`resident.runs.${x.status}`) }))} statusLabels={{ ok: t('resident.runs.ok'), warn: t('resident.runs.warn'), down: t('resident.runs.down'), none: t('resident.runs.none') }} ariaLabel={t('resident.runs.title')} /></CardBody>
        </BentoCell>
      </BentoGrid>
    </>
  )
}

function ProfileSkeleton({ label }: { label: string }) {
  return (
    <div className={css.skeleton} role="status" aria-busy="true" aria-label={label}>
      <Card><Skeleton width={160} height={72} radius={16} /><div className={css.skelGap} /><Skeleton height={14} width="50%" /></Card>
      <BentoGrid columns={4}>{[0, 1, 2, 3].map((i) => <Card key={i}><Skeleton width="40%" height={12} /><div className={css.skelGap} /><Skeleton width="55%" height={30} radius={8} /></Card>)}</BentoGrid>
      <Card><Skeleton height={220} radius={12} /></Card>
    </div>
  )
}

/** The profile page for one resident (route `/resident/:id`, tab in `?tab=`). */
export function ResidentProfile({ id, tab }: { id: Id; tab: string | null }) {
  const t = useT()
  const lang = useLang()
  const data = useOrgData()
  const org = useStore((s) => s.org ?? getOrg())
  const r = data.residents.find((x) => x.id === id)
  const current: Tab = (TABS as string[]).includes(tab ?? '') ? (tab as Tab) : 'charter'
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState(false)
  const role = r ? data.roleView(r.roleId) : undefined
  const tight = useNarrow(480)
  const pendingCharters = org.charterProposals.filter((p) => p.residentId === id && p.status === 'pending').length
  const togglePause = async (): Promise<void> => {
    if (!r) return
    setBusy(true)
    try { await actions.residentProfile.setPaused(r.id, !r.paused); toast({ title: r.paused ? t('resident.resumed') : t('resident.paused'), tone: 'success' }) } catch (e) { reportError(e) } finally { setBusy(false) }
  }
  const name = r ? loc(r.name, lang) : t('resident.title')
  return (
    <Page title={name} subtitle={r ? `${role ? loc(role.role.name, lang) : ''}${role ? ' · ' : ''}${data.circleName(r.circleId)}` : undefined}
      breadcrumb={[{ label: t('shell.nav.members'), onClick: () => { navigate(ROUTES.members) } }, { label: name }]}
      actions={r && r.state !== 'archived' ? <>
        <Button icon={r.paused ? <IconPlay size={14} /> : <IconPause size={14} />} loading={busy} onClick={() => { void togglePause() }}>{r.paused ? t('resident.resume') : t('resident.pause')}</Button>
        <Button variant="accent" onClick={() => { navigate(`/session/new?creator=agent&resident=${r.id}`) }}>{t('resident.chat')}</Button>
        <Menu open={menu} onClose={() => { setMenu(false) }} portal align="end" anchor={<Button iconOnly aria-label={t('common.more')} icon={<IconMore size={16} />} onClick={() => { setMenu(!menu) }} />}
          onSelect={(mid) => { setMenu(false); navigate(mid === 'org' ? `/org/role/${r.roleId}` : `/session/new?creator=offboard&resident=${r.id}`) }}
          items={[{ id: 'org', label: t('resident.inChart') }, { id: 'off', label: t('resident.offboard'), danger: true }]} />
      </> : undefined}>
      <StateGate skeleton={<ProfileSkeleton label={t('common.loading')} />} isEmpty={!r}
        empty={<EmptyState illustration="agents" title={t('resident.gone')} body={t('resident.goneBody')} primary={<Button onClick={() => { navigate(ROUTES.members) }}>{t('resident.backToMembers')}</Button>} />}
        onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
        {r && (
          <>
            <Hero r={r} role={role ? loc(role.role.name, lang) : ''} circle={data.circleName(r.circleId)} />
            {r.state === 'archived' && <Notice tone="info" title={t('resident.archived')} action={<Button size="sm" onClick={() => { navigate(`/workforce/rehire/${r.id}`) }}>{t('org.arch.rehire')}</Button>}>{t('resident.archivedBody')}</Notice>}
            {r.state === 'offboarding' && <Notice tone="warn" title={t('resident.offboarding')} action={<Button size="sm" onClick={() => { navigate('/workforce/offboarding') }}>{t('org.review')}</Button>}>{t('resident.offboardingBody')}</Notice>}
            {r.state === 'improvement' && org.improvement[r.id] && <Notice tone="warn" title={t('org.prob.improveGoal')} action={<Button size="sm" onClick={() => { navigate(`/workforce/probation/${r.id}`) }}>{t('org.decide')}</Button>}>{loc(org.improvement[r.id]?.goal ?? '', lang)}</Notice>}
            <Insights r={r} />
            <Card padded={false} className={css.panel}>
              <div className={css.tabsBar}><Tabs value={current} onChange={(v) => { setQuery('tab', v === 'charter' ? null : v, { replace: true }) }} label={t('resident.title')} items={TABS.map((x) => {
                const caps = residentCapabilitiesOf(r)
                const label = x === 'config' ? (lang === 'zh' ? '能力配置' : 'Agent config') : t(`resident.tab.${x}`)
                return { value: x, label, ...(tight ? {} : { ...(x === 'charter' && pendingCharters > 0 ? { count: pendingCharters } : {}), ...(x === 'config' ? { count: caps.skills.length + caps.mcpServers.length + caps.plugins.length } : {}), ...(x === 'duties' ? { count: r.duties.length } : {}), ...(x === 'memory' ? { count: r.facts.length } : {}) }) }
              })} /></div>
              <div role="tabpanel" className={css.panelBody}>
                {current === 'charter' && <CharterTab r={r} />}
                {current === 'config' && <ConfigTab r={r} roleName={role ? loc(role.role.name, lang) : ''} />}
                {current === 'duties' && <DutiesTab r={r} />}
                {current === 'autonomy' && <AutonomyTab r={r} />}
                {current === 'memory' && <MemoryTab r={r} />}
                {current === 'threads' && <ThreadsTab r={r} />}
              </div>
            </Card>
          </>
        )}
      </StateGate>
    </Page>
  )
}
