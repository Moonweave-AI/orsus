/** In-place Role drawer: add role, assign a holder (human or agent), hand off, or unbind (zero route jumps). */
import { useEffect, useState } from 'react'
import { Avatar, Button, Dialog, EmptyState, Field, MemberPicker, Segmented, Select, Sheet, SkeletonRows, StatusChip, TextArea, TextInput, Timeline, toast } from '../../ds/index.ts'
import { loc, relativeTime, useLang, useT } from '../../i18n/index.ts'
import { actions, type Id } from '../../store/index.ts'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { RES_CHIP, reportError, useOrgData, usePersonOptions } from './model.ts'
import './i18n.ts'
import css from './org.module.css'

function RoleForm({
  defaultCircleId,
  onDone,
  onCancel,
}: {
  defaultCircleId?: string | undefined
  onDone: (id: Id) => void
  onCancel: () => void
}) {
  const t = useT()
  const lang = useLang()
  const { circles } = useOrgData()
  const [circleId, setCircleId] = useState(defaultCircleId ?? circles[0]?.id ?? '')
  useEffect(() => {
    if (defaultCircleId) setCircleId(defaultCircleId)
  }, [defaultCircleId])
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [kind, setKind] = useState<'standing' | 'temporary'>('standing')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const submit = async (): Promise<void> => {
    setTouched(true)
    if (name.trim() === '' || circleId === '' || busy) return
    setBusy(true)
    try {
      const r = await actions.orgChart.createRole({ circleId, name: name.trim(), purpose: purpose.trim(), kind })
      toast({ title: t('org.role.created', { name: name.trim() }), tone: 'success' })
      onDone(r.id)
    } catch (e) { reportError(e, () => { void submit() }) } finally { setBusy(false) }
  }
  return (
    <form className={css.form} noValidate onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <Field label={t('org.role.circle')} required error={touched && circleId === '' ? t('org.role.circleError') : undefined}>
        <Select value={circleId} onChange={setCircleId} placeholder={t('org.role.pickCircle')} options={circles.map((c) => ({ value: c.id, label: loc(c.name, lang) }))} />
      </Field>
      <Field label={t('org.role.name')} required error={touched && name.trim() === '' ? t('org.role.nameError') : undefined}><TextInput autoFocus value={name} placeholder={t('org.role.namePh')} onChange={(e) => { setName(e.target.value) }} /></Field>
      <Field label={t('org.role.purpose')} help={t('org.role.purposeHelp')}><TextArea rows={3} value={purpose} onChange={(e) => { setPurpose(e.target.value) }} /></Field>
      <Field label={t('org.role.kind')}><Segmented value={kind} onChange={setKind} label={t('org.role.kind')} options={[{ value: 'standing', label: t('org.kind.standing') }, { value: 'temporary', label: t('org.kind.temporary') }]} /></Field>
      <div className={css.formActions}><Button variant="ghost" onClick={onCancel}>{t('common.cancel')}</Button><Button variant="primary" type="submit" loading={busy}>{t('org.role.create')}</Button></div>
    </form>
  )
}

function PickDialog({ open, onClose, title, body, confirmLabel, exclude, onPick }: { open: boolean; onClose: () => void; title: string; body: string; confirmLabel: string; exclude?: Id; onPick: (id: Id, kind: 'human' | 'agent') => Promise<void> }) {
  const t = useT()
  const options = usePersonOptions().filter((o) => o.id !== exclude)
  const [who, setWho] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async (): Promise<void> => { const o = options.find((x) => x.id === who); if (!o) return; setBusy(true); try { await onPick(o.id, o.kind); setWho(''); onClose() } catch (e) { reportError(e) } finally { setBusy(false) } }
  return (
    <Dialog open={open} onClose={onClose} title={title} description={body} footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" disabled={who === ''} loading={busy} onClick={() => { void go() }}>{confirmLabel}</Button></>}>
      <Field label={t('org.role.holder')} help={t('org.role.holderHelp')}><MemberPicker people={options} value={who} onChange={setWho} placeholder={t('org.role.pickHolder')} aria-label={t('org.role.holder')} /></Field>
    </Dialog>
  )
}

