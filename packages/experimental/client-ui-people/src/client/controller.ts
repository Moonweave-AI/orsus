/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/**
 * State and commands of the organization page over one workspace store. Components read {@link OrgModel} and call the
 * commands; nothing here touches React.
 * @module @moonweaveai/orsus-experimental-client-ui-people/controller
 */

import { kit, formatUiPrimitiveText } from '@moonweaveai/orsus-client-ui-primitives'
import type { ModelCatalog } from '@moonweaveai/orsus-api-remotes/client'
import {
  readPluginEntity, type EntityBase, type EntityOf, type KindName, type KindView, type PluginEntityView, type Source,
  type StoreResult, type WorkspaceStore,
} from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { brandString } from '@moonweaveai/orsus-brand'
import type { ActivityEntry, ActivityId, EntityId, I18nText } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { PeopleKey, PeopleT } from './locales.ts'
import type { AgentEnvironment, AllowanceEntity, PersonEntity, RoleEntity, TeamEntity } from './types.ts'

type EntityView<K extends 'person' | 'team' | 'role' | 'allowance'> = KindView<EntityOf<K>>

/** One selectable model route from the Host model catalog. */
export interface ModelOption {
  readonly id: string
  readonly label: string
  readonly provider: string
}

/**
 * The catalog name of a stored model route. A route the catalog does not offer is shown as stored.
 * @param options - the catalog models.
 * @param route - the stored route, `provider/model`.
 * @returns the name to show.
 */
export function modelName(options: readonly ModelOption[] | undefined, route: string): string {
  return options?.find(option => option.id === route)?.label ?? route
}

/** One catalog plugin or connector row projected for the Agent permissions matrix. */
export type OrgPluginOption = PluginEntityView

/** Loads the Host model catalog when the session remote is connected. */
export type ModelCatalogLoader = () => Promise<{ readonly ok: true; readonly value: ModelCatalog } | { readonly ok: false }>

/** An open org-scoped approval waiting in the Inbox. */
export interface OrgApproval {
  readonly id: string
  readonly agent: string
  readonly title: string
}

/** What the organization page reads. */
export interface OrgModel {
  readonly status: 'loading' | 'error' | 'ready'
  readonly people: readonly PersonEntity[]
  readonly teams: readonly TeamEntity[]
  readonly roles: readonly RoleEntity[]
  /** Allowances of every agent; empty until {@link OrgController.loadAllowances} ran. */
  readonly allowances: readonly AllowanceEntity[]
  /** Open org-scoped approvals waiting in the Inbox. */
  readonly approvals?: readonly OrgApproval[]
  /** Live model routes available from the Host catalog. */
  readonly modelOptions?: readonly ModelOption[]
  /** Workspace default model route (`provider/model`), when available. */
  readonly defaultModel?: string | undefined
  /** Workspace Space default autonomy mode (`ask` / `auto` / `full`), when loaded. */
  readonly defaultAutonomy?: 'ask' | 'auto' | 'full' | undefined
  /** Live grantable plugin and connector catalog entries from the Host. */
  readonly plugins?: readonly OrgPluginOption[]
  /** Recorded workspace runs, when loaded. */
  readonly runs?: readonly Record<string, unknown>[]
  /** Recorded workspace tasks, when loaded. */
  readonly tasks?: readonly Record<string, unknown>[]
  /** Recorded workspace inbox items, when loaded. */
  readonly inbox?: readonly Record<string, unknown>[]
  /** Recorded workspace files, when loaded. */
  readonly files?: readonly Record<string, unknown>[]
  /** Recorded workspace documents, when loaded. */
  readonly docs?: readonly Record<string, unknown>[]
  /** False while the change stream is down; the page shows its offline notice. */
  readonly online: boolean
}

/** Fields of the New-agent dialog. */
export interface NewAgent {
  readonly name: string
  readonly model: string
  readonly about: string
  /** Optional persisted bot silhouette and color specification (`"<shape>:<color>"`). */
  readonly avatar?: string
  /** Optional initial system persona prompt. */
  readonly prompt?: string
  readonly roleId?: string
  readonly autonomy?: 'ask' | 'auto' | 'full'
}

