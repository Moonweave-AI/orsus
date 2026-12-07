/**
 * Saved view kinds, their typed configuration, and the registry that validates them.
 * The built-in kinds validate here; other packages add kinds through {@link ViewKindRegistry.register}.
 * @module @moonweaveai/cantilune-space/src/view-config
 */

import { z } from 'zod'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'

/** Property definition id of the database, or a `$`-prefixed system field such as `$status`. */
export type PropertyRef = string

/** One sort key of a table view. */
export interface SortSpec {
  readonly property: PropertyRef
  readonly direction: 'asc' | 'desc'
}

/** One filter clause: the property equals one value, or equals any value of a non-empty list. */
export type FilterClause =
  | { readonly property: PropertyRef; readonly equals: string }
  | { readonly property: PropertyRef; readonly in: readonly string[] }

/** Conjunction of clauses; an empty list keeps every row. */
export type FilterSpec = readonly FilterClause[]

/**
 * Test one row against a filter.
 * @param filter - clauses; every clause must hold.
 * @param valueOf - text of the row for a property reference, or an empty string when the row has none.
 * @returns true when the row satisfies every clause. An `in` clause holds when the value is one of its entries.
 */
export function matchesFilter(filter: FilterSpec, valueOf: (property: PropertyRef) => string): boolean {
  return filter.every((clause) => {
    const value = valueOf(clause.property)
    return 'in' in clause ? clause.in.includes(value) : value === clause.equals
  })
}

/** Where a workload view reads each member's capacity. */
export type CapacitySource =
  | { readonly kind: 'fixed'; readonly hoursPerWeek: number }
  | { readonly kind: 'property'; readonly property: PropertyRef }

/** Which members a workload or activity view includes. */
export type MemberFilter =
  | { readonly kind: 'all' }
  | { readonly kind: 'humans' }
  | { readonly kind: 'agents' }
  | { readonly kind: 'selected'; readonly memberIds: readonly string[] }

/** Identifier of an automation run when a form is submitted; resolved by the owner of automations. */
export type AutomationRef = string

/** Audit action name an activity view includes. */
export type ActivityKind = string

/** Configuration of a table view. The flat filter, sort, and group fields of the view record stay authoritative for the table renderer. */
export interface TableViewConfig {
  readonly columns: readonly PropertyRef[]
  readonly sort: readonly SortSpec[]
  readonly filter: FilterSpec
  readonly groupBy?: PropertyRef
}

/** Configuration of a list view. */
export interface ListViewConfig {
  readonly groupBy: PropertyRef
  readonly columns: readonly PropertyRef[]
  readonly expandSubtasks: boolean
  readonly filter: FilterSpec
}

/** Configuration of a board view; `wipLimits` maps a column value to its positive limit. */
export interface BoardViewConfig {
  readonly columnBy: PropertyRef
  readonly swimlaneBy?: PropertyRef
  readonly wipLimits: Readonly<Record<string, number>>
  readonly filter: FilterSpec
}

/** Configuration of a Gantt view; `dependencies` is `'project-graph'` or the relation property carrying them. */
export interface GanttViewConfig {
  readonly start: PropertyRef
  readonly due: PropertyRef
  readonly dependencies: PropertyRef
}

/** Configuration of a calendar view; a date pair spans start to end. */
export interface CalendarViewConfig {
  readonly date: PropertyRef | readonly [PropertyRef, PropertyRef]
  readonly colorBy?: PropertyRef
  readonly includeRituals: boolean
}

/** Configuration of a workload view. */
export interface WorkloadViewConfig {
  readonly capacity: CapacitySource
  readonly window: 'week' | 'month'
  readonly members: MemberFilter
}

/** Configuration of a form view. */
export interface FormViewConfig {
  readonly fields: readonly PropertyRef[]
  readonly submitter: 'members' | 'guests' | 'public-link'
  readonly onSubmit: readonly AutomationRef[]
  /** Principal who bound the selected rules through the verified form settings command. */
  readonly automationBinding?: {
    readonly authorizer: string
    readonly viewId: string
    readonly databasePageId: string
    readonly spaceId: string
  }
}

/** Configuration of an activity view; an empty `actions` list includes every action. */
export interface ActivityViewConfig {
  readonly actions: readonly ActivityKind[]
  readonly actors: MemberFilter
}

/**
 * Typed configuration of every built-in kind that stores one, tagged by the view record's `kind`.
 * The union is merge-extensible: kinds registered by other packages carry {@link ViewConfig} that this union does not describe.
 */
