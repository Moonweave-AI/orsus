/** Agent profile: overview (appearance, name, about, persona, model, role), permission mode, duties, allowances, and activity. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { IconTrashOutlineRegular, SettingsDialog, lab } from '@moonweaveai/cantilune-client-ui-primitives'
import { Activity } from './Activity.tsx'
import { PurgeDialog, RestoreDialog, RetireDialog } from './Dialogs.tsx'
import { outcomeErrorText, type ModelOption, type OrgController, type OrgPluginOption, type Outcome } from './controller.ts'
import type { PeopleT } from './locales.ts'
import type { AllowanceEntity, Duty, PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const {
  AgentAvatar, AgentAvatarPicker, Button, IconButton, SelectMenu,
  SettingCard, SettingItem, SettingRow, Switch, TextField,
} = lab

type Tab = 'overview' | 'permissions' | 'duties' | 'activity'
const PROFILE_SECTIONS: readonly Tab[] = ['overview', 'permissions', 'duties', 'activity']
const CADENCES = ['daily', 'weekly', 'monthly', 'event'] as const

/** Installed MCP connector entry; plugin and connector toggles live in Customize. */
export interface ConnectorOption {
  readonly id: string
  readonly name?: string | undefined
}

/** Props of {@link AgentProfile}. */
export interface AgentProfileProps {
  readonly t: PeopleT
  readonly agent: PersonEntity
  readonly people: readonly PersonEntity[]
  readonly allowances: readonly AllowanceEntity[]
  /** Organization roles so the agent's role can be viewed and edited in Overview. */
  readonly roles?: readonly RoleEntity[]
  /** Organization teams used to label each role (`role · team`). */
  readonly teams?: readonly TeamEntity[]
  readonly commands: OrgController
  /** Live model routes from the Host catalog. */
  readonly modelOptions?: readonly ModelOption[]
  /** Workspace default model route (`provider/model`), when available. */
  readonly defaultModel?: string | undefined
  /** Live grantable plugin and connector catalog entries from the Host. */
  readonly plugins?: readonly OrgPluginOption[]
  /** Optional MCP connectors list (kept for caller compatibility; managed in Customize). */
  readonly connectors?: readonly ConnectorOption[]
  readonly locale?: string | undefined
  readonly openInbox?: (() => void) | undefined
  /** Optional parent handler for opening the Retire dialog; falls back to an inline RetireDialog. */
  readonly onRetire?: (() => void) | undefined
  /** Optional parent handler for opening the Restore dialog; falls back to an inline RestoreDialog. */
  readonly onRestore?: (() => void) | undefined
  /** Optional parent handler for opening the Delete dialog; falls back to an inline PurgeDialog. */
  readonly onPurge?: (() => void) | undefined
  readonly onClose: () => void
  /** Reports each saved change; the page shows it as a toast with Undo. */
  readonly onDone: (outcome: Outcome, done: string) => void
}

/**
 * Agent profile dialog. Synchronizes every editable field with the live store entity, commits text edits on blur or
 * via the explicit Save button without per-keystroke RPC races, and surfaces validation/Host errors inline.
 * @param props - copy, the agent, people/roles/teams/allowances, live model catalog, commands, and callbacks.
 * @returns the dialog.
 */