function RoleDetail({
  id,
  onClose,
  onNewAgentForRole,
  onOpenAgent,
  onOpenMember,
}: {
  id: Id
  onClose: () => void
  onNewAgentForRole: (roleId: Id) => void
  onOpenAgent: (agentId: Id) => void
  onOpenMember: (memberId: Id) => void
}) {
  const t = useT()
  const lang = useLang()
  const data = useOrgData()
  const [dlg, setDlg] = useState<'assign' | 'handoff' | null>(null)
  const v = data.roleView(id)
  if (!v) return <EmptyState compact title={t('org.role.gone')} body={t('org.role.goneBody')} primary={<Button onClick={onClose}>{t('common.close')}</Button>} />
  const past = data.assignments.filter((a) => a.roleId === id && a.endedAt).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
  const nameOf = (hid: Id, kind: 'human' | 'agent'): string => { const n = kind === 'agent' ? data.residents.find((r) => r.id === hid)?.name : data.members.find((m) => m.id === hid)?.name; return n ? loc(n, lang) : hid }
  const cur = v.holders[0]
  const end = async (): Promise<void> => {
    if (!cur) return
    try {
      await actions.orgChart.endAssignment(cur.assignment.id)
      toast({ title: t('org.role.ended', { name: loc(cur.name, lang), role: loc(v.role.name, lang) }), tone: 'success', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void actions.orgChart.assign(id, cur.id, cur.kind).catch((e: unknown) => { reportError(e) }) } } })
    } catch (e) { reportError(e) }
  }
  return (
    <div className={css.detail}>
      <section>
        <p className={css.muted}>{data.circleName(v.role.circleId)} · {t(`org.kind.${v.role.kind}`)}</p>
        <p className={css.body}>{loc(v.role.purpose, lang) || t('org.role.noPurpose')}</p>
      </section>
      <section>
        <h3 className={css.h3}>{t('org.role.holder')}</h3>
        {v.vacant ? (
          <div className={css.vacantCard}>
            <strong>{t('org.vacant')}</strong>
            <span className={css.muted}>{t('org.role.vacantBody')}</span>
            <div className={css.btnRow}>
              <Button variant="accent" onClick={() => { onNewAgentForRole(id) }}>{t('org.hireAgent')}</Button>
              <Button onClick={() => { setDlg('assign') }}>{t('org.role.assign')}</Button>
            </div>
          </div>
        ) : v.holders.map((h) => (
          <div key={h.assignment.id} className={css.holderCard}>
            <Avatar kind={h.kind} name={loc(h.name, lang)} size={40} />
            <div className={css.holderCardText}>
              <button
                type="button"
                className={css.linkBtn}
                onClick={() => { if (h.kind === 'agent') onOpenAgent(h.id); else onOpenMember(h.id) }}
              >
                {loc(h.name, lang)}
              </button>
              <span className={css.muted}>{h.kind === 'agent' ? t('org.agent') : loc(h.member?.title ?? '', lang)} · {t('org.role.since', { when: relativeTime(h.assignment.since, lang) })}</span>
              {h.resident && <StatusChip status={RES_CHIP[h.resident.state]} label={t(`org.state.${h.resident.state}`)} />}
            </div>
            {h.kind === 'agent' && (
              <Select aria-label={t('org.col.autonomy')} value={h.assignment.autonomy} onChange={(lvl) => { void actions.orgChart.setAutonomy(h.assignment.id, lvl as 'ask' | 'notify' | 'auto').catch((e: unknown) => { reportError(e) }) }} options={(['ask', 'notify', 'auto'] as const).map((x) => ({ value: x, label: t(`org.autonomy.${x}`) }))} />
            )}
          </div>
        ))}
        {!v.vacant && <div className={css.btnRow}><Button variant="ghost" onClick={() => { setDlg('handoff') }}>{t('org.role.handoff')}</Button><Button variant="danger-soft" onClick={() => { void end() }}>{t('org.role.end')}</Button></div>}
        {!v.vacant && <p className={css.muted}>{t('org.role.endHint')}</p>}
      </section>
      {past.length > 0 && <section><h3 className={css.h3}>{t('org.role.past')}</h3><Timeline items={past.map((a) => ({ id: a.id, title: nameOf(a.holderId, a.holderKind), meta: `${relativeTime(a.since, lang)} → ${relativeTime(a.endedAt ?? 0, lang)}` }))} /></section>}
      <PickDialog open={dlg === 'assign'} onClose={() => { setDlg(null) }} title={t('org.role.assignTitle', { role: loc(v.role.name, lang) })} body={t('org.role.assignBody')} confirmLabel={t('org.role.assign')} onPick={async (hid, kind) => { await actions.orgChart.assign(id, hid, kind); toast({ title: t('org.role.assigned'), tone: 'success' }) }} />
      <PickDialog open={dlg === 'handoff'} onClose={() => { setDlg(null) }} title={t('org.role.handoffTitle', { role: loc(v.role.name, lang) })} body={t('org.role.handoffBody')} confirmLabel={t('org.role.handoff')} {...(cur ? { exclude: cur.id } : {})} onPick={async (hid, kind) => { if (cur) { await actions.orgChart.handoffAssignment(cur.assignment.id, hid, kind); toast({ title: t('org.role.handedOff'), tone: 'success' }) } }} />
    </div>
  )
}

export function RoleSheet({
  mode,
  id,
  defaultCircleId,
  onClose,
  onSelectRole,
  onNewAgentForRole,
  onOpenAgent,
  onOpenMember,
}: {
  mode: 'new' | 'view' | null
  id: Id | undefined
  defaultCircleId?: string | undefined
  onClose: () => void
  onSelectRole: (roleId: Id) => void
  onNewAgentForRole: (roleId: Id) => void
  onOpenAgent: (agentId: Id) => void
  onOpenMember: (memberId: Id) => void
}) {
  const t = useT()
  const lang = useLang()
  const data = useOrgData()
  const v = id ? data.roleView(id) : undefined
  return (
    <Sheet open={mode !== null} onClose={onClose} title={mode === 'new' ? t('org.role.newTitle') : v ? loc(v.role.name, lang) : t('org.role.title')} subtitle={mode === 'new' ? t('org.role.newSubtitle') : t('org.role.title')} width={480}>
      <StateGate skeleton={<SkeletonRows rows={5} label={t('common.loading')} />} empty={<EmptyState compact title={t('org.role.gone')} />} isEmpty={false} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
        {mode === 'new'
          ? <RoleForm defaultCircleId={defaultCircleId} onDone={(rid) => { onSelectRole(rid) }} onCancel={onClose} />
          : mode === 'view' && id
            ? <RoleDetail id={id} onClose={onClose} onNewAgentForRole={onNewAgentForRole} onOpenAgent={onOpenAgent} onOpenMember={onOpenMember} />
            : null}
      </StateGate>
    </Sheet>
  )
}