export type SavedViewConfig =
  | ({ readonly kind: 'table' } & TableViewConfig)
  | ({ readonly kind: 'list' } & ListViewConfig)
  | ({ readonly kind: 'board' } & BoardViewConfig)
  | ({ readonly kind: 'gantt' } & GanttViewConfig)
  | ({ readonly kind: 'calendar' } & CalendarViewConfig)
  | ({ readonly kind: 'workload' } & WorkloadViewConfig)
  | ({ readonly kind: 'form' } & FormViewConfig)
  | ({ readonly kind: 'activity' } & ActivityViewConfig)

/** JSON value held by a stored view configuration. */
export type ViewJson = JsonValue

/** Stored configuration object of a view; the view record's `kind` selects the validator. */
export type ViewConfig = { [key: string]: ViewJson }

const propertyRef = z.string().min(1)
const propertyRefs = z.array(propertyRef)
const memberId = z.string().min(1)
const filterSpec: z.ZodType<FilterSpec> = z.array(z.union([
  z.strictObject({ property: propertyRef, equals: z.string() }),
  z.strictObject({ property: propertyRef, in: z.array(z.string()).min(1).max(100) }),
]))
/**
 * Read a filter from stored view configuration.
 * @param value - JSON value stored under a configuration's `filter` key.
 * @returns the filter, or null when the value is not a valid filter.
 */
export function parseFilterSpec(value: unknown): FilterSpec | null {
  const parsed = filterSpec.safeParse(value)
  return parsed.success ? parsed.data : null
}

const sortSpec: z.ZodType<SortSpec> = z.strictObject({ property: propertyRef, direction: z.enum(['asc', 'desc']) })
const memberFilter: z.ZodType<MemberFilter> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('all') }),
  z.strictObject({ kind: z.literal('humans') }),
  z.strictObject({ kind: z.literal('agents') }),
  z.strictObject({ kind: z.literal('selected'), memberIds: z.array(memberId) }),
])
const capacitySource: z.ZodType<CapacitySource> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('fixed'), hoursPerWeek: z.number().positive().max(168) }),
  z.strictObject({ kind: z.literal('property'), property: propertyRef }),
])

const tableConfig: z.ZodType<TableViewConfig> = z.strictObject({
  columns: propertyRefs, sort: z.array(sortSpec), filter: filterSpec, groupBy: z.exactOptional(propertyRef),
})
const listConfig: z.ZodType<ListViewConfig> = z.strictObject({
  groupBy: propertyRef, columns: propertyRefs, expandSubtasks: z.boolean(), filter: filterSpec,
})
const boardConfig: z.ZodType<BoardViewConfig> = z.strictObject({
  columnBy: propertyRef,
  swimlaneBy: z.exactOptional(propertyRef),
  wipLimits: z.record(z.string().min(1), z.number().int().positive()),
  filter: filterSpec,
})
const ganttConfig: z.ZodType<GanttViewConfig> = z.strictObject({ start: propertyRef, due: propertyRef, dependencies: propertyRef })
const calendarConfig: z.ZodType<CalendarViewConfig> = z.strictObject({
  date: z.union([propertyRef, z.tuple([propertyRef, propertyRef])]),
  colorBy: z.exactOptional(propertyRef),
  includeRituals: z.boolean(),
})
const workloadConfig: z.ZodType<WorkloadViewConfig> = z.strictObject({
  capacity: capacitySource, window: z.enum(['week', 'month']), members: memberFilter,
})
const formConfig: z.ZodType<FormViewConfig> = z.strictObject({
  fields: propertyRefs,
  submitter: z.enum(['members', 'guests', 'public-link']),
  onSubmit: z.array(z.string().min(1)),
  automationBinding: z.exactOptional(z.strictObject({
    authorizer: z.string().min(1), viewId: z.string().min(1), databasePageId: z.string().min(1), spaceId: z.string().min(1),
  })),
})
const activityConfig: z.ZodType<ActivityViewConfig> = z.strictObject({
  actions: z.array(z.string().min(1)), actors: memberFilter,
})

/**
 * Validator and property-reference declaration for one view kind.
 * Plugin kinds register one through {@link ViewKindRegistry.register}.
 */
