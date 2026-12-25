/** Profile-owned configuration edits, serialized with Loader hot reload. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Context, FiberState, Service, resolveConfig } from '@moonweaveai/cordis'
import { entryListSchema, type PatchOptions } from '@moonweaveai/cordis-plugin-include'
import yaml from 'js-yaml'
import type { Entry, EntryOptions } from '@moonweaveai/cordis-plugin-loader'
import type {} from '@moonweaveai/orsus-hmr'
import {
  composeEntries,
  loadOptionalPatches,
  loadProfileDirectory,
  normalizeLegacyPackageName,
  normalizeLegacyPatchNames,
  readProfilePatches,
  reconcileProfilePatches,
} from '@moonweaveai/orsus-app-boot'
import { withFileLock, writeFileAtomic } from '@moonweaveai/orsus-atomic-write'
import { isMap, isSeq, parseDocument, Scalar, visit, type YAMLSeq } from 'yaml'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Persistent edits to the active profile's plugin configuration. */
    configEditor: ConfigEditor
  }
}

function flatten(rows: EntryOptions[]): EntryOptions[] {
  return rows.flatMap(row => [row, ...row.group && Array.isArray(row.config) ? flatten(row.config as EntryOptions[]) : []])
}

/** A row the profile adds to the composition, as it appears under `insert` in the profile patch. */
export interface ProfileRow {
  /** Unique entry id across the whole composition. */
  id: string
  /** Module name the row loads. */
  name: string
  /** Raw plugin config; omitted for a plugin without config. */
  config?: Record<string, unknown>
}

/** What a form needs to edit one entry and to tell which values the profile cannot change. */
export interface EntryDescription {
  entry: Entry
  /** `schema.toJSON()` of the plugin's `Config`, or undefined for a plugin without one. */
  schema: unknown
  /** Config the layers beneath the profile give the entry. */
  inherited: Record<string, unknown>
  /** Config the profile patch sets, empty without an override. */
  override: Record<string, unknown>
  /** Config the entry runs with, after the home patch and command-line overlays. */
  effective: Record<string, unknown>
  /** Top-level keys whose effective value differs from the profile's own layer, so a home patch or overlay wins. */
  overriddenByHigherLayer: string[]
  /** The profile patch inserted this row, so {@link ConfigEditor.removeEntry} can remove it. */
  profileOwned: boolean
}

/** Persist complete raw configs and apply them through the normal Loader path. */
export class ConfigEditor extends Service {
  static inject = ['loader', 'profileContext']

  constructor(private readonly ownerContext: Context) {
    super(ownerContext, 'configEditor')
  }

  /** The profile patch edited by this service. */
  get documentPath(): string { return this.ownerContext.profileContext.patchPath }

  /** Addressable profile rows; nested Includes have independent configuration ownership.
   * @returns Active entries with unique profile patch ids.
   */
  entries(): Entry[] {
    const candidates = [...this.ownerContext.loader.entries()].filter(entry => entry.parent.tree.ctx.fiber.entry?.id === 'include')
    const counts = new Map<string, number>()
    for (const entry of candidates) counts.set(entry.options.id, (counts.get(entry.options.id) ?? 0) + 1)
    return candidates.filter(entry => counts.get(entry.options.id) === 1)
  }

  /**
   * Inspect just the profile patch for rows it inserted, excluding inherited overrides.
   * @returns Independent set of ids owned by the current on-disk profile.
   */
  profileOwnedEntryIds(): ReadonlySet<string> {
    const patches = loadOptionalPatches('orsus', this.documentPath) ?? []
    return new Set(patches.flatMap(row => row.insert?.map(entry => entry.id) ?? []))
  }

  /** Read inherited and explicit profile values for the active entries.
   * @returns Detached layer values alongside their Loader entries.
   */
  configuration(): Array<{ entry: Entry; inherited: Record<string, unknown>; override: Record<string, unknown> }> {
    const profile = this.ownerContext.profileContext
    const loaded = loadProfileDirectory('orsus', profile.dir, profile.installAnchor)
    const entries = this.entries()
    // An own config key can replace inherited config even when its value is undefined.
    const overridden = new Set(loaded.patches.filter(patch => patch.insert === undefined && Object.hasOwn(patch, 'config')).map(patch => patch.id))
    const composed = new Map<string, EntryOptions>()
    if (entries.some(entry => !overridden.has(entry.options.id))) {
      for (const row of flatten(composeEntries([...loaded.layers.map(layer => layer.patches), loaded.patches]))) {
        if (!composed.has(row.id)) composed.set(row.id, row)
      }
    }
    return entries.map(entry => ({
      entry,
      inherited: overridden.has(entry.options.id)
        ? this.inherited(entry, loaded)
        : structuredClone((composed.get(entry.options.id)?.config ?? {}) as Record<string, unknown>),
      override: structuredClone((loaded.patches.findLast(
        row => row.id === entry.options.id && row.config !== undefined,
      )?.config ?? {}) as Record<string, unknown>),
    }))
  }