/** Result of reading the activity log. */
export type ActivityRead = { readonly ok: true; readonly items: readonly ActivityEntry[]; readonly nextCursor: string | null } | { readonly ok: false }

/** Result of an action as the components need it. */
export type Outcome =
  | { readonly ok: true; readonly value: JsonValue; readonly undo?: () => Promise<Outcome> }
  | { readonly ok: false; readonly key: PeopleKey; readonly message?: string | undefined }
  | { readonly ok: false; readonly key: 'reason.in-use'; readonly bindings: readonly string[]; readonly message?: string | undefined }

const REASONS = new Set<string>([
  'role.not-found', 'person.not-found', 'person.retired', 'people.human-only', 'team.name-taken', 'team.has-roles',
  'agent.model-required', 'agent.name-taken', 'error.agent-profile/invalid-agent',
  'error.resident-profile/invalid-agent', 'error.resident-profile/agent-limit', 'error.resident-profile/agent-unavailable',
  'undo.changed-since', 'undo.not-undoable', 'undo.not-found', 'undo.forbidden', 'undo.blocked',
  'file.changed-outside', 'file.folder-not-empty', 'file.not-utf8', 'file.undo-unverifiable', 'file.exists',
  'file.missing', 'file.not-found',
  'file.not-trash-root', 'file.parent-trashed',
])

const LOADED_KINDS = [
  'person', 'team', 'role', 'allowance', 'space', 'inbox', 'plugin', 'skill', 'run', 'task', 'file', 'doc',
] as const

function isAutonomyMode(value: unknown): value is 'ask' | 'auto' | 'full' {
  return value === 'ask' || value === 'auto' || value === 'full'
}

function readSpaceDefaultAutonomy(
  spaceView: unknown,
  activeSpaceId: string | undefined,
): 'ask' | 'auto' | 'full' | undefined {
  if (typeof spaceView !== 'object' || spaceView === null || !('items' in spaceView) || !Array.isArray(spaceView.items)) {
    return undefined
  }
  const items = spaceView.items as readonly Record<string, unknown>[]
  const active = (activeSpaceId === undefined ? undefined : items.find(item => item['id'] === activeSpaceId))
    ?? items.find(item => item['status'] === 'active')
    ?? items[0]
  return active !== undefined && isAutonomyMode(active['defaultAutonomy']) ? active['defaultAutonomy'] : undefined
}

/**
 * Convert a store result into an outcome.
 * @param result - result of `act` or `undo`.
 * @returns success with an undo callback when the action can be reversed, otherwise the dictionary key and optional Host message that explain it.
 */
export function outcomeOf(result: StoreResult): Outcome {
  const mapped = kit.mapStoreOutcome(
    result,
    reasonKey,
    bindings => ({ ok: false as const, key: 'reason.in-use' as const, bindings: bindings.map(binding => binding.label ?? formatUiPrimitiveText('unnamed.item')) }),
  )
  if (!result.ok && !mapped.ok && result.status !== 'pending' && result.status !== 'unavailable' && result.status !== 'in-use') {
    const rawMessage = result.reason.params?.['message'] ?? result.reason.params?.['detail']
    if (typeof rawMessage === 'string' && rawMessage.trim() !== '') {
      return { ...mapped, message: rawMessage }
    }
  }
  return mapped
}

/**
 * Pick the dictionary key for a refusal.
 * @param reason - Host refusal text.
 * @returns `reason.<key>` for a known Host reason, otherwise the generic key.
 */
export const reasonKey: (reason: I18nText) => PeopleKey = kit.knownReasonKey<PeopleKey>(REASONS, 'reason.generic')

/**
 * Resolve the sentence of a failed outcome, followed by the Host's own words where the sentence cannot name the fault.
 * @param outcome - failed action outcome.
 * @param t - localized translator.
 * @returns human-readable failure text.
 */