export interface ViewKindSpec {
  /**
   * Check the stored configuration of a view of this kind.
   * @param config - configuration object, or null for a view that keeps only the flat view-record fields.
   * @returns null when valid, otherwise a reason a caller can act on.
   */
  readonly validate: (config: ViewConfig | null) => string | null
  /**
   * Configuration locations that hold property references: `field`, `field.field`, `field[]` (each array item),
   * or `field[].field`. Each location holds a string, or an array of strings. The Host checks that every reference
   * names a property of the view's database or a system field, and renames the references when a database is copied.
   */
  readonly propertyRefPaths?: readonly string[]
  /** Strings at `propertyRefPaths` that are literal choices and not property references. */
  readonly literalRefs?: readonly string[]
}

/** Result of checking a view write against the registry. */
export type ViewKindCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'view/unknown-kind' | 'view/invalid-config'; readonly message: string }
  /** The kind's validator threw; `cause` is the thrown value, and the write was not checked. */
  | { readonly ok: false; readonly code: 'view/validator-failed'; readonly message: string; readonly cause: unknown }

/** Kind spellings accepted at registration; stored kinds are read back without this restriction. */
const KIND_NAME = /^[a-z][a-z0-9-]{0,63}$/

/** Largest serialized stored configuration, in characters. */
export const MAX_VIEW_CONFIG_CHARS = 65_536

/** Kinds stored with only the flat view-record fields; a configuration object is refused. */
export const FLAT_VIEW_KINDS = ['gallery', 'timeline', 'chart', 'dashboard'] as const

/** Kinds the shipped database page renders from the flat view-record fields. */
export const LEGACY_VIEW_KINDS = ['table', 'board', 'calendar', 'list', 'gallery', 'timeline', 'chart', 'form', 'dashboard'] as const

/** One of {@link LEGACY_VIEW_KINDS}. */
export type LegacyViewKind = typeof LEGACY_VIEW_KINDS[number]

/**
 * Narrow a stored kind to those the shipped database page renders.
 * @param kind - stored view kind.
 * @returns true when the kind is in {@link LEGACY_VIEW_KINDS}.
 */
export function isLegacyViewKind(kind: string): kind is LegacyViewKind {
  return (LEGACY_VIEW_KINDS as readonly string[]).includes(kind)
}

function describe(error: z.ZodError): string {
  return error.issues.map(issue => `${issue.path.join('.') || 'config'}: ${issue.message}`).join('; ')
}

function flatKind(): ViewKindSpec {
  return { validate: config => config === null ? null : 'this kind stores only the flat view fields and takes no configuration' }
}

function configuredKind(schema: z.ZodType, required: boolean, propertyRefPaths: readonly string[],
  literalRefs: readonly string[] = []): ViewKindSpec {
  return {
    validate: (config) => {
      if (config === null) return required ? 'this kind requires a configuration' : null
      const parsed = schema.safeParse(config)
      return parsed.success ? null : describe(parsed.error)
    },
    propertyRefPaths,
    literalRefs,
  }
}

function builtInSpecs(): Map<string, ViewKindSpec> {
  const filterPaths = ['filter[].property']
  const specs = new Map<string, ViewKindSpec>()
  for (const kind of FLAT_VIEW_KINDS) specs.set(kind, flatKind())
  specs.set('table', configuredKind(tableConfig, false, ['columns[]', 'sort[].property', 'groupBy', ...filterPaths]))
  specs.set('list', configuredKind(listConfig, false, ['groupBy', 'columns[]', ...filterPaths]))
  specs.set('board', configuredKind(boardConfig, false, ['columnBy', 'swimlaneBy', ...filterPaths]))
  specs.set('calendar', configuredKind(calendarConfig, false, ['date', 'colorBy']))
  specs.set('form', configuredKind(formConfig, false, ['fields[]']))
  specs.set('gantt', configuredKind(ganttConfig, true, ['start', 'due', 'dependencies'], ['project-graph']))
  specs.set('workload', configuredKind(workloadConfig, true, ['capacity.property']))
  specs.set('activity', configuredKind(activityConfig, true, []))
  return specs
}

function isObject(value: ViewJson | undefined): value is { [key: string]: ViewJson } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Replace the property references at one path below an object, leaving everything else untouched.
 * @param value - configuration object.
 * @param path - `field`, `field[]`, or a dotted sequence of them.
 * @param rename - replacement for a property reference string.
 * @returns the object with replaced references; locations that are absent or have another type are kept as they are.
 */
function renameField(value: { [key: string]: ViewJson }, path: string, rename: (ref: string) => string): { [key: string]: ViewJson } {
  const dot = path.indexOf('.')
  const part = dot === -1 ? path : path.slice(0, dot)
  const rest = dot === -1 ? null : path.slice(dot + 1)
  const each = part.endsWith('[]')
  const name = each ? part.slice(0, -2) : part
  const child = value[name]
  if (child === undefined) return value
  if (!each) return { ...value, [name]: renameValue(child, rest, rename) }
  if (!Array.isArray(child)) return value
  return { ...value, [name]: child.map(item => renameValue(item, rest, rename)) }
}

