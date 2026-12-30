/* oxlint-disable @stylistic/max-len -- concise JSX rows keep layout readable */
/** Settings sections: Space & members, agent autonomy with active allowances, and credential references using SettingSection/SettingCard/SettingItem. */
import { useEffect, useState, type ReactNode } from 'react'
import { Plus, RotateCcw, Trash2, UserPlus } from 'lucide-react'
import { ErrorBar,
  Dialog, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconTrashOutlineRegular,
  IconWarningTriangleOutlineRegular, RiskConfirmation, Toast, isComposingKey, kit,
  SearchField, Skeleton, Button, EmptyState, writeClipboard,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { Outcome } from './controller.ts'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import type { MemberRow, SettingsController, SettingsModel } from './settings-controller.ts'
import type { CredentialEntity, EnvironmentSection, ModelOption } from './types.ts'
import { EnvironmentSettingsSection } from './EnvironmentSettings.tsx'
import { AgentSettingItem } from './AgentSettingItem.tsx'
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
  | { readonly kind: 'invite'; readonly issued?: { readonly email: string; readonly password: string } | undefined }
  | { readonly kind: 'agent' }
  | { readonly kind: 'removeMember'; readonly member: MemberRow }
  | { readonly kind: 'deleteSpace' }
type Notice = {
  readonly text: string
  readonly tone?: 'success' | 'danger' | undefined
  readonly undo?: (() => Promise<Outcome>) | undefined
}

const REF = /^cred:[a-z0-9][a-z0-9-]{1,40}$/
const PROVIDERS = ['GitHub', 'Slack', 'Google', 'Linear', 'custom'] as const
const CAPABILITY_KEYS: Readonly<Record<string, CustomizeKey>> = {
  'run-code': 'cap.run-code',
  'web-fetch': 'cap.web-fetch',
  'file-write': 'cap.file-write',
  'install-plugin': 'cap.install-plugin',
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
  const readOnly = model.viewerRole !== 'admin'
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
      {model.viewerRole !== undefined && readOnly && <p className={css.muted} role="note">{t('adminOnlySettings')}</p>}
      <SettingSection title={t('workspaceDefault')} description={t('workspaceDefaultDesc')}>
        <SettingCard className={css.flat}>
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
                  disabled={readOnly}
                  onClick={() => { onDefaultAutonomy(id) }}
                >
                  <span className={css.policyLabel}>{label}</span>
                  <span className={css.policyDesc}>{desc}</span>
                </button>
              )
            })}
          </div>
          {overrideCount > 0 && !readOnly && (
            <SettingItem
              className={css.flatRow}
              label={t('individualOverrides')}
              description={t('overrideCountDesc', { overrides: overrideCount, inherited: inheritedCount })}
              control={<Button variant="secondary" size="xs" onClick={onApplyDefaultToAll}>{t('applyDefaultToAll')}</Button>}
            />
          )}
        </SettingCard>
      </SettingSection>
      <EnvironmentSettingsSection t={t} model={model} onChange={onEnvironment} />
      <SettingSection title={t('perAgent')} description={t('defaultFollowsTheWorkspaceSetting')}>
        {model.agents.length === 0 ? <p className={css.muted}>{t('noActiveAgents')}</p> : (
          <SettingCard className={css.flat}>
            {model.agents.map(agent => (
              <AgentSettingItem
                key={agent.id}
                agent={agent}
                control={readOnly ? <Badge>{agentOptions.find(option => option.id === (agent.autonomy ?? 'default'))?.label}</Badge> : (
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
            <SettingCard className={css.flat}>
              {model.retiredAgents.map(agent => (
                <SettingItem
                  className={css.flatRow}
                  key={agent.id}
                  lead={<PersonAvatar id={agent.id} kind="agent" name={agent.name} avatar={agent.avatar} size={24} />}
                  label={agent.name}
                  control={!readOnly ? <Button variant="secondary" size="xs" icon={<RotateCcw size={14} />} onClick={() => { onRestore(agent.id) }}>{t('restore')}</Button> : undefined}
                />
              ))}
            </SettingCard>
          </details>
        )}
      </SettingSection>
      {model.humans.length > 0 && (
        <SettingSection title={t('whoDecides')} action={<span className={css.n}>{model.humans.length}</span>}>
          <SettingCard className={css.flat}>
            {model.humans.map(human => (
              <SettingItem
                className={css.flatRow}
                key={human.id}
                lead={<PersonAvatar id={human.id} kind="human" name={human.name} avatar={human.avatar} size={24} />}
                label={human.name}
                description={human.role === 'admin' ? t('adminDecidesDesc') : t('memberDecidesDesc')}
                control={<Badge v={human.role === 'admin' ? 'accent' : 'outline'}>{human.spaceRole === 'owner' ? t('roleOwner') : human.role === 'admin' ? t('roleAdmin') : human.role === 'viewer' ? t('roleViewer') : t('roleMember')}</Badge>}
              />
            ))}
          </SettingCard>
        </SettingSection>
      )}
      <SettingSection title={t('activeAllowances')} action={<span className={css.n}>{model.allowances.length}</span>}>
        {model.allowances.length === 0 ? (
          <SettingCard className={css.flat}>
            <EmptyState compact illustration="approvals" title={t('noActiveAllowances')} body={t('allowForThisSessionOr')} />
          </SettingCard>
        ) : (
          <SettingCard className={css.flat}>
            {model.allowances.map((grant) => {
              const grantAgent = model.agents.find(agent => agent.id === grant.agent) ?? model.retiredAgents.find(agent => agent.id === grant.agent)
              const grantScope = grant.scope === 'always'
                ? t('always')
                : `${grant.scope === 'hour' ? t('hour') : t('thisSession')} · ${left(grant.expiresAt)}`
              return (
                <SettingItem
                  className={css.flatRow}
                  key={grant.id}
                  lead={<PersonAvatar id={grant.agent} kind="agent" name={name(grant.agent)} avatar={grantAgent?.avatar} size={24} />}
                  label={capabilityLabel(t, grant.capability)}
                  description={`${name(grant.agent)} · ${grantScope} · ${grant.by === undefined ? t('approverUnknown') : t('byApprover', { name: name(grant.by) })}`}
                  control={!readOnly ? <Button variant="secondary" size="xs" onClick={() => { onRevoke(grant.id) }}>{t('revoke')}</Button> : undefined}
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
  const day = (stamp: number): string => new Date(stamp).toLocaleDateString(t('locale.code'), { month: 'short', day: 'numeric' })
  const readOnly = model.viewerRole !== 'admin'
  if (model.credentials.length === 0) {
    return (
      <EmptyState
        compact
        illustration="keys"
        title={t('noCredentialsYetTheyAre')}
        body={t('pluginsConnectorsAndAgentsHold')}
        hint={readOnly ? t('adminOnlySettings') : undefined}
        action={readOnly ? undefined : <Button variant="primary" onClick={onAdd}>{t('addCredential')}</Button>}
      />
    )
  }
  return (
    <SettingSection
      className={css.flatSection}
      title={t('credentialReferences')}
      description={t('pluginsConnectorsAndAgentsHold')}
      action={readOnly ? undefined : <Button size="xs" variant="ghost" icon={<IconPlusOutlineRegular size={14} />} onClick={onAdd}>{t('addCredential')}</Button>}
    >
      <SettingCard className={css.flat}>
        {model.credentials.map(credential => (
          <SettingItem
            className={css.flatRow}
            key={credential.id}
            label={<span className={css.refName}><span>{credential.name}</span></span>}
            description={`${credential.provider} · ${day(credential.rotatedAt)}`}
            hint={credential.usedBy.length === 0 ? t('notUsed') : t('usedBy2', { names: credential.usedBy.map(id => model.plugins.get(id) ?? id).join(t('list.sep')) })}
            control={readOnly ? undefined : (
              <div className={css.ctl}>
                <Button variant="secondary" size="xs" icon={<IconRefreshOutlineRegular size={14} />} onClick={() => { onRotate(credential.id) }}>{t('rotate')}</Button>
                <Button size="xs" variant="ghost" icon={<IconTrashOutlineRegular size={14} />} aria-label={t('delete2', { name: credential.name })} onClick={() => { onDelete(credential) }} />
              </div>
            )}
          />
        ))}
      </SettingCard>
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
    <Dialog soft title={t('addACredential')} description={t('afterSavingOnlyTheReference')} size="sm" closeLabel={t('close')} onClose={onClose} onSubmit={add}
      dirty={name !== '' || customProvider !== ''} discard={discard}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" disabled={!ok} onClick={add}>{t('add')}</Button></>}>
      <div className={css.form}>
        {submitError !== null && <ErrorBar onDismiss={() => { setSubmitError(null) }}>{submitError}</ErrorBar>}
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
  const run = (work: Promise<Outcome>, done: string): Promise<Outcome> => {
    // The notice on screen undoes the action before this one; the Host refuses that once this one is stored.
    setNotice(null)
    return work.then(outcome => report(outcome, done))
  }
  return { notice, clear: () => { setNotice(null) }, run }
}

function Frame({ t, model, commands, children }: { readonly t: CustomizeT; readonly model: SettingsModel; readonly commands: SettingsController; readonly children: ReactNode }): ReactNode {
  let body: ReactNode = children
  if (model.status === 'error') body = <ErrorState title={t('couldNotLoadSettings')} desc={t('theConnectionToTheWorkspace')} illustration="offline"
    retryLabel={t('retry')} onRetry={() => { commands.reload() }} />
  else if (model.status === 'loading') body = <div className={css.skeleton} aria-busy="true" aria-label={t('loading')}>{[0, 1, 2].map(row => <Skeleton key={row} height={44} radius={8} />)}</div>
  return body
}

function NoticeToast({ t, report }: { readonly t: CustomizeT; readonly report: ReturnType<typeof useReport> }): ReactNode {
  const { notice, clear } = report
  if (notice === null) return null
  const undo = notice.undo
  return (
    <Toast
      text={notice.text}
      {...notice.tone === 'danger' ? { icon: <I icon={IconWarningTriangleOutlineRegular} size={14} />, holdMs: 5000 } : { tone: 'success' as const }}
      {...undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { clear(); void undo().then((outcome) => { void report.run(Promise.resolve(outcome), t('undone')) }) } }] }}
      onDone={clear}
    />
  )
}

/** The one-time password in the answer of an invitation. */
function passwordOf(value: unknown): string | undefined {
  return typeof value === 'object' && value !== null && 'tempPassword' in value && typeof value.tempPassword === 'string' ? value.tempPassword : undefined
}

/** The one-time password of a new member; the inviter passes it on, because Orsus sends no mail. */
function IssuedPassword({ t, email, password, onClose }: { readonly t: CustomizeT; readonly email: string; readonly password: string; readonly onClose: () => void }): ReactNode {
  const [copied, setCopied] = useState(false)
  return (
    <Dialog soft title={t('invite.issued', { email })} description={t('invite.issuedBody')} size="sm" closeLabel={t('close')} onClose={onClose}
      footer={<Button variant="primary" onClick={onClose}>{t('done')}</Button>}>
      <div className={css.form}>
        <Field label={t('invite.password')}><Input readOnly value={password} onFocus={(event) => { event.target.select() }} /></Field>
        <Button size="sm" variant="secondary" onClick={() => { void writeClipboard(password).then(setCopied) }}>{copied ? t('copied') : t('copy')}</Button>
      </div>
    </Dialog>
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

  const submitInvite = (): void => {
    const email = inviteEmail.trim()
    if (!email.includes('@') || dialogBusy) return
    setDialogBusy(true)
    setDialogError(null)
    void run(commands.inviteMember(email, inviteRole), t('memberInvited')).then((outcome) => {
      setDialogBusy(false)
      if (!outcome.ok) { setDialogError(t(outcome.key)); return }
      const password = passwordOf(outcome.value)
      // The server stores only a digest of the password, so this is the one chance to pass it on.
      if (password === undefined) closeDialog()
      else setDialog({ kind: 'invite', issued: { email, password } })
    })
  }

  const admin = model.viewerRole === 'admin'
  const dirtyName = space !== undefined && spaceName.trim() !== '' && spaceName.trim() !== space.name
  const saveName = () => {
    if (space !== undefined) void run(commands.renameSpace(space.id, spaceName.trim()), t('spaceRenamed'))
  }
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
              <SettingCard className={css.flat}>
                <SettingItem
                  className={css.flatRow}
                  label={t('spaceName')}
                  control={(
                    <div className={css.ctl}>
                      <Input aria-label={t('spaceName')} value={spaceName} readOnly={!admin}
                        onChange={(event) => { setSpaceName(event.target.value) }}
                        onKeyDown={(event) => { if (event.key === 'Enter' && !isComposingKey(event) && dirtyName) saveName() }} />
                      {dirtyName && (
                        <Button size="sm" variant="primary" onClick={saveName}>{t('save')}</Button>
                      )}
                    </div>
                  )}
                />
                {model.viewerRole !== undefined && (
                  <SettingItem
                    className={css.flatRow}
                    label={t('yourRole')}
                    control={(
                      <Badge v={admin ? 'accent' : 'outline'}>
                        {t(model.viewerSpaceRole === 'owner'
                          ? 'roleOwner'
                          : model.viewerRole === 'viewer'
                            ? 'roleViewer'
                            : admin
                              ? 'roleAdmin'
                              : 'roleMember')}
                      </Badge>
                    )}
                  />
                )}
              </SettingCard>
            </SettingSection>
          )}
          <SettingSection
            title={t('members')}
            action={(
              <div className={css.ctl}>
                <span className={css.n}>{model.members.length}</span>
                {admin && <><Button size="xs" variant="ghost" icon={<Plus size={14} />} onClick={() => { setAgentName(''); setAgentRole(''); setAgentModel(''); setAgentAvatar(''); setDialogError(null); setDialog({ kind: 'agent' }) }}>{t('addAgent')}</Button>
                  <Button size="xs" variant="secondary" icon={<UserPlus size={14} />} onClick={() => { setInviteEmail(''); setInviteRole('member'); setDialogError(null); setDialog({ kind: 'invite' }) }}>{t('invite')}</Button></>}
              </div>
            )}
          >
            <div className={css.bar}>
              <SearchField className={css.memberSearch} value={query} onChange={setQuery} ariaLabel={t('searchMembers')} clearLabel={t('clearSearch')} />
              <span className={css.grow} />
              <Segmented value={filter} onChange={setFilter} items={[
                { id: 'all', label: t('all') },
                { id: 'human', label: t('people') },
                { id: 'agent', label: t('agents') },
              ]} />
            </div>
            {filteredMembers.length === 0 ? <p className={css.muted}>{t('noMembersMatch')}</p> : (
              <SettingCard className={css.flat}>
                {filteredMembers.map((member) => {
                  const lockedHuman = member.kind === 'human' && (member.self === true || member.spaceRole === 'owner')
                  const staticRoleLabel = member.self === true
                    ? t(member.spaceRole === 'owner'
                      ? 'roleYou.owner'
                      : member.role === 'admin'
                        ? 'roleYou.admin'
                        : member.role === 'viewer'
                          ? 'roleYou.viewer'
                          : 'roleYou.member')
                    : member.spaceRole === 'owner'
                      ? t('roleOwner')
                      : roleOptions.find(option => option.id === member.role)?.label
                  return (
                    <SettingItem
                      className={css.flatRow}
                      key={member.id}
                      lead={<PersonAvatar id={member.id} kind={member.kind} name={member.name} avatar={member.avatar} size={28} />}
                      label={(
                        <span className={css.badges}>
                          <span>{member.name}</span>
                          {member.kind === 'agent' && <Badge>{t('agentLabel')}</Badge>}
                          {member.status === 'invited' && <Badge dot="warning">{t('invitePending')}</Badge>}
                        </span>
                      )}
                      description={member.email}
                      control={lockedHuman ? (
                        <Badge v={member.spaceRole === 'owner' || member.role === 'admin' ? 'accent' : 'outline'}>
                          {staticRoleLabel}
                        </Badge>
                      ) : !admin ? (
                        member.kind === 'human' ? <Badge>{staticRoleLabel}</Badge> : undefined
                      ) : (
                        <div className={css.ctl}>
                          {member.kind === 'human' && member.status !== 'retired' && (
                            <SelectMenu
                              ariaLabel={member.name}
                              value={member.role}
                              options={roleOptions}
                              onChange={(role) => { void run(commands.setMemberRole(member.id, role as 'admin' | 'member' | 'viewer'), t('roleUpdated')) }}
                            />
                          )}
                          {member.status === 'retired'
                            ? <Button variant="secondary" size="md" icon={<RotateCcw size={16} />} onClick={() => { void (member.kind === 'agent' ? run(commands.restoreAgent(member.id), t('agentRestored')) : run(commands.restoreMember(member.id), t('memberRestored'))) }}>{t('restore')}</Button>
                            : <Button size="md" variant="ghost" icon={<Trash2 size={16} />} aria-label={t('delete2', { name: member.name })} onClick={() => { setDialogError(null); setDialog({ kind: 'removeMember', member }) }} />}
                        </div>
                      )}
                    />
                  )
                })}
              </SettingCard>
            )}
          </SettingSection>
          {space !== undefined && admin && (
            <SettingSection title={t('dangerZone')}>
              <SettingCard className={css.flat}>
                <SettingItem
                  className={css.flatRow}
                  label={t('deleteThisSpace')}
                  control={<Button size="sm" variant="danger" onClick={() => { setDeleteConfirm(''); setDialogError(null); setDialog({ kind: 'deleteSpace' }) }}>{t('deleteThisSpace')}</Button>}
                />
              </SettingCard>
            </SettingSection>
          )}
        </div>
      </Frame>
      {dialog?.kind === 'invite' && dialog.issued !== undefined && <IssuedPassword t={t} {...dialog.issued} onClose={closeDialog} />}
      {dialog?.kind === 'invite' && dialog.issued === undefined && (
        <Dialog soft title={t('invite')} size="sm" closeLabel={t('close')} onClose={closeDialog}
          onSubmit={submitInvite}
          footer={<>
            <Button variant="ghost" onClick={closeDialog}>{t('cancel')}</Button>
            <Button variant="primary" kbd="⌘↵" aria-label={t('invite')} disabled={!inviteEmail.includes('@') || dialogBusy} onClick={submitInvite}>{t('invite')}</Button>
          </>}>
          <div className={css.form}>
            {dialogError !== null && <ErrorBar onDismiss={() => { setDialogError(null) }}>{dialogError}</ErrorBar>}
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
          <Dialog soft title={t('addAgent')} size="md" closeLabel={t('close')} onClose={closeDialog}
            onSubmit={submitAgentCreate}
            footer={<>
              <Button variant="ghost" onClick={closeDialog}>{t('cancel')}</Button>
              <Button variant="primary" kbd="⌘↵" disabled={agentName.trim() === '' || dialogBusy} onClick={submitAgentCreate}>{t('create')}</Button>
            </>}>
            <div className={css.form}>
              {dialogError !== null && <ErrorBar onDismiss={() => { setDialogError(null) }}>{dialogError}</ErrorBar>}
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
        <Dialog soft title={t('remove', { name: dialog.member.name })} size="sm" closeLabel={t('close')} onClose={closeDialog}
          footer={<>
            <Button variant="ghost" onClick={closeDialog}>{t('cancel')}</Button>
            <Button variant="danger-solid" disabled={dialogBusy} onClick={() => {
              const { member } = dialog
              if (member.kind === 'agent') submitDialog(commands.retireAgent(member.id), t('agentRetired'))
              else submitDialog(commands.removeMember(member.id), t('memberRemoved'))
            }}>{dialog.member.kind === 'agent' ? t('retire') : t('removeMember')}</Button>
          </>}>
          <div className={css.form}>
            {dialogError !== null && <ErrorBar onDismiss={() => { setDialogError(null) }}>{dialogError}</ErrorBar>}
            <p className={css.muted}>{dialog.member.name}</p>
          </div>
        </Dialog>
      )}
      {dialog?.kind === 'deleteSpace' && space !== undefined && (
        <Dialog soft title={t('deleteThisSpace')} description={t('deleteSpaceConfirm', { name: space.name })} size="sm" closeLabel={t('close')} onClose={closeDialog}
          footer={<>
            <Button variant="ghost" onClick={closeDialog}>{t('cancel')}</Button>
            <Button variant="danger-solid" disabled={deleteConfirm.trim() !== space.name || dialogBusy} onClick={() => {
              submitDialog(commands.deleteSpace(space.id), t('spaceDeleted'))
            }}>{t('delete')}</Button>
          </>}>
          <div className={css.form}>
            {dialogError !== null && <ErrorBar onDismiss={() => { setDialogError(null) }}>{dialogError}</ErrorBar>}
            <Field label={t('typeSpaceNameToConfirm')}><Input value={deleteConfirm} onChange={(event) => { setDeleteConfirm(event.target.value) }} placeholder={space.name} /></Field>
          </div>
        </Dialog>
      )}
      <NoticeToast t={t} report={report} />
    </>
  )
}

/** A change that raises agents to Full access and waits for the risk acknowledgement. */
type FullAccessRequest =
  | { readonly kind: 'default' }
  | { readonly kind: 'all' }
  | { readonly kind: 'agent'; readonly id: string; readonly name: string; readonly autonomy: 'full' | null }

function FullAccessGate({ t, request, onCancel, onConfirm }: {
  readonly t: CustomizeT
  readonly request: FullAccessRequest
  readonly onCancel: () => void
  readonly onConfirm: () => void
}): ReactNode {
  const [acknowledged, setAcknowledged] = useState(false)
  const [title, description] = request.kind === 'agent'
    ? [t('fullAccessAgentTitle', { name: request.name }), t('fullAccessAgentDesc', { name: request.name })]
    : request.kind === 'default'
      ? [t('fullAccessDefaultTitle'), t('fullAccessDefaultDesc')]
      : [t('fullAccessAllTitle'), t('fullAccessAllDesc')]
  return (
    <RiskConfirmation
      soft
      open
      title={title}
      description={description}
      acknowledgeLabel={t('fullAccessAcknowledge')}
      cancelLabel={t('cancel')}
      closeLabel={t('close')}
      confirmLabel={t('fullAccessConfirm')}
      acknowledged={acknowledged}
      onAcknowledgedChange={setAcknowledged}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}

/**
 * Agents section of Settings: per-agent autonomy and active allowances. A change that raises an agent, the default, or
 * every agent to Full access waits for a risk acknowledgement; cancelling keeps the previous modes.
 * @param props - copy, the model hook, and the commands.
 * @returns the section.
 */
export function AgentsSettings({ t, useModel, commands }: SettingsProps): ReactNode {
  const model = useModel(state => state)
  const report = useReport(t)
  const [fullAccess, setFullAccess] = useState<FullAccessRequest | null>(null)
  const effective = (autonomy: 'ask' | 'auto' | 'full' | null): 'ask' | 'auto' | 'full' => autonomy ?? model.defaultAutonomy
  const updateDefault = (next: 'ask' | 'auto' | 'full'): void => {
    if (next === 'full' && model.defaultAutonomy !== 'full') setFullAccess({ kind: 'default' })
    else void report.run(commands.setDefaultAutonomy(next), t('updated'))
  }
  const applyDefaultToAll = (): void => {
    if (model.defaultAutonomy === 'full' && model.agents.some(agent => effective(agent.autonomy) !== 'full')) setFullAccess({ kind: 'all' })
    else void report.run(commands.setDefaultAutonomy(model.defaultAutonomy, true), t('appliedDefaultToAll'))
  }
  const updateAgent = (id: string, autonomy: 'ask' | 'auto' | 'full' | null): void => {
    const agent = model.agents.find(row => row.id === id)
    if (agent !== undefined && effective(autonomy) === 'full' && effective(agent.autonomy) !== 'full') {
      setFullAccess({ kind: 'agent', id, name: agent.name, autonomy: autonomy === 'full' ? 'full' : null })
    } else {
      void report.run(commands.setAutonomy(id, autonomy), t('updated'))
    }
  }
  const confirmFullAccess = (request: FullAccessRequest): void => {
    setFullAccess(null)
    switch (request.kind) {
      case 'default': void report.run(commands.setDefaultAutonomy('full'), t('updated')); break
      case 'all': void report.run(commands.setDefaultAutonomy('full', true), t('appliedDefaultToAll')); break
      case 'agent': void report.run(commands.setAutonomy(request.id, request.autonomy), t('updated')); break
    }
  }
  return (
    <>
      {fullAccess !== null && (
        <FullAccessGate t={t} request={fullAccess} onCancel={() => { setFullAccess(null) }} onConfirm={() => { confirmFullAccess(fullAccess) }} />
      )}
      <Frame t={t} model={model} commands={commands}>
        <AgentsSection t={t} model={model} onDefaultAutonomy={updateDefault} onApplyDefaultToAll={applyDefaultToAll}
          onAutonomy={updateAgent}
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
        <Dialog soft title={t('delete3', { name: dialog.credential.name })} size="sm" closeLabel={t('close')} onClose={() => { setDialog(null) }}
          footer={<><Button variant="ghost" onClick={() => { setDialog(null) }}>{t('cancel')}</Button><Button variant="danger-solid" onClick={() => { const { credential } = dialog; setDialog(null); void run(commands.deleteCredential(credential.id, credential.usedBy.length > 0), t('credentialDeleted')) }}>{t('delete')}</Button></>}>
          <ul className={css.cons}>{dialog.credential.usedBy.length > 0 && <li data-v="danger">{t('loseAccessAtOnceAnd', { names: dialog.credential.usedBy.map(id => model.plugins.get(id) ?? id).join(t('list.sep')) })}</li>}<li>{t('theReferenceIsRemovedThe')}</li></ul>
        </Dialog>
      )}
      <NoticeToast t={t} report={report} />
    </>
  )
}
