/** Declarative Agent capability sets, activation and session binding. */
import { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { isDeepStrictEqual } from 'node:util'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import { bindScopeParent, createScope, scopeOf, scopeParentOf, type Scope, type ScopeKey, type ScopeParentBinding } from '@moonweaveai/orsus-scope'
import { entryListSchema } from '@moonweaveai/cordis-plugin-include'
import { dump } from 'js-yaml'
import type { Agent } from '@moonweaveai/orsus-agent'
// Type-only: the optional `settings` service this registry keeps off the generated pages.
import type {} from '@moonweaveai/orsus-settings'
import type {} from '@moonweaveai/orsus-tools'
import type { AgentPresetDocument, AgentPresetRoster, ManagedAgentPreset } from './types.ts'
import { entryListProblem, type PresetDefinition } from './definition.ts'
import { managedDefinition, managedPresetSchema } from './managed.ts'
import type { AgentPreset, Config } from './preset.ts'
import { agentPresetProjectionDefinition } from './session.ts'
import { auditRows, leakedServices, mountPreset, serviceForMount, type PresetMount } from './mount.ts'
import { activeCompositionModules, definitionComposition, mountedCompositionRows, type AgentPresetComposition, type AgentPresetInspection } from './composition-inventory.ts'

export { agentPresetProjectionDefinition } from './session.ts'
export { entryListProblem, type PresetDefinition } from './definition.ts'
export { auditRows, leakedServices, type PresetMount, type RowAudit } from './mount.ts'
export type { AgentPresetInspection } from './composition-inventory.ts'
export type { AgentPreset, Config } from './preset.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    agentPresets: AgentPresetRegistry
  }
}

interface Generation {
  scope: Scope
  key: ScopeKey
  mount: PresetMount
  users: number
  retired: boolean
  readonly lockSelection: boolean
  /** The declaration this revision was composed from; an overlay wraps its rows. */
  readonly source: Definition
  /** The revision an overlay generation wraps; it holds one use of it until collected. */
  base?: Generation
}
interface Definition {
  config: PresetDefinition
  context: Context
  instructions?: string
  ready: Promise<void>
  generation?: Generation
  /** Mount failure; unset while a tree is mounted, whose rows {@link AgentPresetRegistry.diagnostic} re-audits on read. */
  broken?: string
}
interface Binding {
  parent: ScopeParentBinding
  generation: Generation
}

/** Rows added around an Agent's preset rows, with the services they publish isolated for that Agent alone. */
export interface PresetOverlay {
  /** Service names isolated in the Agent's realm; the overlay rows publish them and the Agent's tool rows consume them. */
  readonly isolate: readonly string[]
  /** Plugin rows mounted ahead of the preset rows in the same isolated realm. */
  readonly rows: PresetDefinition['plugins']
}

/** Layer that `overlay` uses when its caller names none; the environment binding owns it. */
export const DEFAULT_OVERLAY_LAYER = 'default'

/**
 * Join the overlays of every layer into the one overlay a composition mounts.
 * @param layers - overlays by layer in first-set order.
 * @returns rows of every layer in that order and the union of their isolated service names.
 */
function mergeLayers(layers: ReadonlyMap<string, PresetOverlay>): PresetOverlay {
  const overlays = [...layers.values()]
  return {
    isolate: [...new Set(overlays.flatMap(overlay => overlay.isolate))],
    rows: overlays.flatMap(overlay => overlay.rows),
  }
}

/** Registry of YAML-declared presets and the revisions live Agents retain. */
export class AgentPresetRegistry extends TypertRemoteService {
  static inject = ['loader', 'sessionProjections']
  static Config = z.object({
    default: z.string().required(),
    selectedDefault: z.string().volatile(),
    managedPresets: managedPresetSchema,
  })
  private readonly owner: Context
  private readonly definitions = new Map<string, Definition>()
  private readonly generations = new Map<ScopeKey, Generation>()
  private readonly bindings = new WeakMap<ScopeKey, Binding>()
  private readonly overlays = new WeakMap<ScopeKey, Map<string, PresetOverlay>>()
  private readonly switches = new Map<string, Promise<unknown>>()
  private readonly managed = new Map<string, { preset: ManagedAgentPreset; dispose: () => Promise<void> }>()
  private managedSnapshot: readonly ManagedAgentPreset[] | undefined
  private refreshingManaged: Promise<void> | undefined