export function outcomeErrorText(outcome: Extract<Outcome, { readonly ok: false }>, t: PeopleT): string {
  const unnamed = outcome.key === 'reason.generic' || outcome.key.endsWith('/invalid-agent')
  const said = unnamed ? (outcome.message ?? '').replace(/\b(?:sk|ghp|github_pat)[-_][A-Za-z0-9_-]{8,}/gu, '•••').trim() : ''
  return said === '' ? t(outcome.key) : `${t(outcome.key)} ${t('reason.said', { message: said.slice(0, 300) })}`
}

type Views = readonly [EntityView<'person'>, EntityView<'team'>, EntityView<'role'>, EntityView<'allowance'>]

function readPluginOptions(items: readonly EntityBase[] | undefined): readonly OrgPluginOption[] {
  return (items ?? []).map(readPluginEntity)
}

function readRecordItems(view: unknown): readonly Record<string, unknown>[] {
  return view !== undefined && typeof view === 'object' && view !== null && 'items' in view && Array.isArray(view.items)
    ? view.items as readonly Record<string, unknown>[]
    : []
}

/** Commands and state of the organization page over one workspace store. */
export class OrgController {
  private last: {
    readonly views: Views
    readonly extraViews: readonly unknown[]
    readonly activeSpaceId: string | undefined
    readonly online: boolean
    readonly modelOptions: readonly ModelOption[]
    readonly defaultModel: string | undefined
    readonly value: OrgModel
  } | undefined
  private modelOptions: readonly ModelOption[] = []
  private defaultModel: string | undefined = undefined
  private modelRefreshSeq = 0
  private readonly listeners = new Set<() => void>()
  private readonly agentChains = new Map<string, Promise<unknown>>()

  private readonly personListeners = new Set<() => void>()

  /**
   * Listen for the start of each change a person makes; every command that stores something is one.
   * @param listener - called before the Host answers.
   * @returns a function that stops listening.
   */
  onPersonAction(listener: () => void): () => void {
    this.personListeners.add(listener)
    return () => { this.personListeners.delete(listener) }
  }

  private announceAction(): void {
    for (const listener of this.personListeners) listener()
  }

  private act(...args: Parameters<WorkspaceStore['act']>): ReturnType<WorkspaceStore['act']> {
    this.announceAction()
    return this.store.act(...args)
  }

  private serializeAgent<T>(agentId: string, run: () => Promise<T>): Promise<T> {
    // An agent's changes wait their turn, so the earlier notice is also withdrawn when one is requested.
    this.announceAction()
    const prev = this.agentChains.get(agentId) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(run)
    const settled = next.then(() => undefined, () => undefined)
    this.agentChains.set(agentId, settled)
    void settled.then(() => {
      if (this.agentChains.get(agentId) === settled) this.agentChains.delete(agentId)
    })
    return next
  }

  /**
   * @param store - the workspace store.
   * @param loadCatalog - optional Host model catalog loader.
   * @param getActiveSpaceId - optional resolver returning the currently active Space id.
   */
  constructor(
    private readonly store: WorkspaceStore,
    private readonly loadCatalog?: ModelCatalogLoader,
    private readonly getActiveSpaceId?: () => string | null | undefined,
  ) {}

  /** The model source the page reads. */
  readonly source: Source<OrgModel> = {
    getSnapshot: () => this.read(),
    subscribe: (listener) => {
      this.listeners.add(listener)
      const unsubStore = this.store.subscribe(listener)
      return () => {
        this.listeners.delete(listener)
        unsubStore()
      }
    },
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }

