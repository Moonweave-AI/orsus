/** Dialogs of the organization page: New agent, Retire, Restore, and Delete permanently. */
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ConfirmDialog, Dialog, IconTrashOutlineRegular, kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import { outcomeErrorText, type ModelOption, type OrgController, type Outcome } from './controller.ts'
import type { PeopleT } from './locales.ts'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { AgentAvatarPicker, IconButton, InlineText, PersonPicker, SelectMenu, SettingRow, TextField } = kit

const NAME_MAX = 40

/** Canonical harness engine identifiers offered in Agent creation and profile editors. */
export const AGENT_HARNESS_IDS = [
  'orsus',
  'codex',
  'antigravity',
  'opencode',
  'claude-code',
  'gemini-cli',
] as const

const HARNESS_DIRECTIVE_RE = /^\[orsus:harness=([a-z0-9][a-z0-9_-]{0,47})\]\s*/iu

/**
 * Read the bound execution harness id from an agent entity (explicit `harnessId` field or prompt directive).
 * @param agent - agent entity or partial prompt/harness fields.
 * @returns canonical harness id (defaults to `'orsus'`).
 */
export function readAgentHarnessId(agent: {
  readonly harnessId?: string | undefined
  readonly prompt?: string | undefined
}): string {
  const direct = agent.harnessId?.trim().toLowerCase()
  if (direct !== undefined && direct.length > 0) return direct
  const match = HARNESS_DIRECTIVE_RE.exec((agent.prompt ?? '').trimStart())
  return match?.[1]?.toLowerCase() ?? 'orsus'
}

/**
 * Strip any leading `[orsus:harness=<id>]` directive from a persona prompt for clean UI editing.
 * @param prompt - stored persona prompt string.
 * @returns user-visible persona prompt text.
 */
export function stripHarnessDirective(prompt: string | undefined): string {
  if (prompt === undefined) return ''
  return prompt.replace(HARNESS_DIRECTIVE_RE, '')
}

/**
 * Encode a selected `harnessId` alongside user persona prompt text so non-Orsus bindings persist cleanly.
 * @param prompt - user-edited persona prompt text.
 * @param harnessId - selected execution harness id (`'orsus'` omits the directive).
 * @returns persisted prompt string carrying the binding directive when non-Orsus.
 */
export function encodeHarnessDirective(prompt: string, harnessId: string): string {
  const cleanPrompt = stripHarnessDirective(prompt).trim()
  const normalized = harnessId.trim().toLowerCase()
  if (normalized === '' || normalized === 'orsus') return cleanPrompt
  return cleanPrompt === ''
    ? `[orsus:harness=${normalized}]`
    : `[orsus:harness=${normalized}]\n${cleanPrompt}`
}

/**
 * Build localized `SelectMenu` options for the Agent Execution Engine (Harness) picker.
 * @param t - People locale translator.
 * @param current - currently selected harness id (preserved if custom).
 * @returns ordered harness option list.
 */
export function harnessSelectOptions(
  t: PeopleT,
  current?: string  ,
): readonly { readonly id: string; readonly label: string }[] {
  const base = AGENT_HARNESS_IDS.map(id => ({ id, label: t(`harness.${id}`) }))
  const normalized = current?.trim().toLowerCase()
  if (normalized !== undefined && normalized !== '' && !base.some(item => item.id === normalized)) {
    return [...base, { id: normalized, label: normalized }]
  }
  return base
}

function toPickerItems(people: readonly PersonEntity[]): readonly kit.PersonPickerItem[] {
  return people.map(person => ({
    id: person.id,
    name: person.name,
    kind: person.kind,
    ...(person.avatar === undefined ? {} : { avatar: person.avatar }),
    online: person.status === 'active' && person.state !== 'none',
    ...(person.title === undefined ? {} : { subtitle: person.title }),
  }))
}

/** Props of {@link NewAgentDialog}. */
export interface NewAgentDialogProps {
  readonly t: PeopleT
  readonly roles: readonly RoleEntity[]
  /** Optional teams used to disambiguate role labels (`role · team`). */
  readonly teams?: readonly TeamEntity[]
  /** Live model routes from the Host catalog. */
  readonly modelOptions: readonly ModelOption[]
  /** Workspace default model route (`provider/model`), when available. */
  readonly defaultModel?: string | undefined
  /** Opens Settings -> Models when no model provider is configured. */
  readonly openModelSettings?: (() => void) | undefined
  readonly commands: OrgController
  readonly onClose: () => void
  /** Called with the outcome; the dialog closes only after a success. */
  readonly onDone: (outcome: Outcome, name: string) => void
}

