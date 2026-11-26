/**
 * Goals (F3): Objectives with Owner + Contributors/Participants, Key Results, manual check-in, in-place Sheet editing, and delete with undo.
 * ("North Star" banner completely removed.)
 */
import { LayoutSkeleton } from '../../domain/client-ui-goals-dashboards/LayoutSkeleton.tsx'
import kpiBand from '../../domain/client-ui-goals-dashboards/KpiBand.module.css'
import { useEffect, useState } from 'react'
import { BentoCell, BentoGrid, Button, Dialog, EmptyState, Field, FilterBar, IconAlertCircle, IconEdit, IconPlus, IconTrash, KpiCard, MemberPicker, Segmented, Select, Sheet, TextInput, toast, type FilterChip } from '../../ds/index.ts'
import { ProgressBar, RadialProgress } from '../../ds/charts/index.ts'
import { actions, usePeople, useStore, store, type Health, type KeyResult, type Objective } from '../../store/index.ts'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { clearForcedState } from '../../app/screenState.tsx'
import { toastUndo } from '../../app/undo.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { GoalCard, daysLeft, krProgress, objectiveProgress } from '../../domain/client-ui-goals-dashboards/GoalCard.tsx'
import { ActionMenu } from '../work/ActionMenu.tsx'
import { reportError, SheetStates } from './parts.tsx'
import './i18n.ts'
import './i18n2.ts'
import css from './goals.module.css'

const iso = (n: number): string => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10) }

function CheckInDialog({ target, onClose }: { target: { o: Objective; k: KeyResult } | null; onClose: () => void }) {
  const t = useT()
  const lang = useLang()
  const [value, setValue] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (target) { setValue(String(target.k.current)); setNote('') } }, [target])
  const num = Number(value)
  const lo = target ? Math.min(target.k.start, target.k.target) : 0
  const hi = target ? Math.max(target.k.start, target.k.target) : 0
  const outOfRange = value.trim() !== '' && !Number.isNaN(num) && (num < lo || num > hi)
  const bad = value.trim() === '' || Number.isNaN(num) || outOfRange
  const save = async (): Promise<void> => {
    if (!target || bad) return
    setBusy(true)
    try { await actions.goalsPage.checkIn(target.o.id, target.k.id, num, note.trim() || undefined); toast({ title: t('goals.checkin.saved'), tone: 'success' }); onClose() } catch (e) { reportError(e, () => { void save() }) } finally { setBusy(false) }
  }
  return (
    <Dialog open={target !== null} onClose={onClose} title={t('goals.checkin.title')} description={target ? loc(target.k.title, lang) : undefined}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} disabled={bad} onClick={() => { void save() }}>{t('goals.checkin.save')}</Button></>}>
      <div className={css.form} onKeyDown={(e) => { if (e.key === 'Enter' && !busy) { e.preventDefault(); void save() } }}>
        <Field label={t('goals.checkin.value', { unit: target?.k.unit ?? '' })} help={target ? t('goals.checkin.help', { from: target.k.start, to: target.k.target }) : undefined} error={value.trim() !== '' && Number.isNaN(num) ? t('goals.checkin.nan') : outOfRange ? t('goals.checkin.range', { from: lo, to: hi }) : undefined}>
          <TextInput autoFocus inputMode="decimal" value={value} onChange={(e) => { setValue(e.target.value) }} />
        </Field>
        <Field label={t('goals.checkin.note')}><TextInput value={note} placeholder={t('goals.checkin.notePh')} onChange={(e) => { setNote(e.target.value) }} /></Field>
      </div>
    </Dialog>
  )
}

