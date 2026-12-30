/** Dialogs of the organization page: New agent, Retire, Restore, and Delete permanently. */
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { CliMark, ErrorBar, ConfirmDialog, CreateDialog, Dialog, IconTrashOutlineRegular, kit, QuietField, SettingsDialog, Button, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import { modelName, outcomeErrorText, type ModelOption, type OrgController, type Outcome } from './controller.ts'
import type { PeopleT } from './locales.ts'
import { FullAccessFormConfirmation } from './full-access.tsx'
import { teamDisplayName } from './team-name.ts'
import { TeamDeleteDialog, toPickerItems } from './team-controls.tsx'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'
import css from './Org.module.css'

const { AgentAvatarPicker, IconButton, InlineText, PersonPicker, SelectMenu, SettingRow, TextField } = kit

const NAME_MAX = 40
const DESC_MAX = 140
/** Select values that are not entity ids. */
const NEW_TEAM = '__new'
const VACANT = '__vacant'

/** Canonical harness engine identifiers supported by existing agent profiles. */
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
): readonly { readonly id: string; readonly label: string; readonly art: ReactNode }[] {
  const base = AGENT_HARNESS_IDS.map(id => ({ id: id as string, label: t(`harness.${id}`), art: <CliMark id={id} /> }))
  const normalized = current?.trim().toLowerCase()
  if (normalized !== undefined && normalized !== '' && !base.some(item => item.id === normalized)) {
    return [...base, { id: normalized, label: normalized, art: <CliMark id={normalized} /> }]
  }
  return base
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

/** Avatar-picker dialogs are wider than form dialogs so the picker rows fit. */
const AGENT_DIALOG_WIDTH = 640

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
  const [roleId, setRoleId] = useState('')
  const [autonomy, setAutonomy] = useState<'ask' | 'auto' | 'full'>('auto')
  const [confirmingFullAccess, setConfirmingFullAccess] = useState(false)
  const [more, setMore] = useState(false)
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
    ...defaultModel !== undefined && defaultModel !== '' ? [{ id: '', label: t('newagent.model.default', { model: modelName(modelOptions, defaultModel) }) }] : [],
    ...modelOptions.map(option => ({ id: option.id, label: option.label })),
  ]
  const teamNameOf = (teamId: string): string | undefined => teamDisplayName(teams.find(team => team.id === teamId), t)
  const submit = (): void => {
    if (noModels) return
    if (name.trim() === '' || resolvedModel.trim() === '') { setMissing(true); return }
    setSubmitError(null)
    setBusy(true)
    const encodedPrompt = encodeHarnessDirective(prompt.trim(), 'orsus')
    // Automatic keeps the look the picker previewed for this name.
    const autoLook = kit.botLook(name.trim(), 'dark')
    const chosenAvatar = avatar.trim() === '' ? kit.encodeBotAvatar(autoLook.shapeId, autoLook.colorId) : avatar.trim()
    void commands.createAgent({
      name: name.trim(),
      model: resolvedModel.trim(),
      about: about.trim(),
      avatar: chosenAvatar,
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
  const chooseAutonomy = (next: 'ask' | 'auto' | 'full'): void => {
    if (next === 'full' && autonomy !== 'full') setConfirmingFullAccess(true)
    else setAutonomy(next)
  }
  return (
    <>
      <Dialog soft className={css.dialog} title={t('newagent.title')} description={t('newagent.desc')} width={AGENT_DIALOG_WIDTH} closeLabel={t('close')} onClose={onClose} onSubmit={submit}
        footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" disabled={busy || noModels} onClick={submit}>{t('newagent.create')}</Button></>}>
        <div className={css.agentFormHost}><div className={css.agentForm} data-fields="form">
          {submitError !== null && <ErrorBar onDismiss={() => { setSubmitError(null) }}>{submitError}</ErrorBar>}
          <AgentAvatarPicker name={name} value={avatar} onChange={setAvatar} />
          <TextField label={t('newagent.name')} value={name} onChange={setName} maxLength={NAME_MAX} autoFocus error={name.trim() === '' ? required : undefined} />
          <TextField label={t('newagent.about')} value={about} onChange={setAbout} multiline rows={2} optional />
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
          <Button size="sm" variant="ghost" aria-expanded={more} onClick={() => { setMore(!more) }}>{t('newagent.more')}</Button>
          {more && <>
            <TextField label={t('profile.persona')} placeholder={t('profile.persona.ph')} value={prompt} onChange={setPrompt} multiline rows={2} optional />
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
              ]} onChange={chooseAutonomy} />} />
          </>}
        </div></div>
      </Dialog>
      {confirmingFullAccess && (
        <FullAccessFormConfirmation
          t={t}
          agentName={undefined}
          onCancel={() => { setConfirmingFullAccess(false) }}
          onConfirm={() => {
            setAutonomy('full')
            setConfirmingFullAccess(false)
          }}
        />
      )}
    </>
  )
}