/**
 * Create an agent: avatar & color, name, about, optional persona instructions, model, an optional vacant role, and its autonomy.
 * @param props - copy, the vacant roles, optional teams, the live model catalog, and the callbacks.
 * @returns the dialog.
 */
export function NewAgentDialog({
  t, roles, teams = [], modelOptions, defaultModel, openModelSettings, commands, onClose, onDone,
}: NewAgentDialogProps): ReactNode {
  const [name, setName] = useState('')
  const [avatar, setAvatar] = useState('')
  const [about, setAbout] = useState('')
  const [prompt, setPrompt] = useState('')
  const [route, setRoute] = useState<string>(defaultModel !== undefined && defaultModel !== '' ? '' : (modelOptions[0]?.id ?? ''))
  const [harnessId, setHarnessId] = useState<string>('orsus')
  const [roleId, setRoleId] = useState('')
  const [autonomy, setAutonomy] = useState<'ask' | 'auto' | 'full'>('auto')
  const [missing, setMissing] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (typeof commands.refreshModels === 'function') void commands.refreshModels()
  }, [commands])
  const noModels = modelOptions.length === 0
  const effectiveRoute = route === '' && (defaultModel === undefined || defaultModel === '') ? (modelOptions[0]?.id ?? '') : route
  const resolvedModel = effectiveRoute === '' ? (defaultModel ?? modelOptions[0]?.id ?? '') : effectiveRoute
  const selectOptions = [
    ...defaultModel !== undefined && defaultModel !== '' ? [{ id: '', label: t('newagent.model.default', { model: defaultModel }) }] : [],
    ...modelOptions.map(option => ({ id: option.id, label: option.label })),
  ]
  const teamNameOf = (teamId: string): string | undefined => teams.find(team => team.id === teamId)?.name
  const submit = (): void => {
    if (noModels) return
    if (name.trim() === '' || resolvedModel.trim() === '') { setMissing(true); return }
    setSubmitError(null)
    setBusy(true)
    const encodedPrompt = encodeHarnessDirective(prompt, harnessId)
    const trimmedAvatar = avatar.trim()
    void commands.createAgent({
      name: name.trim(),
      model: resolvedModel.trim(),
      about: about.trim(),
      duties: [],
      ...trimmedAvatar === '' ? {} : { avatar: trimmedAvatar },
      ...encodedPrompt === '' ? {} : { prompt: encodedPrompt },
      ...roleId === '' ? {} : { roleId },
      autonomy,
    }).then((outcome) => {
      setBusy(false)
      onDone(outcome, name.trim())
      if (outcome.ok) onClose()
      else setSubmitError(outcomeErrorText(outcome, t))
    })
  }
  const required = missing ? t('newagent.required') : undefined
  return (
    <Dialog title={t('newagent.title')} description={t('newagent.desc')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={submit}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" aria-label={t('newagent.create')} disabled={busy || noModels} onClick={submit}>{t('newagent.create')}</Button></>}>
      <div className={css.form}>
        {submitError !== null && <div className={css.errBanner} role="alert">{submitError}</div>}
        <AgentAvatarPicker name={name} value={avatar} onChange={setAvatar} />
        <TextField label={t('newagent.name')} value={name} onChange={setName} maxLength={NAME_MAX} autoFocus error={name.trim() === '' ? required : undefined} />
        <TextField label={t('newagent.about')} value={about} onChange={setAbout} multiline rows={2} optional />
        <TextField label={t('profile.persona')} placeholder={t('profile.persona.ph')} value={prompt} onChange={setPrompt} multiline rows={2} optional />
        {noModels ? (
          <div className={css.warnBanner} role="status">
            <span>{t('newagent.model.empty')}</span>
            {openModelSettings !== undefined && (
              <Button size="sm" variant="secondary" onClick={() => { onClose(); openModelSettings() }}>{t('newagent.model.configure')}</Button>
            )}
          </div>
        ) : (
          <SettingRow layout="stacked" label={t('newagent.model')} control={
            <SelectMenu<string> value={effectiveRoute} ariaLabel={t('newagent.model')} options={selectOptions} onChange={setRoute} />} />
        )}
        <SettingRow layout="stacked" label={t('newagent.harness')} control={
          <SelectMenu<string> value={harnessId} ariaLabel={t('newagent.harness')} options={[...harnessSelectOptions(t, harnessId)]} onChange={setHarnessId} />} />
        <SettingRow layout="stacked" label={t('newagent.role')} control={
          <SelectMenu<string> value={roleId} ariaLabel={t('newagent.role')} options={[
            { id: '', label: t('newagent.role.none') },
            ...roles.map((role) => {
              const teamName = teamNameOf(role.team)
              return { id: role.id, label: teamName === undefined ? role.name : `${role.name} · ${teamName}` }
            }),
          ]} onChange={setRoleId} />} />
        <SettingRow layout="stacked" label={t('newagent.autonomy')} control={
          <SelectMenu<'ask' | 'auto' | 'full'> value={autonomy} ariaLabel={t('newagent.autonomy')} options={[
            { id: 'ask', label: t('autonomy.ask'), sub: t('autonomy.hint.ask') },
            { id: 'auto', label: t('autonomy.auto'), sub: t('autonomy.hint.auto') },
            { id: 'full', label: t('autonomy.full'), sub: t('autonomy.hint.full') },
          ]} onChange={setAutonomy} />} />
      </div>
    </Dialog>
  )
}

