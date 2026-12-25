/** Plugin configuration page state: one `pluginConfig` view per profile entry, and the saves on it. */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { PluginConfigView } from '@moonweaveai/orsus-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { JsonValue } from '@moonweaveai/orsus-util-values'

/** One entry's configuration as the section shows it. */
export interface EntryConfigState {
  /** `missing` when the profile has no editable entry with this id. */
  readonly status: 'loading' | 'ready' | 'missing' | 'error'
  readonly view?: PluginConfigView
  readonly error?: string | undefined
  readonly saving: boolean
  readonly saved: boolean
  readonly saveError?: string | undefined
}

/** Configuration state by profile entry id. */
export interface ConfigPageState {
  readonly entries: Readonly<Record<string, EntryConfigState>>
}

/** What the configuration section receives through injection. */
export interface ConfigPageFace {
  readonly hooks: {
    /** Configuration state, bound as `useConfig`. */
    readonly config: SnapshotStore<ConfigPageState>
  }
  /** Read one entry's configuration the first time its page renders. */
  readonly ensure: (id: string) => void
  /** Read one entry's configuration again. */
  readonly reload: (id: string) => void
  /**
   * Save top-level keys of one entry.
   * @param id - profile entry id.
   * @param set - keys to give a new value.
   * @param unset - keys to return to the layer beneath the profile.
   */
  readonly save: (id: string, set: Record<string, JsonValue>, unset: readonly string[]) => Promise<boolean>
}

/** Owns configuration reads and saves for one Client. */
export class ConfigPageController {
  /** Shared state published to the section. */
  readonly store: SnapshotStore<ConfigPageState> = createSnapshotStore<ConfigPageState>({ entries: {} })

  /** @param ctx - the plugin context whose `remote.pluginConfig` namespace answers. */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * Bind the section to this controller.
   * @returns the section's injected state source and actions.
   */
  face(): ConfigPageFace {
    return {
      hooks: { config: this.store },
      ensure: (id) => { if (this.store.getSnapshot().entries[id] === undefined) void this.load(id) },
      reload: (id) => { void this.load(id) },
      save: async (id, set, unset) => {
        this.patch(id, { saving: true, saved: false, saveError: undefined })
        const result = await this.ctx.remote.pluginConfig.edit(id, set, [...unset])
        if (!result.ok) {
          this.patch(id, { saving: false, saveError: result.error.message })
          return false
        }
        this.patch(id, { saving: false, saved: true, status: 'ready', view: result.value })
        return true
      },
    }
  }

  private patch(id: string, change: Partial<EntryConfigState>): void {
    const { entries } = this.store.getSnapshot()
    const current: EntryConfigState = entries[id] ?? { status: 'loading', saving: false, saved: false }
    this.store.set({ entries: { ...entries, [id]: { ...current, ...change } } })
  }

  private async load(id: string): Promise<void> {
    this.patch(id, { status: 'loading' })
    const result = await this.ctx.remote.pluginConfig.describe(id)
    if (result.ok) this.patch(id, { status: 'ready', view: result.value })
    else if (result.error.code === 'plugin-config/not-found') this.patch(id, { status: 'missing' })
    else this.patch(id, { status: 'error', error: result.error.message })
  }
}
