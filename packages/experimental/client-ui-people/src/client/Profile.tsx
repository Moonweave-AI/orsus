/** Agent profile: transactional draft editor for overview, permission mode, duties, and activity. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Dialog, IconTrashOutlineRegular, SettingsDialog, kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import { Activity } from './Activity.tsx'
import {
  PurgeDialog,
  RestoreDialog,
  RetireDialog,
  encodeHarnessDirective,
  harnessSelectOptions,
  readAgentHarnessId,
  stripHarnessDirective,
} from './Dialogs.tsx'
import { outcomeErrorText, type ModelOption, type OrgController, type OrgPluginOption, type Outcome } from './controller.ts'
import type { PeopleT } from './locales.ts'
import { FullAccessFormConfirmation, raisesToFullAccess } from './full-access.tsx'
import { teamDisplayName } from './team-name.ts'
import type { AgentEnvironment, AllowanceEntity, Duty, PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const {
  AgentAvatarPicker, IconButton, PersonAvatar, SelectMenu,
  SettingCard, SettingItem, SettingRow, Switch, TextField,
} = kit

/** Section tabs available in {@link AgentProfile}. */
export type AgentProfileTab = 'overview' | 'permissions' | 'duties' | 'activity'
type Tab = AgentProfileTab
type AutonomyMode = 'ask' | 'auto' | 'full'
type EnvPreset = 'container' | 'host' | 'ssh'
const PROFILE_SECTIONS: readonly Tab[] = ['overview', 'permissions', 'duties', 'activity']
const CADENCES = ['daily', 'weekly', 'monthly', 'event'] as const

interface AgentDraft {
  readonly name: string
  readonly avatar: string
  readonly about: string
  readonly prompt: string
  readonly model: string
  readonly harnessId: string
  readonly roleId: string
  readonly autonomy: AutonomyMode | null
  readonly environment: AgentEnvironment | null
  readonly duties: readonly Duty[]
}

function envEqual(left: AgentEnvironment | null, right: AgentEnvironment | null): boolean {
  if (left === right) return true
  if (left === null || right === null) return false
  return left.mode === right.mode
    && (left.profile ?? undefined) === (right.profile ?? undefined)
    && (left.request?.provider ?? undefined) === (right.request?.provider ?? undefined)
    && (left.request?.image ?? undefined) === (right.request?.image ?? undefined)
}

function envPresetOf(env: AgentEnvironment | null): EnvPreset | null {
  if (env === null) return null
  if (env.mode === 'host') return 'host'
  if (env.request?.provider === 'ssh') return 'ssh'
  return 'container'
}

function envForPreset(preset: EnvPreset): AgentEnvironment {
  if (preset === 'host') return { mode: 'host' }
  if (preset === 'ssh') return { mode: 'own', request: { provider: 'ssh' } }
  return { mode: 'own', profile: 'gui' }
}