/** Props of {@link RetireDialog}. */
export interface RetireDialogProps {
  readonly t: PeopleT
  readonly agent: PersonEntity
  /** People who can receive the agent's objectives. */
  readonly receivers: readonly PersonEntity[]
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, name: string) => void
}

/**
 * Retire an agent. An `in-use` refusal turns the dialog into the "Stop and retire" confirmation.
 * @param props - copy, the agent, the receivers, and the callbacks.
 * @returns the dialog.
 */
export function RetireDialog({ t, agent, receivers, commands, onClose, onDone }: RetireDialogProps): ReactNode {
  const [to, setTo] = useState('')
  const [inUse, setInUse] = useState<readonly string[] | undefined>()
  const run = (force: boolean): void => {
    void commands.retire(agent.id, to === '' ? null : to, force).then((outcome) => {
      if (!outcome.ok && 'bindings' in outcome) { setInUse(outcome.bindings); return }
      onDone(outcome, agent.name)
      onClose()
    })
  }
  return (
    <ConfirmDialog title={inUse === undefined ? t('retire.title', { name: agent.name }) : t('inuse.title')} confirmLabel={inUse === undefined ? t('retire.confirm') : t('retire.force')}
      cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose} onConfirm={() => { run(inUse !== undefined) }}>
      {inUse === undefined ? (
        <>
          <p>{t('retire.body')}</p>
          <SettingRow label={t('retire.hand')} control={
            <PersonPicker
              people={toPickerItems(receivers)}
              value={to === '' ? null : to}
              allowUnassigned
              unassignedLabel={t('retire.hand.none')}
              ariaLabel={t('retire.hand')}
              agentBadgeLabel={t('agent')}
              onChange={(picked) => { setTo(picked ?? '') }}
            />} />
          <p className={css.note}>{t('retire.later')}</p>
        </>
      ) : (
        <>
          <p>{t('inuse.lead')}</p>
          <ul className={css.conseq}>{inUse.map(line => <li key={line}>{line}</li>)}</ul>
        </>
      )}
    </ConfirmDialog>
  )
}

/** Props of {@link RestoreDialog}. */
export interface RestoreDialogProps {
  readonly t: PeopleT
  readonly agent: PersonEntity
  /** Workspace Space default autonomy mode when `agent.autonomy` is null. */
  readonly defaultAutonomy?: 'ask' | 'auto' | 'full' | undefined
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, name: string) => void
}

/**
 * Restore a retired agent and state which configuration returns.
 * @param props - copy, the agent, and the callbacks.
 * @returns the dialog.
 */
export function RestoreDialog({ t, agent, defaultAutonomy, commands, onClose, onDone }: RestoreDialogProps): ReactNode {
  const levels = Object.values(agent.perms ?? {})
  const write = levels.filter(level => level === 'write' || level === 'ask').length
  const read = levels.filter(level => level === 'read').length
  const duties = agent.duties?.length ?? 0
  const effectiveAutonomy = agent.autonomy ?? defaultAutonomy ?? 'auto'
  return (
    <ConfirmDialog danger={false} title={t('restore.title', { name: agent.name })} confirmLabel={t('restore.confirm')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose}
      onConfirm={() => { void commands.restore(agent.id).then((outcome) => { onDone(outcome, agent.name); onClose() }) }}>
      <p>{t('restore.lead')}</p>
      <ul className={css.conseq}>
        <li>{t('restore.line1', { autonomy: t(`autonomy.${effectiveAutonomy}`), write, read })}</li>
        <li>{t('restore.line2', { duties })}</li>
        <li>{t('restore.line3')}</li>
      </ul>
    </ConfirmDialog>
  )
}

