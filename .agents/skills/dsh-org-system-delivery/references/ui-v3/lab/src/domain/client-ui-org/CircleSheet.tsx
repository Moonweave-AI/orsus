/** In-place Team drawer: create, view, edit concise team name + summary + parent team, archive with undo (zero route jumps). */
import { useEffect, useState } from 'react'
import { Avatar, Button, ConflictNotice, EmptyState, Field, IconPlus, ListRow, Notice, Select, Sheet, SkeletonRows, TextArea, TextInput, Tooltip, toast } from '../../ds/index.ts'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { actions, isRemoteError, store, type Circle, type Id, type Text } from '../../store/index.ts'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { toastUndo } from '../../app/undo.ts'
import { reportError, useOrgData } from './model.ts'
import './i18n.ts'
import css from './org.module.css'

const keep = (orig: Text | undefined, input: string, lang: 'en' | 'zh'): Text => (orig !== undefined && input.trim() === loc(orig, lang) ? orig : input.trim())

function CircleForm({ circle, onDone, onCancel }: { circle?: Circle; onDone: (c: Circle) => void; onCancel: () => void }) {
  const t = useT()
  const lang = useLang()
  const { circles } = useOrgData()
  const [name, setName] = useState(circle ? loc(circle.name, lang) : '')
  const [purpose, setPurpose] = useState(circle ? loc(circle.purpose, lang) : '')
  const [parentId, setParentId] = useState(circle?.parentId ?? '')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState<Circle | null>(null)
  const nameError = touched && name.trim() === '' ? t('org.circle.nameError') : undefined

  const submit = async (force = false): Promise<void> => {
    setTouched(true)
    if (name.trim() === '' || busy) return
    setBusy(true)
    try {
      if (circle) {
        const next = await actions.orgChart.updateCircle(
          circle.id,
          { name: keep(circle.name, name, lang), purpose: keep(circle.purpose, purpose, lang), domains: circle.domains, ...(parentId ? { parentId } : {}) },
          force ? undefined : circle.revision,
        )
        toast({ title: t('org.circle.saved'), tone: 'success' })
        onDone(next)
      } else {
        const c = await actions.orgChart.createCircle({ name: name.trim(), purpose: purpose.trim(), domains: [], ...(parentId ? { parentId } : {}) })
        toast({ title: t('org.circle.created', { name: name.trim() }), tone: 'success' })
        onDone(c)
      }
    } catch (e) {
      if (isRemoteError(e) && e.kind === 'conflict') setConflict((e.theirs as Circle | undefined) ?? circle ?? null)
      else reportError(e, () => { void submit() })
    } finally { setBusy(false) }
  }

  return (
    <form className={css.form} noValidate onSubmit={(e) => { e.preventDefault(); void submit() }}>
      {conflict && <ConflictNotice title={t('common.conflictTitle')} body={t('org.circle.conflictBody', { name: loc(conflict.name, lang) })} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')} onReload={() => { setConflict(null); onCancel() }} onKeepMine={() => { setConflict(null); void submit(true) }} />}
      <Field label={t('org.circle.name')} required error={nameError}><TextInput autoFocus value={name} placeholder={t('org.circle.namePh')} onChange={(e) => { setName(e.target.value) }} /></Field>
      <Field label={t('org.circle.purpose')} help={t('org.circle.purposeHelp')}><TextArea rows={2} value={purpose} onChange={(e) => { setPurpose(e.target.value) }} /></Field>
      <Field label={t('org.circle.parent')} help={t('org.circle.parentHelp')}>
        <Select value={parentId} onChange={setParentId} options={[{ value: '', label: t('org.circle.topLevel') }, ...circles.filter((c) => c.id !== circle?.id).map((c) => ({ value: c.id, label: loc(c.name, lang) }))]} />
      </Field>
      <div className={css.formActions}>
        <Button variant="ghost" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button variant="primary" type="submit" loading={busy}>{circle ? t('org.circle.save') : t('org.circle.create')}</Button>
      </div>
    </form>
  )
}

function CircleDetail({
  id,
  onClose,
  onOpenRole,
  onNewRole,
  onOpenCircle,
}: {
  id: Id
  onClose: () => void
  onOpenRole: (roleId: Id) => void
  onNewRole: (circleId: Id) => void
  onOpenCircle: (circleId: Id) => void
}) {
  const t = useT()
  const lang = useLang()
  const data = useOrgData()
  const [editing, setEditing] = useState(false)
  const view = data.circleView(id)
  const archived = data.archivedCircles.find((c) => c.id === id)
  const circle = view?.circle ?? archived
  const canEdit = store.hasMethod('orgChart.updateCircle')
  const holders = view ? view.roles.flatMap((r) => r.holders).length : 0
  const subs = view?.children.length ?? 0
  if (!circle) return <EmptyState compact title={t('org.circle.gone')} body={t('org.circle.goneBody')} primary={<Button onClick={onClose}>{t('common.close')}</Button>} />
  if (editing) return <CircleForm circle={circle} onDone={() => { setEditing(false) }} onCancel={() => { setEditing(false) }} />
  const archive = async (): Promise<void> => { try { const r = await actions.orgChart.archiveCircle(circle.id); toastUndo(t('org.circle.archived', { name: loc(circle.name, lang) }), r.undoToken); onClose() } catch (e) { reportError(e) } }
  const restore = async (): Promise<void> => { try { await actions.orgChart.restoreCircle(circle.id); toast({ title: t('org.circle.restored'), tone: 'success' }) } catch (e) { reportError(e) } }
  const parent = circle.parentId ? data.circleName(circle.parentId) : ''
  const blocker = holders > 0 ? t('org.circle.archiveBlocked', { n: holders }) : subs > 0 ? t('org.circle.archiveBlockedSubs', { n: subs }) : ''
  const summaryText = loc(circle.purpose, lang)
  return (
    <div className={css.detail}>
      {circle.archivedAt && <Notice tone="info" title={t('org.circle.archivedNotice')} action={<Button size="sm" onClick={() => { void restore() }}>{t('common.restore')}</Button>}>{t('org.circle.archivedBody')}</Notice>}
      <section>
        {parent && <p className={css.muted}>{t('org.circle.inside', { name: parent })}</p>}
        <p className={css.body}>{summaryText || t('org.role.noPurpose')}</p>
      </section>
      {view && (
        <section>
          <div className={css.sectionHead}><h3 className={css.h3}>{t('org.circle.roles', { n: view.roles.length })}</h3><Button size="sm" icon={<IconPlus size={14} />} onClick={() => { onNewRole(circle.id) }}>{t('org.addRole')}</Button></div>
          {view.roles.length === 0 ? <p className={css.muted}>{t('org.circle.noRoles')}</p> : (
            <div className={css.rows}>
              {view.roles.map((r) => (
                <ListRow key={r.role.id} onClick={() => { onOpenRole(r.role.id) }} title={loc(r.role.name, lang)}
                  leading={r.holders[0] ? <Avatar kind={r.holders[0].kind} name={loc(r.holders[0].name, lang)} size={24} /> : <span className={css.vacantDot} aria-hidden="true" />}
                  subtitle={r.vacant ? t('org.vacant') : r.holders.map((h) => loc(h.name, lang)).join(', ')}
                  trailing={r.vacant ? <Button size="sm" onClick={(e) => { e.stopPropagation(); onOpenRole(r.role.id) }}>{t('org.hire')}</Button> : undefined} />
              ))}
            </div>
          )}
        </section>
      )}
      {view && view.children.length > 0 && <section><h3 className={css.h3}>{t('org.circle.subs')}</h3><div className={css.rows}>{view.children.map((c) => <ListRow key={c.circle.id} onClick={() => { onOpenCircle(c.circle.id) }} title={loc(c.circle.name, lang)} subtitle={t('org.rollup.roles', { n: c.rollup.roles })} />)}</div></section>}
      {!circle.archivedAt && (
        <div className={css.detailFoot}>
          {canEdit ? <Button onClick={() => { setEditing(true) }}>{t('common.edit')}</Button> : <Tooltip label={t('common.missingMethod')}><span><Button disabled>{t('common.edit')}</Button></span></Tooltip>}
          {blocker ? <Tooltip label={blocker}><span><Button variant="danger-soft" disabled>{t('org.circle.archive')}</Button></span></Tooltip> : <Button variant="danger-soft" onClick={() => { void archive() }}>{t('org.circle.archive')}</Button>}
        </div>
      )}
    </div>
  )
}

export function CircleSheet({
  mode,
  id,
  onClose,
  onSelectCircle,
  onOpenRole,
  onNewRole,
}: {
  mode: 'new' | 'view' | null
  id: Id | undefined
  onClose: () => void
  onSelectCircle: (circleId: Id) => void
  onOpenRole: (roleId: Id) => void
  onNewRole: (circleId: Id) => void
}) {
  const t = useT()
  const lang = useLang()
  const data = useOrgData()
  const [keepOpen, setKeepOpen] = useState(mode)
  useEffect(() => { if (mode) setKeepOpen(mode) }, [mode])
  const circle = id ? data.circles.find((c) => c.id === id) ?? data.archivedCircles.find((c) => c.id === id) : undefined
  const title = (mode ?? keepOpen) === 'new' ? t('org.circle.newTitle') : circle ? loc(circle.name, lang) : t('org.circle.title')
  return (
    <Sheet open={mode !== null} onClose={onClose} title={title} subtitle={(mode ?? keepOpen) === 'new' ? t('org.circle.newSubtitle') : t('org.circle.title')} width={460}>
      <StateGate skeleton={<SkeletonRows rows={5} label={t('common.loading')} />} empty={<EmptyState compact title={t('org.circle.gone')} />} isEmpty={false} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} whoCanGrant={t('org.who')}>
        {mode === 'new'
          ? <CircleForm onDone={(c) => { onSelectCircle(c.id) }} onCancel={onClose} />
          : mode === 'view' && id
            ? <CircleDetail id={id} onClose={onClose} onOpenRole={onOpenRole} onNewRole={onNewRole} onOpenCircle={onSelectCircle} />
            : null}
      </StateGate>
    </Sheet>
  )
}
