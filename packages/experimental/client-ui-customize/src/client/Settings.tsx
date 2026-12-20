/* oxlint-disable @stylistic/max-len -- concise JSX rows keep layout readable */
/** Settings sections: Space & members, agent autonomy with active allowances, and credential references using SettingSection/SettingCard/SettingItem. */
import { useEffect, useState, type ReactNode } from 'react'
import { Plus, RotateCcw, Trash2, UserPlus } from 'lucide-react'
import {
  Dialog, IconCheckCircleOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconTrashOutlineRegular,
  IconWarningTriangleOutlineRegular, Toast, kit,
  Skeleton, Button, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { Outcome } from './controller.ts'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import type { MemberRow, SettingsController, SettingsModel } from './settings-controller.ts'
import type { CredentialEntity, EnvironmentSection, ModelOption } from './types.ts'
import { EnvironmentSettingsSection } from './EnvironmentSettings.tsx'
import css from './Settings.module.css'

const {
  AgentAvatarPicker, Badge, ErrorState, Field, I, Input, PersonAvatar, Segmented, SelectMenu,
  SettingCard, SettingItem, SettingSection,
} = kit

/** Services the registration injects. */
export interface SettingsInjected {
  readonly commands: SettingsController
  readonly loadModels?: (() => Promise<readonly ModelOption[]>) | undefined
}

/** Props of the page; `useModel` is bound by the renderer from the `model` source of the `hooks` compartment. */
export interface SettingsProps extends SettingsInjected {
  readonly t: CustomizeT
  readonly useModel: SnapshotSelectorHook<SettingsModel>
}

type Dlg =
  | { readonly kind: 'add' }
  | { readonly kind: 'delete'; readonly credential: CredentialEntity }
type WorkspaceDlg =
  | { readonly kind: 'invite' }
  | { readonly kind: 'agent' }
  | { readonly kind: 'removeMember'; readonly member: MemberRow }
  | { readonly kind: 'deleteSpace' }
type Notice = {
  readonly text: string
  readonly tone?: 'success' | 'danger' | undefined
  readonly undo?: (() => Promise<Outcome>) | undefined
}

const REF = /^cred:[a-z0-9][a-z0-9-]{1,40}$/
const EXPIRED_MS = 180 * 86_400_000
const PROVIDERS = ['GitHub', 'Slack', 'Google', 'Linear', 'custom'] as const
const CAPABILITY_KEYS: Readonly<Record<string, CustomizeKey>> = {
  'run-code': 'cap.run-code',
  'web-fetch': 'cap.web-fetch',
  'file-write': 'cap.file-write',
  'install-plugin': 'cap.install-plugin',
}

function LeadLabel({ lead, children }: { readonly lead?: ReactNode; readonly children: ReactNode }): ReactNode {
  if (lead === undefined) return children
  return <span className={css.leadLabel}>{lead}<span>{children}</span></span>
}

function capabilityLabel(t: CustomizeT, capability: string): string {
  const key = CAPABILITY_KEYS[capability]
  return key === undefined ? capability : t(key)
}

function AgentsSection({
  t, model, onDefaultAutonomy, onApplyDefaultToAll, onAutonomy, onEnvironment, onRevoke, onRestore,
}: {
  readonly t: CustomizeT
  readonly model: SettingsModel
  readonly onDefaultAutonomy: (autonomy: 'ask' | 'auto' | 'full') => void
  readonly onApplyDefaultToAll: () => void
  readonly onAutonomy: (agent: string, autonomy: 'ask' | 'auto' | 'full' | null) => void
  readonly onEnvironment: (agent: string, environment: EnvironmentSection | null) => void
  readonly onRevoke: (id: string) => void
  readonly onRestore: (id: string) => void
}): ReactNode {
  const name = (id: string): string => model.people.get(id) ?? model.agents.find(agent => agent.id === id)?.name ?? id
  const left = (expiresAt: number | undefined): string => (expiresAt === undefined ? t('untilTheSessionEnds') : t('minLeft', { n: Math.max(1, Math.round((expiresAt - Date.now()) / 60000)) }))
  const defaultOptionLabel = model.defaultAutonomy === 'full' ? t('defaultFull') : model.defaultAutonomy === 'auto' ? t('defaultAuto') : t('defaultAsk')
  const overrideCount = model.agents.filter(agent => agent.autonomy !== null).length
  const inheritedCount = model.agents.length - overrideCount
  const agentOptions = [
    { id: 'default', label: defaultOptionLabel },
    { id: 'ask', label: t('askShort') },
    { id: 'auto', label: t('autoShort') },
    { id: 'full', label: t('fullShort') },
  ]
  return (
    <div className={css.sections}>
      <SettingSection title={t('workspaceDefault')} description={t('workspaceDefaultDesc')}>
        <SettingCard>
          <div className={css.policyGroup} role="group" aria-label={t('workspaceDefault')}>
            {([
              ['ask', t('askForSensitiveActions'), t('askDesc')],
              ['auto', t('autoShort'), t('autoDesc')],
              ['full', t('fullAutonomy'), t('fullDesc')],
            ] as const).map(([id, label, desc]) => {
              const selected = model.defaultAutonomy === id
              return (
                <button
                  key={id}
                  type="button"
                  className={css.policyRow}
                  aria-pressed={selected}
                  data-selected={selected ? 'true' : undefined}
                  onClick={() => { onDefaultAutonomy(id) }}
                >
                  <span className={css.policyLabel}>{label}</span>
                  <span className={css.policyDesc}>{desc}</span>
                </button>
              )
            })}
          </div>
          {overrideCount > 0 && (
            <SettingItem
              label={t('perAgent')}
              description={t('overrideCountDesc', { overrides: overrideCount, inherited: inheritedCount })}
              control={<Button variant="secondary" size="xs" onClick={onApplyDefaultToAll}>{t('applyDefaultToAll')}</Button>}
            />
          )}
        </SettingCard>
      </SettingSection>
      <EnvironmentSettingsSection t={t} model={model} onChange={onEnvironment} />
      <SettingSection title={t('perAgent')} description={t('defaultFollowsTheWorkspaceSetting')}>
        {model.agents.length === 0 ? <p className={css.muted}>{t('noActiveAgents')}</p> : (
          <SettingCard>
            {model.agents.map(agent => (
              <SettingItem
                key={agent.id}
                label={<LeadLabel lead={<PersonAvatar id={agent.id} kind="agent" name={agent.name} avatar={agent.avatar} size={24} />}>{agent.name}</LeadLabel>}
                control={(
                  <SelectMenu
                    ariaLabel={t('autonomyFor', { name: agent.name })}
                    value={agent.autonomy ?? 'default'}
                    options={agentOptions}
                    onChange={(value) => { onAutonomy(agent.id, value === 'default' ? null : value as 'ask' | 'auto' | 'full') }}
                  />
                )}
              />
            ))}
          </SettingCard>
        )}
        {model.retiredAgents.length > 0 && (
          <details className={css.disclosure}>
            <summary>{t('retiredCount', { n: model.retiredAgents.length })}</summary>
            <SettingCard>
              {model.retiredAgents.map(agent => (
                <SettingItem
                  key={agent.id}
                  label={<LeadLabel lead={<PersonAvatar id={agent.id} kind="agent" name={agent.name} avatar={agent.avatar} size={24} />}>{agent.name}</LeadLabel>}
                  control={<Button variant="secondary" size="xs" icon={<RotateCcw size={14} />} onClick={() => { onRestore(agent.id) }}>{t('restore')}</Button>}
                />
              ))}
            </SettingCard>
          </details>
        )}
      </SettingSection>
      {model.humans.length > 0 && (
        <SettingSection title={t('whoDecides')} action={<span className={css.n}>{model.humans.length}</span>}>
          <SettingCard>
            {model.humans.map(human => (
              <SettingItem
                key={human.id}
                label={<LeadLabel lead={<PersonAvatar id={human.id} kind="human" name={human.name} size={24} />}>{human.name}</LeadLabel>}
                description={human.role === 'admin' ? t('adminDecidesDesc') : t('memberDecidesDesc')}
                control={<Badge v={human.role === 'admin' ? 'accent' : 'outline'}>{human.role === 'admin' ? t('roleAdmin') : human.role === 'viewer' ? t('roleViewer') : t('roleMember')}</Badge>}
              />
            ))}
          </SettingCard>
        </SettingSection>
      )}
      <SettingSection title={t('activeAllowances')} action={<span className={css.n}>{model.allowances.length}</span>}>
        {model.allowances.length === 0 ? (
          <SettingCard>
            <EmptyState icon={<IconCheckCircleOutlineRegular size={20} />} title={t('noActiveAllowances')} body={t('allowForThisSessionOr')} />
          </SettingCard>
        ) : (
          <SettingCard>
            {model.allowances.map((grant) => {
              const grantAgent = model.agents.find(agent => agent.id === grant.agent) ?? model.retiredAgents.find(agent => agent.id === grant.agent)
              const grantScope = grant.scope === 'always'
                ? t('always')
                : `${grant.scope === 'hour' ? t('hour') : t('thisSession')} · ${left(grant.expiresAt)}`
              return (
                <SettingItem
                  key={grant.id}
                  label={<LeadLabel lead={<PersonAvatar id={grant.agent} kind="agent" name={name(grant.agent)} avatar={grantAgent?.avatar} size={24} />}>{capabilityLabel(t, grant.capability)}</LeadLabel>}
                  description={`${name(grant.agent)} · ${grantScope} · ${t('byApprover', { name: name(grant.by ?? '') })}`}
                  control={<Button variant="secondary" size="xs" onClick={() => { onRevoke(grant.id) }}>{t('revoke')}</Button>}
                />
              )
            })}
          </SettingCard>
        )}
      </SettingSection>
      <p className={css.muted}>{t('nobodyCanSpendMoneyRead')}</p>
    </div>
  )
}

function CredentialsSection({ t, model, onAdd, onRotate, onDelete }: { readonly t: CustomizeT; readonly model: SettingsModel; readonly onAdd: () => void; readonly onRotate: (id: string) => void; readonly onDelete: (credential: CredentialEntity) => void }): ReactNode {
  const day = (stamp: number): string => new Date(stamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const now = Date.now()
  return (
    <SettingSection
      title={t('credentialReferences')}
      description={t('pluginsConnectorsAndAgentsHold')}
      action={<Button size="xs" variant="ghost" icon={<IconPlusOutlineRegular size={14} />} onClick={onAdd}>{t('addCredential')}</Button>}
    >
      {model.credentials.length === 0 ? <p className={css.muted}>{t('noCredentialsYetTheyAre')}</p> : (
        <SettingCard>
          {model.credentials.map((credential) => {
            const expired = now - credential.rotatedAt > EXPIRED_MS
            return (
              <SettingItem
                key={credential.id}
                label={<span className={css.refName}><span className={css.mono}>{credential.name}</span>{expired && <Badge v="warning">{t('expired')}</Badge>}</span>}
                description={`${credential.provider} · ${day(credential.rotatedAt)}`}
                hint={credential.usedBy.length === 0 ? t('notUsed') : t('usedBy2', { names: credential.usedBy.map(id => model.plugins.get(id) ?? id).join(t('list.sep')) })}
                control={(
                  <div className={css.ctl}>
                    <Button variant="secondary" size="xs" icon={<IconRefreshOutlineRegular size={14} />} onClick={() => { onRotate(credential.id) }}>{t('rotate')}</Button>
                    <Button size="xs" variant="ghost" icon={<IconTrashOutlineRegular size={14} />} aria-label={t('delete2', { name: credential.name })} onClick={() => { onDelete(credential) }} />
                  </div>
                )}
              />
            )
          })}
        </SettingCard>
      )}
    </SettingSection>
  )
}

function AddDialog({
  t, model, onClose, onAdd,
}: {
  readonly t: CustomizeT
  readonly model: SettingsModel
  readonly onClose: () => void
  readonly onAdd: (name: string, provider: string) => Promise<Outcome>
}): ReactNode {
  const [name, setName] = useState('')
  const [providerChoice, setProviderChoice] = useState<string>('GitHub')
  const [customProvider, setCustomProvider] = useState('')
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const resolvedProvider = providerChoice === 'custom' ? customProvider.trim() : providerChoice
  const clash = model.credentials.some(credential => credential.name.toLowerCase() === name.toLowerCase())
  const error = name === '' ? undefined : !REF.test(name) ? t('formatCredLowercaseName') : clash ? t('thisReferenceAlreadyExists') : undefined
  const ok = name !== '' && error === undefined && resolvedProvider !== '' && !busy
  const add = (): void => {
    if (!ok) return
    setBusy(true)
    setSubmitError(null)
    void onAdd(name, resolvedProvider).then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setSubmitError(t(outcome.key))
    })
  }
  const discard = { title: t('discardUnsavedChanges'), body: t('yourEditsToThisCredential'), confirm: t('discard'), cancel: t('keepEditing') }
  const providerOptions = PROVIDERS.map(id => ({ id, label: id === 'custom' ? t('providerCustom') : id }))
  return (
    <Dialog title={t('addACredential')} description={t('afterSavingOnlyTheReference')} size="sm" closeLabel={t('close')} onClose={onClose} onSubmit={add}
      dirty={name !== '' || customProvider !== ''} discard={discard}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" aria-label={t('add')} disabled={!ok} onClick={add}>{t('add')}</Button></>}>
      <div className={css.form}>
        {submitError !== null && <div className={css.banner} role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{submitError}</span></div>}
        <Field label={t('referenceName')} {...error === undefined ? { hint: t('agentsUseThisNameTo') } : { error }}><Input value={name} onChange={(event) => { setName(event.target.value) }} placeholder={t('credRefPlaceholder')} /></Field>
        <Field label={t('provider')}>
          <SelectMenu ariaLabel={t('provider')} value={providerChoice} options={providerOptions} onChange={setProviderChoice} />
        </Field>
        {providerChoice === 'custom' && (
          <Field label={t('providerCustom')}>
            <Input value={customProvider} onChange={(event) => { setCustomProvider(event.target.value) }} placeholder={t('credProviderPlaceholder')} />
          </Field>
        )}
        <p className={css.muted}>{t('credentialsManagedInModels')}</p>
      </div>
    </Dialog>
  )
}