/** Props of {@link PurgeDialog}. */
export interface PurgeDialogProps {
  readonly t: PeopleT
  readonly agent: PersonEntity
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, name: string) => void
}

/**
 * Delete an agent permanently (vacating active holdings and retiring it in one confirmed step when active).
 * @param props - copy, the agent, and the callbacks.
 * @returns the dialog.
 */
export function PurgeDialog({ t, agent, commands, onClose, onDone }: PurgeDialogProps): ReactNode {
  return (
    <ConfirmDialog title={t('forever.title', { name: agent.name })} confirmLabel={t('forever.confirm')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose}
      onConfirm={() => { void commands.purge(agent.id, true).then((outcome) => { onDone(outcome, agent.name); onClose() }) }}>
      <p>{t('forever.body')}</p>
    </ConfirmDialog>
  )
}

const EMAIL = /^\S+@\S+\.\S+$/

interface BigFieldProps {
  readonly label: string
  readonly placeholder: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly maxLength?: number
  readonly error: string | undefined
  readonly onEnter: () => void
}

/** One large borderless text field, as the lab's quick-create dialogs show it. */
function BigField({ label, placeholder, value, onChange, maxLength, error, onEnter }: BigFieldProps): ReactNode {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // oxlint-disable-next-line typescript/no-deprecated -- keyCode 229 signals IME composition on WebKit/Electron.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) onEnter()
  }
  return (
    <>
      <input className={css.bigInput} aria-label={label} aria-invalid={error !== undefined || undefined}
        placeholder={placeholder} value={value} maxLength={maxLength} autoFocus
        onChange={(event) => { onChange(event.target.value) }} onKeyDown={onKeyDown} />
      {error !== undefined && <p className={css.err} role="alert">{error}</p>}
    </>
  )
}

/** Props of {@link QuickDialog}. */
export interface QuickDialogProps {
  readonly t: PeopleT
  readonly kind: 'role' | 'team'
  readonly teams: readonly TeamEntity[]
  readonly roles: readonly RoleEntity[]
  /** Active members and agents that can coordinate a team. */
  readonly people: readonly PersonEntity[]
  /** Team the role dialog starts with. */
  readonly defaultTeam?: string
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, name: string) => void
}

/**
 * Synchronize a team's assigned members by assigning vacant roles or creating member roles for additions
 * and vacating roles held by removed members.
 * @param params - team, current roles, people, desired member ids, fallback role name, and controller commands.
 * @returns the last action outcome, or undefined when no membership change was needed.
 */
export async function syncTeamMembers(params: {
  readonly team: TeamEntity
  readonly roles: readonly RoleEntity[]
  readonly people: readonly PersonEntity[]
  readonly nextMemberIds: readonly string[]
  readonly defaultRoleName: string
  readonly commands: OrgController
}): Promise<Outcome | undefined> {
  const { team, roles, people, nextMemberIds, defaultRoleName, commands } = params
  const teamRoles = roles.filter(role => role.team === team.id)
  const currentIds = new Set<string>()
  for (const role of teamRoles) {
    if (role.holder !== undefined) currentIds.add(role.holder)
  }
  const desiredIds = new Set(nextMemberIds)
  const toRemove = [...currentIds].filter(id => !desiredIds.has(id))
  const toAdd = [...desiredIds].filter(id => !currentIds.has(id))
  let lastOutcome: Outcome | undefined
  for (const personId of toRemove) {
    for (const role of teamRoles) {
      if (role.holder !== personId) continue
      const res = await commands.assign(role.id, null)
      if (!res.ok) return res
      lastOutcome = res
    }
  }
  const reusableVacant = teamRoles.filter(role => role.holder === undefined || toRemove.includes(role.holder))
  const usedNames = new Set(teamRoles.map(role => role.name.toLowerCase()))
  for (const personId of toAdd) {
    const vacant = reusableVacant.shift()
    if (vacant !== undefined) {
      const res = await commands.assign(vacant.id, personId)
      if (!res.ok) return res
      lastOutcome = res
      continue
    }
    const person = people.find(item => item.id === personId)
    const baseName = (person?.title?.trim() || person?.name.trim() || defaultRoleName).slice(0, NAME_MAX)
    let roleName = baseName
    let suffix = 2
    while (usedNames.has(roleName.toLowerCase())) {
      const tag = ` ${String(suffix)}`
      roleName = `${baseName.slice(0, Math.max(1, NAME_MAX - tag.length))}${tag}`
      suffix += 1
    }
    usedNames.add(roleName.toLowerCase())
    const res = await commands.createRole({ name: roleName, team: team.id, holder: personId })
    if (!res.ok) return res
    lastOutcome = res
  }
  return lastOutcome
}