  private read(): OrgModel {
    const views: Views = [this.store.view('person'), this.store.view('team'), this.store.view('role'), this.store.view('allowance')]
    const snapshot = this.store.getSnapshot()
    // The first connection is not an outage: only a lost or closed stream is offline.
    const online = snapshot.link !== 'reconnecting' && snapshot.link !== 'closed'
    const activeSpaceId = this.getActiveSpaceId?.() ?? undefined
    const kindsObj = (snapshot as { readonly kinds?: typeof snapshot.kinds }).kinds
    const viewOfKind = (name: string): unknown =>
      kindsObj === undefined ? undefined : Object.entries(kindsObj).find(([key]) => key === name)?.[1]
    const spaceView = viewOfKind('space')
    const inboxView = viewOfKind('inbox')
    const pluginView = viewOfKind('plugin')
    const runView = viewOfKind('run')
    const taskView = viewOfKind('task')
    const fileView = viewOfKind('file')
    const docView = viewOfKind('doc')
    const extraViews = [spaceView, inboxView, pluginView, runView, taskView, fileView, docView] as const
    const last = this.last
    if (
      last !== undefined
      && last.online === online
      && last.activeSpaceId === activeSpaceId
      && last.modelOptions === this.modelOptions
      && last.defaultModel === this.defaultModel
      && last.views.every((view, index) => view === views[index])
      && last.extraViews.every((view, index) => view === extraViews[index])
    ) {
      return last.value
    }
    const inboxReady = inboxView !== undefined && typeof inboxView === 'object' && inboxView !== null
      && 'status' in inboxView && inboxView.status === 'ready'
    const rawInbox = readRecordItems(inboxView)
    const rawPlugins: readonly EntityBase[] | undefined = (
      typeof pluginView === 'object' && pluginView !== null && 'items' in pluginView && Array.isArray(pluginView.items)
    )
      ? pluginView.items as readonly EntityBase[]
      : undefined
    const [people, teams, roles, allowances] = views
    const closedInboxIds = new Set<string>()
    if (inboxReady) {
      for (const row of rawInbox) {
        if (typeof row['id'] === 'string' && row['status'] !== 'open') closedInboxIds.add(row['id'])
      }
    }
    const syncedPeople: readonly PersonEntity[] = closedInboxIds.size === 0
      ? people.items
      : people.items.map((person) => {
        if (person.waiting === undefined || person.waiting.length === 0) return person
        const liveWaiting = person.waiting.filter(item => !closedInboxIds.has(item.id))
        if (liveWaiting.length === person.waiting.length) return person
        if (liveWaiting.length === 0) {
          const { waiting: _removed, ...rest } = person
          return rest
        }
        return { ...person, waiting: liveWaiting }
      })
    kit.syncAgentLooks(syncedPeople)
    const required = [people, teams, roles]
    const pending = (view: Views[number]): boolean => view.status === 'idle' || (view.status === 'loading' && view.items.length === 0)
    const failed = (view: Views[number]): boolean => view.status === 'error' && view.items.length === 0
    const status = required.some(pending) ? 'loading' : required.some(failed) ? 'error' : 'ready'
    const approvals: OrgApproval[] = []
    for (const row of rawInbox) {
      const { id, kind, status: rowStatus, agent, title, task, project } = row
      if (typeof id === 'string' && kind === 'approval' && rowStatus === 'open' && typeof agent === 'string' && typeof title === 'string' && task === undefined && project === undefined) {
        approvals.push({ id, agent, title })
      }
    }
    const defaultAutonomy = readSpaceDefaultAutonomy(spaceView, activeSpaceId)
    const plugins = readPluginOptions(rawPlugins)
    const value: OrgModel = {
      status, people: syncedPeople, teams: teams.items, roles: roles.items, allowances: allowances.items, approvals,
      modelOptions: this.modelOptions, defaultModel: this.defaultModel,
      ...(defaultAutonomy === undefined ? {} : { defaultAutonomy }),
      plugins,
      runs: readRecordItems(runView),
      tasks: readRecordItems(taskView),
      inbox: rawInbox,
      files: readRecordItems(fileView),
      docs: readRecordItems(docView),
      online,
    }
    this.last = {
      views, extraViews, activeSpaceId, online,
      modelOptions: this.modelOptions, defaultModel: this.defaultModel, value,
    }
    return value
  }