  /**
   * Describe one active entry for a configuration form.
   * @param entry - an entry from {@link entries}.
   * @returns the schema, the layers and the keys a higher layer overrides.
   */
  describe(entry: Entry): EntryDescription {
    const profile = this.ownerContext.profileContext
    const loaded = loadProfileDirectory('orsus', profile.dir, profile.installAnchor)
    const inherited = this.inherited(entry, loaded)
    const override = structuredClone((loaded.patches.findLast(
      row => row.id === entry.options.id && row.config !== undefined,
    )?.config ?? {}) as Record<string, unknown>)
    const hasOverride = loaded.patches.some(row => row.id === entry.options.id && row.insert === undefined && Object.hasOwn(row, 'config'))
    const profileLayer = hasOverride ? override : inherited
    const effective = structuredClone((flatten(composeEntries([readProfilePatches('orsus', profile, loaded)]))
      .find(row => row.id === entry.options.id)?.config ?? {}) as Record<string, unknown>)
    const keys = new Set([...Object.keys(profileLayer), ...Object.keys(effective)])
    const schema: unknown = (entry.fiber?.runtime?.Config as { toJSON?: () => unknown } | undefined)?.toJSON?.()
    return {
      entry, schema, inherited, override, effective,
      overriddenByHigherLayer: [...keys].filter(key => !isDeepStrictEqual(profileLayer[key], effective[key])).sort(),
      profileOwned: loaded.patches.some(row => row.insert?.some(inserted => inserted.id === entry.options.id) === true),
    }
  }

  /**
   * Add a row to the profile and start it, such as one more MCP server entry. The row is inserted at the end of the
   * top-level composition; a failed start removes it again.
   * @param row - the new row; its id must not exist anywhere in the composition.
   * @returns fulfillment after Loader reconciliation completes.
   * @throws {Error} when the id is already taken or the plugin fails to start with the config.
   */
  async addEntry(row: ProfileRow): Promise<void> {
    await this.mutatePatch(row.id, (document, patches) => {
      if (flatten(composeEntries([readProfilePatches('orsus', this.ownerContext.profileContext)])).some(existing => existing.id === row.id)
        || patches.some(patch => patch.insert?.some(inserted => inserted.id === row.id) === true)) {
        throw new Error(`Entry id "${row.id}" is already in the composition`)
      }
      document.add(document.createNode({ insert: [row] }))
    })
  }

  /**
   * Remove a row the profile added with {@link addEntry} and stop it. Rows from bundles are not removable here; turn
   * them off through plugin management.
   * @param id - the profile-inserted row's id.
   * @returns fulfillment after Loader reconciliation completes.
   * @throws {Error} when the profile patch inserted no such row.
   */
  async removeEntry(id: string): Promise<void> {
    await this.mutatePatch(id, (document, _patches, items) => {
      let found = false
      for (let index = items.items.length - 1; index >= 0; index--) {
        const inserted: unknown = document.getIn([index, 'insert'])
        if (!isSeq(inserted)) continue
        for (let position = inserted.items.length - 1; position >= 0; position--) {
          if (document.getIn([index, 'insert', position, 'id']) !== id) continue
          inserted.delete(position)
          found = true
        }
        if (inserted.items.length === 0) document.delete(index)
      }
      if (!found) throw new Error(`The profile patch inserted no entry "${id}"`)
    })
  }

  /** Edit the profile patch document, apply it through the Loader, and restore the file when applying fails. */
  private async mutatePatch(
    id: string, change: (document: ReturnType<typeof parseDocument>, patches: PatchOptions[], seq: YAMLSeq) => void,
  ): Promise<void> {
    const run = async (): Promise<void> => {
      const path = this.documentPath
      const profile = this.ownerContext.profileContext
      await withFileLock(join(profile.dir, 'package.json'), async () => {
        const beforePatches = readProfilePatches('orsus', profile)
        await reconcileProfilePatches(this.ownerContext.root, beforePatches, 'orsus')
        const { before, document, seq } = await this.readPatchDocument(path)
        change(document, yaml.load(before, { schema: entryListSchema }) as PatchOptions[], seq)
        const loaded = loadProfileDirectory('orsus', profile.dir, profile.installAnchor)
        const patches = readProfilePatches('orsus', profile, {
          ...loaded,
          patches: normalizeLegacyPatchNames(yaml.load(String(document), { schema: entryListSchema }) as PatchOptions[]),
        })
        await this.writeAndReconcile(path, before, document, beforePatches, patches, id)
      })
    }
    await this.runExclusive(run)
  }