/**
 * Create a role in a team, or a team with a coordinator.
 * @param props - copy, the kind, the existing teams, roles, and people, and the callbacks.
 * @returns the dialog.
 */
export function QuickDialog({ t, kind, teams, roles, people, defaultTeam, commands, onClose, onDone }: QuickDialogProps): ReactNode {
  const defaultTeamId = defaultTeam || teams.find(item => item.isDefault === true)?.id || teams[0]?.id || ''
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [team, setTeam] = useState(defaultTeamId)
  const [owner, setOwner] = useState('')
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const effectiveTeam = team !== '' ? team : (teams.find(item => item.isDefault === true)?.id ?? teams[0]?.id ?? '')
  const teamOptions = teams.length > 0
    ? teams.map(item => ({ id: item.id, label: item.name }))
    : [{ id: '', label: t('team.default') }]
  const lower = name.trim().toLowerCase()
  const taken = kind === 'role'
    ? roles.some(role => (effectiveTeam === '' || role.team === effectiveTeam) && role.name.toLowerCase() === lower)
    : teams.some(item => item.name.toLowerCase() === lower)
  const problem = lower === '' ? t('quick.required') : taken ? t(kind === 'role' ? 'quick.role.dup' : 'quick.team.dup') : undefined
  const submit = (): void => {
    if (problem !== undefined) { setShown(true); return }
    setBusy(true)
    const run = kind === 'role'
      ? commands.createRole({
        name: name.trim(),
        ...effectiveTeam === '' ? {} : { team: effectiveTeam },
        ...desc.trim() === '' ? {} : { desc: desc.trim() },
      })
      : commands.createTeam({ name: name.trim(), ...owner === '' ? {} : { owner } })
    void run.then((outcome) => {
      setBusy(false)
      onDone(outcome, name.trim())
      if (outcome.ok) onClose()
    })
  }
  return (
    <Dialog title={t(`quick.${kind}.title`)} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={submit}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" disabled={busy} onClick={submit}>{t(`quick.${kind}.create`)}</Button></>}>
      <div className={css.form}>
        <BigField label={t(`quick.${kind}.name`)} placeholder={t(`quick.${kind}.ph`)} value={name} onChange={setName} maxLength={NAME_MAX} error={shown ? problem : undefined} onEnter={submit} />
        {kind === 'role' && <TextField label={t('quick.role.desc')} placeholder={t('quick.role.desc.ph')} value={desc} onChange={setDesc} multiline rows={2} optional />}
        {kind === 'role' && <SettingRow layout="stacked" label={t('quick.team')} control={
          <SelectMenu<string> value={effectiveTeam} ariaLabel={t('quick.team')} options={teamOptions} onChange={setTeam} />} />}
        {kind === 'team' && <SettingRow layout="stacked" label={t('quick.team.coordinator')} control={
          <PersonPicker
            people={toPickerItems(people)}
            value={owner === '' ? null : owner}
            allowUnassigned
            unassignedLabel={t('newagent.role.none')}
            ariaLabel={t('quick.team.coordinator')}
            agentBadgeLabel={t('agent')}
            onChange={(picked) => { setOwner(picked ?? '') }}
          />} />}
        <p className={css.note}>{t(`quick.${kind}.note`)}</p>
      </div>
    </Dialog>
  )
}

/** Props of {@link InviteDialog}. */
export interface InviteDialogProps {
  readonly t: PeopleT
  /** Emails already invited or registered, lower-case. */
  readonly known: ReadonlySet<string>
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, name: string) => void
}

const passwordOf = (value: JsonValue): string => (typeof value === 'object' && value !== null && !Array.isArray(value) && typeof value['tempPassword'] === 'string' ? value['tempPassword'] : '')

/**
 * Invite people by email, then show each one-time temporary password for the inviter to pass on.
 * @param props - copy, the known emails, and the callbacks.
 * @returns the dialog.
 */