function KrEditor({ o }: { o: Objective }) {
  const t = useT()
  const lang = useLang()
  const f = useFormat()
  const [title, setTitle] = useState('')
  const [start, setStart] = useState('0')
  const [target, setTarget] = useState('100')
  const [unit, setUnit] = useState('')
  const [kind, setKind] = useState<'manual' | 'metric'>('manual')
  const [touched, setTouched] = useState(false)
  const add = async (): Promise<void> => {
    setTouched(true)
    if (!title.trim() || Number.isNaN(Number(start)) || Number.isNaN(Number(target))) return
    try { await actions.goalsPage.addKeyResult(o.id, { title: title.trim(), start: Number(start), target: Number(target), unit, kind }); setTitle(''); setTouched(false) } catch (e) { reportError(e, () => { void add() }) }
  }
  const remove = async (k: KeyResult): Promise<void> => { try { await actions.goalsExt.removeKeyResult(o.id, k.id); toast({ title: t('goals.kr.removed'), tone: 'info', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void actions.goalsPage.addKeyResult(o.id, { title: k.title, start: k.start, target: k.target, unit: k.unit, kind: k.kind }) } } }) } catch (e) { reportError(e) } }
  return (
    <div className={css.krEd}>
      <h3 className={css.h3}>{t('goals.kr.title')}</h3>
      {o.krs.length === 0 && <p className={css.muted}>{t('goalCard.noKr')}</p>}
      <ul className={css.krList}>
        {o.krs.map((k) => (
          <li key={k.id}>
            <span className={css.krName}>{loc(k.title, lang)}</span>
            <span className={css.muted}>{f.num(k.current)} / {f.num(k.target)}{k.unit} · {krProgress(k)}%</span>
            <Button size="sm" variant="ghost" iconOnly icon={<IconTrash size={14} />} aria-label={t('goals.kr.remove')} onClick={() => { void remove(k) }} />
            {k.checkIns.length > 0 && <ol className={css.hist}>{[...k.checkIns].reverse().slice(0, 3).map((c, i) => <li key={i}><span>{f.date(c.at, 'monthDay')}</span><b>{f.num(c.value)}{k.unit}</b>{c.note && <span>{loc(c.note, lang)}</span>}</li>)}</ol>}
          </li>
        ))}
      </ul>
      <form className={css.krForm} onSubmit={(e) => { e.preventDefault(); void add() }}>
        <Field label={t('goals.kr.name')} error={touched && !title.trim() ? t('goals.kr.nameError') : undefined}><TextInput value={title} placeholder={t('goals.kr.namePh')} onChange={(e) => { setTitle(e.target.value) }} /></Field>
        <div className={css.krRow}>
          <Field label={t('goals.kr.start')}><TextInput inputMode="decimal" value={start} onChange={(e) => { setStart(e.target.value) }} /></Field>
          <Field label={t('goals.kr.target')}><TextInput inputMode="decimal" value={target} onChange={(e) => { setTarget(e.target.value) }} /></Field>
          <Field label={t('goals.kr.unit')}><TextInput value={unit} placeholder="%" onChange={(e) => { setUnit(e.target.value) }} /></Field>
        </div>
        <Field label={t('goals.kr.kind')}><Segmented value={kind} label={t('goals.kr.kind')} onChange={setKind} options={[{ value: 'manual', label: t('goals.kr.manual') }, { value: 'metric', label: t('goals.kr.metricKind') }]} /></Field>
        <Button type="submit" size="sm" icon={<IconPlus size={14} />}>{t('goals.kr.add')}</Button>
      </form>
    </div>
  )
}

