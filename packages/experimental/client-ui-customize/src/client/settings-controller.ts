/**
 * State and commands of the Settings page over one workspace store: credential references, per-agent autonomy, and
 * allowances. Components read {@link SettingsModel} and call the commands; nothing here touches React.
 * @module @moonweaveai/dsh-experimental-client-ui-customize/settings-controller
 */

import type { EntityOf, KindView, Source, WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { outcomeOf, type AgentRef, type Outcome } from './controller.ts'
import type { AllowanceEntity, CredentialEntity } from './types.ts'

/** An active agent with its autonomy override; `null` follows the workspace default. */
export interface AutonomyRow extends AgentRef {
  readonly autonomy: 'ask' | 'full' | null
}

/** What the Settings page reads. */
export interface SettingsModel {
  readonly status: 'loading' | 'error' | 'ready'
  readonly credentials: readonly CredentialEntity[]
  readonly agents: readonly AutonomyRow[]
  readonly allowances: readonly AllowanceEntity[]
  /** Plugin names by id, to list what a credential is used by. */
  readonly plugins: ReadonlyMap<string, string>
  readonly online: boolean
}

type Views = readonly [KindView<EntityOf<'credential'>>, KindView<EntityOf<'allowance'>>, KindView<EntityOf<'person'>>, KindView<EntityOf<'plugin'>>]
const KINDS = ['credential', 'allowance', 'person', 'plugin'] as const

/** Commands and state of the Settings page over one workspace store. */
export class SettingsController {
  private last: { readonly views: Views; readonly online: boolean; readonly value: SettingsModel } | undefined

  /** @param store - the workspace store. */
  constructor(private readonly store: WorkspaceStore) {}

  /** The model source the page reads. */
  readonly source: Source<SettingsModel> = {
    getSnapshot: () => this.read(),
    subscribe: listener => this.store.subscribe(listener),
  }

  private read(): SettingsModel {
    const views: Views = [this.store.view('credential'), this.store.view('allowance'), this.store.view('person'), this.store.view('plugin')]
    const online = this.store.getSnapshot().link === 'live'
    const last = this.last
    if (last !== undefined && last.online === online && last.views.every((view, index) => view === views[index])) return last.value
    const [credentials, allowances, people, plugins] = views
    const pending = (view: Views[number]): boolean => view.status === 'idle' || (view.status === 'loading' && view.items.length === 0)
    const failed = (view: Views[number]): boolean => view.status === 'error' && view.items.length === 0
    const needed = [credentials, allowances]
    const value: SettingsModel = {
      status: needed.some(pending) ? 'loading' : needed.some(failed) ? 'error' : 'ready',
      credentials: credentials.items,
      allowances: allowances.items.filter(item => item.status === 'active'),
      agents: people.items.filter(item => item.kind === 'agent' && item.status === 'active')
        .map(item => ({ id: item.id, name: item.name, autonomy: (item as { readonly autonomy?: 'ask' | 'full' | null }).autonomy ?? null })),
      plugins: new Map(plugins.items.map(item => [item.id, item.name])),
      online,
    }
    this.last = { views, online, value }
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
  async setAutonomy(agent: string, autonomy: 'ask' | 'full' | null): Promise<Outcome> {
    return outcomeOf(await this.store.act('setAutonomy', { agent, autonomy }))
  }

  /**
   * Set the workspace default autonomy for agents without an override.
   * @param autonomy - `'ask'` (L2) or `'full'` (L3).
   * @returns the outcome.
   */
  async setDefaultAutonomy(autonomy: 'ask' | 'full'): Promise<Outcome> {
    return outcomeOf(await this.store.act('setDefaultAutonomy', { autonomy }))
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