export function InviteDialog({ t, known, commands, onClose, onDone }: InviteDialogProps): ReactNode {
  const [text, setText] = useState('')
  const [shown, setShown] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [issued, setIssued] = useState<readonly { readonly email: string; readonly password: string }[] | undefined>()
  const emails = text.split(/[\s,]+/).filter(Boolean)
  const bad = emails.find(email => !EMAIL.test(email))
  const dup = emails.find(email => known.has(email.toLowerCase()))
  const problem = emails.length === 0 ? t('quick.required') : bad !== undefined ? t('quick.invite.bad', { email: bad }) : dup !== undefined ? t('quick.invite.dup', { email: dup }) : undefined
  const submit = (): void => {
    if (problem !== undefined) { setShown(true); return }
    setSubmitError(null)
    setBusy(true)
    void (async () => {
      const rows: { email: string; password: string }[] = []
      for (const email of emails) {
        const outcome = await commands.invite(email)
        if (!outcome.ok) {
          setSubmitError(outcomeErrorText(outcome, t))
          onDone(outcome, email)
          break
        }
        rows.push({ email, password: passwordOf(outcome.value) })
      }
      setBusy(false)
      if (rows.length === 0) return
      onDone({ ok: true, value: null }, t('quick.invite.title'))
      setIssued(rows)
    })()
  }
  if (issued !== undefined) {
    return (
      <Dialog title={t('quick.invite.title')} description={t('quick.invite.done')} size="md" closeLabel={t('close')} onClose={onClose} footer={<Button variant="primary" onClick={onClose}>{t('quick.invite.close')}</Button>}>
        <ul className={css.conseq}>{issued.map(row => <li key={row.email}>{row.email} · <code>{row.password}</code></li>)}</ul>
      </Dialog>
    )
  }
  return (
    <Dialog title={t('quick.invite.title')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={submit}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" disabled={busy} onClick={submit}>{t('quick.invite.create')}</Button></>}>
      <div className={css.form}>
        {submitError !== null && <div className={css.errBanner} role="alert">{submitError}</div>}
        <BigField label={t('quick.invite.email')} placeholder={t('quick.invite.ph')} value={text} onChange={setText} error={shown ? problem : undefined} onEnter={submit} />
        <p className={css.note}>{t('quick.invite.note')}</p>
      </div>
    </Dialog>
  )
}

/** Props of {@link RoleDialog}. */
export interface RoleDialogProps {
  readonly t: PeopleT
  readonly role: RoleEntity
  readonly teams: readonly TeamEntity[]
  readonly roles: readonly RoleEntity[]
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, text: string) => void
}

/**
 * Edit or delete an existing role.
 * @param props - copy, the role, the teams and roles for validation, commands, and callbacks.
 * @returns the dialog.
 */