function renameValue(value: ViewJson, rest: string | null, rename: (ref: string) => string): ViewJson {
  if (rest !== null) return isObject(value) ? renameField(value, rest, rename) : value
  if (typeof value === 'string') return rename(value)
  if (Array.isArray(value)) return value.map(item => typeof item === 'string' ? rename(item) : item)
  return value
}

/**
 * Registry of view kinds the Host accepts on write.
 * Built-in kinds are present from construction; other packages add kinds with {@link register}.
 */
export class ViewKindRegistry {
  private readonly specs = builtInSpecs()

  /**
   * Add a view kind. Registration fails loudly when the kind is already provided, so one kind never has two validators.
   * @param kind - lowercase kebab-case kind name, at most 64 characters.
   * @param spec - validator and property-reference locations of the kind.
   * @returns disposer that removes the kind; saved views of the kind stay stored and unchanged.
   */
  register(kind: string, spec: ViewKindSpec): () => void {
    if (!KIND_NAME.test(kind)) throw new Error(`view kind '${kind}' must be lowercase kebab-case of at most 64 characters`)
    if (this.specs.has(kind)) throw new Error(`view kind '${kind}' is already registered`)
    this.specs.set(kind, spec)
    return () => {
      if (this.specs.get(kind) === spec) this.specs.delete(kind)
    }
  }

  /**
   * Whether a validator is registered for the kind.
   * @param kind - stored view kind.
   * @returns true for a built-in or registered kind.
   */
  has(kind: string): boolean {
    return this.specs.has(kind)
  }

  /**
   * Decide whether a view of this kind may be written.
   * @param kind - kind to store.
   * @param config - configuration to store, or null.
   * @param resolves - whether a property reference names a property of the view's database or a system field.
   * @returns acceptance, or a stable refusal code with the reason.
   */
  check(kind: string, config: ViewConfig | null, resolves: (ref: PropertyRef) => boolean): ViewKindCheck {
    const spec = this.specs.get(kind)
    if (spec === undefined) {
      return { ok: false, code: 'view/unknown-kind', message: `view kind '${kind}' has no registered validator` }
    }
    if (config !== null && JSON.stringify(config).length > MAX_VIEW_CONFIG_CHARS) {
      return { ok: false, code: 'view/invalid-config', message: `view kind '${kind}': configuration exceeds ${MAX_VIEW_CONFIG_CHARS} characters` }
    }
    let reason: string | null
    try {
      reason = spec.validate(config)
    } catch (error) {
      return { ok: false, code: 'view/validator-failed', cause: error,
        message: `view kind '${kind}': its validator failed (${error instanceof Error ? error.message : String(error)}); the view was not saved` }
    }
    if (reason !== null) return { ok: false, code: 'view/invalid-config', message: `view kind '${kind}': ${reason}` }
    const missing = config === null ? [] : this.propertyRefs(spec, config).filter(ref => !resolves(ref))
    if (missing.length > 0) {
      return { ok: false, code: 'view/invalid-config', message: `view kind '${kind}': unknown property ${missing.join(', ')}` }
    }
    return { ok: true }
  }

  /**
   * Rename the property references of a stored configuration, as when a database is copied.
   * @param kind - stored kind.
   * @param config - stored configuration, or null.
   * @param rename - new reference for an old one; system fields and unlisted ids should map to themselves.
   * @returns the renamed configuration; a kind without a registered spec keeps its configuration unchanged.
   */
  rename(kind: string, config: ViewConfig | null, rename: (ref: PropertyRef) => PropertyRef): ViewConfig | null {
    const spec = this.specs.get(kind)
    if (config === null || spec?.propertyRefPaths === undefined) return config
    const literals = new Set(spec.literalRefs)
    const renamed = (ref: string): string => literals.has(ref) ? ref : rename(ref)
    let next = config
    for (const path of spec.propertyRefPaths) next = renameField(next, path, renamed)
    return next
  }

  private propertyRefs(spec: ViewKindSpec, config: ViewConfig): string[] {
    const literals = new Set(spec.literalRefs)
    const refs: string[] = []
    for (const path of spec.propertyRefPaths ?? []) {
      renameField(config, path, (ref) => { refs.push(ref); return ref })
    }
    return refs.filter(ref => !literals.has(ref))
  }
}