  /** Reload live model options from the Host catalog. */
  async refreshModels(): Promise<void> {
    if (this.loadCatalog === undefined) return
    const seq = ++this.modelRefreshSeq
    try {
      const result = await this.loadCatalog()
      if (!result.ok || seq !== this.modelRefreshSeq) return
      const options: ModelOption[] = []
      const seen = new Set<string>()
      const names = result.value.groups.flatMap(group => group.models.map(model => model.name))
      for (const group of result.value.groups) {
        for (const model of group.models) {
          const id = `${group.id}/${model.id}`
          if (seen.has(id)) continue
          seen.add(id)
          // Two providers may offer one name; the provider then tells them apart.
          const label = names.filter(name => name === model.name).length > 1 ? `${model.name} · ${group.name}` : model.name
          options.push({ id, label, provider: group.id })
        }
      }
      const def = result.value.default
      const candidate = def.provider !== '' && def.model !== '' ? `${def.provider}/${def.model}` : undefined
      this.modelOptions = options
      this.defaultModel = options.length === 0 ? undefined : (candidate ?? options[0]?.id)
      this.notify()
    } catch { /* retain previous model options when the catalog endpoint is temporarily unreachable */ }
  }

  /** Load the organization kinds, active Space, live Inbox, plugins, skills, and model catalog. */
  start(): void {
    for (const kind of LOADED_KINDS) void this.store.load(kind as KindName)
    void this.refreshModels()
  }

  /** Reload all organization kinds, Space, Inbox, plugins, skills, and model catalog after a failed read. */
  reload(): void {
    for (const kind of LOADED_KINDS) void this.store.refetch(kind as KindName)
    void this.refreshModels()
  }

  /**
   * Give a role to a person, or vacate it.
   * @param role - role id.
   * @param holder - person id, or null to vacate.
   * @returns the outcome with an undo when the Host recorded one.
   */
  async assign(role: string, holder: string | null): Promise<Outcome> {
    return outcomeOf(await this.act('assignRole', { role, holder }))
  }

  /**
   * Create an agent.
   * @param agent - dialog fields.
   * @returns the outcome; the value is the Host's creation result.
   */
  async createAgent(agent: NewAgent): Promise<Outcome> {
    const input = {
      name: agent.name, model: agent.model, ...agent.about === '' ? {} : { about: agent.about },
      ...agent.avatar === undefined || agent.avatar === '' ? {} : { avatar: agent.avatar },
      ...agent.prompt === undefined || agent.prompt === '' ? {} : { prompt: agent.prompt },
      ...agent.roleId === undefined ? {} : { roleId: agent.roleId }, ...agent.autonomy === undefined ? {} : { autonomy: agent.autonomy },
    }
    return outcomeOf(await this.act('createAgent', input))
  }

  /**
   * Create a role in a team (or in the Space's default team when `team` is omitted), optionally assigning `holder`.
   * @param role - name, optional team id, optional description, and optional initial holder id.
   * @returns the outcome.
   */
  async createRole(role: {
    readonly name: string
    readonly team?: string | undefined
    readonly desc?: string
    readonly holder?: string | undefined
  }): Promise<Outcome> {
    return outcomeOf(await this.act('createRole', {
      name: role.name,
      ...role.team === undefined || role.team === '' ? {} : { team: role.team },
      ...role.desc === undefined ? {} : { desc: role.desc },
      ...role.holder === undefined || role.holder === '' ? {} : { holder: role.holder },
    }))
  }

  /**
   * Create a team.
   * @param team - name and the person who coordinates it.
   * @returns the outcome.
   */
  async createTeam(team: { readonly name: string; readonly owner?: string }): Promise<Outcome> {
    return outcomeOf(await this.act('createTeam', { name: team.name, ...team.owner === undefined ? {} : { owner: team.owner } }))
  }

  /**
   * Invite a member by optional email or open link with an assigned Space role.
   * @param email - optional address to invite.
   * @param role - Space role (`admin`, `member`, or `guest`); defaults to `member`.
   * @returns the outcome; the value carries the member id and `inviteToken`.
   */
  async invite(email?: string, role?: 'admin' | 'member' | 'guest'): Promise<Outcome> {
    const trimmed = email?.trim()
    return outcomeOf(await this.act('inviteMember', {
      ...(trimmed !== undefined && trimmed !== '' ? { email: trimmed } : {}),
      ...(role === undefined ? {} : { role }),
    }))
  }