export function RoleDialog({ t, role, teams, roles, commands, onClose, onDone }: RoleDialogProps): ReactNode {
  const [name, setName] = useState(role.name)
  const [desc, setDesc] = useState(role.desc)
  const [team, setTeam] = useState(role.team)
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const lower = name.trim().toLowerCase()
  const taken = roles.some(item => item.id !== role.id && item.team === team && item.name.toLowerCase() === lower)
  const problem = lower === '' ? t('quick.required') : taken ? t('quick.role.dup') : undefined
  const submit = (): void => {
    if (problem !== undefined) { setShown(true); return }
    setBusy(true)
    void commands.updateRole(role.id, { name: name.trim(), desc: desc.trim(), team }).then((outcome) => {
      setBusy(false)
      onDone(outcome, t('role.updated', { name: name.trim() }))
      if (outcome.ok) onClose()
    })
  }
  const remove = (): void => {
    setBusy(true)
    void commands.deleteRole(role.id).then((outcome) => {
      setBusy(false)
      onDone(outcome, t('role.deleted', { name: role.name }))
      if (outcome.ok) onClose()
    })
  }
  return (
    <Dialog title={t('role.edit')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={submit}
      footer={<><Button variant="ghost" onClick={remove} disabled={busy}>{t('role.delete')}</Button><span className={css.grow} /><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" aria-label={t('role.save')} disabled={busy} onClick={submit}>{t('role.save')}</Button></>}>
      <div className={css.form}>
        <TextField label={t('quick.role.name')} value={name} onChange={setName} maxLength={NAME_MAX} autoFocus error={shown ? problem : undefined} />
        <TextField label={t('quick.role.desc')} placeholder={t('quick.role.desc.ph')} value={desc} onChange={setDesc} multiline rows={2} optional />
        <SettingRow layout="stacked" label={t('quick.team')} control={
          <SelectMenu<string> value={team} ariaLabel={t('quick.team')} options={teams.map(item => ({ id: item.id, label: item.name }))} onChange={setTeam} />} />
      </div>
    </Dialog>
  )
}

/** Props of {@link TeamsDialog}. */
export interface TeamsDialogProps {
  readonly t: PeopleT
  readonly teams: readonly TeamEntity[]
  readonly people: readonly PersonEntity[]
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, text: string) => void
}

/**
 * Manage teams: rename inline, change coordinator, or delete a team.
 * @param props - copy, teams, active people, commands, and callbacks.
 * @returns the dialog.
 */
export function TeamsDialog({ t, teams, people, commands, onClose, onDone }: TeamsDialogProps): ReactNode {
  return (
    <Dialog title={t('manage.teams.title')} size="md" closeLabel={t('close')} onClose={onClose}
      footer={<Button variant="primary" onClick={onClose}>{t('quick.invite.close')}</Button>}>
      <div className={css.form}>
        {teams.length === 0 && <p className={css.note}>{t('manage.teams.empty')}</p>}
        {teams.map((team, index) => (
          <div key={team.id} className={css.duty}>
            <span className={css.tdot} data-cat={index % 6} />
            <InlineText className={`${css.name} ${css.grow}`} value={team.name} ariaLabel={t('quick.team.name')}
              onCommit={(next) => {
                const clean = next.trim()
                if (clean !== '' && clean !== team.name) void commands.renameTeam(team.id, clean).then((outcome) => { onDone(outcome, t('team.updated', { name: clean })) })
              }} />
            <PersonPicker
              people={toPickerItems(people)}
              value={team.owner ?? null}
              allowUnassigned
              unassignedLabel={t('none')}
              ariaLabel={t('quick.team.coordinator')}
              agentBadgeLabel={t('agent')}
              size="sm"
              onChange={(owner) => { void commands.setTeamOwner(team.id, owner).then((outcome) => { onDone(outcome, t('team.updated', { name: team.name })) }) }}
            />
            <IconButton icon={IconTrashOutlineRegular} size="xs" label={t('manage.teams.delete')}
              onClick={() => { void commands.deleteTeam(team.id).then((outcome) => { onDone(outcome, t('team.deleted', { name: team.name })) }) }} />
          </div>
        ))}
      </div>
    </Dialog>
  )
}

/** Props of {@link TeamEditDialog}. */
export interface TeamEditDialogProps {
  readonly t: PeopleT
  readonly team: TeamEntity
  readonly teams: readonly TeamEntity[]
  readonly roles: readonly RoleEntity[]
  readonly people: readonly PersonEntity[]
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, text: string) => void
}

/**
 * Edit a team's name and coordinator, or archive/delete it (merging roles into another team when needed).
 * @param props - copy, target team, sibling teams, roles, active people, commands, and callbacks.
 * @returns the dialog.
 */