function useReport(t: CustomizeT): {
  readonly notice: Notice | null
  readonly clear: () => void
  readonly run: (work: Promise<Outcome>, done: string) => Promise<Outcome>
} {
  const [notice, setNotice] = useState<Notice | null>(null)
  const report = (outcome: Outcome, done: string): Outcome => {
    if (outcome.ok) setNotice({ text: done, tone: 'success', undo: outcome.undo })
    else setNotice({ text: t(outcome.key), tone: 'danger' })
    return outcome
  }
  return { notice, clear: () => { setNotice(null) }, run: (work, done) => work.then(outcome => report(outcome, done)) }
}

function Frame({ t, model, commands, children }: { readonly t: CustomizeT; readonly model: SettingsModel; readonly commands: SettingsController; readonly children: ReactNode }): ReactNode {
  let body: ReactNode = children
  if (model.status === 'error') body = <ErrorState title={t('couldNotLoadSettings')} desc={t('theConnectionToTheWorkspace')} retryLabel={t('retry')} onRetry={() => { commands.reload() }} />
  else if (model.status === 'loading') body = <div className={css.skeleton} aria-busy="true" aria-label={t('loading')}>{[0, 1, 2].map(row => <Skeleton key={row} height={44} radius={8} />)}</div>
  return <>{!model.online && <div className={css.banner} role="status">{t('youAreOfflineChangesSync')}</div>}{body}</>
}