function ObjectiveSheet({
  target,
  onClose,
  onSelectId,
}: {
  target: 'new' | string | null
  onClose: () => void
  onSelectId: (id: string) => void
}) {
  const t = useT()
  const lang = useLang()
  const zh = lang === 'zh'
  const people = usePeople()
  const meId = useStore((s) => s.meId)
  const editId = target && target !== 'new' ? target : undefined
  const o = useStore((s) => (editId ? s.c.objectives.find((x) => x.id === editId) : undefined))
  const [title, setTitle] = useState('')
  const [owner, setOwner] = useState('')
  const [participants, setParticipants] = useState<string[]>([])
  const [end, setEnd] = useState(iso(90))
  const [conf, setConf] = useState<Health>('on-track')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setTouched(false)
    if (o) {
      setTitle(loc(o.title, lang))
      setOwner(o.ownerId)
      setParticipants([...(o.participantIds ?? [])])
      setEnd(o.end)
      setConf(o.confidence)
    } else {
      setTitle('')
      setOwner(meId)
      setParticipants([])
      setEnd(iso(90))
      setConf('on-track')
    }
  }, [target, o?.revision, lang, meId])

  const ends = [30, 60, 90, 180].map((n) => ({ value: iso(n), label: t('goals.ends', { n }) }))
  if (o && !ends.some((x) => x.value === o.end)) ends.unshift({ value: o.end, label: o.end })

  const personOptions = people.map((p) => ({
    id: p.id,
    kind: p.kind,
    name: loc(p.name, lang),
    role: p.kind === 'agent' ? (zh ? '智能体' : 'Agent') : loc(p.title, lang),
  }))

  const submit = async (): Promise<void> => {
    setTouched(true)
    if (!title.trim() || busy) return
    setBusy(true)
    try {
      const cleanParticipants = participants.filter((pid) => pid !== owner)
      if (o) {
        await actions.goalsPage.updateObjective(o.id, { title: title.trim(), confidence: conf, end, participantIds: cleanParticipants })
        if (owner !== o.ownerId) await actions.goalsExt.setOwner(o.id, owner)
        toast({ title: t('goals.saved'), tone: 'success' })
        onClose()
      } else {
        const c = await actions.goalsPage.createObjective({ title: title.trim(), ownerId: owner || meId, participantIds: cleanParticipants, start: iso(0), end })
        toast({ title: t('goals.created'), tone: 'success' })
        onSelectId(c.id)
      }
    } catch (e) { reportError(e, () => { void submit() }) } finally { setBusy(false) }
  }
  const remove = async (): Promise<void> => {
    if (!o) return
    try {
      const { undoToken } = await actions.goalsPage.removeObjective(o.id)
      onClose()
      toastUndo(t('goals.deleted', { title: loc(o.title, lang) }), undoToken)
    } catch (e) { reportError(e, () => { void remove() }) }
  }
  return (
    <Sheet open={target !== null} onClose={onClose} title={o ? t('goals.edit') : t('goals.new')} subtitle={o ? undefined : t('goals.newSub')} width={520}
      footer={<>{o && <Button variant="ghost" iconOnly icon={<IconTrash size={14} />} aria-label={t('common.delete')} onClick={() => { void remove() }} />}<span className={css.grow} /><Button variant="ghost" onClick={onClose}>{o ? t('common.close') : t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void submit() }}>{o ? t('common.save') : t('goals.create')}</Button></>}>
      <SheetStates>
        {editId && !o ? <EmptyState icon={<IconAlertCircle size={20} />} title={t('goals.missing')} body={t('goals.missingBody')} primary={<Button onClick={onClose}>{t('goals.back')}</Button>} /> : (
          <div className={css.form}>
            <Field label={t('goals.field.title')} required error={touched && !title.trim() ? t('goals.field.titleError') : undefined}><TextInput autoFocus value={title} placeholder={t('goals.field.titlePh')} onChange={(e) => { setTitle(e.target.value) }} /></Field>
            <Field label={t('goals.field.owner')}>
              <MemberPicker people={personOptions} value={owner} onChange={setOwner} aria-label={t('goals.field.owner')} />
            </Field>
            <Field label={zh ? '参与者（成员与智能体）' : 'Participants (members & agents)'} help={zh ? '选择共同推进该目标的团队成员或智能体（可多选）。' : 'Select members and agents collaborating on this objective.'}>
              <MemberPicker
                multiple
                people={personOptions.filter((p) => p.id !== owner)}
                value={participants}
                onChange={setParticipants}
                placeholder={zh ? '添加参与成员或智能体…' : 'Add contributors…'}
                aria-label={zh ? '参与者' : 'Participants'}
              />
            </Field>
            <div className={css.twoCol}>
              <Field label={t('goals.field.end')}><Select value={end} onChange={setEnd} options={ends} /></Field>
              {o && <Field label={t('goals.field.confidence')}><Select value={conf} onChange={(v) => { setConf(v as Health) }} options={(['on-track', 'at-risk', 'off-track'] as const).map((h) => ({ value: h, label: t('common.health_' + h.replace('-', '_')) }))} /></Field>}
            </div>
            {o ? <KrEditor o={o} /> : <p className={css.muted}>{t('goals.krAfter')}</p>}
          </div>
        )}
      </SheetStates>
    </Sheet>
  )
}