function allowanceScopeLabel(t: PeopleT, scope: string): string {
  if (scope === 'always') return t('allowance.scope.always')
  if (scope === 'hour') return t('allowance.scope.hour')
  if (scope === 'session') return t('allowance.scope.session')
  return scope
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
  const harnessHost = agent as PersonEntity & { readonly harnessId?: string | undefined }
  return {
    name: agent.name,
    avatar: agent.avatar ?? '',
    about: agent.about ?? '',
    prompt: stripHarnessDirective(agent.prompt),
    model: agent.model ?? '',
    harnessId: readAgentHarnessId(harnessHost),
    roleId: agent.roleId ?? '',
    autonomy: agent.autonomy ?? null,
    environment: agent.environment ?? null,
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
  /** Optional initial section tab to activate when opening the dialog. */
  readonly initialTab?: AgentProfileTab | undefined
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
  t, agent, people, allowances, roles = [], teams = [], commands, modelOptions = [], defaultModel, defaultAutonomy,
  locale, openInbox, onRetire, onRestore, onPurge, initialTab, onClose, onDone,
}: AgentProfileProps): ReactNode {
  const [tab, setTab] = useState<Tab>(initialTab ?? 'overview')
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [lifecycleDialog, setLifecycleDialog] = useState<'retire' | 'restore' | 'purge' | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [baseline, setBaseline] = useState<AgentDraft>(() => snapshotFromAgent(agent))
  const [draft, setDraft] = useState<AgentDraft>(() => snapshotFromAgent(agent))
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [fullAccessChoice, setFullAccessChoice] = useState<'full' | null | undefined>(undefined)
  const prevServerRef = useRef<{ readonly id: string; readonly snapshot: AgentDraft }>({
    id: agent.id,
    snapshot: snapshotFromAgent(agent),
  })

  useEffect(() => {
    if (initialTab !== undefined) setTab(initialTab)
  }, [initialTab])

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
    const harnessChangedExternally = prevSnap.harnessId !== next.harnessId
    const roleChangedExternally = prevSnap.roleId !== next.roleId
    const autonomyChangedExternally = prevSnap.autonomy !== next.autonomy
    const envChangedExternally = !envEqual(prevSnap.environment, next.environment)
    const dutiesChangedExternally = !dutiesEqual(prevSnap.duties, next.duties)
    if (
      nameChangedExternally || avatarChangedExternally || aboutChangedExternally
      || promptChangedExternally || modelChangedExternally || harnessChangedExternally || roleChangedExternally
      || autonomyChangedExternally || envChangedExternally || dutiesChangedExternally
    ) {
      setBaseline(current => ({
        name: nameChangedExternally ? next.name : current.name,
        avatar: avatarChangedExternally ? next.avatar : current.avatar,
        about: aboutChangedExternally ? next.about : current.about,
        prompt: promptChangedExternally ? next.prompt : current.prompt,
        model: modelChangedExternally ? next.model : current.model,
        harnessId: harnessChangedExternally ? next.harnessId : current.harnessId,
        roleId: roleChangedExternally ? next.roleId : current.roleId,
        autonomy: autonomyChangedExternally ? next.autonomy : current.autonomy,
        environment: envChangedExternally ? next.environment : current.environment,
        duties: dutiesChangedExternally ? next.duties : current.duties,
      }))
      setDraft(current => ({
        name: nameChangedExternally && current.name === prevSnap.name ? next.name : current.name,
        avatar: avatarChangedExternally && current.avatar === prevSnap.avatar ? next.avatar : current.avatar,
        about: aboutChangedExternally && current.about === prevSnap.about ? next.about : current.about,
        prompt: promptChangedExternally && current.prompt === prevSnap.prompt ? next.prompt : current.prompt,
        model: modelChangedExternally && current.model === prevSnap.model ? next.model : current.model,
        harnessId: harnessChangedExternally && current.harnessId === prevSnap.harnessId ? next.harnessId : current.harnessId,
        roleId: roleChangedExternally && current.roleId === prevSnap.roleId ? next.roleId : current.roleId,
        autonomy: autonomyChangedExternally && current.autonomy === prevSnap.autonomy ? next.autonomy : current.autonomy,
        environment: envChangedExternally && envEqual(current.environment, prevSnap.environment) ? next.environment : current.environment,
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
  const harnessChanged = draft.harnessId !== baseline.harnessId
  const roleChanged = draft.roleId !== baseline.roleId
  const autonomyChanged = draft.autonomy !== baseline.autonomy
  const envChanged = !envEqual(draft.environment, baseline.environment)
  const dutiesChanged = !dutiesEqual(draft.duties, baseline.duties)
  const isDirty = nameChanged || avatarChanged || aboutChanged || promptChanged
    || modelChanged || harnessChanged || roleChanged || autonomyChanged || envChanged || dutiesChanged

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
    try {
      const outcome = await commands.saveAgentProfile({
        id: agent.id,
        ...(nameChanged ? { name: trimmedName } : {}),
        ...(avatarChanged ? { avatar: draft.avatar } : {}),
        ...(aboutChanged ? { about: draft.about } : {}),
        ...(promptChanged || harnessChanged ? { prompt: encodeHarnessDirective(draft.prompt, draft.harnessId) } : {}),
        ...(modelChanged ? { model: draft.model } : {}),
        ...(roleChanged ? { roleId: draft.roleId === '' ? null : draft.roleId } : {}),
        ...(dutiesChanged ? { duties: cloneDuties(draft.duties) } : {}),
        ...(autonomyChanged ? { autonomy: draft.autonomy } : {}),
        ...(envChanged ? { environment: draft.environment } : {}),
      })
      if (!outcome.ok) {
        finishOutcome(outcome, t('profile.saved'))
        return false
      }
      if (avatarChanged) kit.setAgentLook(agent.id, draft.avatar)
      const committed: AgentDraft = {
        ...baseline,
        ...(nameChanged ? { name: trimmedName } : {}),
        ...(avatarChanged ? { avatar: draft.avatar } : {}),
        ...(aboutChanged ? { about: draft.about } : {}),
        ...(promptChanged ? { prompt: draft.prompt } : {}),
        ...(modelChanged ? { model: draft.model } : {}),
        ...(harnessChanged ? { harnessId: draft.harnessId } : {}),
        ...(roleChanged ? { roleId: draft.roleId } : {}),
        ...(dutiesChanged ? { duties: cloneDuties(draft.duties) } : {}),
        ...(autonomyChanged ? { autonomy: draft.autonomy } : {}),
        ...(envChanged ? { environment: draft.environment } : {}),
      }
      setBaseline(committed)
      setDraft(current => ({ ...current, name: trimmedName }))
      finishOutcome(outcome, t('profile.saved'))
      if (closeAfterSave.current) onClose()
      return true
    } finally {
      closeAfterSave.current = false
      setSaving(false)
    }
  }

  const chooseAutonomy = (next: AutonomyMode | null): void => {
    setErrorText(null)
    if (raisesToFullAccess(next, [draft.autonomy, baseline.autonomy], defaultAutonomy ?? 'auto')) setFullAccessChoice(next === 'full' ? 'full' : null)
    else setDraft(prev => ({ ...prev, autonomy: next }))
  }

  const discardDraft = (): void => {
    setDraft(baseline)
    setErrorText(null)
  }

  // Closing while a save runs waits for it: the edits are on their way, so there is nothing to discard.
  const closeAfterSave = useRef(false)
  const handleClose = (): void => {
    if (saving) {
      closeAfterSave.current = true
      return
    }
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

  const teamNameOf = (teamId: string): string | undefined => teamDisplayName(teams.find(team => team.id === teamId), t)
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
      <div className={css.form} data-fields="form">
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
          <SettingItem
            label={t('peek.harness')}
            control={(
              <SelectMenu<string>
                value={draft.harnessId}
                ariaLabel={t('peek.harness')}
                options={[...harnessSelectOptions(t, draft.harnessId)]}
                onChange={(harnessId) => { setDraft(prev => ({ ...prev, harnessId })); setErrorText(null) }}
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
                control={<Button size="sm" variant="secondary" disabled={saving} onClick={triggerRestore}>{t('profile.danger.restore')}</Button>}
              />
            ) : (
              <SettingItem
                label={t('profile.danger.deactivate')}
                description={t('profile.danger.deactivateDesc')}
                control={<Button size="sm" variant="secondary" disabled={saving} onClick={triggerRetire}>{t('profile.danger.deactivate')}</Button>}
              />
            )}
            <SettingItem
              label={t('profile.danger.delete')}
              description={t('profile.danger.deleteDesc')}
              control={<Button size="sm" variant="danger" disabled={saving} onClick={triggerPurge}>{t('profile.danger.delete')}</Button>}
            />
          </SettingCard>
        </section>
      </div>
    )
  } else if (tab === 'permissions') {
    const inheritedAutonomy: AutonomyMode = defaultAutonomy ?? 'auto'
    const activeAutonomy: AutonomyMode = draft.autonomy ?? inheritedAutonomy
    const activeEnvPreset = envPresetOf(draft.environment)
    const activeAllowances = allowances.filter(item => item.agent === agent.id && item.status === 'active')
    body = (
      <div className={css.form} data-fields="form">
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
              onClick={() => { chooseAutonomy(id) }}
            />
          ))}
        </SettingCard>
        <div className={css.line}>
          {draft.autonomy === null ? (
            <span className={css.caption}>
              {t('profile.autonomy.inherit', { mode: t(`autonomy.${inheritedAutonomy}`) })}
            </span>
          ) : (
            <Button size="xs" variant="ghost" onClick={() => { chooseAutonomy(null) }}>
              {t('profile.autonomy.resetDefault')}
            </Button>
          )}
        </div>
        <section className={css.psec} aria-label={t('profile.env.title')}>
          <h4 className={css.pheading}>{t('profile.env.title')}</h4>
          <p className={css.caption}>{t('profile.env.hint')}</p>
          <SettingCard>
            {([
              ['container', t('profile.env.container'), t('profile.env.container.hint')],
              ['host', t('profile.env.host'), t('profile.env.host.hint')],
              ['ssh', t('profile.env.ssh'), t('profile.env.ssh.hint')],
            ] as const).map(([preset, label, hint]) => (
              <SettingRow
                key={preset}
                label={label}
                desc={hint}
                selected={activeEnvPreset === preset}
                onClick={() => { setDraft(prev => ({ ...prev, environment: envForPreset(preset) })); setErrorText(null) }}
              />
            ))}
          </SettingCard>
          {draft.environment !== null && (
            <div className={css.line}>
              <Button size="xs" variant="ghost" onClick={() => { setDraft(prev => ({ ...prev, environment: null })); setErrorText(null) }}>
                {t('profile.env.default')}
              </Button>
            </div>
          )}
        </section>
        <section className={css.psec} aria-label={t('profile.allowances.title')}>
          <h4 className={css.pheading}>{t('profile.allowances.title')}</h4>
          {activeAllowances.length === 0 ? (
            <p className={css.note}>{t('allowances.none')}</p>
          ) : (
            <SettingCard>
              {activeAllowances.map(item => (
                <SettingItem
                  key={item.id}
                  label={item.capability}
                  description={`${allowanceScopeLabel(t, item.scope)} · ${t('allowance.uses', { uses: item.uses })}`}
                  control={(
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={revokingId === item.id}
                      onClick={() => {
                        setRevokingId(item.id)
                        void commands.revokeAllowance(item.id).then((outcome) => {
                          setRevokingId(null)
                          finishOutcome(outcome, t('allowance.revoked'))
                        })
                      }}
                    >
                      {t('allowance.revoke')}
                    </Button>
                  )}
                />
              ))}
            </SettingCard>
          )}
        </section>
        <p className={css.note}>{t('permissions.customizeHint')}</p>
      </div>
    )
  } else if (tab === 'duties') {
    body = (
      <div className={css.form} data-fields="form">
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
          <Button variant="ghost" disabled={saving} onClick={discardDraft}>
            {t('profile.reset')}
          </Button>
        )}
        <Button variant="primary" disabled={!isDirty || saving} onClick={() => { void commitSave() }}>
          {t('profile.save')}
        </Button>
      </span>
    </div>
  ) : undefined

  return (
    <>
      <SettingsDialog
        soft
        className={css.profileDialog}
        title={draft.name}
        nameLabel={t('profile.rename')}
        onTitle={(nextName) => { setDraft(prev => ({ ...prev, name: nextName })); setErrorText(null) }}
        leading={<PersonAvatar id={agent.id} kind="agent" name={draft.name || agent.name} avatar={draft.avatar === '' ? undefined : draft.avatar} size={32} live />}
        closeLabel={t('close')}
        onClose={handleClose}
        footer={footer}
        layout="rail"
        tabs={{ items: PROFILE_SECTIONS.map(id => ({ id, label: t(`tab.${id}`) })), value: tab, onChange: handleTabChange, label: t('configure') }}
      >
        {body}
      </SettingsDialog>
      {fullAccessChoice !== undefined && (
        <FullAccessFormConfirmation
          t={t}
          agentName={draft.name.trim() === '' ? agent.name : draft.name.trim()}
          onCancel={() => { setFullAccessChoice(undefined) }}
          onConfirm={() => {
            setDraft(prev => ({ ...prev, autonomy: fullAccessChoice }))
            setFullAccessChoice(undefined)
          }}
        />
      )}
      {confirmDiscard && (
        <Dialog
          soft
          title={t('profile.discard.title')}
          size="sm"
          closeLabel={t('close')}
          onClose={() => { setConfirmDiscard(false) }}
          footer={(
            <>
              <Button variant="ghost" disabled={saving} onClick={() => { setConfirmDiscard(false) }}>
                {t('profile.discard.cancel')}
              </Button>
              <Button variant="danger" disabled={saving} onClick={() => {
                setConfirmDiscard(false)
                discardDraft()
                onClose()
              }}>
                {t('profile.discard.confirm')}
              </Button>
              <Button variant="primary" disabled={saving} onClick={() => {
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
      <Button variant="secondary" size="sm" disabled={text.trim() === ''} onClick={() => { onAdd(text.trim(), cadence); setText('') }}>{t('duty.add')}</Button>
    </div>
  )
}