export function AgentProfile({
  t, agent, people, roles = [], teams = [], commands, modelOptions = [], defaultModel,
  locale, openInbox, onRetire, onRestore, onPurge, onClose, onDone,
}: AgentProfileProps): ReactNode {
  const [tab, setTab] = useState<Tab>('overview')
  const [lifecycleDialog, setLifecycleDialog] = useState<'retire' | 'restore' | 'purge' | null>(null)
  const [name, setName] = useState(agent.name)
  const [avatar, setAvatar] = useState(agent.avatar ?? '')
  const [about, setAbout] = useState(agent.about ?? '')
  const [prompt, setPrompt] = useState(agent.prompt ?? '')
  const [model, setModel] = useState(agent.model ?? '')
  const [roleId, setRoleId] = useState(agent.roleId ?? '')
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const prevAgentRef = useRef<{
    id: string
    name: string
    avatar: string
    about: string
    prompt: string
    model: string
    roleId: string
  }>({
    id: agent.id,
    name: agent.name,
    avatar: agent.avatar ?? '',
    about: agent.about ?? '',
    prompt: agent.prompt ?? '',
    model: agent.model ?? '',
    roleId: agent.roleId ?? '',
  })

  // Refresh live Host model options whenever the dialog opens so newly configured models appear immediately.
  useEffect(() => {
    if (typeof commands.refreshModels === 'function') {
      void commands.refreshModels()
    }
  }, [commands])

  // Keep draft fields synced whenever the backing store entity updates (Undo, external edits, or switching agents)
  // without clobbering a field the user is actively modifying.
  useEffect(() => {
    const prev = prevAgentRef.current
    const switched = prev.id !== agent.id
    const nextAvatar = agent.avatar ?? ''
    const nextAbout = agent.about ?? ''
    const nextPrompt = agent.prompt ?? ''
    const nextModel = agent.model ?? ''
    const nextRoleId = agent.roleId ?? ''
    if (switched || prev.name !== agent.name) setName(agent.name)
    if (switched || prev.avatar !== nextAvatar) setAvatar(nextAvatar)
    if (switched || prev.about !== nextAbout) setAbout(nextAbout)
    if (switched || prev.prompt !== nextPrompt) setPrompt(nextPrompt)
    if (switched || prev.model !== nextModel) setModel(nextModel)
    if (switched || prev.roleId !== nextRoleId) setRoleId(nextRoleId)
    if (switched) setErrorText(null)
    prevAgentRef.current = {
      id: agent.id,
      name: agent.name,
      avatar: nextAvatar,
      about: nextAbout,
      prompt: nextPrompt,
      model: nextModel,
      roleId: nextRoleId,
    }
  }, [agent.id, agent.name, agent.avatar, agent.about, agent.prompt, agent.model, agent.roleId])

  const finishOutcome = (outcome: Outcome, doneLabel: string): void => {
    if (outcome.ok) setErrorText(null)
    else setErrorText(outcomeErrorText(outcome, t))
    onDone(outcome, doneLabel)
  }

  const runSave = async (op: () => Promise<Outcome>, doneLabel: string): Promise<Outcome> => {
    setSaving(true)
    try {
      const outcome = await op()
      finishOutcome(outcome, doneLabel)
      return outcome
    } finally {
      setSaving(false)
    }
  }

  const commitTitle = (): void => {
    const trimmed = name.trim()
    if (trimmed === '') {
      setName(agent.name)
      return
    }
    if (trimmed !== agent.name) {
      void runSave(() => commands.renameAgent(agent.id, trimmed), t('profile.saved'))
    }
  }

  const trimmedName = name.trim()
  const nameDirty = trimmedName !== '' && trimmedName !== agent.name
  const aboutDirty = about !== (agent.about ?? '')
  const promptDirty = prompt !== (agent.prompt ?? '')
  const isDirty = nameDirty || aboutDirty || promptDirty

  const flushDirtyText = async (): Promise<boolean> => {
    if (!isDirty) return true
    const patch: { name?: string; about?: string; prompt?: string } = {}
    if (nameDirty) patch.name = trimmedName
    if (aboutDirty) patch.about = about
    if (promptDirty) patch.prompt = prompt
    const outcome = await runSave(() => commands.updateAgent(agent.id, patch), t('profile.saved'))
    return outcome.ok
  }

  const resetDirty = (): void => {
    setName(agent.name)
    setAbout(agent.about ?? '')
    setPrompt(agent.prompt ?? '')
    setErrorText(null)
  }

  const handleClose = (): void => {
    if (isDirty) {
      void flushDirtyText().then((ok) => {
        if (ok) onClose()
      })
      return
    }
    onClose()
  }

  const handleTabChange = (nextTabId: string): void => {
    if (isDirty) void flushDirtyText()
    setTab(nextTabId as Tab)
  }

  const duties = agent.duties ?? []
  const saveDuties = (next: readonly Duty[]): void => {
    void runSave(() => commands.updateAgent(agent.id, { duties: next }), t('duties.saved'))
  }

  const catalogOptions = modelOptions.map(option => ({ id: option.id, label: option.label }))
  const effectiveModel = model !== '' ? model : (defaultModel ?? '')
  const selectModelOptions = effectiveModel !== '' && !catalogOptions.some(option => option.id === effectiveModel)
    ? [{ id: effectiveModel, label: effectiveModel }, ...catalogOptions]
    : catalogOptions

  const teamNameOf = (teamId: string): string | undefined => teams.find(team => team.id === teamId)?.name
  const assignableRoles = roles.filter(role => role.holder === undefined || role.holder === agent.id || role.id === roleId)
  const roleOptions = [
    { id: '', label: t('role.none') },
    ...assignableRoles.map((role) => {
      const teamName = teamNameOf(role.team)
      return { id: role.id, label: teamName === undefined ? role.name : `${role.name} · ${teamName}` }
    }),
  ]

  const retired = agent.status === 'retired'
  const triggerRetire = (): void => {
    if (onRetire !== undefined) onRetire()
    else setLifecycleDialog('retire')
  }
  const triggerRestore = (): void => {
    if (onRestore !== undefined) onRestore()
    else setLifecycleDialog('restore')
  }
  const triggerPurge = (): void => {
    if (onPurge !== undefined) onPurge()
    else setLifecycleDialog('purge')
  }

  let body: ReactNode
  if (tab === 'overview') {
    body = (
      <div className={css.form}>
        {errorText !== null && <div className={css.errBanner} role="alert">{errorText}</div>}
        <AgentAvatarPicker
          name={name || agent.name}
          agentId={agent.id}
          value={avatar}
          onChange={(nextAvatar) => {
            setAvatar(nextAvatar)
            lab.setAgentLook(agent.id, nextAvatar)
            if (nextAvatar !== (agent.avatar ?? '')) {
              void runSave(() => commands.updateAgent(agent.id, { avatar: nextAvatar }), t('profile.avatar.saved'))
            }
          }}
        />
        <TextField
          label={t('newagent.about')}
          value={about}
          onChange={setAbout}
          multiline
          rows={2}
          optional
          onBlur={() => {
            if (about !== (agent.about ?? '')) {
              void runSave(() => commands.updateAgent(agent.id, { about }), t('profile.saved'))
            }
          }}
        />
        <TextField
          label={t('profile.persona')}
          placeholder={t('profile.persona.ph')}
          value={prompt}
          onChange={setPrompt}
          multiline
          rows={4}
          optional
          onBlur={() => {
            if (prompt !== (agent.prompt ?? '')) {
              void runSave(() => commands.updateAgent(agent.id, { prompt }), t('profile.saved'))
            }
          }}
        />
        <SettingCard>
          <SettingItem
            label={t('peek.model')}
            control={(
              <SelectMenu<string>
                value={effectiveModel}
                ariaLabel={t('peek.model')}
                options={selectModelOptions}
                onChange={(next) => {
                  setModel(next)
                  if (next !== agent.model) {
                    void runSave(() => commands.updateAgent(agent.id, { model: next }), t('profile.saved'))
                  }
                }}
              />
            )}
          />
          {roles.length > 0 && (
            <SettingItem
              label={t('peek.role')}
              control={(
                <SelectMenu<string>
                  value={roleId}
                  ariaLabel={t('peek.role')}
                  options={roleOptions}
                  onChange={(next) => {
                    setRoleId(next)
                    const currentRole = agent.roleId ?? ''
                    if (next !== currentRole) {
                      void runSave(() => commands.updateAgent(agent.id, { roleId: next === '' ? null : next }), t('assigned'))
                    }
                  }}
                />
              )}
            />
          )}
        </SettingCard>
        <section className={css.dangerZone} aria-label={t('profile.danger.title')}>
          <h4 className={css.dangerHeading}>{t('profile.danger.title')}</h4>
          <SettingCard>
            {retired ? (
              <SettingItem
                label={t('profile.danger.restore')}
                description={t('profile.danger.restoreDesc')}
                control={<Button size="sm" v="secondary" disabled={saving} onClick={triggerRestore}>{t('profile.danger.restore')}</Button>}
              />
            ) : (
              <SettingItem
                label={t('profile.danger.deactivate')}
                description={t('profile.danger.deactivateDesc')}
                control={<Button size="sm" v="secondary" disabled={saving} onClick={triggerRetire}>{t('profile.danger.deactivate')}</Button>}
              />
            )}
            <SettingItem
              label={t('profile.danger.delete')}
              description={t('profile.danger.deleteDesc')}
              control={<Button size="sm" v="danger" disabled={saving} onClick={triggerPurge}>{t('profile.danger.delete')}</Button>}
            />
          </SettingCard>
        </section>
      </div>
    )
  } else if (tab === 'permissions') {
    const activeAutonomy = agent.autonomy ?? 'auto'
    body = (
      <div className={css.form}>
        {errorText !== null && <div className={css.errBanner} role="alert">{errorText}</div>}
        <SettingCard>
          {([
            ['ask', t('autonomy.ask'), t('autonomy.hint.ask')],
            ['auto', t('autonomy.auto'), t('autonomy.hint.auto')],
            ['full', t('autonomy.full'), t('autonomy.hint.full')],
          ] as const).map(([id, label, hint]) => (
            <SettingRow
              key={id}
              label={label}
              desc={hint}
              selected={activeAutonomy === id}
              onClick={() => { void runSave(() => commands.setAutonomy(agent.id, id), t('autonomy.saved')) }}
            />
          ))}
        </SettingCard>
        <p className={css.note}>{t('permissions.customizeHint')}</p>
      </div>
    )
  } else if (tab === 'duties') {
    body = (
      <div className={css.form}>
        {errorText !== null && <div className={css.errBanner} role="alert">{errorText}</div>}
        {duties.length === 0
          ? <p className={css.note}>{t('duties.none')}</p>
          : (
            <SettingCard>
              {duties.map(duty => (
                <div key={duty.id} className={css.duty}>
                  <Switch checked={duty.on} label={t('duty.on')} onChange={(on) => { saveDuties(duties.map(row => row.id === duty.id ? { ...row, on } : row)) }} />
                  <span className={`${css.sub} ${css.grow}`}>{duty.text}</span>
                  <span className={css.caption}>{t(`cadence.${duty.cadence as 'daily'}`)}</span>
                  <IconButton icon={IconTrashOutlineRegular} size="xs" label={t('duty.remove')} onClick={() => { saveDuties(duties.filter(row => row.id !== duty.id)) }} />
                </div>
              ))}
            </SettingCard>
          )}
        <SettingCard>
          <NewDuty t={t} onAdd={(text, cadence) => { saveDuties([...duties, { id: `d${Date.now().toString(36)}`, text, cadence, on: true }]) }} />
        </SettingCard>
      </div>
    )
  } else {
    body = (
      <Activity
        t={t}
        commands={commands}
        people={people}
        locale={locale}
        openInbox={openInbox}
        entityId={agent.id}
        compact
        onNotice={onDone}
      />
    )
  }

  const footer = tab === 'overview' ? (
    <div className={css.profileFoot}>
      <span className={css.caption}>
        {saving ? t('profile.saving') : isDirty ? t('profile.unsaved') : t('profile.allSaved')}
      </span>
      <span className={css.profileFootBtns}>
        {isDirty && <Button size="sm" v="ghost" disabled={saving} onClick={resetDirty}>{t('profile.reset')}</Button>}
        <Button size="sm" v="primary" disabled={!isDirty || saving} onClick={() => { void flushDirtyText() }}>{t('profile.save')}</Button>
      </span>
    </div>
  ) : undefined

  return (
    <>
      <SettingsDialog
        title={name}
        nameLabel={t('profile.rename')}
        onTitle={setName}
        onTitleBlur={commitTitle}
        leading={<AgentAvatar live agentId={agent.id} name={name || agent.name} avatar={avatar === '' ? undefined : avatar} size={32} />}
        closeLabel={t('close')}
        onClose={handleClose}
        footer={footer}
        tabs={{ items: PROFILE_SECTIONS.map(id => ({ id, label: t(`tab.${id}`) })), value: tab, onChange: handleTabChange, label: t('configure') }}
      >
        {body}
      </SettingsDialog>
      {lifecycleDialog === 'retire' && (
        <RetireDialog
          t={t}
          agent={agent}
          receivers={people.filter(row => row.status === 'active' && row.id !== agent.id)}
          commands={commands}
          onClose={() => { setLifecycleDialog(null) }}
          onDone={(outcome, agentName) => {
            finishOutcome(outcome, t('retired.done', { name: agentName }))
            if (outcome.ok) onClose()
          }}
        />
      )}
      {lifecycleDialog === 'restore' && (
        <RestoreDialog
          t={t}
          agent={agent}
          commands={commands}
          onClose={() => { setLifecycleDialog(null) }}
          onDone={(outcome, agentName) => {
            finishOutcome(outcome, t('restored.done', { name: agentName }))
            if (outcome.ok) onClose()
          }}
        />
      )}
      {lifecycleDialog === 'purge' && (
        <PurgeDialog
          t={t}
          agent={agent}
          commands={commands}
          onClose={() => { setLifecycleDialog(null) }}
          onDone={(outcome, agentName) => {
            finishOutcome(outcome, t('forever.done', { name: agentName }))
            if (outcome.ok) onClose()
          }}
        />
      )}
    </>
  )
}

function NewDuty({ t, onAdd }: { readonly t: PeopleT; readonly onAdd: (text: string, cadence: string) => void }): ReactNode {
  const [text, setText] = useState('')
  const [cadence, setCadence] = useState<(typeof CADENCES)[number]>('daily')
  return (
    <div className={css.duty}>
      <div className={css.grow}>
        <TextField value={text} onChange={setText} placeholder={t('duty.placeholder')} />
      </div>
      <SelectMenu<(typeof CADENCES)[number]> quiet value={cadence} ariaLabel={t('duties')} options={CADENCES.map(id => ({ id, label: t(`cadence.${id}`) }))} onChange={setCadence} />
      <Button size="sm" disabled={text.trim() === ''} onClick={() => { onAdd(text.trim(), cadence); setText('') }}>{t('duty.add')}</Button>
    </div>
  )
}
