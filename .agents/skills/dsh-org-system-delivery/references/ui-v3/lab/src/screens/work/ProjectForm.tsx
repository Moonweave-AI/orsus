/** Create project (C1): name, goal, owner, members, linked folder, and automatic agent milestone/task kickoff. */
import { useState } from 'react'
import { Button, Field, MemberPicker, Select, Sheet, Switch, TextArea, TextInput, toast } from '../../ds/index.ts'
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
  const agents = people.filter((p) => p.kind === 'agent')
  const [name, setName] = useState('')
  const [goal, setGoal] = useState('')
  const [owner, setOwner] = useState('')
  const [members, setMembers] = useState<string[]>([])
  const [folder, setFolder] = useState('')
  const [autoPlan, setAutoPlan] = useState(true)
  const [plannerId, setPlannerId] = useState(agents[0]?.id ?? '')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const close = (): void => { navigate(ROUTES.work + '/projects') }
  const ownerId = owner || meId
  const activePlanner = plannerId || agents[0]?.id || ''
  const nameError = touched && name.trim() === '' ? t('work.project.nameError') : undefined
  const humans = people.filter((p) => p.kind === 'human')
  const submit = async (): Promise<void> => {
    setTouched(true)
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      const memberIds = autoPlan && activePlanner && !members.includes(activePlanner) ? [...members, activePlanner] : members
      const p = await actions.projectsExt.create({ name: name.trim(), goal: goal.trim(), ownerId, memberIds, ...(folder ? { folder } : {}) })
      setName(''); setGoal(''); setOwner(''); setMembers([]); setFolder(''); setTouched(false)
      const dest = autoPlan && activePlanner ? `${ROUTES.work}/project/${p.id}?planAgent=${activePlanner}` : `${ROUTES.work}/project/${p.id}`
      navigate(dest)
      toast({
        title: t('work.project.created', { name: loc(p.name, lang) }),
        ...(autoPlan && activePlanner ? { body: lang === 'zh' ? '正在调用智能体规划里程碑与首批任务…' : 'Invoking agent to draft milestones & initial tasks…' } : {}),
        tone: 'success',
        durationMs: 8000,
        action: { label: t('common.undo'), onClick: () => { void actions.projectsExt.discard(p.id).then(() => { navigate(ROUTES.work + '/projects') }).catch((e: unknown) => { reportError(e) }) } },
      })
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
        {agents.length > 0 && (
          <div className={css.formCard}>
            <Switch
              checked={autoPlan}
              onChange={setAutoPlan}
              label={lang === 'zh' ? '创建后由智能体规划里程碑与首批任务' : 'Draft milestones & initial tasks with an agent'}
              description={lang === 'zh' ? '根据项目目标自动拆分阶段里程碑与可执行任务，审阅后一键落地。' : 'Automatically break down the project goal into milestones and starter tasks for one-click approval.'}
            />
            {autoPlan && (
              <Field label={lang === 'zh' ? '规划智能体' : 'Planning agent'}>
                <MemberPicker people={agents} value={activePlanner} onChange={setPlannerId} aria-label={lang === 'zh' ? '规划智能体' : 'Planning agent'} />
              </Field>
            )}
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Sheet>
  )
}
