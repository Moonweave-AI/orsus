/** Create project (C1): name, goal, owner, members and an optional linked folder. Opens at /work/project/new. */
import { useState } from 'react'
import { Button, Field, MemberPicker, Select, Sheet, TextArea, TextInput, toast } from '../../ds/index.ts'
import { actions, useStore } from '../../store/index.ts'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { reportError, usePersonOptions } from './model.ts'
import './i18n2.ts'
import css from './projects.module.css'

export function ProjectForm({ open }: { open: boolean }) {
  const t = useT()
  const lang = useLang()
  const people = usePersonOptions()
  const meId = useStore((s) => s.meId)
  const space = useStore((s) => s.c.spaces.find((x) => x.id === s.currentSpaceId))
  const [name, setName] = useState('')
  const [goal, setGoal] = useState('')
  const [owner, setOwner] = useState('')
  const [members, setMembers] = useState<string[]>([])
  const [folder, setFolder] = useState('')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const close = (): void => { navigate(ROUTES.work + '/projects') }
  const ownerId = owner || meId
  const nameError = touched && name.trim() === '' ? t('work.project.nameError') : undefined
  const humans = people.filter((p) => p.kind === 'human')
  const submit = async (): Promise<void> => {
    setTouched(true)
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      const p = await actions.projectsExt.create({ name: name.trim(), goal: goal.trim(), ownerId, memberIds: members, ...(folder ? { folder } : {}) })
      setName(''); setGoal(''); setOwner(''); setMembers([]); setFolder(''); setTouched(false)
      navigate(`${ROUTES.work}/project/${p.id}`)
      toast({ title: t('work.project.created', { name: loc(p.name, lang) }), tone: 'success', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void actions.projectsExt.discard(p.id).then(() => { navigate(ROUTES.work + '/projects') }).catch((e: unknown) => { reportError(e) }) } } })
    } catch (e) { reportError(e, () => { void submit() }) } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={close} title={t('work.project.new')} subtitle={t('work.project.newSub')} width={520}
      footer={<><Button variant="ghost" onClick={close}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void submit() }}>{t('work.project.create')}</Button></>}>
      <form className={css.form} onSubmit={(e) => { e.preventDefault(); void submit() }} noValidate>
        <Field label={t('work.project.name')} required error={nameError}><TextInput autoFocus value={name} placeholder={t('work.project.namePh')} onChange={(e) => { setName(e.target.value) }} onBlur={() => { setTouched(true) }} /></Field>
        <Field label={t('work.project.goal')} help={t('work.project.goalHelp')}><TextArea rows={3} value={goal} onChange={(e) => { setGoal(e.target.value) }} /></Field>
        <div className={css.formCard}>
        <Field label={t('work.project.owner')}><MemberPicker people={humans} value={ownerId} onChange={setOwner} aria-label={t('work.project.owner')} /></Field>
        <Field label={t('work.project.members')} help={t('work.project.membersHelp')}><MemberPicker multiple people={people.filter((p) => p.id !== ownerId)} value={members} onChange={setMembers} placeholder={t('work.project.membersPh')} aria-label={t('work.project.members')} /></Field>
        <Field label={t('work.project.folder')} help={space && space.mounts.length === 0 ? t('work.project.folderNone') : t('work.project.folderHelp')}>
          <Select value={folder} onChange={setFolder} options={[{ value: '', label: t('work.project.folderSkip') }, ...(space?.mounts ?? []).map((m) => ({ value: m.path, label: m.path }))]} />
        </Field>
        </div>
        <button type="submit" hidden />
      </form>
    </Sheet>
  )
}