  /**
   * Update a human member's Space role.
   * @param id - member principal id.
   * @param role - replacement role (`admin`, `member`, or `guest`).
   * @returns the outcome.
   */
  async setMemberRole(id: string, role: 'admin' | 'member' | 'guest'): Promise<Outcome> {
    return outcomeOf(await this.act('setMemberRole', { id, role }))
  }

  /**
   * Remove a human member or revoke a pending invitation from the Space.
   * @param id - member principal id.
   * @returns the outcome.
   */
  async removeMember(id: string): Promise<Outcome> {
    return outcomeOf(await this.act('removeMember', { id }))
  }

  /**
   * Bring a removed member back with their former role; they sign in with the password they had.
   * @param id - member id.
   * @returns the outcome.
   */
  async restoreMember(id: string): Promise<Outcome> {
    return outcomeOf(await this.act('restoreMember', { id }))
  }

  /**
   * Retire an agent.
   * @param id - agent id.
   * @param reassignTo - person who receives its objectives, or null.
   * @param force - run although the agent still holds work ("Stop and retire").
   * @returns the outcome; an `in-use` refusal lists what the agent still holds.
   */
  async retire(id: string, reassignTo: string | null, force = false): Promise<Outcome> {
    return outcomeOf(await this.act('retireAgent', { id, reassignTo }, { force }))
  }

  /**
   * Bring a retired agent back with its configuration only.
   * @param id - agent id.
   * @returns the outcome.
   */
  async restore(id: string): Promise<Outcome> {
    return outcomeOf(await this.act('restoreAgent', { id }))
  }

  /**
   * Delete an agent permanently.
   * @param id - agent id.
   * @param force - vacate active holdings/role and archive before purging when true.
   * @returns the outcome; it has no undo.
   */
  async purge(id: string, force = false): Promise<Outcome> {
    return outcomeOf(await this.act('purge', { kind: 'person', id }, { force }))
  }

  /**
   * Set or clear an agent's own autonomy.
   * @param agent - agent id.
   * @param autonomy - the choice, or null to follow the workspace default.
   * @returns the outcome.
   */
  async setAutonomy(agent: string, autonomy: 'ask' | 'auto' | 'full' | null): Promise<Outcome> {
    return await this.serializeAgent(agent, async () => outcomeOf(await this.act('setAutonomy', { agent, autonomy })))
  }

  /**
   * Change an agent's access to one plugin.
   * @param agent - agent id.
   * @param plugin - plugin id.
   * @param level - the new level.
   * @returns the outcome.
   */
  async setAccess(agent: string, plugin: string, level: 'off' | 'read' | 'ask' | 'write'): Promise<Outcome> {
    return await this.serializeAgent(agent, async () => outcomeOf(await this.act('setAccess', { agent, plugin, level })))
  }

  /**
   * Set or clear an agent's execution environment charter override.
   * @param agent - agent id.
   * @param environment - charter environment section or null to clear.
   * @returns the outcome.
   */
  async setAgentEnvironment(agent: string, environment: AgentEnvironment | null): Promise<Outcome> {
    return await this.serializeAgent(agent, async () => outcomeOf(await this.act('setAgentEnvironment', {
      agent,
      environment: environment === null ? null : { ...environment },
    })))
  }

  /**
   * Atomically save an agent's full profile draft in a single workspace action.
   * @param input - agent id plus changed profile, role, skills, autonomy, and environment fields.
   * @returns the outcome.
   */
  async saveAgentProfile(input: {
    readonly id: string
    readonly name?: string
    readonly about?: string
    readonly avatar?: string
    readonly model?: string
    readonly prompt?: string
    readonly role?: string
    readonly roleId?: string | null
    readonly reportsTo?: string | null
    readonly skills?: readonly string[]
    readonly autonomy?: 'ask' | 'auto' | 'full' | null
    readonly environment?: AgentEnvironment | null
    readonly paused?: boolean
  }): Promise<Outcome> {
    const { skills, environment, ...rest } = input
    return await this.serializeAgent(input.id, async () => outcomeOf(await this.act('saveAgentProfile', {
      ...rest,
      ...(skills === undefined ? {} : { skills: [...skills] }),
      ...(environment === undefined ? {} : { environment: environment === null ? null : { ...environment } }),
    })))
  }