function NoticeToast({ t, report }: { readonly t: CustomizeT; readonly report: ReturnType<typeof useReport> }): ReactNode {
  const { notice, clear } = report
  if (notice === null) return null
  const undo = notice.undo
  return (
    <Toast
      text={notice.text}
      {...notice.tone === 'danger' ? { icon: <I icon={IconWarningTriangleOutlineRegular} size={14} />, holdMs: 5000 } : { tone: 'success' as const }}
      {...undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { void undo().then((outcome) => { void report.run(Promise.resolve(outcome), t('undone')) }) } }] }}
      onDone={clear}
    />
  )
}

/**
 * Space & members section of Settings: rename/delete Space, invite/remove/role-edit members, add/retire/restore agents.
 * @param props - copy, the model hook, optional model catalog loader, and the commands.
 * @returns the section.
 */
export function WorkspaceSettings({ t, useModel, commands, loadModels }: SettingsProps): ReactNode {
  const model = useModel(state => state)
  const space = model.space
  const [spaceName, setSpaceName] = useState(space?.name ?? '')
  useEffect(() => { setSpaceName(space?.name ?? '') }, [space?.name])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'human' | 'agent'>('all')
  const [dialog, setDialog] = useState<WorkspaceDlg | null>(null)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<'admin' | 'member' | 'viewer'>('member')
  const [agentName, setAgentName] = useState('')
  const [agentRole, setAgentRole] = useState('')
  const [agentModel, setAgentModel] = useState('')
  const [agentAvatar, setAgentAvatar] = useState('')
  const [modelOptions, setModelOptions] = useState<readonly ModelOption[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [dialogBusy, setDialogBusy] = useState(false)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState('')
  const report = useReport(t)
  const { run } = report

  useEffect(() => {
    if (dialog?.kind !== 'agent' || loadModels === undefined) return
    let cancelled = false
    setModelsLoading(true)
    void loadModels().then((list) => {
      if (cancelled) return
      setModelOptions(list)
      setModelsLoading(false)
    }, () => {
      if (cancelled) return
      setModelOptions([])
      setModelsLoading(false)
    })
    return () => { cancelled = true }
  }, [dialog?.kind, loadModels])

  const closeDialog = (): void => {
    setDialog(null)
    setDialogBusy(false)
    setDialogError(null)
  }

  const submitDialog = (work: Promise<Outcome>, done: string): void => {
    setDialogBusy(true)
    setDialogError(null)
    void run(work, done).then((outcome) => {
      setDialogBusy(false)
      if (outcome.ok) closeDialog()
      else setDialogError(t(outcome.key))
    })
  }

  const dirtyName = space !== undefined && spaceName.trim() !== '' && spaceName.trim() !== space.name
  const filteredMembers = model.members.filter((member) => {
    if (filter !== 'all' && member.kind !== filter) return false
    if (query.trim() === '') return true
    const q = query.trim().toLowerCase()
    return member.name.toLowerCase().includes(q) || (member.email?.toLowerCase().includes(q) ?? false)
  })
  const roleOptions = [
    { id: 'admin', label: t('roleAdmin') },
    { id: 'member', label: t('roleMember') },
    { id: 'viewer', label: t('roleViewer') },
  ]
  const selectModelOptions = [
    { id: '', label: t('modelDefaultOption') },
    ...modelOptions.map(opt => ({ id: opt.id, label: opt.label })),
  ]
  return (
    <>
      <Frame t={t} model={model} commands={commands}>
        <div className={css.sections}>
          {space !== undefined && (
            <SettingSection title={t('spaceGeneral')}>
              <SettingCard>
                <SettingItem
                  label={t('spaceName')}
                  control={(
                    <div className={css.ctl}>
                      <Input aria-label={t('spaceName')} value={spaceName} onChange={(event) => { setSpaceName(event.target.value) }} />
                      {dirtyName && (
                        <Button size="sm" variant="primary" onClick={() => { void run(commands.renameSpace(space.id, spaceName.trim()), t('spaceRenamed')) }}>{t('save')}</Button>
                      )}
                    </div>
                  )}
                />
                <SettingItem
                  label={t('yourRole')}
                  control={<Badge v="accent">{t('roleAdmin')}</Badge>}
                />
              </SettingCard>
            </SettingSection>
          )}
          <SettingSection
            title={t('members')}
            action={(
              <div className={css.ctl}>
                <span className={css.n}>{model.members.length}</span>
                <Button size="xs" variant="ghost" icon={<Plus size={14} />} onClick={() => { setAgentName(''); setAgentRole(''); setAgentModel(''); setAgentAvatar(''); setDialogError(null); setDialog({ kind: 'agent' }) }}>{t('addAgent')}</Button>
                <Button size="xs" variant="primary" icon={<UserPlus size={14} />} onClick={() => { setInviteEmail(''); setInviteRole('member'); setDialogError(null); setDialog({ kind: 'invite' }) }}>{t('invite')}</Button>
              </div>
            )}
          >
            <div className={css.bar}>
              <Input aria-label={t('searchMembers')} placeholder={t('searchMembers')} value={query} onChange={(event) => { setQuery(event.target.value) }} />
              <span className={css.grow} />
              <Segmented variant="light" value={filter} onChange={setFilter} items={[
                { id: 'all', label: t('all') },
                { id: 'human', label: t('people') },
                { id: 'agent', label: t('agents') },
              ]} />
            </div>
            {filteredMembers.length === 0 ? <p className={css.muted}>{t('noMembersMatch')}</p> : (
              <SettingCard>
                {filteredMembers.map(member => (
                  <SettingItem
                    key={member.id}
                    label={(
                      <LeadLabel lead={<PersonAvatar id={member.id} kind={member.kind} name={member.name} avatar={member.avatar} size={24} />}>
                        <span className={css.badges}>
                          <span>{member.name}</span>
                          {member.kind === 'agent' && <Badge v="outline">{t('agentLabel')}</Badge>}
                          {member.status === 'invited' && <Badge v="warning">{t('invitePending')}</Badge>}
                        </span>
                      </LeadLabel>
                    )}
                    description={member.email}
                    control={(
                      <div className={css.ctl}>
                        {member.kind === 'human' && (
                          <SelectMenu
                            ariaLabel={member.name}
                            value={member.role}
                            options={roleOptions}
                            onChange={(role) => { void run(commands.setMemberRole(member.id, role as 'admin' | 'member' | 'viewer'), t('roleUpdated')) }}
                          />
                        )}
                        {member.kind === 'agent' && member.status === 'retired'
                          ? <Button variant="secondary" size="xs" icon={<RotateCcw size={14} />} onClick={() => { void run(commands.restoreAgent(member.id), t('agentRestored')) }}>{t('restore')}</Button>
                          : <Button size="xs" variant="ghost" icon={<Trash2 size={14} />} aria-label={t('delete2', { name: member.name })} onClick={() => { setDialogError(null); setDialog({ kind: 'removeMember', member }) }} />}
                      </div>
                    )}
                  />
                ))}
              </SettingCard>
            )}
          </SettingSection>
          {space !== undefined && (
            <SettingSection title={t('dangerZone')}>
              <SettingCard>
                <SettingItem
                  label={t('deleteThisSpace')}
                  control={<Button size="sm" variant="danger" onClick={() => { setDeleteConfirm(''); setDialogError(null); setDialog({ kind: 'deleteSpace' }) }}>{t('deleteThisSpace')}</Button>}
                />
              </SettingCard>
            </SettingSection>
          )}
        </div>
      </Frame>
      {dialog?.kind === 'invite' && (
        <Dialog title={t('invite')} size="sm" closeLabel={t('close')} onClose={closeDialog}
          onSubmit={() => {
            if (!inviteEmail.includes('@') || dialogBusy) return
            submitDialog(commands.inviteMember(inviteEmail.trim(), inviteRole), t('memberInvited'))
          }}
          footer={<>
            <Button variant="ghost" onClick={closeDialog}>{t('cancel')}</Button>
            <Button variant="primary" kbd="⌘↵" aria-label={t('invite')} disabled={!inviteEmail.includes('@') || dialogBusy} onClick={() => {
              submitDialog(commands.inviteMember(inviteEmail.trim(), inviteRole), t('memberInvited'))
            }}>{t('invite')}</Button>
          </>}>
          <div className={css.form}>
            {dialogError !== null && <div className={css.banner} role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{dialogError}</span></div>}
            <Field label={t('email')}><Input value={inviteEmail} onChange={(event) => { setInviteEmail(event.target.value) }} /></Field>
            <Field label={t('yourRole')}>
              <SelectMenu ariaLabel={t('yourRole')} value={inviteRole} options={roleOptions} onChange={(role) => { setInviteRole(role as 'admin' | 'member' | 'viewer') }} />
            </Field>
          </div>
        </Dialog>
      )}
      {dialog?.kind === 'agent' && (() => {
        const submitAgentCreate = (): void => {
          if (agentName.trim() === '' || dialogBusy) return
          const nextName = agentName.trim()
          const nextRole = agentRole.trim()
          const nextModel = agentModel.trim()
          const nextAvatar = agentAvatar.trim()
          submitDialog(
            nextAvatar === ''
              ? commands.createAgent(nextName, nextRole === '' ? undefined : nextRole, nextModel === '' ? undefined : nextModel)
              : commands.createAgent(nextName, nextRole === '' ? undefined : nextRole, nextModel === '' ? undefined : nextModel, nextAvatar),
            t('agentCreated'),
          )
        }
        return (
          <Dialog title={t('addAgent')} size="md" closeLabel={t('close')} onClose={closeDialog}
            onSubmit={submitAgentCreate}
            footer={<>
              <Button variant="ghost" onClick={closeDialog}>{t('cancel')}</Button>
              <Button variant="primary" kbd="⌘↵" aria-label={t('create')} disabled={agentName.trim() === '' || dialogBusy} onClick={submitAgentCreate}>{t('create')}</Button>
            </>}>
            <div className={css.form}>
              {dialogError !== null && <div className={css.banner} role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{dialogError}</span></div>}
              <AgentAvatarPicker compact name={agentName} value={agentAvatar} onChange={setAgentAvatar} />
              <Field label={t('agentName')}><Input value={agentName} onChange={(event) => { setAgentName(event.target.value) }} /></Field>
              <Field label={t('agentRole')}><Input value={agentRole} onChange={(event) => { setAgentRole(event.target.value) }} /></Field>
              <Field label={t('modelSelectLabel')} {...(modelsLoading ? { hint: t('modelLoading') } : {})}>
                <SelectMenu ariaLabel={t('modelSelectLabel')} value={agentModel} options={selectModelOptions} onChange={setAgentModel} />
              </Field>
            </div>
          </Dialog>
        )
      })()}
      {dialog?.kind === 'removeMember' && (
        <Dialog title={t('remove', { name: dialog.member.name })} size="sm" closeLabel={t('close')} onClose={closeDialog}
          footer={<>
            <Button variant="ghost" onClick={closeDialog}>{t('cancel')}</Button>
            <Button variant="danger" disabled={dialogBusy} onClick={() => {
              const { member } = dialog
              if (member.kind === 'agent') submitDialog(commands.retireAgent(member.id), t('agentRetired'))
              else submitDialog(commands.removeMember(member.id), t('memberRemoved'))
            }}>{dialog.member.kind === 'agent' ? t('retire') : t('removeMember')}</Button>
          </>}>
          <div className={css.form}>
            {dialogError !== null && <div className={css.banner} role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{dialogError}</span></div>}
            <p className={css.muted}>{dialog.member.name}</p>
          </div>
        </Dialog>
      )}
      {dialog?.kind === 'deleteSpace' && space !== undefined && (
        <Dialog title={t('deleteThisSpace')} description={t('deleteSpaceConfirm', { name: space.name })} size="sm" closeLabel={t('close')} onClose={closeDialog}
          footer={<>
            <Button variant="ghost" onClick={closeDialog}>{t('cancel')}</Button>
            <Button variant="danger" disabled={deleteConfirm.trim() !== space.name || dialogBusy} onClick={() => {
              submitDialog(commands.deleteSpace(space.id), t('spaceDeleted'))
            }}>{t('delete')}</Button>
          </>}>
          <div className={css.form}>
            {dialogError !== null && <div className={css.banner} role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{dialogError}</span></div>}
            <Field label={t('typeSpaceNameToConfirm')}><Input value={deleteConfirm} onChange={(event) => { setDeleteConfirm(event.target.value) }} placeholder={space.name} /></Field>
          </div>
        </Dialog>
      )}
      <NoticeToast t={t} report={report} />
    </>
  )
}

/**
 * Agents section of Settings: per-agent autonomy and active allowances.
 * @param props - copy, the model hook, and the commands.
 * @returns the section.
 */
export function AgentsSettings({ t, useModel, commands }: SettingsProps): ReactNode {
  const model = useModel(state => state)
  const report = useReport(t)
  const updateDefault = (next: 'ask' | 'auto' | 'full'): void => {
    void report.run(commands.setDefaultAutonomy(next), t('updated'))
  }
  const applyDefaultToAll = (): void => {
    void report.run(commands.setDefaultAutonomy(model.defaultAutonomy, true), t('appliedDefaultToAll'))
  }
  return (
    <>
      <Frame t={t} model={model} commands={commands}>
        <AgentsSection t={t} model={model} onDefaultAutonomy={updateDefault} onApplyDefaultToAll={applyDefaultToAll}
          onAutonomy={(agent, autonomy) => { void report.run(commands.setAutonomy(agent, autonomy), t('updated')) }}
          onEnvironment={(agent, environment) => { void report.run(commands.setAgentEnvironment(agent, environment), t('environmentRequested')) }}
          onRevoke={(id) => { void report.run(commands.revokeAllowance(id), t('revoked')) }}
          onRestore={(id) => { void report.run(commands.restoreAgent(id), t('agentRestored')) }} />
      </Frame>
      <NoticeToast t={t} report={report} />
    </>
  )
}

/**
 * Credentials section of Settings: credential references with add, rotate, and delete.
 * @param props - copy, the model hook, and the commands.
 * @returns the section.
 */
export function CredentialsSettings({ t, useModel, commands }: SettingsProps): ReactNode {
  const model = useModel(state => state)
  const [dialog, setDialog] = useState<Dlg | null>(null)
  const report = useReport(t)
  const { run } = report
  return (
    <>
      <Frame t={t} model={model} commands={commands}>
        <CredentialsSection t={t} model={model} onAdd={() => { setDialog({ kind: 'add' }) }} onRotate={(id) => { void run(commands.rotateCredential(id), t('rotated')) }} onDelete={(credential) => { setDialog({ kind: 'delete', credential }) }} />
      </Frame>
      {dialog?.kind === 'add' && (
        <AddDialog
          t={t}
          model={model}
          onClose={() => { setDialog(null) }}
          onAdd={(name, provider) => run(commands.addCredential(name, provider), t('credentialAdded'))}
        />
      )}
      {dialog?.kind === 'delete' && (
        <Dialog title={t('delete3', { name: dialog.credential.name })} size="sm" closeLabel={t('close')} onClose={() => { setDialog(null) }}
          footer={<><Button variant="ghost" onClick={() => { setDialog(null) }}>{t('cancel')}</Button><Button variant="danger" onClick={() => { const { credential } = dialog; setDialog(null); void run(commands.deleteCredential(credential.id, credential.usedBy.length > 0), t('credentialDeleted')) }}>{t('delete')}</Button></>}>
          <ul className={css.cons}>{dialog.credential.usedBy.length > 0 && <li data-v="danger">{t('loseAccessAtOnceAnd', { names: dialog.credential.usedBy.map(id => model.plugins.get(id) ?? id).join(t('list.sep')) })}</li>}<li>{t('theReferenceIsRemovedThe')}</li></ul>
        </Dialog>
      )}
      <NoticeToast t={t} report={report} />
    </>
  )
}
