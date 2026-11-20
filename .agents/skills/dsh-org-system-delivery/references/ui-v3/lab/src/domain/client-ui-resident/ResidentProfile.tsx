/**
 * Resident profile (E6): identity card with stats, then Charter (draft → approval, revision history), Duties,
 * Autonomy matrix and budget, Memory facts (correct) and Threads. Pause / resume and offboarding start here.
 */
import { useEffect, useState } from 'react'
import { Avatar, Button, ConflictNotice, EmptyState, IconPause, IconPlay, Menu, Notice, ProgressBar, Segmented, SkeletonRows, StatStrip, StatusChip, Tabs, TextArea, TextInput, Timeline, Tooltip, confirm, toast, IconMore, Field, Select } from '../../ds/index.ts'
import { loc, relativeTime, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { actions, isRemoteError, store, useStore, type Fact, type Id, type Resident, type Text } from '../../store/index.ts'
import { charterHistoryOf, getOrg, type CharterProposal } from '../../store/domains/org.ts'
import { RES_CHIP, reportError, useNarrow, useOrgData } from '../client-ui-org/model.ts'
import '../client-ui-org/i18n.ts'
import './i18n.ts'
import css from './resident.module.css'

type Tab = 'charter' | 'duties' | 'autonomy' | 'memory' | 'threads'
const TABS: Tab[] = ['charter', 'duties', 'autonomy', 'memory', 'threads']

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
          <div className={css.draftHead}><StatusChip status="draft" label={t('resident.charter.draft')} /><span className={css.muted}>{t('resident.charter.draftBy', { when: relativeTime(pending.at, lang) })}</span></div>
          {pending.note && <p className={css.quote}>{loc(pending.note, lang)}</p>}
          <div className={css.compare}>
            <div><h4 className={css.h4}>{t('resident.charter.current', { n: r.charter.version })}</h4><p className={css.body}>{loc(r.charter.text, lang)}</p></div>
            <div><h4 className={css.h4}>{t('resident.charter.proposed')}</h4><p className={css.body}>{loc(pending.text, lang)}</p></div>
          </div>
          <div className={css.btnRow}><Button variant="ghost" onClick={() => { startEdit() }}>{t('resident.charter.editDraft')}</Button><Button loading={busy} onClick={() => { void decide(pending, false) }}>{t('resident.charter.reject')}</Button><Button variant="primary" loading={busy} onClick={() => { void decide(pending, true) }}>{t('resident.charter.approve')}</Button></div>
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
          <div className={css.sectionHead}><h3 className={css.h3}>{t('resident.charter.title')}<span className={css.version}>{t('resident.charter.version', { n: r.charter.version })}</span></h3><Button onClick={() => { startEdit(r.charter.text) }}>{t('resident.charter.propose')}</Button></div>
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
        <div className={css.rows}>{r.duties.map((d) => <div key={d.id} className={css.rowLine}><span className={css.rowMain}>{loc(d.title, lang)}</span><span className={css.muted}>{loc(d.cadence, lang)}</span>{canEdit && <Button size="sm" variant="ghost" onClick={() => { void remove(d.id) }}>{t('common.delete')}</Button>}</div>)}</div>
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
              <span role="cell"><Segmented value={a.level} onChange={(v) => { void change(a.capability, v) }} label={t(`resident.cap.${a.capability}`)} options={(['ask', 'notify', 'auto'] as const).map((l) => ({ value: l, label: t(`org.autonomy.${l}`) }))} /></span>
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

/** The profile page for one resident (route `/resident/:id`, tab in `?tab=`). */
export function ResidentProfile({ id, tab }: { id: Id; tab: string | null }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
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
        <Button variant="accent" onClick={() => { navigate(ROUTES.newSession) }}>{t('resident.chat')}</Button>
        <Menu open={menu} onClose={() => { setMenu(false) }} portal align="end" anchor={<Button iconOnly aria-label={t('common.more')} icon={<IconMore size={16} />} onClick={() => { setMenu(!menu) }} />}
          onSelect={(mid) => { setMenu(false); navigate(mid === 'org' ? `/org/role/${r.roleId}` : `/workforce/offboarding/new?resident=${r.id}`) }}
          items={[{ id: 'org', label: t('resident.inChart') }, { id: 'off', label: t('resident.offboard'), danger: true }]} />
      </> : undefined}
      tabs={r ? <Tabs value={current} onChange={(v) => { setQuery('tab', v === 'charter' ? null : v, { replace: true }) }} label={t('resident.title')} items={TABS.map((x) => ({ value: x, label: t(`resident.tab.${x}`), ...(tight ? {} : { ...(x === 'charter' && pendingCharters > 0 ? { count: pendingCharters } : {}), ...(x === 'duties' ? { count: r.duties.length } : {}), ...(x === 'memory' ? { count: r.facts.length } : {}) }) }))} /> : undefined}>
      <StateGate skeleton={<SkeletonRows rows={7} avatar label={t('common.loading')} />} isEmpty={!r}
        empty={<EmptyState icon={<Avatar kind="agent" name="?" size={40} />} title={t('resident.gone')} body={t('resident.goneBody')} primary={<Button onClick={() => { navigate(ROUTES.members) }}>{t('resident.backToMembers')}</Button>} />}
        onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
        {r && (
          <>
            <section className={css.idCard}>
              <span className={css.avatarWrap} data-state={r.state}><Avatar kind="agent" name={name} size={56} status={r.paused ? 'away' : Date.now() - r.heartbeatAt < 3600_000 ? 'online' : 'offline'} /></span>
              <div className={css.idText}>
                <div className={css.chips}>
                  <StatusChip status={r.paused ? 'paused' : RES_CHIP[r.state]} label={r.paused ? t('org.paused') : t(`org.state.${r.state}`)} />
                  <span className={css.modelChip}>{r.model}</span>
                  {r.probation && (r.state === 'probation') && <span className={css.modelChip}>{t('org.prob.day', { n: r.probation.day, total: r.probation.total })}</span>}
                </div>
                <span className={css.muted}>{t('resident.heartbeat', { when: relativeTime(r.heartbeatAt, lang) })} · {t('resident.since', { when: relativeTime(r.createdAt, lang) })}</span>
              </div>
              {r.state === 'probation' && <Button size="sm" onClick={() => { navigate(`/workforce/probation/${r.id}`) }}>{t('resident.review')}</Button>}
            </section>
            {r.state === 'archived' && <Notice tone="info" title={t('resident.archived')} action={<Button size="sm" onClick={() => { navigate(`/workforce/rehire/${r.id}`) }}>{t('org.arch.rehire')}</Button>}>{t('resident.archivedBody')}</Notice>}
            {r.state === 'offboarding' && <Notice tone="warn" title={t('resident.offboarding')} action={<Button size="sm" onClick={() => { navigate('/workforce/offboarding') }}>{t('org.review')}</Button>}>{t('resident.offboardingBody')}</Notice>}
            {r.state === 'improvement' && org.improvement[r.id] && <Notice tone="warn" title={t('org.prob.improveGoal')} action={<Button size="sm" onClick={() => { navigate(`/workforce/probation/${r.id}`) }}>{t('org.decide')}</Button>}>{loc(org.improvement[r.id]?.goal ?? '', lang)}</Notice>}
            <StatStrip items={[
              { label: t('resident.stat.tasks'), value: r.stats.tasksDone },
              { label: t('resident.stat.cost'), value: f.money(Math.round(r.stats.cost)), unit: t('resident.stat.ofBudget', { n: f.money(r.budget) }) },
              { label: t('resident.stat.uptime'), value: f.num(r.stats.uptime, { maximumFractionDigits: 1 }), unit: '%' },
              { label: t('resident.stat.accept'), value: r.stats.accept, unit: '%' },
            ]} />
            <div role="tabpanel">
              {current === 'charter' && <CharterTab r={r} />}
              {current === 'duties' && <DutiesTab r={r} />}
              {current === 'autonomy' && <AutonomyTab r={r} />}
              {current === 'memory' && <MemoryTab r={r} />}
              {current === 'threads' && <ThreadsTab r={r} />}
            </div>
          </>
        )}
      </StateGate>
    </Page>
  )
}
