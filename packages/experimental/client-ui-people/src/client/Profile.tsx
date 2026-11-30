/** Agent profile: overview, access, autonomy, duties, allowances, and the agent's activity, saved in place. */
import { useState, type ReactNode } from 'react'
import { IconTrashOutlineRegular, SettingsDialog, lab } from '@moonweaveai/dsh-client-ui-primitives'
import { Activity } from './Activity.tsx'
import type { OrgController, Outcome } from './controller.ts'
import type { PeopleT } from './locales.ts'
import type { AllowanceEntity, Duty, PersonEntity } from './types.ts'
import css from './Org.module.css'

const { Avatar, Button, IconButton, SelectMenu, SettingRow, Switch, TextField } = lab

type Tab = 'overview' | 'access' | 'autonomy' | 'duties' | 'allowances' | 'activity'
const PROFILE_SECTIONS: readonly Tab[] = ['overview', 'access', 'autonomy', 'duties', 'allowances', 'activity']
const CADENCES = ['daily', 'weekly', 'monthly', 'event'] as const
const LEVELS = ['off', 'read', 'write'] as const

/** Props of {@link AgentProfile}. */
export interface AgentProfileProps {
  readonly t: PeopleT
  readonly agent: PersonEntity
  readonly people: readonly PersonEntity[]
  readonly allowances: readonly AllowanceEntity[]
  readonly commands: OrgController
  readonly onClose: () => void
  /** Reports each saved change; the page shows it as a toast with Undo. */
  readonly onDone: (outcome: Outcome, done: string) => void
}

/**
 * Agent profile dialog. Each control saves its own change through an action, so there is no footer.
 * @param props - copy, the agent, the people for activity names, its allowances, the commands, and the callbacks.
 * @returns the dialog.
 */
export function AgentProfile({ t, agent, people, allowances, commands, onClose, onDone }: AgentProfileProps): ReactNode {
  const [tab, setTab] = useState<Tab>('overview')
  const [about, setAbout] = useState(agent.about ?? '')
  const [model, setModel] = useState(agent.model ?? '')
  const mine = allowances.filter(allowance => allowance.agent === agent.id && allowance.status === 'active')
  const duties = agent.duties ?? []
  const saveDuties = (next: readonly Duty[]): void => { void commands.updateAgent(agent.id, { duties: next }).then((outcome) => { onDone(outcome, t('duties.saved')) }) }
  const levelOf = (level: string | undefined): 'off' | 'read' | 'write' => (level === 'ask' ? 'write' : level === 'read' || level === 'write' ? level : 'off')
  let body: ReactNode
  if (tab === 'overview') {
    body = (
      <div className={css.form}>
        <TextField label={t('newagent.about')} value={about} onChange={setAbout} multiline rows={3} optional
          onBlur={() => { if (about !== (agent.about ?? '')) void commands.updateAgent(agent.id, { about }).then((outcome) => { onDone(outcome, t('profile.saved')) }) }} />
        <TextField label={t('newagent.model')} value={model} onChange={setModel} mono
          onBlur={() => { if (model.trim() !== '' && model !== agent.model) void commands.updateAgent(agent.id, { model }).then((outcome) => { onDone(outcome, t('profile.saved')) }) }} />
      </div>
    )
  } else if (tab === 'access') {
    const entries = Object.entries(agent.perms ?? {})
    body = entries.length === 0 ? <p className={css.caption}>{t('access.none')}</p> : (
      <>
        {entries.map(([plugin, level]) => (
          <SettingRow key={plugin} label={plugin} control={
            <SelectMenu<'off' | 'read' | 'write'> quiet value={levelOf(level)} ariaLabel={plugin} options={LEVELS.map(id => ({ id, label: t(`level.${id}`) }))}
              onChange={(next) => { void commands.setAccess(agent.id, plugin, next).then((outcome) => { onDone(outcome, t('access.set')) }) }} />} />
        ))}
      </>
    )
  } else if (tab === 'autonomy') {
    body = (
      <>
        {([['', t('newagent.autonomy.default'), ''], ['ask', t('autonomy.ask'), t('autonomy.hint.ask')], ['full', t('autonomy.full'), t('autonomy.hint.full')]] as const).map(([id, label, hint]) => (
          <SettingRow key={id} label={label} desc={hint === '' ? undefined : hint} selected={(agent.autonomy ?? '') === id}
            onClick={() => { void commands.setAutonomy(agent.id, id === '' ? null : id).then((outcome) => { onDone(outcome, t('autonomy.saved')) }) }} />
        ))}
      </>
    )
  } else if (tab === 'duties') {
    body = (
      <>
        {duties.length === 0 && <p className={css.caption}>{t('duties.none')}</p>}
        {duties.map(duty => (
          <div key={duty.id} className={css.duty}>
            <Switch checked={duty.on} label={t('duty.on')} onChange={(on) => { saveDuties(duties.map(row => row.id === duty.id ? { ...row, on } : row)) }} />
            <span className={`${css.sub} ${css.grow}`}>{duty.text}</span>
            <span className={css.caption}>{t(`cadence.${duty.cadence as 'daily'}`)}</span>
            <IconButton icon={IconTrashOutlineRegular} size="xs" label={t('duty.remove')} onClick={() => { saveDuties(duties.filter(row => row.id !== duty.id)) }} />
          </div>
        ))}
        <NewDuty t={t} onAdd={(text, cadence) => { saveDuties([...duties, { id: `d${Date.now().toString(36)}`, text, cadence, on: true }]) }} />
      </>
    )
  } else if (tab === 'allowances') {
    body = mine.length === 0 ? <p className={css.caption}>{t('allowances.none')}</p> : (
      <>
        {mine.map(allowance => (
          <SettingRow key={allowance.id} label={allowance.capability} desc={`${allowance.scope} · ${t('allowance.uses', { uses: allowance.uses })}`}
            control={<Button size="sm" v="ghost" onClick={() => { void commands.revokeAllowance(allowance.id).then((outcome) => { onDone(outcome, t('allowance.revoked')) }) }}>{t('allowance.revoke')}</Button>} />
        ))}
      </>
    )
  } else {
    body = <Activity t={t} commands={commands} people={people} entityId={agent.id} compact />
  }
  return (
    <SettingsDialog title={t('profile.title', { name: agent.name })} leading={<Avatar kind="agent" name={agent.name} size={32} />} closeLabel={t('close')} onClose={onClose}
      tabs={{ items: PROFILE_SECTIONS.map(id => ({ id, label: t(`tab.${id}`) })), value: tab, onChange: (id) => { setTab(id as Tab) }, label: t('configure') }}>
      {body}
    </SettingsDialog>
  )
}

function NewDuty({ t, onAdd }: { readonly t: PeopleT; readonly onAdd: (text: string, cadence: string) => void }): ReactNode {
  const [text, setText] = useState('')
  const [cadence, setCadence] = useState<(typeof CADENCES)[number]>('daily')
  return (
    <div className={css.duty}>
      <TextField value={text} onChange={setText} placeholder={t('duty.placeholder')} size="sm" />
      <SelectMenu<(typeof CADENCES)[number]> quiet value={cadence} ariaLabel={t('duties')} options={CADENCES.map(id => ({ id, label: t(`cadence.${id}`) }))} onChange={setCadence} />
      <Button size="sm" disabled={text.trim() === ''} onClick={() => { onAdd(text.trim(), cadence); setText('') }}>{t('duty.add')}</Button>
    </div>
  )
}