export function Goals({ params, query }: ScreenProps) {
  const t = useT()
  const lang = useLang()
  const people = usePeople()
  const all = useStore((s) => s.c.objectives)
  const spaceId = useStore((s) => s.currentSpaceId)
  const list = all.filter((o) => o.spaceId === spaceId && !o.deletedAt)
  const filter = (query.get('filter') ?? 'all') as 'all' | Health
  const routeTarget = location.hash.includes('/goals/new') ? 'new' : params['id'] ? params['id'] : null
  const [localSheet, setLocalSheet] = useState<'new' | string | null>(null)
  const activeSheet = localSheet ?? routeTarget
  const closeSheet = (): void => {
    setLocalSheet(null)
    if (routeTarget !== null) navigate(ROUTES.goals, { replace: true })
  }

  const [check, setCheck] = useState<{ o: Objective; k: KeyResult } | null>(null)
  const canCheck = store.hasMethod('goalsPage.checkIn')
  const chips: FilterChip[] = [{ id: 'all', label: t('goals.f.all'), count: list.length }, ...(['on-track', 'at-risk', 'off-track'] as const).map((h) => ({ id: h, label: t('common.health_' + h.replace('-', '_')), count: list.filter((o) => o.confidence === h).length }))]
  const shown = list.filter((o) => filter === 'all' || o.confidence === filter)
  const avg = list.length === 0 ? 0 : Math.round(list.reduce((n, o) => n + objectiveProgress(o), 0) / list.length)
  const krTotal = list.reduce((n, o) => n + o.krs.length, 0)
  const reached = list.reduce((n, o) => n + o.krs.filter((k) => krProgress(k) >= 100).length, 0)
  const soonest = list.length === 0 ? undefined : Math.max(0, Math.min(...list.map((o) => daysLeft(o.end))))
  const newBtn = <Button variant="accent" icon={<IconPlus size={14} />} onClick={() => { setLocalSheet('new') }}>{t('goals.new')}</Button>
  const del = async (o: Objective): Promise<void> => { try { const { undoToken } = await actions.goalsPage.removeObjective(o.id); toastUndo(t('goals.deleted', { title: loc(o.title, lang) }), undoToken) } catch (e) { reportError(e, () => { void del(o) }) } }
  return (
    <Page title={t('goals.title')} subtitle={t('goals.subtitle', { n: list.length })} actions={newBtn}>
      <StateGate isEmpty={list.length === 0} skeleton={<LayoutSkeleton kpis={4} blocks={[2, 2]} />} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState}
        empty={<EmptyState illustration="goals" title={t('goals.empty.title')} body={t('goals.empty.body')} primary={newBtn} />}>
        <BentoGrid className={kpiBand.band ?? ''}>
          <BentoCell bare><KpiCard label={t('goals.kpi.progress')} value={avg} unit="%" comparison={t('goals.kpi.progressBody', { n: list.length })} chartPlacement="end" chart={<RadialProgress value={avg} size={68} thickness={8} ariaLabel={t('goals.kpi.progress')} />} /></BentoCell>
          <BentoCell bare><KpiCard label={t('goals.kpi.krs')} value={reached} unit={`/ ${krTotal}`} comparison={t('goals.kpi.krsBody')} chart={<ProgressBar value={reached} max={Math.max(1, krTotal)} segments={Math.min(krTotal, 12) || 1} color="emerald" to="teal" size="sm" ariaLabel={t('goals.kpi.krs')} />} /></BentoCell>
          <BentoCell bare><KpiCard label={t('goals.kpi.risk')} value={list.filter((o) => o.confidence !== 'on-track').length} comparison={t('goals.kpi.riskBody')} chart={<ProgressBar value={list.filter((o) => o.confidence !== 'on-track').length} max={Math.max(1, list.length)} color="amber" to="rose" size="sm" ariaLabel={t('goals.kpi.risk')} />} /></BentoCell>
          <BentoCell bare><KpiCard label={t('goals.kpi.next')} value={soonest === undefined ? '—' : soonest} {...(soonest === undefined ? {} : { unit: t('goals.kpi.days') })} comparison={t('goals.kpi.nextBody')} /></BentoCell>
        </BentoGrid>
        <FilterBar filters={chips} value={filter} onChange={(id) => { setQuery('filter', id === 'all' ? null : id, { replace: true }) }} />
        {shown.length === 0 ? <EmptyState compact illustration="search-none" title={t('goals.empty.filtered')} primary={<Button onClick={() => { setQuery('filter', null, { replace: true }) }}>{t('work.clearFilters')}</Button>} /> : (
          <div className={css.list}>
            {shown.map((o) => {
              const p = people.find((x) => x.id === o.ownerId)
              const contribs = (o.participantIds ?? [])
                .map((pid) => people.find((x) => x.id === pid))
                .filter((x): x is NonNullable<typeof x> => Boolean(x))
                .map((x) => ({ kind: x.kind, name: loc(x.name, lang) }))
              return (
                <GoalCard
                  key={o.id}
                  objective={o}
                  owner={p ? { kind: p.kind, name: loc(p.name, lang) } : undefined}
                  participants={contribs}
                  canCheckIn={canCheck}
                  checkInReason={t('common.missingMethod')}
                  onCheckIn={(k) => { setCheck({ o, k }) }}
                  onOpen={() => { setLocalSheet(o.id) }}
                  menu={<ActionMenu label={t('common.more')} items={[{ id: 'edit', label: t('common.edit'), icon: <IconEdit size={14} />, onSelect: () => { setLocalSheet(o.id) } }, { id: 'del', label: t('common.delete'), icon: <IconTrash size={14} />, danger: true, separatorBefore: true, onSelect: () => { void del(o) } }]} />}
                />
              )
            })}
          </div>
        )}
      </StateGate>
      <CheckInDialog target={check} onClose={() => { setCheck(null) }} />
      <ObjectiveSheet target={activeSheet} onClose={closeSheet} onSelectId={(nid) => { setLocalSheet(nid) }} />
    </Page>
  )
}
