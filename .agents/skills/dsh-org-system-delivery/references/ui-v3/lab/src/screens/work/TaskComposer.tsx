/** Task composer (C4): title, description, project, assignee (human or agent), priority, due. Opens at /work/new. */
import { useState } from 'react'
import { Button, Field, MemberPicker, Select, Sheet, TextArea, TextInput, toast } from '../../ds/index.ts'
import { actions, isRemoteError, useStore } from '../../store/index.ts'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { PRIORITIES, dueOptions, reportError, usePersonOptions, workHref } from './model.ts'
import './i18n.ts'
import type { Priority } from '../../store/index.ts'
import css from './work.module.css'

export function TaskComposer({ open, defaultProject }: { open: boolean; defaultProject?: string }) {
  const t = useT()
  const lang = useLang()
  const projects = useStore((s) => s.c.projects.filter((p) => !p.deletedAt && p.spaceId === s.currentSpaceId))
  const people = usePersonOptions(true)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [projectId, setProjectId] = useState(defaultProject ?? '')
  const [assigneeId, setAssigneeId] = useState('')
  const [priority, setPriority] = useState<Priority>('medium')
  const [due, setDue] = useState('')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const close = (): void => { navigate(workHref(ROUTES.work)) }
  const reset = (): void => { setTitle(''); setDescription(''); setAssigneeId(''); setPriority('medium'); setDue(''); setTouched(false) }
  const nameError = touched && title.trim() === '' ? t('work.composer.nameError') : undefined

  const submit = async (): Promise<void> => {
    setTouched(true)
    if (title.trim() === '' || busy) return
    setBusy(true)
    try {
      const task = await actions.space.saveTask({ draft: { title: title.trim(), description: description.trim(), projectId, ...(assigneeId ? { assigneeId } : {}), ...(due ? { due } : {}), priority } })
      reset()
      toast({ title: t('work.created', { key: task.key }), tone: 'success', durationMs: 8000, action: { label: t('work.open'), onClick: () => { navigate(`/work/task/${task.id}`) } } })
      navigate(`/work/task/${task.id}`)
    } catch (e) {
      reportError(e, () => { void submit() })
      if (isRemoteError(e) && e.kind === 'conflict') toast({ title: t('common.conflictTitle'), tone: 'warn' })
    } finally { setBusy(false) }
  }
  return (
    <Sheet open={open} onClose={close} title={t('work.composer.title')} subtitle={t('work.composer.subtitle')} width={520}
      footer={<><Button variant="ghost" onClick={close}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} onClick={() => { void submit() }}>{busy ? t('work.creating') : t('work.create')}</Button></>}>
      <form className={css.form} onSubmit={(e) => { e.preventDefault(); void submit() }} noValidate>
        <Field label={t('work.composer.name')} required error={nameError}>
          <TextInput autoFocus value={title} placeholder={t('work.composer.namePlaceholder')} onChange={(e) => { setTitle(e.target.value) }} onBlur={() => { setTouched(true) }} />
        </Field>
        <Field label={t('work.composer.description')} help={t('work.composer.descriptionHelp')}>
          <TextArea rows={4} value={description} onChange={(e) => { setDescription(e.target.value) }} />
        </Field>
        <div className={css.formCard}>
        <div className={css.twoCol}>
          <Field label={t('work.project')}>
            <Select value={projectId} onChange={setProjectId} options={[{ value: '', label: t('work.noProject') }, ...projects.map((p) => ({ value: p.id, label: `${p.key} · ${loc(p.name, lang)}` }))]} />
          </Field>
          <Field label={t('work.composer.priority')}>
            <Select value={priority} onChange={(v) => { setPriority(v as Priority) }} options={PRIORITIES.map((p) => ({ value: p, label: t(`common.priority_${p}`) }))} />
          </Field>
        </div>
        <Field label={t('work.composer.assignee')} help={t('work.composer.assigneeHelp')}>
          <MemberPicker people={people} value={assigneeId} onChange={setAssigneeId} placeholder={t('common.unassigned')} aria-label={t('work.composer.assignee')} />
        </Field>
        <Field label={t('work.composer.due')}>
          <Select value={due} onChange={setDue} options={dueOptions(due || undefined)} />
        </Field>
        </div>
        <button type="submit" hidden />
      </form>
    </Sheet>
  )
}