  /**
   * Update an agent's profile fields.
   * @param id - agent id.
   * @param patch - changed fields.
   * @returns the outcome.
   */
  async updateAgent(id: string, patch: {
    readonly name?: string
    readonly about?: string
    readonly avatar?: string
    readonly model?: string
    readonly prompt?: string
    readonly roleId?: string | null
    readonly paused?: boolean
  }): Promise<Outcome> {
    return await this.serializeAgent(id, async () => outcomeOf(await this.act('updateAgent', { id, patch })))
  }

  /**
   * Rename an agent.
   * @param id - agent id.
   * @param name - new display name.
   * @returns the outcome.
   */
  async renameAgent(id: string, name: string): Promise<Outcome> {
    return await this.serializeAgent(id, async () => outcomeOf(await this.act('renameAgent', { id, name })))
  }

  /**
   * Update a role's name, team, or description.
   * @param id - role id.
   * @param patch - changed fields.
   * @returns the outcome.
   */
  async updateRole(id: string, patch: { readonly name?: string; readonly team?: string; readonly desc?: string }): Promise<Outcome> {
    return outcomeOf(await this.act('updateRole', { id, patch }))
  }

  /**
   * Delete a role.
   * @param id - role id.
   * @returns the outcome.
   */
  async deleteRole(id: string): Promise<Outcome> {
    return outcomeOf(await this.act('deleteRole', { id }))
  }

  /**
   * Rename a team.
   * @param id - team id.
   * @param name - new team name.
   * @returns the outcome.
   */
  async renameTeam(id: string, name: string): Promise<Outcome> {
    return outcomeOf(await this.act('renameTeam', { id, name }))
  }

  /**
   * Change a team's coordinator.
   * @param id - team id.
   * @param owner - new coordinator id or null.
   * @returns the outcome.
   */
  async setTeamOwner(id: string, owner: string | null): Promise<Outcome> {
    return outcomeOf(await this.act('setTeamOwner', { id, owner }))
  }

  /**
   * Delete a team, optionally merging its existing roles into another team.
   * @param id - team id.
   * @param mergeInto - optional target team id to receive existing roles.
   * @returns the outcome.
   */
  async deleteTeam(id: string, mergeInto?: string): Promise<Outcome> {
    return outcomeOf(await this.act('deleteTeam', {
      id,
      ...mergeInto === undefined || mergeInto === '' ? {} : { mergeInto },
    }))
  }

  /**
   * Undo an applied activity entry.
   * @param id - activity entry id.
   * @returns the outcome.
   */
  async undo(id: ActivityId): Promise<Outcome> {
    this.announceAction()
    return outcomeOf(await this.store.undo(id))
  }

  /**
   * End an allowance.
   * @param id - allowance id.
   * @returns the outcome.
   */
  async revokeAllowance(id: string): Promise<Outcome> {
    return outcomeOf(await this.act('revokeAllowance', { id }))
  }

  /**
   * Read one page of the organization's activity.
   * @param entityId - limit the page to one entity, or read the whole log.
   * @param cursor - `nextCursor` of the previous page.
   * @returns the page, or a failure the view reports.
   */
  async activity(entityId?: string, cursor?: string): Promise<ActivityRead> {
    const read = await this.store.activity({ limit: 30, ...entityId === undefined ? {} : { entityId: brandString<EntityId>(entityId) }, ...cursor === undefined ? {} : { cursor } })
    return read.ok ? { ok: true, items: read.value.items, nextCursor: read.value.nextCursor } : { ok: false }
  }
}
