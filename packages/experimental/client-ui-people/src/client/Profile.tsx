/** Agent profile: transactional draft editor for overview, permission mode, duties, and activity. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Dialog, IconTrashOutlineRegular, SettingsDialog, lab } from '@moonweaveai/orsus-client-ui-primitives'
import { Activity } from './Activity.tsx'
import { PurgeDialog, RestoreDialog, RetireDialog } from './Dialogs.tsx'
import { outcomeErrorText, type ModelOption, type OrgController, type OrgPluginOption, type Outcome } from './controller.ts'
import type { PeopleT } from './locales.ts'
import type { AllowanceEntity, Duty, PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const {
  AgentAvatarPicker, Button, IconButton, PersonAvatar, SelectMenu,
  SettingCard, SettingItem, SettingRow, Switch, TextField,
} = lab

type Tab = 'overview' | 'permissions' | 'duties' | 'activity'
type AutonomyMode = 'ask' | 'auto' | 'full'
const PROFILE_SECTIONS: readonly Tab[] = ['overview', 'permissions', 'duties', 'activity']
const CADENCES = ['daily', 'weekly', 'monthly', 'event'] as const

interface AgentDraft {
  readonly name: string
  readonly avatar: string
  readonly about: string
  readonly prompt: string
  readonly model: string
  readonly roleId: string
  readonly autonomy: AutonomyMode | null
  readonly duties: readonly Duty[]
}

function cloneDuties(duties: readonly Duty[] | undefined): readonly Duty[] {
  return (duties ?? []).map(duty => ({ ...duty }))
}

function dutiesEqual(left: readonly Duty[], right: readonly Duty[]): boolean {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]
    const b = right[i]
    if (a === undefined || b === undefined) return false
    if (a.id !== b.id || a.text !== b.text || a.cadence !== b.cadence || a.on !== b.on) return false
  }
  return true
}

function snapshotFromAgent(agent: PersonEntity): AgentDraft {
  return {
    name: agent.name,
    avatar: agent.avatar ?? '',
    about: agent.about ?? '',
    prompt: agent.prompt ?? '',
    model: agent.model ?? '',
    roleId: agent.roleId ?? '',
    autonomy: agent.autonomy ?? null,
    duties: cloneDuties(agent.duties),
  }
}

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
  /** Workspace Space default autonomy mode used when `agent.autonomy` is null. */
  readonly defaultAutonomy?: AutonomyMode | undefined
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
 * Agent profile dialog with a transactional controlled draft state across Overview, Permission mode, and Duties.
 * All edits accumulate locally without blur/change auto-saves, and commit atomically on explicit Save.
 * @param props - copy, the agent, people/roles/teams/allowances, live model catalog, commands, and callbacks.
 * @returns the dialog.
 */
