/**
 * State and commands of the Settings page over one workspace store: Space membership, per-agent autonomy,
 * allowances, and credential references. Components read {@link SettingsModel} and call the commands; nothing here touches React.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/settings-controller
 */

import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { EntityOf, KindView, Source, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { outcomeOf, type AgentRef, type Outcome } from './controller.ts'
import type { AllowanceEntity, CredentialEntity, EnvironmentSection, SpaceEntity } from './types.ts'

/** An agent with its autonomy override; `null` follows the workspace default. */
export interface AutonomyRow extends AgentRef {
  readonly autonomy: 'ask' | 'auto' | 'full' | null
  readonly avatar?: string | undefined
  /** The agent's charter environment section; absent keeps the agent in the Host world. */
  readonly environment?: EnvironmentSection | undefined
}

/** One human or agent member shown in Space & members and Who decides. */
export interface MemberRow {
  readonly id: string
  readonly name: string
  readonly kind: 'human' | 'agent'
  readonly status: 'active' | 'invited' | 'retired'
  readonly email?: string
  readonly avatar?: string | undefined
  readonly role: 'admin' | 'member' | 'viewer'
  readonly spaceRole?: string
  readonly self?: boolean | undefined
}

/** What the Settings page reads. */
export interface SettingsModel {
  readonly status: 'loading' | 'error' | 'ready'
  readonly space: SpaceEntity | undefined
  readonly defaultAutonomy: 'ask' | 'auto' | 'full'
  readonly credentials: readonly CredentialEntity[]
  readonly agents: readonly AutonomyRow[]
  readonly retiredAgents: readonly AutonomyRow[]
  readonly humans: readonly MemberRow[]
  readonly members: readonly MemberRow[]
  readonly allowances: readonly AllowanceEntity[]
  /** Plugin and person names by id, to list what a credential is used by. */
  readonly plugins: ReadonlyMap<string, string>
  /** Person and agent names by id, for approver and owner labels. */
  readonly people: ReadonlyMap<string, string>
  readonly online: boolean
  /** The signed-in person's role; absent until the Host marks one record as the viewer. */
  readonly viewerRole?: 'admin' | 'member' | 'viewer' | undefined
  /** The signed-in person's raw Space ledger role (e.g. `'owner'`, `'admin'`, `'member'`, `'guest'`). */
  readonly viewerSpaceRole?: string | undefined
  /** False after the Host reports `setAgentEnvironment` unavailable, so the UI presents read-only status. */
  readonly environmentWritable?: boolean | undefined
}

type Views = readonly [
  KindView<EntityOf<'credential'>>,
  KindView<EntityOf<'allowance'>>,
  KindView<EntityOf<'person'>>,
  KindView<EntityOf<'plugin'>>,
  KindView<EntityOf<'space'>>,
]
const KINDS = ['credential', 'allowance', 'person', 'plugin', 'space'] as const

type PersonRecord = EntityOf<'person'> & {
  readonly autonomy?: 'ask' | 'auto' | 'full' | null
  readonly avatar?: string
  readonly email?: string
  readonly spaceRole?: string
  readonly memberRole?: 'admin' | 'member' | 'viewer'
  readonly self?: boolean
  readonly environment?: EnvironmentSection
}

function memberRoleOf(person: PersonRecord): 'admin' | 'member' | 'viewer' {
  if (person.memberRole === 'admin' || person.memberRole === 'member' || person.memberRole === 'viewer') return person.memberRole
  if (person.spaceRole === 'owner' || person.spaceRole === 'admin') return 'admin'
  // The Space ledger calls a viewer `guest`.
  if (person.spaceRole === 'guest') return 'viewer'
  return 'member'
}

function memberStatusOf(status: string): 'active' | 'invited' | 'retired' {
  if (status === 'invited') return 'invited'
  // A removed person is offered the same way as a retired agent: listed, with Restore.
  if (status === 'retired' || status === 'removed') return 'retired'
  return 'active'
}

/** Commands and state of the Settings page over one workspace store. */
export class SettingsController {
  private readonly localListeners = new Set<() => void>()
  private environmentWritable = true
  private last: {
    readonly views: Views
    readonly online: boolean
    readonly spaceId: string | undefined
    readonly environmentWritable: boolean
    readonly value: SettingsModel
  } | undefined

  /**
   * @param store - the workspace store.
   * @param getActiveSpaceId - optional reader for the currently selected Space id.
   */
  constructor(
    private readonly store: WorkspaceStore,
    private readonly getActiveSpaceId?: () => string | null | undefined,
  ) {}

  /** The model source the page reads. */
  readonly source: Source<SettingsModel> = {
    getSnapshot: () => this.read(),
    subscribe: (listener) => {
      const unsubStore = this.store.subscribe(listener)
      this.localListeners.add(listener)
      return () => {
        unsubStore()
        this.localListeners.delete(listener)
      }
    },
  }

  private markEnvironmentUnsupported(): void {
    if (!this.environmentWritable) return
    this.environmentWritable = false
    this.last = undefined
    for (const listener of this.localListeners) listener()
  }

  private read(): SettingsModel {
    const views: Views = [
      this.store.view('credential'),
      this.store.view('allowance'),
      this.store.view('person'),
      this.store.view('plugin'),
      this.store.view('space'),
    ]
    const link = this.store.getSnapshot().link
    const online = link !== 'reconnecting' && link !== 'closed'
    const activeId = this.getActiveSpaceId?.() ?? undefined
    const last = this.last
    if (
      last !== undefined
      && last.online === online
      && last.spaceId === activeId
      && last.environmentWritable === this.environmentWritable
      && last.views.every((view, index) => view === views[index])
    ) return last.value
    const [credentials, allowances, peopleView, pluginsView, spacesView] = views
    const pending = (view: Views[number]): boolean => view.status === 'idle' || (view.status === 'loading' && view.items.length === 0)
    const failed = (view: Views[number]): boolean => view.status === 'error' && view.items.length === 0
    const needed = [credentials, allowances, peopleView]
    const spaceItems = (spacesView as typeof spacesView | undefined)?.items
    const activeSpace = (activeId === undefined ? undefined : spaceItems?.find(item => item.id === activeId))
      ?? spaceItems?.find(item => item.status === 'active')
      ?? spaceItems?.[0]
    const personRecords = peopleView.items as readonly PersonRecord[]
    kit.syncAgentLooks(personRecords)
    const members: MemberRow[] = personRecords.map(item => ({
      id: item.id,
      name: item.name,
      kind: item.kind === 'agent' ? 'agent' : 'human',
      status: memberStatusOf(item.status),
      ...(item.email === undefined ? {} : { email: item.email }),
      ...(item.avatar === undefined ? {} : { avatar: item.avatar }),
      role: memberRoleOf(item),
      ...(item.spaceRole === undefined ? {} : { spaceRole: item.spaceRole }),
      ...(item.self === true ? { self: true } : {}),
    }))
    const peopleMap = new Map(personRecords.map(item => [item.id, item.name]))
    const pluginAndPeopleMap = new Map<string, string>([
      ...personRecords.map(item => [item.id, item.name] as const),
      ...pluginsView.items.map(item => [item.id, item.name] as const),
    ])
    const toAgentSummary = (item: PersonRecord) => ({
      id: item.id,
      name: item.name,
      autonomy: item.autonomy ?? null,
      ...(item.avatar === undefined ? {} : { avatar: item.avatar }),
      ...(item.environment === undefined ? {} : { environment: item.environment }),
    })
    const selfRecord = personRecords.find(item => item.self === true)
    const value: SettingsModel = {
      status: needed.some(pending) ? 'loading' : needed.some(failed) ? 'error' : 'ready',
      space: activeSpace,
      defaultAutonomy: activeSpace?.defaultAutonomy ?? 'ask',
      credentials: credentials.items,
      allowances: allowances.items.filter(item => item.status === 'active'),
      agents: personRecords.filter(item => item.kind === 'agent' && item.status === 'active').map(toAgentSummary),
      retiredAgents: personRecords.filter(item => item.kind === 'agent' && item.status === 'retired').map(toAgentSummary),
      humans: members.filter(item => item.kind === 'human' && item.status !== 'retired'),
      members,
      plugins: pluginAndPeopleMap,
      people: peopleMap,
      online,
      viewerRole: selfRecord === undefined ? undefined : memberRoleOf(selfRecord),
      ...(selfRecord?.spaceRole === undefined ? {} : { viewerSpaceRole: selfRecord.spaceRole }),
      environmentWritable: this.environmentWritable,
    }
    this.last = { views, online, spaceId: activeId, environmentWritable: this.environmentWritable, value }
    return value
  }

  /** Load the kinds. */
  start(): void {
    for (const kind of KINDS) void this.store.load(kind)
  }

  /** Reload the kinds after a failed read. */
  reload(): void {
    for (const kind of KINDS) void this.store.refetch(kind)
  }

  /**
   * Rename the active Space.
   * @param id - space id.
   * @param name - new display name.
   * @returns the outcome.
   */
  async renameSpace(id: string, name: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('renameSpace', { id, name }))
  }

  /**
   * Delete the active Space.
   * @param id - space id.
   * @returns the outcome.
   */
  async deleteSpace(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('deleteSpace', { id }))
  }

  /**
   * Invite a human member by email.
   * @param email - member email address.
   * @param role - Space role.
   * @returns the outcome.
   */
  async inviteMember(email: string, role: 'admin' | 'member' | 'viewer'): Promise<Outcome> {
    return outcomeOf(await this.store.act('inviteMember', { email, role }))
  }

  /**
   * Remove a human member from the Space.
   * @param id - member id.
   * @returns the outcome.
   */
  async removeMember(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('removeMember', { id }))
  }

  /**
   * Change a human member's Space role.
   * @param id - member id.
   * @param role - new role.
   * @returns the outcome.
   */
  async setMemberRole(id: string, role: 'admin' | 'member' | 'viewer'): Promise<Outcome> {
    return outcomeOf(await this.store.act('setMemberRole', { id, role }))
  }

  /**
   * Create a new agent in the Space.
   * @param name - agent display name.
   * @param role - optional role title.
   * @param model - optional `provider/model` selection; omitted uses the Host default model.
   * @param avatar - optional persisted bot silhouette and color specification (`"<shape>:<color>"`).
   * @returns the outcome.
   */
  async createAgent(name: string, role?: string, model?: string, avatar?: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('createAgent', {
      name,
      ...(role !== undefined && role !== '' ? { role } : {}),
      ...(model !== undefined && model !== '' ? { model } : {}),
      ...(avatar !== undefined && avatar !== '' ? { avatar } : {}),
    }))
  }

  /**
   * Retire an active agent.
   * @param id - agent id.
   * @returns the outcome.
   */
  async retireAgent(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('retireAgent', { id }))
  }

  /**
   * Restore a retired agent.
   * @param id - agent id.
   * @returns the outcome.
   */
  async restoreAgent(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('restoreAgent', { id }))
  }

  /**
   * Bring a removed person back into the Space.
   * @param id - member id.
   * @returns the outcome.
   */
  async restoreMember(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('restoreMember', { id }))
  }

  /**
   * Add a credential reference; the secret itself is entered in the provider settings, never here.
   * @param name - reference name such as `cred:github-pat`.
   * @param provider - provider label.
   * @returns the outcome.
   */
  async addCredential(name: string, provider: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('createCredential', { name, provider }))
  }

  /**
   * Record that a credential was rotated.
   * @param id - credential id.
   * @returns the outcome.
   */
  async rotateCredential(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('rotateCredential', { id }))
  }

  /**
   * Delete a credential reference; plugins that use it are switched off when `force` is set.
   * @param id - credential id.
   * @param force - detach the plugins that reference it.
   * @returns the outcome.
   */
  async deleteCredential(id: string, force: boolean): Promise<Outcome> {
    return outcomeOf(await this.store.act('deleteCredential', { id }, { force }))
  }

  /**
   * Set an agent's autonomy override.
   * @param agent - agent id.
   * @param autonomy - the override, or null to follow the workspace default.
   * @returns the outcome.
   */
  async setAutonomy(agent: string, autonomy: 'ask' | 'auto' | 'full' | null): Promise<Outcome> {
    return outcomeOf(await this.store.act('setAutonomy', { agent, autonomy }))
  }

  /**
   * Ask the Host to amend an agent's charter `environment` section. Any change is a protected amendment
   * that waits for a human approval, so a successful outcome means the request was accepted, not applied.
   * @param agent - agent id.
   * @param environment - the new section, or null to return the agent to the Host world.
   * @returns the outcome.
   */
  async setAgentEnvironment(agent: string, environment: EnvironmentSection | null): Promise<Outcome> {
    if (!this.environmentWritable) {
      return { ok: false, key: 'reason.environment.unsupported' }
    }
    try {
      const result = await this.store.act('setAgentEnvironment', { agent, environment })
      if (!result.ok && result.status === 'invalid' && result.reason.key === 'act.unknown-action') {
        this.markEnvironmentUnsupported()
        return { ok: false, key: 'reason.environment.unsupported' }
      }
      return outcomeOf(result)
    } catch (_error) {
      this.markEnvironmentUnsupported()
      return { ok: false, key: 'reason.environment.unsupported' }
    }
  }

  /**
   * Set the workspace default autonomy for agents without an override, and optionally clear every
   * individual agent override so all active agents follow the unified workspace policy.
   * @param autonomy - `'ask'`, `'auto'`, or `'full'`.
   * @param applyToAll - when true, reset every agent's individual override to inherit this policy.
   * @returns the outcome.
   */
  async setDefaultAutonomy(autonomy: 'ask' | 'auto' | 'full', applyToAll?: boolean): Promise<Outcome> {
    return outcomeOf(await this.store.act('setDefaultAutonomy', {
      autonomy,
      ...(applyToAll === true ? { applyToAll: true } : {}),
    }))
  }

  /**
   * End an allowance now.
   * @param id - allowance id.
   * @returns the outcome.
   */
  async revokeAllowance(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('revokeAllowance', { id }))
  }
}