/** What happens to the work of a retiring agent, with the choice of who takes over its objectives. */
function HandOver({ t, receivers, to, onPick }: {
  readonly t: PeopleT
  readonly receivers: readonly PersonEntity[]
  readonly to: string
  readonly onPick: (id: string) => void
}): ReactNode {
  return (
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
          onChange={(picked) => { onPick(picked ?? '') }}
        />} />
      <p className={css.note}>{t('retire.later')}</p>
    </>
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
    <ConfirmDialog soft title={inUse === undefined ? t('retire.title', { name: agent.name }) : t('inuse.title')} confirmLabel={inUse === undefined ? t('retire.confirm') : t('retire.force')}
      cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose} onConfirm={() => { run(inUse !== undefined) }}>
      {inUse === undefined ? (
        <>
          <HandOver t={t} receivers={receivers} to={to} onPick={setTo} />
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

/** Props of {@link BulkRetireDialog}. */
export interface BulkRetireDialogProps {
  readonly t: PeopleT
  /** Agents to retire, as selected when the dialog opened. */
  readonly agents: readonly PersonEntity[]
  /** People who can receive the agents' objectives. */
  readonly receivers: readonly PersonEntity[]
  readonly commands: OrgController
  readonly onClose: () => void
  /** Called after each pass that retired at least one agent. */
  readonly onRetired: (count: number, undos: readonly (() => Promise<Outcome>)[]) => void
}

interface Unretired {
  readonly agent: PersonEntity
  /** What the agent still holds; present when only a forced retirement can succeed. */
  readonly bindings?: readonly string[]
  readonly reason: string
}

/**
 * Retire several agents with one confirmation, one at a time. Agents still in use are offered "Stop and retire";
 * the dialog names every agent that was not retired.
 * @param props - copy, the agents, the receivers, and the callbacks.
 * @returns the dialog.
 */
export function BulkRetireDialog({ t, agents, receivers, commands, onClose, onRetired }: BulkRetireDialogProps): ReactNode {
  const [to, setTo] = useState('')
  const [progress, setProgress] = useState<{ readonly done: number; readonly total: number; readonly name: string }>()
  const [left, setLeft] = useState<readonly Unretired[]>()
  const inUse = left?.filter(item => item.bindings !== undefined) ?? []
  const failed = left?.filter(item => item.bindings === undefined) ?? []
  const run = async (targets: readonly PersonEntity[], force: boolean, kept: readonly Unretired[]): Promise<void> => {
    const missed: Unretired[] = [...kept]
    const undos: (() => Promise<Outcome>)[] = []
    let count = 0
    for (const [done, agent] of targets.entries()) {
      setProgress({ done: done + 1, total: targets.length, name: agent.name })
      const outcome = await commands.retire(agent.id, to === '' ? null : to, force)
      if (outcome.ok) {
        count += 1
        if (outcome.undo !== undefined) undos.push(outcome.undo)
      } else {
        missed.push({ agent, reason: outcomeErrorText(outcome, t), ...'bindings' in outcome ? { bindings: outcome.bindings } : {} })
      }
    }
    setProgress(undefined)
    if (count > 0) onRetired(count, undos)
    if (missed.length === 0) onClose()
    else setLeft(missed)
  }
  const busy = progress !== undefined
  const close = (): void => { if (!busy) onClose() }
  const confirm = left === undefined
    ? { label: t('retire.confirm'), act: () => { void run(agents, false, []) } }
    : inUse.length > 0
      ? { label: t('retire.force'), act: () => { void run(inUse.map(item => item.agent), true, failed) } }
      : undefined
  return (
    <Dialog soft size="sm" title={left === undefined ? t('bulk.retire.title') : t('bulk.retire.left')} closeLabel={t('close')} onClose={close}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={close} data-autofocus>{t(confirm === undefined ? 'close' : 'cancel')}</Button>
        {confirm !== undefined && <Button variant="danger-solid" disabled={busy} onClick={confirm.act}>{confirm.label}</Button>}
      </>}>
      {progress !== undefined && <p role="status">{t('bulk.retire.progress', progress)}</p>}
      {left === undefined ? (
        <>
          <ul className={css.conseq}>{agents.map(agent => <li key={agent.id}>{agent.name}</li>)}</ul>
          <HandOver t={t} receivers={receivers} to={to} onPick={setTo} />
        </>
      ) : (
        <>
          {inUse.length > 0 && (
            <>
              <p>{t('bulk.retire.inUse')}</p>
              <ul className={css.conseq}>{inUse.map(item => <li key={item.agent.id}>{item.agent.name}: {item.bindings?.join(', ')}</li>)}</ul>
            </>
          )}
          {failed.length > 0 && (
            <>
              <p>{t('bulk.retire.failed')}</p>
              <ul className={css.conseq}>{failed.map(item => <li key={item.agent.id}>{item.agent.name}: {item.reason}</li>)}</ul>
            </>
          )}
        </>
      )}
    </Dialog>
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
  const effectiveAutonomy = agent.autonomy ?? defaultAutonomy ?? 'auto'
  return (
    <ConfirmDialog soft danger={false} title={t('restore.title', { name: agent.name })} confirmLabel={t('restore.confirm')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose}
      onConfirm={() => { void commands.restore(agent.id).then((outcome) => { onDone(outcome, agent.name); onClose() }) }}>
      <p>{t('restore.lead')}</p>
      <ul className={css.conseq}>
        <li>{t('restore.line1', { autonomy: t(`autonomy.${effectiveAutonomy}`), write, read })}</li>
        <li>{t('restore.line2')}</li>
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
    <ConfirmDialog soft title={t('forever.title', { name: agent.name })} confirmLabel={t('forever.confirm')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={onClose}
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
  /** Draws the field with a line instead of as the dialog's title. */
  readonly boxed?: boolean
}

/** One large borderless text field, as the lab's quick-create dialogs show it. */
function BigField({ label, placeholder, value, onChange, maxLength, error, onEnter, boxed = false }: BigFieldProps): ReactNode {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (isComposingKey(event)) return
    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) onEnter()
  }
  return (
    <>
      <input className={boxed ? `${css.bigInput} ${css.boxInput}` : css.bigInput} aria-label={label} aria-invalid={error !== undefined || undefined}
        placeholder={placeholder} value={value} maxLength={maxLength} autoFocus
        onChange={(event) => { onChange(event.target.value) }} onKeyDown={onKeyDown} />
      {error !== undefined && <ErrorBar>{error}</ErrorBar>}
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
  const [chosenOwner, setOwner] = useState<string>()
  // The people can load after the dialog opened.
  const owner = chosenOwner ?? people.find(person => person.self === true)?.id ?? ''
  const [newTeam, setNewTeam] = useState<string | null>(null)
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const effectiveTeam = team !== '' ? team : (teams.find(item => item.isDefault === true)?.id ?? teams[0]?.id ?? '')
  const teamOptions = teams.length > 0
    ? teams.map(item => ({ id: item.id, label: teamDisplayName(item, t) }))
    : [{ id: '', label: t('team.default') }]
  const lower = name.trim().toLowerCase()
  const taken = kind === 'role'
    ? newTeam === null && roles.some(role => (effectiveTeam === '' || role.team === effectiveTeam) && role.name.toLowerCase() === lower)
    : teams.some(item => item.name.toLowerCase() === lower)
  const problem = lower === '' ? t('quick.required') : taken ? t(kind === 'role' ? 'quick.role.dup' : 'quick.team.dup') : undefined
  const createRole = async (): Promise<Outcome> => {
    let target = effectiveTeam
    const teamName = newTeam?.trim() ?? ''
    if (teamName !== '') {
      const made = await commands.createTeam({ name: teamName })
      if (!made.ok) return made
      if (typeof made.value === 'string') target = made.value
    }
    return commands.createRole({
      name: name.trim(),
      ...target === '' ? {} : { team: target },
      ...desc.trim() === '' ? {} : { desc: desc.trim() },
    })
  }
  const submit = (): void => {
    if (problem !== undefined) { setShown(true); return }
    setBusy(true)
    const run = kind === 'role'
      ? createRole()
      : commands.createTeam({ name: name.trim(), ...owner === '' ? {} : { owner } })
    void run.then((outcome) => {
      setBusy(false)
      onDone(outcome, name.trim())
      if (outcome.ok) onClose()
    })
  }
  if (kind === 'role') {
    return (
      <CreateDialog soft heading={t('quick.role.title')} context={<span className={css.caption}>{t('quick.role.title')}</span>} size="md"
        title={name} onTitle={(value) => { setName(value.slice(0, NAME_MAX)) }} titlePlaceholder={t('quick.role.name')} titleLabel={t('quick.role.name')}
        {...shown && problem !== undefined ? { titleError: problem } : {}}
        desc={desc} onDesc={setDesc} descPlaceholder={t('quick.role.desc.ph')} descLabel={t('quick.role.desc')}
        pills={newTeam === null
          ? <SelectMenu<string> quiet value={effectiveTeam} ariaLabel={t('quick.team')} options={[...teamOptions, { id: NEW_TEAM, label: t('quick.team.new') }]}
            onChange={(next) => { if (next === NEW_TEAM) setNewTeam(''); else setTeam(next) }} />
          : <QuietField size="sm" width={150} autoFocus value={newTeam} maxLength={NAME_MAX} label={t('quick.team.newName')} placeholder={t('quick.team.name')} onChange={setNewTeam} />}
        createLabel={t('quick.role.create')} cancelLabel={t('cancel')} closeLabel={t('close')} disabled={busy} onCreate={submit} onClose={onClose}>
        <p className={css.note}>{t('quick.role.note')}</p>
      </CreateDialog>
    )
  }
  return (
    <Dialog soft className={css.dialog} title={t(`quick.${kind}.title`)} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={submit}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" disabled={busy} onClick={submit}>{t(`quick.${kind}.create`)}</Button></>}>
      <div className={css.form} data-fields="form">
        <BigField label={t(`quick.${kind}.name`)} placeholder={t(`quick.${kind}.ph`)} value={name} onChange={setName} maxLength={NAME_MAX} error={shown ? problem : undefined} onEnter={submit} />
        <SettingRow layout="stacked" label={t('quick.team.coordinator')} control={
          <PersonPicker
            people={toPickerItems(people)}
            value={owner === '' ? null : owner}
            allowUnassigned
            unassignedLabel={t('newagent.role.none')}
            ariaLabel={t('quick.team.coordinator')}
            agentBadgeLabel={t('agent')}
            onChange={(picked) => { setOwner(picked ?? '') }}
          />} />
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
  /** Removed members by lower-case email; given only to a member who may invite. */
  readonly removed?: ReadonlyMap<string, { readonly id: string; readonly name: string }> | undefined
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, name: string) => void
  /** Called with the outcome of restoring a removed member. */
  readonly onRestored?: ((outcome: Outcome, name: string) => void) | undefined
  /** Whether the inviter may grant the `admin` Space role (Space owners only); defaults to true. */
  readonly allowAdminRole?: boolean | undefined
}

const inviteTokenOf = (value: JsonValue): string => (typeof value === 'object' && value !== null && !Array.isArray(value) && typeof value['inviteToken'] === 'string' ? value['inviteToken'] : '')

function inviteLinkFor(token: string): string {
  const origin = typeof window === 'undefined' ? '' : window.location.origin
  return origin !== '' ? `${origin}/#/join/${token}` : `orsus://join/${token}`
}

/**
 * Invite people by email with a selected Space role, then show copyable invite links and codes.
 * @param props - copy, the known emails, and the callbacks.
 * @returns the dialog.
 */
export function InviteDialog({
  t, known, removed, commands, onClose, onDone, onRestored, allowAdminRole = true,
}: InviteDialogProps): ReactNode {
  const [text, setText] = useState('')
  const [role, setRole] = useState<'admin' | 'member' | 'guest'>('member')
  const effectiveRole = !allowAdminRole && role === 'admin' ? 'member' : role
  const [shown, setShown] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [issued, setIssued] = useState<
    readonly { readonly key: string; readonly label: string; readonly inviteToken: string }[] | undefined
  >()
  const emails = text.split(/[\s,]+/).filter(Boolean)
  const bad = emails.find(email => !EMAIL.test(email))
  const dup = emails.find((email, index) => {
    const lower = email.toLowerCase()
    return known.has(lower) || emails.slice(0, index).some(prior => prior.toLowerCase() === lower)
  })
  const problem = bad !== undefined ? t('quick.invite.bad', { email: bad }) : dup !== undefined ? t('quick.invite.dup', { email: dup }) : undefined
  const formerEmail = emails.find(email => removed?.has(email.toLowerCase()) === true)
  const former = formerEmail === undefined ? undefined : removed?.get(formerEmail.toLowerCase())
  const restore = (member: { readonly id: string; readonly name: string }, address: string): void => {
    setSubmitError(null)
    setBusy(true)
    void commands.restoreMember(member.id).then((outcome) => {
      setBusy(false)
      onRestored?.(outcome, member.name)
      if (!outcome.ok) { setSubmitError(outcomeErrorText(outcome, t)); return }
      const rest = emails.filter(email => email !== address)
      if (rest.length === 0) onClose()
      else setText(rest.join(', '))
    })
  }
  const copyLink = (key: string, token: string): void => {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Insecure contexts omit clipboard.
    if (navigator.clipboard === undefined) return
    void navigator.clipboard.writeText(inviteLinkFor(token)).then(() => {
      setCopiedKey(key)
      setTimeout(() => { setCopiedKey(current => current === key ? null : current) }, 2000)
    }, () => {})
  }
  const submit = (): void => {
    if (busy || former !== undefined) return
    if (problem !== undefined) { setShown(true); return }
    setSubmitError(null)
    setBusy(true)
    void (async () => {
      const rows: { key: string; label: string; inviteToken: string }[] = []
      const targets: readonly (string | undefined)[] = emails.length > 0 ? emails : [undefined]
      for (const email of targets) {
        const outcome = await commands.invite(email, effectiveRole)
        if (!outcome.ok) {
          setSubmitError(outcomeErrorText(outcome, t))
          onDone(outcome, email ?? t('quick.invite.openLink'))
          break
        }
        const token = inviteTokenOf(outcome.value)
        rows.push({
          key: email ?? (token || 'open'),
          label: email ?? t('quick.invite.openLink'),
          inviteToken: token,
        })
      }
      setBusy(false)
      if (rows.length === 0) return
      onDone({ ok: true, value: null }, t('quick.invite.title'))
      setIssued(rows)
    })()
  }
  if (issued !== undefined) {
    return (
      <Dialog soft className={css.dialog} title={t('quick.invite.title')} description={t('quick.invite.done')} size="md" closeLabel={t('close')} onClose={onClose} footer={<Button variant="primary" onClick={onClose}>{t('quick.invite.close')}</Button>}>
        <ul className={css.conseq}>{issued.map(row => (
          <li key={row.key}>
            <div>
              <strong>{row.label}</strong>
              {row.inviteToken !== '' && (
                <>
                  {' · '}
                  <code>{inviteLinkFor(row.inviteToken)}</code>
                  {' '}
                  <Button size="xs" variant="secondary" onClick={() => { copyLink(row.key, row.inviteToken) }}>
                    {t(copiedKey === row.key ? 'quick.invite.copiedLink' : 'quick.invite.copyLink')}
                  </Button>
                </>
              )}
            </div>
          </li>
        ))}</ul>
      </Dialog>
    )
  }
  return (
    <Dialog soft className={css.dialog} title={t('quick.invite.title')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={submit}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" disabled={busy || former !== undefined} onClick={submit}>{t('quick.invite.create')}</Button></>}>
      <div className={css.form} data-fields="form">
        {submitError !== null && <ErrorBar onDismiss={() => { setSubmitError(null) }}>{submitError}</ErrorBar>}
        {former !== undefined && formerEmail !== undefined && (
          <div className={css.former} role="status">
            <span>{t('quick.invite.removed', { name: former.name, email: formerEmail })}</span>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => { restore(former, formerEmail) }}>
              {t('quick.invite.restore', { name: former.name })}
            </Button>
          </div>
        )}
        <BigField boxed label={t('quick.invite.email')} placeholder={t('quick.invite.ph')} value={text} onChange={setText} error={shown ? problem : undefined} onEnter={submit} />
        <SettingRow layout="stacked" label={t('quick.invite.role')} control={
          <SelectMenu<'admin' | 'member' | 'guest'> value={effectiveRole} ariaLabel={t('quick.invite.role')} options={[
            ...(allowAdminRole ? [{ id: 'admin' as const, label: t('member.role.admin') }] : []),
            { id: 'member', label: t('member.role.member') },
            { id: 'guest', label: t('member.role.guest') },
          ]} onChange={setRole} />} />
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
  /** Members and agents the role can be assigned to. */
  readonly people: readonly PersonEntity[]
  readonly commands: OrgController
  readonly onClose: () => void
  readonly onDone: (outcome: Outcome, text: string) => void
}

/**
 * Edit a role's name, team, holder, and description, or delete it after a confirmation.
 * @param props - copy, the role, the teams, roles, and people, commands, and callbacks.
 * @returns the dialog.
 */
export function RoleDialog({ t, role, teams, roles, people, commands, onClose, onDone }: RoleDialogProps): ReactNode {
  const [name, setName] = useState(role.name)
  const [desc, setDesc] = useState(role.desc)
  const [team, setTeam] = useState(role.team)
  const [holder, setHolder] = useState<string>(role.holder ?? VACANT)
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState(false)
  const lower = name.trim().toLowerCase()
  const taken = roles.some(item => item.id !== role.id && item.team === team && item.name.toLowerCase() === lower)
  const problem = lower === '' ? t('quick.required') : taken ? t('quick.role.dup') : undefined
  const current = people.find(person => person.id === role.holder)
  const picked = holder === role.holder ? undefined : people.find(person => person.id === holder)
  const from = picked?.roleId === undefined || picked.roleId === role.id ? undefined : roles.find(item => item.id === picked.roleId)
  const edited = name !== role.name || desc !== role.desc || team !== role.team
  const moved = holder !== (role.holder ?? VACANT)
  const dirty = edited || moved
  const submit = (): void => {
    if (!dirty) return
    if (problem !== undefined) { setShown(true); return }
    setBusy(true)
    void (async () => {
      const updated = edited ? await commands.updateRole(role.id, { name: name.trim(), desc: desc.trim(), team }) : undefined
      // A save is either an edit, a holder change, or both; a refused edit leaves the holder as it was.
      const outcome = updated !== undefined && (!moved || !updated.ok)
        ? updated
        : await commands.assign(role.id, holder === VACANT ? null : holder)
      setBusy(false)
      onDone(outcome, t('role.updated', { name: name.trim() }))
      if (outcome.ok) onClose()
    })()
  }
  const remove = (): void => {
    setBusy(true)
    void commands.deleteRole(role.id).then((outcome) => {
      setBusy(false)
      onDone(outcome, t('role.deleted', { name: role.name }))
      if (outcome.ok) onClose()
    })
  }
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Enter' || isComposingKey(event) || !(event.metaKey || event.ctrlKey) || review) return
      event.preventDefault()
      submit()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  })
  const consequence = current === undefined ? t('role.delete.vacant') : t('role.delete.unassigns', { name: current.name })
  return (
    <>
      <SettingsDialog soft title={name} onTitle={(value) => { setName(value.slice(0, NAME_MAX)) }} nameLabel={t('quick.role.name')}
        description={t('role.edit')} size="md" closeLabel={t('close')} onClose={onClose}
        dirty={dirty} discard={{ title: t('profile.discard.title'), body: t('role.discard.body'), confirm: t('profile.discard.confirm'), cancel: t('profile.discard.cancel') }}
        footer={<><span className={css.grow} /><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" disabled={busy || !dirty} onClick={submit}>{t('role.save')}</Button></>}
        danger={[{ title: t('role.delete'), desc: consequence, label: t('role.delete.open'), onClick: () => { setReview(true) } }]}>
        {shown && problem !== undefined && <p className={css.err} role="alert">{problem}</p>}
        <SettingRow label={t('quick.team')} control={
          <SelectMenu<string> quiet value={team} ariaLabel={t('quick.team')} options={teams.map(item => ({ id: item.id, label: teamDisplayName(item, t) }))} onChange={setTeam} />} />
        <SettingRow label={t('peek.holder')}
          {...picked === undefined || from === undefined ? {} : { desc: t('role.holder.moves', { name: picked.name, role: from.name }) }}
          control={
            <SelectMenu<string> quiet value={holder} ariaLabel={t('peek.holder')}
              options={[{ id: VACANT, label: t('vacant') }, ...people.filter(person => person.status === 'active').map(person => ({ id: person.id, label: person.name }))]}
              onChange={setHolder} />} />
        <SettingRow label={t('quick.role.desc')} control={<QuietField value={desc} maxLength={DESC_MAX} label={t('quick.role.desc')} placeholder={t('quick.role.desc.ph')} onChange={setDesc} />} />
      </SettingsDialog>
      {review && (
        <ConfirmDialog soft danger title={t('role.delete.title')} confirmLabel={t('role.delete')} cancelLabel={t('cancel')} closeLabel={t('close')}
          onClose={() => { setReview(false) }} onConfirm={remove}>
          <p className={css.confirmText}>{consequence}</p>
        </ConfirmDialog>
      )}
    </>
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
    <Dialog soft className={css.dialog} title={t('manage.teams.title')} size="md" closeLabel={t('close')} onClose={onClose}
      footer={<Button variant="primary" onClick={onClose}>{t('quick.invite.close')}</Button>}>
      <div className={css.form} data-fields="form">
        {teams.length === 0 && <p className={css.note}>{t('manage.teams.empty')}</p>}
        {teams.map((team, index) => (
          <div key={team.id} className={css.duty}>
            <span className={css.tdot} data-cat={index % 6} />
            <InlineText className={`${css.name} ${css.grow}`} value={teamDisplayName(team, t)} ariaLabel={t('quick.team.name')}
              onCommit={(next) => {
                const clean = next.trim()
                if (clean !== '' && clean !== team.name && clean !== teamDisplayName(team, t).trim()) void commands.renameTeam(team.id, clean).then((outcome) => { onDone(outcome, t('team.updated', { name: clean })) })
              }} />
            <PersonPicker
              people={toPickerItems(people)}
              value={team.owner ?? null}
              allowUnassigned
              unassignedLabel={t('none')}
              ariaLabel={t('quick.team.coordinator')}
              agentBadgeLabel={t('agent')}
              size="sm"
              onChange={(owner) => { void commands.setTeamOwner(team.id, owner).then((outcome) => { onDone(outcome, t('team.updated', { name: teamDisplayName(team, t) })) }) }}
            />
            <IconButton icon={IconTrashOutlineRegular} size="xs" label={t('manage.teams.delete')}
              onClick={() => { void commands.deleteTeam(team.id).then((outcome) => { onDone(outcome, t('team.deleted', { name: teamDisplayName(team, t) })) }) }} />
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
  const [nameDraft, setName] = useState<string>()
  const displayName = teamDisplayName(team, t)
  const name = nameDraft ?? displayName
  const [owner, setOwner] = useState<string | null>(team.owner ?? null)
  const teamRoles = roles.filter(role => role.team === team.id)
  const initialMemberIds = [...new Set(teamRoles.flatMap(role => role.holder === undefined ? [] : [role.holder]))]
  const [memberIds, setMemberIds] = useState<readonly string[]>(initialMemberIds)
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const otherTeams = teams.filter(item => item.id !== team.id)
  const [mergeInto, setMergeInto] = useState<string>(otherTeams.find(item => item.isDefault === true)?.id ?? otherTeams[0]?.id ?? '')
  const trimmed = name.trim()
  const renamed = trimmed !== displayName.trim() && trimmed !== team.name
  const lower = trimmed.toLowerCase()
  const taken = renamed && teams.some(item => item.id !== team.id && item.name.toLowerCase() === lower)
  const problem = lower === '' ? t('quick.required') : taken ? t('quick.team.dup') : undefined
  const membersChanged = memberIds.length !== initialMemberIds.length
    || memberIds.some(id => !initialMemberIds.includes(id))

  const submit = (): void => {
    if (problem !== undefined) { setShown(true); return }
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

  const deleteBlocked = teamRoles.length > 0 && otherTeams.length === 0

  const removeTeam = (targetMerge: string | undefined): void => {
    setBusy(true)
    void commands.deleteTeam(team.id, targetMerge).then((outcome) => {
      setBusy(false)
      onDone(outcome, t('team.deleted', { name: displayName }))
      if (outcome.ok) onClose()
      else setConfirmDelete(false)
    })
  }

  if (confirmDelete) {
    return (
      <TeamDeleteDialog
        t={t}
        name={displayName}
        roleCount={teamRoles.length}
        otherTeams={otherTeams}
        mergeInto={mergeInto}
        onMergeChange={setMergeInto}
        onClose={() => { setConfirmDelete(false) }}
        onDelete={removeTeam}
      />
    )
  }

  return (
    <Dialog
      soft
      className={css.dialog}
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
          <Button variant="primary" kbd="⌘↵" disabled={busy} onClick={submit}>{t('teams.save')}</Button>
        </>
      )}
    >
      <div className={css.form} data-fields="form">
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