  constructor(ctx: Context, public config: Config) {
    super(ctx, 'agentPresets')
    this.owner = ctx
    ctx.sessionProjections.register(agentPresetProjectionDefinition)
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'agent-preset/selected') ctx.emit('agent-preset/selected', session.id, event.data.agentPreset)
    })
  }

  /** Default preset for a subsequently created session. */
  get defaultId(): string { return this.config.selectedDefault.get() ?? this.config.default }

  /** Register and eagerly load a definition; activation failure remains visible in the roster.
   * @param definition Parsed configuration supplied by the declaring plugin.
   * @returns Definition disposer after activation or its diagnostic settles; the declaring plugin owns it.
   */
  async register(definition: PresetDefinition): Promise<() => Promise<void>> {
    return this.registerDefinition(definition, this.ctx)
  }

  private async registerDefinition(definition: PresetDefinition, context: Context, instructions?: string): Promise<() => Promise<void>> {
    if (!definition.id.trim()) throw new Error('Preset id must not be empty')
    if (this.definitions.has(definition.id)) throw new Error(`Duplicate agent preset: ${definition.id}`)
    const record: Definition = {
      config: definition, context, ready: Promise.resolve(),
      ...(instructions === undefined ? {} : { instructions }),
    }
    this.definitions.set(definition.id, record)
    let disposed = false
    const unregister = async (): Promise<void> => {
      if (disposed) return
      disposed = true
      this.definitions.delete(definition.id)
      await record.ready
      if (record.generation !== undefined) {
        record.generation.retired = true
        await this.collect(record.generation)
      }
    }
    record.ready = this.activate(record)
    await record.ready
    return unregister
  }

  private async refreshManaged(): Promise<void> {
    while (this.managedSnapshot !== this.config.managedPresets.get()) {
      await (this.refreshingManaged ??= this.applyManaged(this.config.managedPresets.get())
        .finally(() => { this.refreshingManaged = undefined }))
    }
  }

  private async applyManaged(snapshot: readonly ManagedAgentPreset[]): Promise<void> {
    const next = new Map(snapshot.map(preset => [preset.id, preset]))
    for (const [id, current] of this.managed) {
      if (isDeepStrictEqual(current.preset, next.get(id))) continue
      await current.dispose()
      this.managed.delete(id)
    }
    for (const [id, preset] of next) {
      if (this.definitions.has(id)) continue
      const dispose = await this.registerDefinition(managedDefinition(preset), this.owner, preset.instructions)
      this.managed.set(id, { preset, dispose })
    }
    this.managedSnapshot = snapshot
  }

  private async activate(record: Definition): Promise<void> {
    const key = {}
    const scope = createScope(this.owner, key)
    try {
      const problem = entryListProblem(record.config.plugins)
      if (problem !== undefined) throw new Error(problem)
      const context = scope.ctx.extend({ baseUrl: record.context.baseUrl })
      const instructions = record.instructions
      if (instructions) context.inject(['systemPrompt'], (child) => {
        child.effect(() => child.systemPrompt.section({ name: 'managed-agent-preset:instructions', text: instructions,
          order: child.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'), interpolate: false }))
      })
      const mount = await mountPreset(context, record.config.id, record.config.plugins)
      const generation: Generation = {
        scope, key, mount, users: 0, retired: false, lockSelection: record.config.lockSelection === true, source: record,
      }
      context.effect(() => {
        this.generations.set(key, generation)
        return () => { this.generations.delete(key) }
      }, 'agent-preset.mount')
      record.generation = generation
    } catch (error) {
      record.broken = (error as Error).message
      this.owner.logger.warn(`agent preset ${record.config.id}: ${record.broken}`)
      await scope.dispose()
    }
  }

  /**
   * Current activation diagnostic of a definition.
   *
   * A mount failure is final. A mounted tree is re-audited on every read: a
   * row waiting for a Host service activates by itself once that provider
   * finishes, so the audit waits for the Host Loader tree to settle before
   * reporting the row as unusable. Callers therefore must not run inside a
   * Host row's own activation, which the settlement would wait on.
   * @param record - the definition to audit.
   * @returns one line per unusable row, or undefined when the definition is usable.
   */
  private async diagnostic(record: Definition): Promise<string | undefined> {
    await record.ready
    if (record.generation === undefined) return record.broken
    const tree = record.generation.mount.tree
    let audit = await auditRows(tree)
    if (audit.pending.length > 0) {
      await this.owner.loader.await()
      audit = await auditRows(tree)
    }
    const lines = [...audit.failed, ...audit.pending]
    return lines.length === 0 ? undefined : lines.join('\n')
  }

  private async collect(generation: Generation): Promise<void> {
    if (!generation.retired || generation.users !== 0) return
    this.generations.delete(generation.key)
    await generation.scope.dispose()
    const { base } = generation
    if (base !== undefined) {
      base.users--
      await this.collect(base)
    }
  }

  private generationFor(ctx: Context): Generation | undefined {
    const key = scopeOf(ctx)
    const parent = key === undefined ? undefined : scopeParentOf(key)
    return parent === undefined ? undefined : this.generations.get(parent)
  }

  /** Inspect retained revisions, or the exact revision an Agent joined.
   * @param ctx - optional Agent context; omission includes all retained revisions.
   * @returns detached module references and isolation diagnostics; no match returns an empty list.
   */
  inspectCompositions(ctx?: Context): AgentPresetInspection[] {
    const joined = ctx === undefined ? undefined : this.generationFor(ctx)
    const generations = ctx === undefined ? [...this.generations.values()] : joined === undefined ? [] : [joined]
    return generations.map(({ mount }) => ({
      id: mount.presetId,
      modules: activeCompositionModules(mount.tree),
      leakedServices: leakedServices(this.owner, mount.fiber),
    }))
  }

  /** Read every declared preset, including activation failures.
   * @returns Display metadata and loading diagnostics.
   */
  async list(): Promise<AgentPreset[]> {
    await this.refreshManaged()
    const rows = await Promise.all([...this.definitions.values()]
      .filter(record => this.managed.get(record.config.id)?.preset.archived !== true).map(async (record) => {
        const broken = await this.diagnostic(record)
        return {
          id: record.config.id,
          ...(record.config.name === undefined ? {} : { name: record.config.name }),
          ...(record.config.description === undefined ? {} : { description: record.config.description }),
          ...(record.config.order === undefined ? {} : { order: record.config.order }),
          ...(broken === undefined ? {} : { broken }),
        }
      }))
    return rows.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.id.localeCompare(b.id))
  }

  /** Read the selection roster.
   * @returns Current presets, each marked when it is the default.
   */
  @Remote('list')
  async remoteExportList(): Promise<AgentPresetRoster> {
    const defaultId = this.defaultId
    const presets = (await this.list()).filter(row => this.definitions.get(row.id)?.config.listed !== false || row.id === defaultId)
    const selectionLockedIds = [...this.definitions.keys()].filter(id => this.isSelectionLocked(id))
    return { presets: presets.map(row => ({ ...row, isDefault: row.id === defaultId })),
      ...(selectionLockedIds.length > 0 ? { selectionLockedIds } : {}) }
  }

  /** Check whether blank Sessions using a declared preset must retain it.
   * @param id - The current Session preset identity.
   * @returns Whether this declaration fixes the selection before the first turn.
   */
  isSelectionLocked(id: string): boolean {
    return this.definitions.get(id)?.config.lockSelection === true
  }

  /** Resolve an identity without starting an Agent.
   * @param id Explicit preset or the current default.
   * @returns Current metadata, including failure when activation failed.
   */
  async resolve(id?: string): Promise<AgentPreset> {
    await this.refreshManaged()
    const wanted = id ?? this.defaultId
    const record = this.definitions.get(wanted)
    if (record === undefined) throw new RemoteError('agent-preset/not-found', `Unknown agent preset: ${wanted}`,
      { agentPreset: wanted, available: [...this.definitions.keys()] })
    const broken = await this.diagnostic(record)
    return { id: wanted, ...(broken === undefined ? {} : { broken }) }
  }

  /** Read one declaration's child plugin list as YAML, for viewing only.
   * @param agentPreset Preset identity.
   * @returns The declared composition beside its published metadata.
   */
  @Remote('read')
  async readDocument(agentPreset: string): Promise<AgentPresetDocument> {
    await this.refreshManaged()
    const record = this.definitions.get(agentPreset)
    if (record === undefined) {
      return Promise.reject(new RemoteError('agent-preset/not-found', `Unknown agent preset: ${agentPreset}`,
        { agentPreset, available: [...this.definitions.keys()] }))
    }
    const { id, name, description, plugins } = record.config
    // The Loader's own dialect, so `!!js` conditions read as declared rather than as expression objects.
    const content = dump(plugins, { schema: entryListSchema, noRefs: true, lineWidth: -1 })
    return Promise.resolve({
      agentPreset: id, content, ...(name === undefined ? {} : { name }), ...(description === undefined ? {} : { description }),
    })
  }

  private async retain(id?: string): Promise<Generation> {
    await this.refreshManaged()
    const wanted = id ?? this.defaultId
    while (true) {
      const record = this.definitions.get(wanted)
      if (record === undefined) throw new RemoteError('agent-preset/not-found', `Unknown agent preset: ${wanted}`,
        { agentPreset: wanted, available: [...this.definitions.keys()] })
      const broken = await this.diagnostic(record)
      if (this.definitions.get(wanted) !== record) continue
      const generation = record.generation
      if (broken !== undefined || generation === undefined) {
        const reason = broken as string
        throw new RemoteError('agent-preset/invalid', reason, { agentPreset: wanted, reason })
      }
      generation.users++
      return generation
    }
  }

  private async bind(ctx: Context, requested: Generation): Promise<void> {
    const key = scopeOf(ctx)
    if (key === undefined) throw new Error('Agent preset binding requires a scoped context')
    const layers = this.overlays.get(key)
    const generation = layers === undefined || layers.size === 0 ? requested : await this.overlaid(requested, mergeLayers(layers))
    const binding = this.bindings.get(key)
    if (binding?.generation === generation) return
    try {
      if (binding !== undefined) {
        binding.parent.rebind(generation.key)
        const old = binding.generation
        generation.users++
        binding.generation = generation
        old.users--
        await this.collect(old)
      } else this.join(ctx, key, generation)
    } finally {
      await this.collect(generation)
    }
  }

  /**
   * Compose `base` again with an overlay group around its rows.
   * @param base - the revision whose declaration supplies the Agent's own rows.
   * @param overlay - rows and isolated services of this Agent.
   * @returns an unretained-by-anyone generation that holds one use of `base`; the caller binds it.
   */
  private async overlaid(base: Generation, overlay: PresetOverlay): Promise<Generation> {
    const parent = base.base ?? base
    const { source } = parent
    const group = { name: 'cordis:group', group: true, isolate: Object.fromEntries(overlay.isolate.map(name => [name, true as const])),
      config: [...overlay.rows, ...source.config.plugins] }
    const record: Definition = { config: { ...source.config, plugins: [group] }, context: source.context,
      ready: Promise.resolve(), ...source.instructions === undefined ? {} : { instructions: source.instructions } }
    record.ready = this.activate(record)
    const problem = await this.diagnostic(record)
    const mounted = record.generation
    if (mounted === undefined) {
      // A failed activation always records the failure that `diagnostic` returns.
      const reason = problem as string
      throw new RemoteError('agent-preset/invalid', reason, { agentPreset: source.config.id, reason })
    }
    mounted.retired = true
    if (problem !== undefined) {
      await this.collect(mounted)
      throw new RemoteError('agent-preset/invalid', problem, { agentPreset: source.config.id, reason: problem })
    }
    mounted.base = parent
    parent.users++
    return mounted
  }

  private join(ctx: Context, key: ScopeKey, generation: Generation): void {
    const binding = { parent: bindScopeParent(key, generation.key), generation }
    generation.users++
    this.bindings.set(key, binding)
    ctx.effect(() => async () => {
      this.bindings.delete(key)
      binding.generation.users--
      await this.collect(binding.generation)
    }, 'agent-preset.binding')
  }

  /** Bind an unpublished Agent to the current preset revision.
   * @param ctx Agent context from its setup callback.
   * @param id Requested preset, or the default.
   * @returns Bound preset identity.
   */
  async mount(ctx: Context, id?: string): Promise<AgentPreset> {
    const generation = await this.retain(id)
    try {
      await this.bind(ctx, generation)
      return { id: generation.mount.presetId }
    } finally {
      generation.users--
      await this.collect(generation)
    }
  }

  /** Bind an Agent to an isolated selection from a declared preset's plugin rows.
   * @param ctx - Agent context that owns the selection.
   * @param id - Preset supplying vetted module names and configuration.
   * @param allowed - Enabled modules within the declared composition. A group isolating `compaction` is always kept.
   * @returns Bound preset identity.
   */
  async mountSelection(ctx: Context, id: string, allowed: readonly string[]): Promise<AgentPreset> {
    await this.refreshManaged()
    const source = this.definitions.get(id)
    if (!source) throw new RemoteError('agent-preset/not-found', `Unknown agent preset: ${id}`, { agentPreset: id, available: [...this.definitions.keys()] })
    const modules = new Set(allowed)
    const select = (rows: PresetDefinition['plugins']): PresetDefinition['plugins'] => rows.flatMap((row) => {
      if (row.group === true && Array.isArray(row.config)) {
        // A selection chooses capabilities; the rows that keep the history inside the model's window stay.
        if (row.isolate?.['compaction'] !== undefined) return [row]
        const children = select(row.config)
        return children.length ? [{ ...row, config: children }] : []
      }
      return modules.has(row.name) ? [row] : []
    })
    const record: Definition = { config: { ...source.config, plugins: select(source.config.plugins) }, context: source.context,
      ready: Promise.resolve(), ...source.instructions === undefined ? {} : { instructions: source.instructions } }
    record.ready = this.activate(record)
    const problem = await this.diagnostic(record)
    const generation = record.generation
    if (!generation) {
      const reason = problem ?? 'Cannot compose the selected plugins.'
      throw new RemoteError('agent-preset/invalid', reason, { agentPreset: id, reason })
    }
    generation.retired = true
    try {
      if (problem !== undefined) throw new RemoteError('agent-preset/invalid', problem, { agentPreset: id, reason: problem })
      await this.bind(ctx, generation)
      return { id }
    } finally { await this.collect(generation) }
  }

  /**
   * Wrap the rows of an Agent's composition with isolated service rows, or restore the unwrapped composition.
   * The overlay stays with the Agent: a later {@link AgentPresetRegistry.mount} or
   * {@link AgentPresetRegistry.mountSelection} composes its rows inside it, until the overlay is cleared. Tools the
   * Agent's preset rows register shadow the global ones and resolve the overlay's services; tools the preset does not
   * declare keep using the services of the Host.
   * @param ctx - Agent context with a mounted preset.
   * @param overlay - rows and isolated service names, or undefined to drop the Agent's overlay of this layer.
   * @param layer - independent owner of the overlay. Layers compose in the order they were first set, each layer's rows
   *   ahead of the next layer's, so one owner's overlay never replaces another's. Defaults to {@link DEFAULT_OVERLAY_LAYER}.
   * @throws RemoteError `agent-preset/invalid` when the overlay rows do not mount; the previous composition stays.
   * @throws Error when the Agent has no preset composition.
   */
  async overlay(ctx: Context, overlay: PresetOverlay | undefined, layer: string = DEFAULT_OVERLAY_LAYER): Promise<void> {
    const key = scopeOf(ctx)
    const current = this.generationFor(ctx)
    if (key === undefined || current === undefined) throw new Error('Agent overlay requires a mounted preset composition')
    const layers = this.overlays.get(key) ?? new Map<string, PresetOverlay>()
    this.overlays.set(key, layers)
    const previous = layers.get(layer)
    if (isDeepStrictEqual(previous, overlay)) return
    const restore = (): void => {
      if (previous === undefined) layers.delete(layer)
      else layers.set(layer, previous)
    }
    if (overlay === undefined) layers.delete(layer)
    else layers.set(layer, overlay)
    const base = current.base ?? current
    base.users++
    try {
      await this.bind(ctx, base)
    } catch (error) {
      restore()
      throw error
    } finally {
      base.users--
      await this.collect(base)
    }
    try { this.owner.emit('tools/change') }
    catch (error) { this.owner.logger.warn(`Preset tools observer: ${String(error)}`) }
  }

  /** Join a child to the exact revision retained by its parent.
   * @param ctx Child Agent context.
   * @param parent Parent Agent context.
   * @returns Inherited preset id, or undefined in a preset-free composition.
   */
  composeFrom(ctx: Context, parent: Context): string | undefined {
    const generation = this.generationFor(parent)
    if (generation === undefined) {
      if (parent.get('agentPresets')?.composedPreset(parent) !== undefined) {
        throw new Error('Parent preset revision is unavailable')
      }
      return undefined
    }
    // A child has no existing binding, so this path has no asynchronous cleanup.
    const key = scopeOf(ctx)
    if (key === undefined) throw new Error('Child preset binding requires a scope')
    if (this.bindings.has(key)) throw new Error('Child already joined a preset')
    this.join(ctx, key, generation)
    return generation.mount.presetId
  }

  /** Read the preset a live Agent uses.
   * @param ctx Agent context.
   * @returns Its preset id, if bound.
   */
  composedPreset(ctx: Context): string | undefined { return this.generationFor(ctx)?.mount.presetId }

  /** Read a service supplied inside an Agent's isolated preset group.
   * @param agent Agent whose composition is queried.
   * @param name Cordis service name.
   * @returns The service, or undefined.
   */
  serviceFor<K extends string & keyof Context>(agent: { ctx: Context }, name: K): Context[K] | undefined {
    const mount = this.generationFor(agent.ctx)?.mount
    return mount === undefined ? undefined : serviceForMount(this.owner, mount, name)
  }

  /** Rebind a blank Agent; the caller owns the blank-session check.
   * @param ctx Agent context.
   * @param id Requested preset.
   * @returns The bound identity.
   */
  async recompose(ctx: Context, id: string): Promise<AgentPreset> {
    const preset = await this.mount(ctx, id)
    try { this.owner.emit('tools/change') }
    catch (error) { this.owner.logger.warn(`Preset tools observer: ${String(error)}`) }
    return preset
  }

  /** Select a preset before a session starts its first turn. A Session whose
   * log records the preset and whose Agent runs its current revision keeps its
   * composition; nothing is logged or announced.
   * @param agent Target Agent.
   * @param agentPreset Requested identity.
   * @returns Committed preset identity.
   */
  @Remote('select')
  async select(agent: Agent, agentPreset: string): Promise<string> {
    const turn = (this.switches.get(agent.id) ?? Promise.resolve()).then(async () => {
      const boundary = this.owner.sessionProjections.stateOf(agent.session, 'turnBoundary')
      if (boundary !== undefined && (boundary.openTurnStartSeq !== null || boundary.lastTurn > 0)) {
        throw new RemoteError('agent-preset/locked', 'This session has already started', { sessionId: agent.id, agentPreset })
      }
      const bound = this.generationFor(agent.ctx)
      const selected = this.owner.sessionProjections.stateOf(agent.session, 'agentPreset')
      if ((bound?.lockSelection === true && bound.mount.presetId !== agentPreset)
        || (typeof selected === 'string' && selected !== agentPreset && this.isSelectionLocked(selected))) {
        throw new RemoteError('agent-preset/locked', 'This session uses a dedicated preset', { sessionId: agent.id, agentPreset })
      }
      const current = this.definitions.get(agentPreset)?.generation
      if (current !== undefined && bound === current && selected === agentPreset) return agentPreset
      const preset = await this.recompose(agent.ctx, agentPreset)
      agent.session.append('agent-preset/selected', { agentPreset: preset.id })
      return preset.id
    })
    const guard = turn.catch(() => undefined)
    this.switches.set(agent.id, guard)
    try { return await turn } finally {
      if (this.switches.get(agent.id) === guard) this.switches.delete(agent.id)
    }
  }

  /** Read current registrations for cold transcript presentation.
   * @param id Preset identity or the default.
   * @returns A revision lease; dispose it after the scoped read completes.
   */
  async acquireScope(id?: string): Promise<{ key: ScopeKey } & AsyncDisposable> {
    const generation = await this.retain(id)
    let disposed = false
    return { key: generation.key, [Symbol.asyncDispose]: async () => {
      if (disposed) return
      disposed = true
      generation.users--
      await this.collect(generation)
    } }
  }

  /** Read plugin rows without creating an Agent.
   * @returns Current declaration metadata and activation states.
   */
  async compositionInventory(): Promise<AgentPresetComposition[]> {
    await this.refreshManaged()
    return Promise.all([...this.definitions.values()].map(async (record) => {
      const { id, name, description } = record.config
      const broken = await this.diagnostic(record)
      const read = definitionComposition(record.config.plugins, () => { throw new Error('Inactive definition') })
      return { id, ...(name === undefined ? {} : { name }), ...(description === undefined ? {} : { description }),
        isDefault: id === this.defaultId,
        ...(broken === undefined ? {} : { broken }),
        rows: record.generation === undefined ? ('rows' in read ? read.rows : []) : mountedCompositionRows(record.generation.mount.tree) }
    }))
  }
}
export default AgentPresetRegistry
