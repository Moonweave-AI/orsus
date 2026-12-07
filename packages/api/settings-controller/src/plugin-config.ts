/**
 * Host owner of the `pluginConfig` Remote namespace: the schema-driven configuration page of a profile entry,
 * with the layers it comes from and the keys a higher layer overrides. Owner session only.
 *
 * @module @moonweaveai/cantilune-api-settings-controller/src/plugin-config.ts
 */

import { Context } from '@moonweaveai/cordis'
import type { ConfigEditor, EntryDescription } from '@moonweaveai/cantilune-config-editor'
import { redactSecrets } from '@moonweaveai/cantilune-settings'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/cantilune-typert-protocol'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type z from '@moonweaveai/schemastery'
import { requireOwner } from './owner.ts'
import type { PluginConfigEntryView, PluginConfigView } from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host owner of the `pluginConfig` Remote namespace. */
    pluginConfigController: PluginConfigController
  }
}

type LoadedEntry = ReturnType<ConfigEditor['entries']>[number]

function liveSchema(entry: LoadedEntry): z<never> | undefined {
  return entry.fiber?.runtime?.Config as z<never> | undefined
}

/**
 * Host service backing the generated `ctx.remote.pluginConfig` namespace. Values leave through the schema's
 * `role('secret')` redaction, so a secret field crosses in the write direction only; the page learns whether one is set.
 */
export class PluginConfigController extends TypertRemoteService {
  /** @param ctx - Host context where the configuration editor may be mounted. */
  constructor(ctx: Context) {
    super(ctx, 'pluginConfigController', { namespace: 'pluginConfig' })
  }

  /**
   * List the profile entries whose configuration a page can edit.
   * @returns active entries with a unique profile id, in load order.
   * @throws RemoteError when the caller is not the owner or the configuration editor is absent.
   */
  @Remote
  list(): PluginConfigEntryView[] {
    this.owner()
    return this.editor().entries().map(entry => ({
      id: entry.options.id, name: entry.options.name, hasSchema: liveSchema(entry) !== undefined,
    }))
  }

  /**
   * Describe one entry for the configuration form.
   * @param id - profile entry id from {@link list}.
   * @returns the schema, the inherited, override and effective layers, and the keys a higher layer overrides.
   * @throws RemoteError `plugin-config/not-found` when no active entry has that id.
   */
  @Remote
  describe(id: string): PluginConfigView {
    this.owner()
    return this.view(this.entry(id))
  }

  /**
   * Edit top-level keys of one entry's configuration and apply them through the Loader.
   * @param id - profile entry id from {@link list}.
   * @param set - keys to give a new value; a secret field is written here and never read back.
   * @param unset - keys to return to the layer beneath the profile.
   * @returns the entry as {@link describe} shows it after the edit.
   * @throws RemoteError `plugin-config/rejected` when the schema refuses the result, a home patch or overlay
   *   overrides it, or the plugin fails to restart with it; the profile then stays as it was.
   */
  @Remote
  async edit(id: string, set: Record<string, JsonValue>, unset: string[]): Promise<PluginConfigView> {
    this.owner()
    const entry = this.entry(id)
    try {
      await this.editor().edit(entry, (current, inherited) => {
        const next = { ...current, ...set }
        for (const key of unset) {
          if (Object.hasOwn(inherited, key)) next[key] = inherited[key]
          else Reflect.deleteProperty(next, key)
        }
        return next
      })
    } catch (error: unknown) {
      throw new RemoteError('plugin-config/rejected', error instanceof Error ? error.message : String(error), { id }, { cause: error })
    }
    return this.view(this.entry(id))
  }

  private owner(): void {
    requireOwner(this.ctx, 'plugin-config/forbidden', 'Plugin configuration is edited from the owner session.')
  }

  private editor(): NonNullable<Context['configEditor']> {
    const editor = this.ctx.get('configEditor')
    if (editor === undefined) {
      throw new RemoteError('gateway/internal', 'configuration editor is absent: mount @moonweaveai/cantilune-config-editor in the profile composition', {})
    }
    return editor
  }

  private entry(id: string): LoadedEntry {
    const entry = this.editor().entries().find(candidate => candidate.options.id === id)
    if (entry === undefined) throw new RemoteError('plugin-config/not-found', `No active configuration entry "${id}".`, { id })
    return entry
  }

  private view(entry: LoadedEntry): PluginConfigView {
    const description: EntryDescription = this.editor().describe(entry)
    const schema = liveSchema(entry)
    const layer = (value: Record<string, unknown>): { value: Record<string, JsonValue>; secrets: { path: string[]; set: boolean }[] } => {
      if (schema === undefined) return { value: value as Record<string, JsonValue>, secrets: [] }
      const redacted = redactSecrets(schema, value)
      return { value: redacted.value as Record<string, JsonValue>, secrets: redacted.secrets }
    }
    const effective = layer(description.effective)
    return {
      id: entry.options.id,
      name: entry.options.name,
      ...description.schema === undefined ? {} : { schema: description.schema as JsonValue },
      inherited: layer(description.inherited).value,
      override: layer(description.override).value,
      effective: effective.value,
      overriddenByHigherLayer: description.overriddenByHigherLayer,
      secrets: effective.secrets,
      profileOwned: description.profileOwned,
    }
  }
}

export default PluginConfigController