export function AgentProfile({
  t, agent, people, roles = [], teams = [], commands, modelOptions = [], defaultModel, defaultAutonomy,
  locale, openInbox, onRetire, onRestore, onPurge, onClose, onDone,
}: AgentProfileProps): ReactNode {
  const [tab, setTab] = useState<Tab>('overview')
  const [lifecycleDialog, setLifecycleDialog] = useState<'retire' | 'restore' | 'purge' | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [baseline, setBaseline] = useState<AgentDraft>(() => snapshotFromAgent(agent))
  const [draft, setDraft] = useState<AgentDraft>(() => snapshotFromAgent(agent))
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const prevServerRef = useRef<{ readonly id: string; readonly snapshot: AgentDraft }>({
    id: agent.id,
    snapshot: snapshotFromAgent(agent),
  })

  // Refresh live Host model options whenever the dialog opens so newly configured models appear immediately.
  useEffect(() => {
    if (typeof commands.refreshModels === 'function') {
      void commands.refreshModels()
    }
  }, [commands])

  // Synchronize external entity changes without overwriting locally edited draft fields.
  useEffect(() => {
    const prev = prevServerRef.current
    const next = snapshotFromAgent(agent)
    if (prev.id !== agent.id) {
      setBaseline(next)
      setDraft(next)
      setErrorText(null)
      setConfirmDiscard(false)
      prevServerRef.current = { id: agent.id, snapshot: next }
      return
    }
    const prevSnap = prev.snapshot
    const nameChangedExternally = prevSnap.name !== next.name
    const avatarChangedExternally = prevSnap.avatar !== next.avatar
    const aboutChangedExternally = prevSnap.about !== next.about
    const promptChangedExternally = prevSnap.prompt !== next.prompt
    const modelChangedExternally = prevSnap.model !== next.model
    const roleChangedExternally = prevSnap.roleId !== next.roleId
    const autonomyChangedExternally = prevSnap.autonomy !== next.autonomy
    const dutiesChangedExternally = !dutiesEqual(prevSnap.duties, next.duties)
    if (
      nameChangedExternally || avatarChangedExternally || aboutChangedExternally
      || promptChangedExternally || modelChangedExternally || roleChangedExternally
      || autonomyChangedExternally || dutiesChangedExternally
    ) {
      setBaseline(current => ({
        name: nameChangedExternally ? next.name : current.name,
        avatar: avatarChangedExternally ? next.avatar : current.avatar,
        about: aboutChangedExternally ? next.about : current.about,
        prompt: promptChangedExternally ? next.prompt : current.prompt,
        model: modelChangedExternally ? next.model : current.model,
        roleId: roleChangedExternally ? next.roleId : current.roleId,
        autonomy: autonomyChangedExternally ? next.autonomy : current.autonomy,
        duties: dutiesChangedExternally ? next.duties : current.duties,
      }))
      setDraft(current => ({
        name: nameChangedExternally && current.name === prevSnap.name ? next.name : current.name,
        avatar: avatarChangedExternally && current.avatar === prevSnap.avatar ? next.avatar : current.avatar,
        about: aboutChangedExternally && current.about === prevSnap.about ? next.about : current.about,
        prompt: promptChangedExternally && current.prompt === prevSnap.prompt ? next.prompt : current.prompt,
        model: modelChangedExternally && current.model === prevSnap.model ? next.model : current.model,
        roleId: roleChangedExternally && current.roleId === prevSnap.roleId ? next.roleId : current.roleId,
        autonomy: autonomyChangedExternally && current.autonomy === prevSnap.autonomy ? next.autonomy : current.autonomy,
        duties: dutiesChangedExternally && dutiesEqual(current.duties, prevSnap.duties) ? next.duties : current.duties,
      }))
      prevServerRef.current = { id: agent.id, snapshot: next }
    }
  }, [agent])

  const trimmedName = draft.name.trim()
  const nameChanged = trimmedName !== baseline.name
  const avatarChanged = draft.avatar !== baseline.avatar
  const aboutChanged = draft.about !== baseline.about
  const promptChanged = draft.prompt !== baseline.prompt
  const modelChanged = draft.model !== baseline.model
  const roleChanged = draft.roleId !== baseline.roleId
  const autonomyChanged = draft.autonomy !== baseline.autonomy
  const dutiesChanged = !dutiesEqual(draft.duties, baseline.duties)
  const isDirty = nameChanged || avatarChanged || aboutChanged || promptChanged
    || modelChanged || roleChanged || autonomyChanged || dutiesChanged

  const finishOutcome = (outcome: Outcome, doneLabel: string): void => {
    if (outcome.ok) setErrorText(null)
    else setErrorText(outcomeErrorText(outcome, t))
    onDone(outcome, doneLabel)
  }

  const commitSave = async (): Promise<boolean> => {
    if (!isDirty) return true
    if (trimmedName === '') {
      setErrorText(t('newagent.required'))
      setTab('overview')
      return false
    }
    setSaving(true)
    setErrorText(null)
    let committed: AgentDraft = baseline
    let lastOutcome: Outcome | undefined
    try {
      if (nameChanged) {
        const outcome = await commands.renameAgent(agent.id, trimmedName)
        if (!outcome.ok) {
          finishOutcome(outcome, t('profile.saved'))
          return false
        }
        committed = { ...committed, name: trimmedName }
        lastOutcome = outcome
      }

      const patch: {
        avatar?: string
        about?: string
        prompt?: string
        model?: string
        roleId?: string | null
        duties?: readonly Duty[]
      } = {}
      if (avatarChanged) patch.avatar = draft.avatar
      if (aboutChanged) patch.about = draft.about
      if (promptChanged) patch.prompt = draft.prompt
      if (modelChanged) patch.model = draft.model
      if (roleChanged) patch.roleId = draft.roleId === '' ? null : draft.roleId
      if (dutiesChanged) patch.duties = cloneDuties(draft.duties)

      if (Object.keys(patch).length > 0) {
        const outcome = await commands.updateAgent(agent.id, patch)
        if (!outcome.ok) {
          setBaseline(committed)
          finishOutcome(outcome, t('profile.saved'))
          return false
        }
        if (avatarChanged) lab.setAgentLook(agent.id, draft.avatar)
        committed = {
          ...committed,
          ...(avatarChanged ? { avatar: draft.avatar } : {}),
          ...(aboutChanged ? { about: draft.about } : {}),
          ...(promptChanged ? { prompt: draft.prompt } : {}),
          ...(modelChanged ? { model: draft.model } : {}),
          ...(roleChanged ? { roleId: draft.roleId } : {}),
          ...(dutiesChanged ? { duties: cloneDuties(draft.duties) } : {}),
        }
        lastOutcome = outcome
      }

      if (autonomyChanged) {
        const outcome = await commands.setAutonomy(agent.id, draft.autonomy)
        if (!outcome.ok) {
          setBaseline(committed)
          finishOutcome(outcome, t('autonomy.saved'))
          return false
        }
        committed = { ...committed, autonomy: draft.autonomy }
        lastOutcome = outcome
      }

      setBaseline(committed)
      setDraft(current => ({ ...current, name: trimmedName }))
      if (lastOutcome !== undefined) finishOutcome(lastOutcome, t('profile.saved'))
      return true
    } finally {
      setSaving(false)
    }
  }

  const discardDraft = (): void => {
    setDraft(baseline)
    setErrorText(null)
  }

  const handleClose = (): void => {
    if (isDirty) {
      setConfirmDiscard(true)
      return
    }
    onClose()
  }

  const handleTabChange = (nextTabId: string): void => {
    setTab(nextTabId as Tab)
  }

  const catalogOptions = modelOptions.map(option => ({ id: option.id, label: option.label }))
  const effectiveModel = draft.model !== '' ? draft.model : (defaultModel ?? '')
  const selectModelOptions = effectiveModel !== '' && !catalogOptions.some(option => option.id === effectiveModel)
    ? [{ id: effectiveModel, label: effectiveModel }, ...catalogOptions]
    : catalogOptions

  const teamNameOf = (teamId: string): string | undefined => teams.find(team => team.id === teamId)?.name
  const assignableRoles = roles.filter(role => role.holder === undefined || role.holder === agent.id || role.id === draft.roleId)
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
          name={draft.name || agent.name}
          agentId={agent.id}
          value={draft.avatar}
          onChange={(nextAvatar) => {
            setDraft(prev => ({ ...prev, avatar: nextAvatar }))
            setErrorText(null)
          }}
        />
        <TextField
          label={t('newagent.about')}
          value={draft.about}
          onChange={(about) => { setDraft(prev => ({ ...prev, about })); setErrorText(null) }}
          multiline
          rows={2}
          optional
        />
        <TextField
          label={t('profile.persona')}
          placeholder={t('profile.persona.ph')}
          value={draft.prompt}
          onChange={(prompt) => { setDraft(prev => ({ ...prev, prompt })); setErrorText(null) }}
          multiline
          rows={4}
          optional
        />
        <SettingCard>
          <SettingItem
            label={t('peek.model')}
            control={(
              <SelectMenu<string>
                value={effectiveModel}
                ariaLabel={t('peek.model')}
                options={selectModelOptions}
                onChange={(model) => { setDraft(prev => ({ ...prev, model })); setErrorText(null) }}
              />
            )}
          />
          {roles.length > 0 && (
            <SettingItem
              label={t('peek.role')}
              control={(
                <SelectMenu<string>
                  value={draft.roleId}
                  ariaLabel={t('peek.role')}
                  options={roleOptions}
                  onChange={(roleId) => { setDraft(prev => ({ ...prev, roleId })); setErrorText(null) }}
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
    const inheritedAutonomy: AutonomyMode = defaultAutonomy ?? 'auto'
    const activeAutonomy: AutonomyMode = draft.autonomy ?? inheritedAutonomy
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
              onClick={() => { setDraft(prev => ({ ...prev, autonomy: id })); setErrorText(null) }}
            />
          ))}
        </SettingCard>
        <div className={css.line}>
          {draft.autonomy === null ? (
            <span className={css.caption}>
              {t('profile.autonomy.inherit', { mode: t(`autonomy.${inheritedAutonomy}`) })}
            </span>
          ) : (
            <Button size="xs" v="ghost" onClick={() => { setDraft(prev => ({ ...prev, autonomy: null })); setErrorText(null) }}>
              {t('profile.autonomy.resetDefault')}
            </Button>
          )}
        </div>
        <p className={css.note}>{t('permissions.customizeHint')}</p>
      </div>
    )
  } else if (tab === 'duties') {
    body = (
      <div className={css.form}>
        {errorText !== null && <div className={css.errBanner} role="alert">{errorText}</div>}
        {draft.duties.length === 0
          ? <p className={css.note}>{t('duties.none')}</p>
          : (
            <SettingCard>
              {draft.duties.map(duty => (
                <div key={duty.id} className={css.duty}>
                  <Switch
                    checked={duty.on}
                    label={t('duty.on')}
                    onChange={(on) => {
                      setDraft(prev => ({ ...prev, duties: prev.duties.map(row => row.id === duty.id ? { ...row, on } : row) }))
                      setErrorText(null)
                    }}
                  />
                  <span className={`${css.sub} ${css.grow}`}>{duty.text}</span>
                  <span className={css.caption}>{t(`cadence.${duty.cadence as 'daily'}`)}</span>
                  <IconButton
                    icon={IconTrashOutlineRegular}
                    size="xs"
                    label={t('duty.remove')}
                    onClick={() => {
                      setDraft(prev => ({ ...prev, duties: prev.duties.filter(row => row.id !== duty.id) }))
                      setErrorText(null)
                    }}
                  />
                </div>
              ))}
            </SettingCard>
          )}
        <SettingCard>
          <NewDuty
            t={t}
            onAdd={(text, cadence) => {
              setDraft(prev => ({ ...prev, duties: [...prev.duties, { id: `d${Date.now().toString(36)}`, text, cadence, on: true }] }))
              setErrorText(null)
            }}
          />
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

  const showFooter = tab !== 'activity' || isDirty
  const footer = showFooter ? (
    <div className={css.profileFoot}>
      <span className={css.caption}>
        {saving ? t('profile.saving') : isDirty ? t('profile.unsaved') : t('profile.allSaved')}
      </span>
      <span className={css.profileFootBtns}>
        {isDirty && (
          <Button size="sm" v="ghost" disabled={saving} onClick={discardDraft}>
            {t('profile.reset')}
          </Button>
        )}
        <Button size="sm" v="primary" disabled={!isDirty || saving} onClick={() => { void commitSave() }}>
          {t('profile.save')}
        </Button>
      </span>
    </div>
  ) : undefined

  return (
    <>
      <SettingsDialog
        title={draft.name}
        nameLabel={t('profile.rename')}
        onTitle={(nextName) => { setDraft(prev => ({ ...prev, name: nextName })); setErrorText(null) }}
        leading={<PersonAvatar id={agent.id} kind="agent" name={draft.name || agent.name} avatar={draft.avatar === '' ? undefined : draft.avatar} size={32} live />}
        closeLabel={t('close')}
        onClose={handleClose}
        footer={footer}
        tabs={{ items: PROFILE_SECTIONS.map(id => ({ id, label: t(`tab.${id}`) })), value: tab, onChange: handleTabChange, label: t('configure') }}
      >
        {body}
      </SettingsDialog>
      {confirmDiscard && (
        <Dialog
          title={t('profile.discard.title')}
          size="sm"
          closeLabel={t('close')}
          onClose={() => { setConfirmDiscard(false) }}
          footer={(
            <>
              <Button v="ghost" disabled={saving} onClick={() => { setConfirmDiscard(false) }}>
                {t('profile.discard.cancel')}
              </Button>
              <Button v="danger" disabled={saving} onClick={() => {
                setConfirmDiscard(false)
                discardDraft()
                onClose()
              }}>
                {t('profile.discard.confirm')}
              </Button>
              <Button v="primary" disabled={saving} onClick={() => {
                setConfirmDiscard(false)
                void commitSave().then((ok) => { if (ok) onClose() })
              }}>
                {t('profile.discard.save')}
              </Button>
            </>
          )}
        >
          <p className={css.sub}>{t('profile.discard.body')}</p>
        </Dialog>
      )}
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
          defaultAutonomy={defaultAutonomy}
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