export function TeamEditDialog({ t, team, teams, roles, people, commands, onClose, onDone }: TeamEditDialogProps): ReactNode {
  const [name, setName] = useState(team.name)
  const [owner, setOwner] = useState<string | null>(team.owner ?? null)
  const teamRoles = roles.filter(role => role.team === team.id)
  const initialMemberIds = [...new Set(teamRoles.flatMap(role => role.holder === undefined ? [] : [role.holder]))]
  const [memberIds, setMemberIds] = useState<readonly string[]>(initialMemberIds)
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const otherTeams = teams.filter(item => item.id !== team.id)
  const [mergeInto, setMergeInto] = useState<string>(otherTeams.find(item => item.isDefault === true)?.id ?? otherTeams[0]?.id ?? '')
  const lower = name.trim().toLowerCase()
  const taken = teams.some(item => item.id !== team.id && item.name.toLowerCase() === lower)
  const problem = lower === '' ? t('quick.required') : taken ? t('quick.team.dup') : undefined
  const membersChanged = memberIds.length !== initialMemberIds.length
    || memberIds.some(id => !initialMemberIds.includes(id))

  const submit = (): void => {
    if (problem !== undefined) { setShown(true); return }
    const trimmed = name.trim()
    const renamed = trimmed !== team.name
    const ownerChanged = owner !== (team.owner ?? null)
    if (!renamed && !ownerChanged && !membersChanged) { onClose(); return }
    setBusy(true)
    void (async () => {
      let lastOutcome: Outcome | undefined
      if (renamed) {
        const res = await commands.renameTeam(team.id, trimmed)
        if (!res.ok) {
          setBusy(false)
          onDone(res, t('team.updated', { name: trimmed }))
          return
        }
        lastOutcome = res
      }
      if (ownerChanged) {
        const res = await commands.setTeamOwner(team.id, owner)
        if (!res.ok) {
          setBusy(false)
          onDone(res, t('team.updated', { name: trimmed }))
          return
        }
        lastOutcome = res
      }
      if (membersChanged) {
        const res = await syncTeamMembers({
          team,
          roles,
          people,
          nextMemberIds: memberIds,
          defaultRoleName: t('teams.members.roleName'),
          commands,
        })
        if (res !== undefined) {
          if (!res.ok) {
            setBusy(false)
            onDone(res, t('team.updated', { name: trimmed }))
            return
          }
          lastOutcome = res
        }
      }
      setBusy(false)
      if (lastOutcome !== undefined) onDone(lastOutcome, t('team.updated', { name: trimmed }))
      onClose()
    })()
  }

  const removeTeam = (): void => {
    setBusy(true)
    const targetMerge = teamRoles.length > 0 && mergeInto !== '' ? mergeInto : undefined
    void commands.deleteTeam(team.id, targetMerge).then((outcome) => {
      setBusy(false)
      onDone(outcome, t('team.deleted', { name: team.name }))
      if (outcome.ok) onClose()
      else setConfirmDelete(false)
    })
  }

  const deleteBlocked = teamRoles.length > 0 && otherTeams.length === 0
  if (confirmDelete) {
    return (
      <ConfirmDialog
        danger
        title={t('teams.delete.title', { name: team.name })}
        confirmLabel={t('teams.delete')}
        cancelLabel={t('cancel')}
        closeLabel={t('close')}
        onClose={() => { setConfirmDelete(false) }}
        onConfirm={() => { if (!deleteBlocked) removeTeam() }}
      >
        <p>{t('teams.delete.body')}</p>
        {teamRoles.length > 0 && otherTeams.length > 0 && (
          <SettingRow
            layout="stacked"
            label={t('teams.delete.merge', { count: teamRoles.length })}
            control={(
              <SelectMenu<string>
                value={mergeInto}
                ariaLabel={t('teams.delete.merge', { count: teamRoles.length })}
                options={otherTeams.map(item => ({ id: item.id, label: item.name }))}
                onChange={setMergeInto}
              />
            )}
          />
        )}
        {deleteBlocked && (
          <p className={css.err} role="alert">{t('teams.delete.hasRolesBlocked', { count: teamRoles.length })}</p>
        )}
      </ConfirmDialog>
    )
  }

  return (
    <Dialog
      title={t('teams.edit')}
      size="md"
      closeLabel={t('close')}
      onClose={onClose}
      onSubmit={submit}
      footer={(
        <>
          <Button variant="ghost" onClick={() => { setConfirmDelete(true) }} disabled={busy || deleteBlocked}>
            {t('teams.delete')}
          </Button>
          <span className={css.grow} />
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" kbd="⌘↵" aria-label={t('teams.save')} disabled={busy} onClick={submit}>{t('teams.save')}</Button>
        </>
      )}
    >
      <div className={css.form}>
        <TextField label={t('quick.team.name')} value={name} onChange={setName} maxLength={NAME_MAX} autoFocus error={shown ? problem : undefined} />
        <SettingRow
          layout="stacked"
          label={t('quick.team.coordinator')}
          control={(
            <PersonPicker
              people={toPickerItems(people)}
              value={owner}
              allowUnassigned
              unassignedLabel={t('none')}
              ariaLabel={t('quick.team.coordinator')}
              agentBadgeLabel={t('agent')}
              onChange={setOwner}
            />
          )}
        />
        <SettingRow
          layout="stacked"
          label={t('teams.members.assign')}
          control={(
            <PersonPicker
              multiple
              people={toPickerItems(people)}
              value={memberIds}
              placeholder={t('teams.members.placeholder')}
              ariaLabel={t('teams.members.assign')}
              agentBadgeLabel={t('agent')}
              onChange={setMemberIds}
            />
          )}
        />
        {deleteBlocked && (
          <p className={css.note}>{t('teams.delete.hasRolesBlocked', { count: teamRoles.length })}</p>
        )}
      </div>
    </Dialog>
  )
}