  private async readPatchDocument(path: string): Promise<{ before: string; document: ReturnType<typeof parseDocument>; seq: YAMLSeq }> {
    let before: string
    try { before = await readFile(path, 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      before = '[]\n'
    }
    const document = parseDocument(before, {
      customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }],
    })
    if (document.errors[0] !== undefined) throw document.errors[0]
    if (!isSeq(document.contents)) throw new Error('Profile patch must be a YAML sequence')
    document.contents.flow = false
    return { before, document, seq: document.contents }
  }

  private async writeAndReconcile(
    path: string,
    before: string,
    document: ReturnType<typeof parseDocument>,
    beforePatches: PatchOptions[],
    patches: PatchOptions[],
    id: string,
  ): Promise<void> {
    await writeFileAtomic(path, String(document), { mode: 0o600 })
    try {
      await reconcileProfilePatches(this.ownerContext.root, patches, 'orsus', [id])
    } catch (error) {
      await writeFileAtomic(path, before, { mode: 0o600 })
      await reconcileProfilePatches(this.ownerContext.root, beforePatches, 'orsus')
      throw error
    }
  }

  private async runExclusive(run: () => Promise<void>): Promise<void> {
    const hmr = this.ownerContext.get('hmr')
    await (hmr === undefined ? run() : hmr.runExclusive(run))
  }

  private inherited(entry: Entry, loaded: ReturnType<typeof loadProfileDirectory>): Record<string, unknown> {
    const patches = loaded.patches.map((patch) => {
      if (patch.id !== entry.options.id || patch.insert !== undefined) return patch
      const rest = { ...patch }; Reflect.deleteProperty(rest, 'config')
      return rest
    })
    const row = flatten(composeEntries([...loaded.layers.map(layer => layer.patches), patches])).find(row => row.id === entry.options.id)
    return structuredClone((row?.config ?? {}) as Record<string, unknown>)
  }

  /** Validate, persist, and reconcile a plugin's next config; ordinary fields keep normal lifecycle rules.
   * @param entry Current Loader entry, also used to detect replacement during the write.
   * @param change Derive a raw config from the current entry and its inherited layer.
   * @returns Fulfillment after Loader reconciliation completes.
   */
  async edit(
    entry: Entry,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void> {
    const run = async (): Promise<void> => {
      const path = this.documentPath
      await withFileLock(join(this.ownerContext.profileContext.dir, 'package.json'), async () => {
        if (!this.entries().includes(entry) || entry.fiber === undefined) throw new Error('Configuration entry is no longer available')
        const beforePatches = readProfilePatches('orsus', this.ownerContext.profileContext)
        await reconcileProfilePatches(this.ownerContext.root, beforePatches, 'orsus')
        if (!this.entries().includes(entry)) throw new Error('Configuration entry changed during reload')
        const current = structuredClone((entry.options.config ?? {}) as Record<string, unknown>)
        const inherited = this.inherited(entry, loadProfileDirectory('orsus', this.ownerContext.profileContext.dir, this.ownerContext.profileContext.installAnchor))
        const next = change(current, inherited)
        const fiber = entry.fiber
        if (fiber.state !== FiberState.ACTIVE) throw new Error('Configuration plugin is no longer active')
        const resolved: unknown = fiber.ctx.waterfall(fiber, 'internal/config', next, () => next)
        resolveConfig(fiber.runtime as NonNullable<typeof fiber.runtime>, resolved)
        const { before, document, seq } = await this.readPatchDocument(path)
        const index = seq.items.findLastIndex((item, idx) => {
          if (!isMap(item) || document.getIn([idx, 'id']) !== entry.options.id || item.has('insert')) return false
          if (!item.has('name')) return true
          const declaredName: unknown = document.getIn([idx, 'name'])
          return typeof declaredName === 'string' && normalizeLegacyPackageName(declaredName) === entry.options.name
        })
        if (isDeepStrictEqual(next, inherited)) {
          for (let index = seq.items.length - 1; index >= 0; index--) {
            const row = seq.items[index]
            if (!isMap(row) || document.getIn([index, 'id']) !== entry.options.id || row.has('insert')) continue
            row.delete('config')
            if (row.items.length === Number(row.has('id')) + Number(row.has('name'))) document.delete(index)
          }
        } else if (index < 0) document.add(document.createNode({ id: entry.options.id, name: entry.options.name, config: next }))
        else {
          if (typeof document.getIn([index, 'name']) === 'string' && document.getIn([index, 'name']) !== entry.options.name) {
            document.setIn([index, 'name'], entry.options.name)
          }
          document.setIn([index, 'config'], document.createNode(next))
        }
        visit(document, { Map(_key, node) {
          if (node.items.length !== 1 || typeof node.get('__jsExpr') !== 'string') return
          const expression = new Scalar(node.get('__jsExpr'))
          expression.tag = 'tag:yaml.org,2002:js'
          return expression
        } })
        const profile = this.ownerContext.profileContext
        const loaded = loadProfileDirectory('orsus', profile.dir, profile.installAnchor)
        const patches = readProfilePatches('orsus', profile, {
          ...loaded,
          patches: normalizeLegacyPatchNames(yaml.load(String(document), { schema: entryListSchema }) as PatchOptions[]),
        })
        const effective = flatten(composeEntries([patches])).find(row => row.id === entry.options.id)
        if (!isDeepStrictEqual(effective?.config ?? {}, next)) {
          throw Object.assign(
            new Error(`Configuration for "${entry.options.id}" is overridden by a home patch or command-line overlay`),
            { code: 'CONFIG_OVERRIDDEN' },
          )
        }
        await this.writeAndReconcile(path, before, document, beforePatches, patches, entry.options.id)
      })
    }
    await this.runExclusive(run)
  }
}

export default ConfigEditor
