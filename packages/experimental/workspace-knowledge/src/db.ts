/* oxlint-disable typescript/no-non-null-assertion -- Each assertion follows a lookup already validated. */
/* oxlint-disable @stylistic/max-len -- Action definitions stay compact for readability. */
/**
 * Database doc rows, views, and schema actions on the `doc` kind: `createDbRow`, `updateDbRow`, `deleteDbRows`,
 * `duplicateDbRow`, `saveDbViews`, and `importDbCsv`.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/db
 */

import { randomUUID } from 'node:crypto'
import {
  EntityId, WorkspaceActionInvalid,
  type ActionDefinition, type EntityPatch, type InferObject, type SchemaKit, type SemanticField,
  type WorkspaceActor, type WorkspaceDomainService,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import { fitAgentRows } from './db-agent-columns.ts'
import { DEFAULT_DB_SCHEMA } from './db-columns.ts'
import { guard, requireAction, spaceActorId, type KnowledgePorts } from './ports.ts'
import {
  DB_CHART_AGGREGATIONS, DB_CHART_TYPES, DB_FILTER_OPS, DB_PROP_TYPES, DB_ROW_RISKS, DB_ROW_STATUSES, DB_VIEW_KINDS,
  DOC_STATUSES,
  type DbCellValue, type DbChartConfigRecord, type DbPropertyRecord, type DbRowRecord, type DbRowTemplateRecord,
  type DbViewFilterGroupRecord, type DbViewFilterRecord, type DbViewFilterValue, type DbViewRecord, type DbViewSortRecord,
  type DocDbRow, type DocMetaRow, type DocTrashRow,
} from './schema.ts'

const DOC_KIND = 'doc'

type Page = NonNullable<ReturnType<KnowledgePorts['space']['getPage']>>

/** Default views created for a database doc that has not saved custom views yet. */
export const DEFAULT_DB_VIEWS: readonly DbViewRecord[] = [
  { id: 'v-table', name: 'Table', kind: 'table' },
  { id: 'v-board', name: 'Board', kind: 'board' },
  { id: 'v-gallery', name: 'Gallery', kind: 'gallery' },
  { id: 'v-calendar', name: 'Calendar', kind: 'calendar' },
]

/** Projected database payload embedded on `DocEntity.db`. */
export interface DocDbPayload {
  readonly views: readonly DbViewRecord[]
  readonly schema: readonly DbPropertyRecord[]
  readonly rows: readonly DbRowRecord[]
  readonly templates?: readonly DbRowTemplateRecord[] | undefined
}

/** Snapshot of page lifecycle fields captured before mutating or trashing pages. */
export interface PageLifecycleSnapshot {
  readonly lifecycle: Page['lifecycle']
  readonly parentId: Page['parentId']
  readonly previousParentId: Page['previousParentId']
  readonly trashedAt: Page['trashedAt']
  readonly updatedAt: Page['updatedAt']
}

/**
 * Capture the lifecycle fields needed to roll back a page trash or untrash operation.
 * @param page - ledger page snapshot prior to mutation.
 * @returns lifecycle and parent-link fields.
 */
export function capturePageLifecycleSnapshot(page: Page): PageLifecycleSnapshot {
  return {
    lifecycle: page.lifecycle,
    parentId: page.parentId,
    previousParentId: page.previousParentId,
    trashedAt: page.trashedAt,
    updatedAt: page.updatedAt,
  }
}

function readLatestDb(stored: DocDbRow | undefined): DocDbPayload {
  return stored !== undefined
    ? { views: stored.views, schema: stored.schema, rows: stored.rows, ...(stored.templates === undefined ? {} : { templates: stored.templates }) }
    : { views: [...DEFAULT_DB_VIEWS], schema: [...DEFAULT_DB_SCHEMA], rows: [] }
}

type JsonVal = string | number | boolean | null | JsonVal[] | { [key: string]: JsonVal }
type JsonRecord = { [key: string]: JsonVal }

function cloneDbValues(values: DbRowRecord['values']): Record<string, DbCellValue> | undefined {
  if (values === undefined) return undefined
  const out: Record<string, DbCellValue> = {}
  for (const [key, val] of Object.entries(values)) {
    out[key] = Array.isArray(val) ? [...val] : val
  }
  return Object.keys(out).length === 0 ? undefined : out
}

function mergeDbValues(
  existing: DbRowRecord['values'],
  patch: Readonly<Record<string, DbCellValue | null>> | undefined,
): Record<string, DbCellValue> | undefined {
  if (patch === undefined) return cloneDbValues(existing)
  const next: Record<string, DbCellValue> = { ...(cloneDbValues(existing) ?? {}) }
  for (const [key, val] of Object.entries(patch)) {
    if (val === null) Reflect.deleteProperty(next, key)
    else next[key] = Array.isArray(val) ? [...val] : val
  }
  return Object.keys(next).length === 0 ? undefined : next
}

function cleanChartConfig(config: DbChartConfigRecord | undefined): DbChartConfigRecord | undefined {
  if (config === undefined) return undefined
  const out: DbChartConfigRecord = {
    ...(config.type === undefined ? {} : { type: config.type }),
    ...(config.xProperty === undefined ? {} : { xProperty: config.xProperty }),
    ...(config.yProperty === undefined ? {} : { yProperty: config.yProperty }),
    ...(config.groupProperty === undefined ? {} : { groupProperty: config.groupProperty }),
    ...(config.aggregation === undefined ? {} : { aggregation: config.aggregation }),
    ...(config.showLegend === undefined ? {} : { showLegend: config.showLegend }),
    ...(config.showValues === undefined ? {} : { showValues: config.showValues }),
  }
  return Object.keys(out).length === 0 ? undefined : out
}

function cleanViewFilter(filter: DbViewFilterRecord): DbViewFilterRecord {
  return {
    property: filter.property,
    op: filter.op,
    ...(filter.value === undefined ? {} : { value: Array.isArray(filter.value) ? [...filter.value] : filter.value }),
  }
}

function cleanViewSort(sort: DbViewSortRecord): DbViewSortRecord {
  return { property: sort.property, dir: sort.dir }
}

function cleanViewFilterGroup(group: DbViewFilterGroupRecord): DbViewFilterGroupRecord {
  return {
    logic: group.logic,
    filters: group.filters.map(cleanViewFilter),
  }
}

function cleanDbView(view: DbViewRecord): DbViewRecord {
  const chartConfig = cleanChartConfig(view.chartConfig)
  const colWidths = view.colWidths === undefined ? undefined : Object.fromEntries(Object.entries(view.colWidths).filter(([, w]) => typeof w === 'number' && Number.isFinite(w)))
  const colCalcs = view.colCalcs === undefined ? undefined : { ...view.colCalcs }
  const filterGroups = view.filterGroups === undefined ? undefined : view.filterGroups.map(cleanViewFilterGroup)
  return {
    id: view.id,
    name: view.name,
    kind: view.kind,
    ...(view.filters === undefined ? {} : { filters: view.filters.map(cleanViewFilter) }),
    ...(view.filterLogic === undefined ? {} : { filterLogic: view.filterLogic }),
    ...(filterGroups === undefined || filterGroups.length === 0 ? {} : { filterGroups }),
    ...(view.sorts === undefined ? {} : { sorts: view.sorts.map(cleanViewSort) }),
    ...(view.groupBy === undefined ? {} : { groupBy: view.groupBy }),
    ...(view.hiddenProperties === undefined ? {} : { hiddenProperties: [...view.hiddenProperties] }),
    ...(chartConfig === undefined ? {} : { chartConfig }),
    ...(colWidths === undefined || Object.keys(colWidths).length === 0 ? {} : { colWidths }),
    ...(colCalcs === undefined || Object.keys(colCalcs).length === 0 ? {} : { colCalcs }),
  }
}

function toJsonDbView(view: DbViewRecord): JsonRecord {
  const cleaned = cleanDbView(view)
  const out: JsonRecord = { id: cleaned.id, name: cleaned.name, kind: cleaned.kind }
  if (cleaned.filters !== undefined) {
    out['filters'] = cleaned.filters.map((filter): JsonRecord => ({
      property: filter.property,
      op: filter.op,
      ...(filter.value === undefined ? {} : { value: Array.isArray(filter.value) ? [...filter.value] : filter.value }),
    }))
  }
  if (cleaned.filterLogic !== undefined) out['filterLogic'] = cleaned.filterLogic
  if (cleaned.filterGroups !== undefined) {
    out['filterGroups'] = cleaned.filterGroups.map((group): JsonRecord => ({
      logic: group.logic,
      filters: group.filters.map((filter): JsonRecord => ({
        property: filter.property,
        op: filter.op,
        ...(filter.value === undefined ? {} : { value: Array.isArray(filter.value) ? [...filter.value] : filter.value }),
      })),
    }))
  }
  if (cleaned.sorts !== undefined) {
    out['sorts'] = cleaned.sorts.map((sort): JsonRecord => ({ property: sort.property, dir: sort.dir }))
  }
  if (cleaned.groupBy !== undefined) out['groupBy'] = cleaned.groupBy
  if (cleaned.hiddenProperties !== undefined) out['hiddenProperties'] = [...cleaned.hiddenProperties]
  if (cleaned.chartConfig !== undefined) {
    const chart: JsonRecord = {}
    if (cleaned.chartConfig.type !== undefined) chart['type'] = cleaned.chartConfig.type
    if (cleaned.chartConfig.xProperty !== undefined) chart['xProperty'] = cleaned.chartConfig.xProperty
    if (cleaned.chartConfig.yProperty !== undefined) chart['yProperty'] = cleaned.chartConfig.yProperty
    if (cleaned.chartConfig.groupProperty !== undefined) chart['groupProperty'] = cleaned.chartConfig.groupProperty
    if (cleaned.chartConfig.aggregation !== undefined) chart['aggregation'] = cleaned.chartConfig.aggregation
    if (cleaned.chartConfig.showLegend !== undefined) chart['showLegend'] = cleaned.chartConfig.showLegend
    if (cleaned.chartConfig.showValues !== undefined) chart['showValues'] = cleaned.chartConfig.showValues
    out['chartConfig'] = chart
  }
  if (cleaned.colWidths !== undefined) out['colWidths'] = { ...cleaned.colWidths }
  if (cleaned.colCalcs !== undefined) out['colCalcs'] = { ...cleaned.colCalcs }
  return out
}

function cleanSchemaCol(col: DbPropertyRecord): DbPropertyRecord {
  const optionColors = col.optionColors === undefined ? undefined : Object.fromEntries(
    Object.entries(col.optionColors).filter(([k, v]) => k.trim() !== '' && typeof v === 'string' && v.trim() !== ''),
  )
  return {
    id: col.id,
    name: col.name,
    type: col.type,
    show: col.show,
    ...(col.locked === undefined ? {} : { locked: col.locked }),
    ...(col.options === undefined ? {} : { options: [...col.options] }),
    ...(optionColors === undefined || Object.keys(optionColors).length === 0 ? {} : { optionColors }),
    ...(col.format === undefined ? {} : { format: col.format }),
  }
}

function toJsonSchemaCol(col: DbPropertyRecord): JsonRecord {
  const cleaned = cleanSchemaCol(col)
  const out: JsonRecord = { id: cleaned.id, name: cleaned.name, type: cleaned.type, show: cleaned.show }
  if (cleaned.locked !== undefined) out['locked'] = cleaned.locked
  if (cleaned.options !== undefined) out['options'] = cleaned.options
  if (cleaned.optionColors !== undefined) out['optionColors'] = { ...cleaned.optionColors }
  if (cleaned.format !== undefined) out['format'] = cleaned.format
  return out
}

function cleanRowTemplate(tpl: DbRowTemplateRecord): DbRowTemplateRecord {
  const values = cloneDbValues(tpl.values)
  return {
    id: tpl.id,
    name: tpl.name,
    title: tpl.title,
    ...(tpl.icon === undefined ? {} : { icon: tpl.icon }),
    ...(tpl.body === undefined ? {} : { body: tpl.body }),
    ...(values === undefined ? {} : { values }),
  }
}

function toJsonRowTemplate(tpl: DbRowTemplateRecord): JsonRecord {
  const cleaned = cleanRowTemplate(tpl)
  const out: JsonRecord = { id: cleaned.id, name: cleaned.name, title: cleaned.title }
  if (cleaned.icon !== undefined) out['icon'] = cleaned.icon
  if (cleaned.body !== undefined) out['body'] = cleaned.body
  if (cleaned.values !== undefined) {
    const vals: JsonRecord = {}
    for (const [k, v] of Object.entries(cleaned.values)) {
      vals[k] = Array.isArray(v) ? [...v] : v
    }
    out['values'] = vals
  }
  return out
}

function nextUniqueRowSeq(rows: readonly DbRowRecord[]): number {
  let max = 0
  for (const r of rows) {
    const v = r.uid ?? r.values?.['__uid']
    if (typeof v === 'number' && Number.isFinite(v) && v > max) max = v
  }
  return Math.max(max + 1, rows.length + 1)
}

type OptionalRowField = 'note' | 'task' | 'hue' | 'cover' | 'icon' | 'rowPageId' | 'createdAt' | 'createdBy' | 'editedAt' | 'editedBy' | 'uid'

/** The row fields that are stored only when present, plus the custom cell values. */
function optionalRowFields(
  row: { readonly [K in OptionalRowField]?: DbRowRecord[K] | undefined },
  values: DbRowRecord['values'] | undefined,
): { [K in OptionalRowField | 'values']?: NonNullable<DbRowRecord[K]> } {
  return {
    ...(row.note === undefined ? {} : { note: row.note }),
    ...(row.task === undefined ? {} : { task: row.task }),
    ...(row.hue === undefined ? {} : { hue: row.hue }),
    ...(row.cover === undefined ? {} : { cover: row.cover }),
    ...(row.icon === undefined ? {} : { icon: row.icon }),
    ...(row.rowPageId === undefined ? {} : { rowPageId: row.rowPageId }),
    ...(row.createdAt === undefined ? {} : { createdAt: row.createdAt }),
    ...(row.createdBy === undefined ? {} : { createdBy: row.createdBy }),
    ...(row.editedAt === undefined ? {} : { editedAt: row.editedAt }),
    ...(row.editedBy === undefined ? {} : { editedBy: row.editedBy }),
    ...(row.uid === undefined ? {} : { uid: row.uid }),
    ...(values === undefined ? {} : { values }),
  }
}

function toJsonDbRow(row: DbRowRecord): JsonRecord {
  const values = cloneDbValues(row.values)
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    owner: row.owner,
    date: row.date,
    ...(row.endDate === undefined ? {} : { endDate: row.endDate }),
    area: [...row.area],
    risk: row.risk,
    ...optionalRowFields(row, values),
  }
}

function normalizeDocStatusToDb(status: NonNullable<DocMetaRow['status']>): DbRowRecord['status'] {
  switch (status) {
    case 'draft':
    case 'todo':
      return 'todo'
    case 'active':
    case 'progress':
      return 'progress'
    case 'archived':
    case 'done':
      return 'done'
  }
}

function isDocStatus(status: DbRowRecord['status']): status is 'todo' | 'progress' | 'done' {
  return status === 'todo' || status === 'progress' || status === 'done'
}

/** Mode describing how database rows referencing one or more Space pages should be synchronized. */
export type DbRowSyncAction =
  | {
    readonly kind: 'patch'
    readonly title?: string
    readonly icon?: string | null
    readonly status?: DocMetaRow['status'] | null
    readonly owner?: string | null
    readonly cover?: string | null
  }
  | { readonly kind: 'touch' }
  | { readonly kind: 'remove' }

/**
 * Serialize a live-projected database payload as a plain JSON object without `undefined` fields for `WorkspaceEntity` projection.
 * @param ports - Host services.
 * @param pageId - Database doc id.
 * @returns JSON-safe `{ views, schema, rows }`.
 */
export function readDocDbJson(ports: KnowledgePorts, pageId: string): JsonRecord {
  const payload = readDocDb(ports, pageId)
  return {
    views: payload.views.map(toJsonDbView),
    schema: payload.schema.map(toJsonSchemaCol),
    rows: payload.rows.map(toJsonDbRow),
    ...(payload.templates === undefined || payload.templates.length === 0
      ? {}
      : { templates: payload.templates.map(toJsonRowTemplate) }),
  }
}

/**
 * Read the raw persisted database payload of a database doc without live linked-page projection,
 * falling back to default views and schema.
 * @param ports - Host services.
 * @param pageId - Database doc id.
 * @returns stored views, schema, and rows including rows whose linked page is currently trashed.
 */
export function readStoredDocDb(ports: KnowledgePorts, pageId: string): DocDbPayload {
  const stored = ports.domain.table('doc_db').get(pageId)
  if (stored !== undefined) {
    return {
      views: stored.views,
      schema: stored.schema,
      rows: stored.rows,
      ...(stored.templates === undefined ? {} : { templates: stored.templates }),
    }
  }
  return { views: [...DEFAULT_DB_VIEWS], schema: [...DEFAULT_DB_SCHEMA], rows: [] }
}

function projectRowWithLinkedPage(ports: KnowledgePorts, row: DbRowRecord, linked: Page): DbRowRecord {
  const meta = ports.domain.table('doc_meta').get(linked.id)
  const nextIcon = linked.icon ?? row.icon
  const nextCover = meta?.cover ?? row.cover
  const nextOwner = meta?.owner ?? row.owner
  const nextStatus = meta?.status !== undefined && row.status !== 'review' && row.status !== 'blocked'
    ? normalizeDocStatusToDb(meta.status)
    : row.status
  const { icon: _prevIcon, cover: _prevCover, ...restRow } = row
  return {
    ...restRow,
    title: linked.title,
    status: nextStatus,
    owner: nextOwner,
    rowPageId: linked.id,
    ...(nextIcon === undefined ? {} : { icon: nextIcon }),
    ...(nextCover === undefined ? {} : { cover: nextCover }),
  }
}

/**
 * True when `dbPageId` refers to a live (non-purged) database document in `spaceId`.
 * @param ports - Host services.
 * @param spaceId - Owning Space id.
 * @param dbPageId - Database doc page id.
 * @returns true when the page exists, belongs to `spaceId`, is not purged, and has role `'database'`.
 */
export function isLiveDbDoc(ports: KnowledgePorts, spaceId: string, dbPageId: string): boolean {
  const dbPage = ports.space.getPage(dbPageId)
  return dbPage !== undefined
    && dbPage.spaceId === spaceId
    && dbPage.lifecycle !== 'purged'
    && dbPage.organizationRole === 'database'
}

function allClaimedRowPageIdsInSpace(ports: KnowledgePorts, spaceId: string): Set<string> {
  const claimed = new Set<string>()
  for (const [, stored] of ports.domain.table('doc_db').entries()) {
    if (stored.spaceId !== spaceId || !isLiveDbDoc(ports, spaceId, stored.pageId)) continue
    for (const row of stored.rows) {
      if (row.rowPageId !== undefined) claimed.add(row.rowPageId)
    }
  }
  for (const [, trash] of ports.domain.table('doc_trash').entries()) {
    if (trash.spaceId !== spaceId || trash.detachedRow === undefined) continue
    claimed.add(trash.pageId)
  }
  return claimed
}

interface InFlightChildGuard {
  readonly dbPageId: string
  readonly allowedChildIds: ReadonlySet<string>
}

const inFlightGuardsByDomain = new WeakMap<KnowledgePorts['domain'], InFlightChildGuard[]>()

function enterInFlightDbChildGuard(ports: KnowledgePorts, spaceId: string, dbPageId: string): () => void {
  const allowedChildIds = new Set(
    ports.space.listPages(spaceId)
      .filter(page => page.parentId === dbPageId)
      .map(page => page.id),
  )
  let list = inFlightGuardsByDomain.get(ports.domain)
  if (list === undefined) {
    list = []
    inFlightGuardsByDomain.set(ports.domain, list)
  }
  const entry: InFlightChildGuard = { dbPageId, allowedChildIds }
  list.push(entry)
  let released = false
  return () => {
    if (released) return
    released = true
    const current = inFlightGuardsByDomain.get(ports.domain)
    if (current === undefined) return
    const idx = current.indexOf(entry)
    if (idx >= 0) current.splice(idx, 1)
    if (current.length === 0) inFlightGuardsByDomain.delete(ports.domain)
  }
}

function isBlockedByInFlightGuard(ports: KnowledgePorts, dbPageId: string, pageId: string): boolean {
  const list = inFlightGuardsByDomain.get(ports.domain)
  if (list === undefined) return false
  for (const guardEntry of list) {
    if (guardEntry.dbPageId === dbPageId && !guardEntry.allowedChildIds.has(pageId)) return true
  }
  return false
}

/**
 * Exclude children created during `fn` under `dbPageId` from exact-title orphan matching and ledger reconciliation
 * until `fn` persists their owning row link or rolls back the newly created page.
 * @param ports - Host services.
 * @param spaceId - Space containing `dbPageId`.
 * @param dbPageId - Database doc id receiving a new child page.
 * @param fn - Creation and row-linking operation.
 * @returns whatever `fn` returns.
 */
export async function withInFlightDbChildGuard<T>(
  ports: KnowledgePorts,
  spaceId: string,
  dbPageId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const release = enterInFlightDbChildGuard(ports, spaceId, dbPageId)
  try {
    return await fn()
  } finally {
    release()
  }
}

function unclaimedActiveChildren(
  ports: KnowledgePorts,
  dbPage: Page | undefined,
  rows: readonly DbRowRecord[],
  unlinkedPageIds?: readonly string[],
): Page[] {
  if (dbPage === undefined) return []
  const claimed = allClaimedRowPageIdsInSpace(ports, dbPage.spaceId)
  for (const row of rows) {
    if (row.rowPageId !== undefined) claimed.add(row.rowPageId)
  }
  const unlinked = new Set(unlinkedPageIds ?? [])
  return ports.space.listPages(dbPage.spaceId)
    .filter(page =>
      page.parentId === dbPage.id
      && page.lifecycle === 'active'
      && !claimed.has(page.id)
      && !unlinked.has(page.id)
      && !isBlockedByInFlightGuard(ports, dbPage.id, page.id))
    .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt) || left.id.localeCompare(right.id))
}

function resolveRowLinkByIndex(
  ports: KnowledgePorts,
  dbPage: Page,
  rows: readonly DbRowRecord[],
  unlinkedPageIds?: readonly string[],
): Map<number, string> {
  const orphanChildren = unclaimedActiveChildren(ports, dbPage, rows, unlinkedPageIds)
  const links = new Map<number, string>()
  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx]!
    if (row.rowPageId !== undefined) continue
    const matched = takeMatchingChild(orphanChildren, row.title)
    if (matched !== undefined) links.set(idx, matched.id)
  }
  return links
}

/**
 * Snapshot projected `rowPageId` bindings for rows that lack a persisted `rowPageId` before a ledger mutation alters
 * the child page's title or lifecycle.
 * @param ports - Host services.
 * @param spaceId - Space containing the databases and target pages.
 * @param pageIds - Target child page ids about to be renamed, re-iconed, or trashed.
 * @returns map from database doc id to row index and resolved child page id.
 */
export function captureProjectedLinksForPages(
  ports: KnowledgePorts,
  spaceId: string,
  pageIds: readonly string[],
): Map<string, Map<number, string>> {
  const targetSet = new Set(pageIds)
  const captured = new Map<string, Map<number, string>>()
  if (targetSet.size === 0) return captured
  for (const [, stored] of ports.domain.table('doc_db').entries()) {
    if (stored.spaceId !== spaceId || !isLiveDbDoc(ports, spaceId, stored.pageId)) continue
    const dbPage = ports.space.getPage(stored.pageId)!
    const resolved = resolveRowLinkByIndex(ports, dbPage, stored.rows, stored.unlinkedPageIds)
    for (const [idx, linkedId] of resolved) {
      if (!targetSet.has(linkedId)) continue
      let perDb = captured.get(stored.pageId)
      if (perDb === undefined) {
        perDb = new Map()
        captured.set(stored.pageId, perDb)
      }
      perDb.set(idx, linkedId)
    }
  }
  return captured
}

/**
 * Persist projected `rowPageId` bindings captured by {@link captureProjectedLinksForPages} into `doc_db` before
 * mutating the Space ledger so synchronous `space/changed` and `domain.watch` observers never observe a transient
 * title transfer, detached row, or phantom visible row.
 * @param ports - Host services.
 * @param spaceId - Space containing the databases and target pages.
 * @param preResolvedLinks - Map from database doc id to row index and resolved child page id.
 * @returns rollback function that restores prior `doc_db` records when the following Space mutation throws.
 */
export async function persistProjectedLinksForPages(
  ports: KnowledgePorts,
  spaceId: string,
  preResolvedLinks: ReadonlyMap<string, ReadonlyMap<number, string>>,
): Promise<() => Promise<void>> {
  if (preResolvedLinks.size === 0) return async () => {}
  const priorRecords = new Map<string, DocDbRow>()
  const updates: DbUpdate[] = []
  for (const [dbPageId, linksByIndex] of preResolvedLinks) {
    if (linksByIndex.size === 0) continue
    const stored = ports.domain.table('doc_db').get(dbPageId)
    if (stored === undefined || stored.spaceId !== spaceId || !isLiveDbDoc(ports, spaceId, dbPageId)) continue
    const dbPage = ports.space.getPage(dbPageId)
    if (dbPage === undefined) continue
    let changedCount = 0
    const nextRows = stored.rows.map((row, idx) => {
      if (row.rowPageId !== undefined) return row
      const linkedId = linksByIndex.get(idx)
      if (linkedId === undefined) return row
      changedCount += 1
      return { ...row, rowPageId: linkedId }
    })
    if (changedCount === 0) continue
    priorRecords.set(dbPageId, structuredClone(stored))
    const rev = nextDbRev(ports, dbPage, nextRows)
    updates.push({
      record: { ...stored, rows: nextRows, rev },
      patch: dbPatch(dbPageId, rev),
    })
  }
  if (updates.length === 0) return async () => {}
  await commitDbUpdates(ports, updates)
  return async () => {
    await ports.domain.transaction((tx) => {
      for (const [dbPageId, prior] of priorRecords) {
        tx.table('doc_db').put(dbPageId, prior)
      }
    })
  }
}

function takeMatchingChild(children: Page[], title: string): Page | undefined {
  if (children.length === 0) return undefined
  const trimmed = title.trim()
  if (trimmed === '') return undefined
  const exactIdx = children.findIndex(child => child.title.trim() === trimmed)
  if (exactIdx < 0) return undefined
  return children.splice(exactIdx, 1)[0]
}

/**
 * Read the live-projected database payload of a database doc, omitting rows whose linked page is trashed
 * or purged and overlaying live page title, icon, and compatible metadata. Rows without a persisted
 * `rowPageId` match unclaimed active child pages of the database so legacy rows stay synchronized.
 * @param ports - Host services.
 * @param pageId - Database doc id.
 * @returns views, schema, and live-projected rows.
 */
export function readDocDb(ports: KnowledgePorts, pageId: string): DocDbPayload {
  const stored = ports.domain.table('doc_db').get(pageId)
  const payload: DocDbPayload = stored !== undefined
    ? { views: stored.views, schema: stored.schema, rows: stored.rows, ...(stored.templates === undefined ? {} : { templates: stored.templates }) }
    : { views: [...DEFAULT_DB_VIEWS], schema: [...DEFAULT_DB_SCHEMA], rows: [] as DbRowRecord[] }
  const dbPage = ports.space.getPage(pageId)
  const orphanChildren = unclaimedActiveChildren(ports, dbPage, payload.rows, stored?.unlinkedPageIds)
  const rows: DbRowRecord[] = []
  for (const row of payload.rows) {
    if (row.rowPageId === undefined) {
      const matched = takeMatchingChild(orphanChildren, row.title)
      rows.push(matched === undefined ? row : projectRowWithLinkedPage(ports, row, matched))
      continue
    }
    const linked = ports.space.getPage(row.rowPageId)
    if (linked === undefined || (dbPage !== undefined && linked.spaceId !== dbPage.spaceId)) {
      rows.push(row)
      continue
    }
    if (linked.lifecycle !== 'active') continue
    rows.push(projectRowWithLinkedPage(ports, row, linked))
  }
  return {
    views: payload.views,
    schema: payload.schema,
    rows,
    ...(payload.templates === undefined ? {} : { templates: payload.templates }),
  }
}

function ownDbDoc(ports: KnowledgePorts, id: string, actor: WorkspaceActor): Page {
  const page = ports.space.getPage(id)
  if (page === undefined || page.spaceId !== actor.spaceId || page.lifecycle === 'purged' || page.organizationRole !== 'database') {
    throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
  }
  requireAction(ports, id, actor, 'write')
  return page
}

/**
 * The Space pages that back the rows of a database doc, with their stored doc metadata.
 * @param ports - Host services.
 * @param page - the database doc page.
 * @param db - the stored database of `page`.
 * @returns the backing pages in row order, skipping rows without a page or whose page lives in another Space.
 */
export function linkedRowPages(
  ports: KnowledgePorts,
  page: Page,
  db: DocDbRow,
): { readonly linked: Page; readonly meta: DocMetaRow | undefined }[] {
  const pages: { readonly linked: Page; readonly meta: DocMetaRow | undefined }[] = []
  for (const row of db.rows) {
    if (row.rowPageId === undefined) continue
    const linked = ports.space.getPage(row.rowPageId)
    if (linked === undefined || linked.spaceId !== page.spaceId) continue
    pages.push({ linked, meta: ports.domain.table('doc_meta').get(linked.id) })
  }
  return pages
}

function nextDbRev(ports: KnowledgePorts, page: Page, nextRows?: readonly DbRowRecord[]): number {
  const base = Math.max(1, Date.parse(page.updatedAt))
  const metaRev = ports.domain.table('doc_meta').get(page.id)?.rev ?? 0
  const db = ports.domain.table('doc_db').get(page.id)
  let highest = Math.max(base, metaRev, db?.rev ?? 0)
  const rowsToScan = [...(db?.rows ?? []), ...(nextRows ?? [])]
  for (const row of rowsToScan) {
    if (row.rowPageId === undefined) continue
    const linked = ports.space.getPage(row.rowPageId)
    if (linked === undefined || linked.spaceId !== page.spaceId) continue
    const meta = ports.domain.table('doc_meta').get(linked.id)
    highest = Math.max(highest, Math.max(1, Date.parse(linked.updatedAt)), meta?.rev ?? 0)
  }
  return highest + 1
}

function currentLinkedRev(ports: KnowledgePorts, page: Page): number {
  const meta = ports.domain.table('doc_meta').get(page.id)
  const db = ports.domain.table('doc_db').get(page.id)
  let rev = Math.max(Math.max(1, Date.parse(page.updatedAt)), meta?.rev ?? 0, db?.rev ?? 0)
  if (page.organizationRole === 'database' && db !== undefined) {
    for (const { linked, meta: linkedMeta } of linkedRowPages(ports, page, db)) {
      rev = Math.max(rev, Math.max(1, Date.parse(linked.updatedAt)), linkedMeta?.rev ?? 0)
    }
  }
  return rev
}

/**
 * Space-wide lock key serializing document lifecycle, `doc_db`, `doc_trash`, and reconciliation mutations.
 * @param spaceId - Space identifier.
 * @returns canonical mutex key for `workspace.withEntityLock` or action `lockKeys`.
 */
export function docSpaceLockKey(spaceId: string): string {
  return `doc_space:${spaceId}`
}

/**
 * Reject duplicate row ids across existing stored rows and incoming rows.
 * @param existingRows - Rows already persisted in the database doc.
 * @param incomingRows - Rows being created, imported, or initialized.
 * @throws WorkspaceActionInvalid with `doc.db-row-exists` when a duplicate row id is encountered.
 */
export function assertUniqueRowIds(
  existingRows: readonly DbRowRecord[],
  incomingRows: readonly { readonly id: string }[],
): void {
  const seen = new Set(existingRows.map(row => row.id))
  for (const row of incomingRows) {
    if (seen.has(row.id)) {
      throw new WorkspaceActionInvalid({ key: 'doc.db-row-exists', params: { rowId: row.id } })
    }
    seen.add(row.id)
  }
}

/**
 * Ensure a `rowPageId` is not already claimed by another row in any database in `spaceId` and is not reserved
 * by a `doc_trash.detachedRow` snapshot (whether the page is trashed or active awaiting reconciliation).
 * @param ports - Host services.
 * @param spaceId - Space owning the database and linked page.
 * @param dbPageId - Target database doc id.
 * @param row - Incoming row identity and optional linked page id.
 * @param options - Assignment options (batch uniqueness, same-row update allowance, and CSV undo restore allowance).
 * @throws WorkspaceActionInvalid with `doc.db-row-page-detached` or `doc.db-row-page-in-use`.
 */
export function assertRowPageAssignable(
  ports: KnowledgePorts,
  spaceId: string,
  dbPageId: string,
  row: { readonly id: string; readonly rowPageId?: string | undefined },
  options?: {
    readonly ignoreSameRow?: boolean
    readonly allowDetachedRestore?: boolean
  },
): void {
  const pageId = row.rowPageId
  if (pageId === undefined) return

  const detached = ports.domain.table('doc_trash').get(pageId)?.detachedRow
  if (detached !== undefined) {
    const linked = ports.space.getPage(pageId)
    const isValidUndoRestore = options?.allowDetachedRestore === true
      && linked !== undefined
      && linked.spaceId === spaceId
      && linked.lifecycle === 'trashed'
      && detached.dbPageId === dbPageId
      && detached.row.id === row.id
    if (!isValidUndoRestore) {
      throw new WorkspaceActionInvalid({ key: 'doc.db-row-page-detached', params: { rowId: row.id, pageId } })
    }
  }

  for (const [, stored] of ports.domain.table('doc_db').entries()) {
    if (stored.spaceId !== spaceId || !isLiveDbDoc(ports, spaceId, stored.pageId)) continue
    // Locate the first matching row id BEFORE filtering by pageId so legacy duplicate ids never exempt the wrong row.
    const firstSameRowIndex = options?.ignoreSameRow === true && stored.pageId === dbPageId
      ? stored.rows.findIndex(existing => existing.id === row.id)
      : -1
    for (let idx = 0; idx < stored.rows.length; idx += 1) {
      const existing = stored.rows[idx]!
      if (existing.rowPageId !== pageId) continue
      if (idx === firstSameRowIndex) continue
      throw new WorkspaceActionInvalid({ key: 'doc.db-row-page-in-use', params: { pageId } })
    }
  }
}

function assertUniqueBatchRowPages(rows: readonly { readonly rowPageId?: string | undefined }[]): void {
  const seen = new Set<string>()
  for (const row of rows) {
    if (row.rowPageId === undefined) continue
    if (seen.has(row.rowPageId)) {
      throw new WorkspaceActionInvalid({ key: 'doc.db-row-page-in-use', params: { pageId: row.rowPageId } })
    }
    seen.add(row.rowPageId)
  }
}

function replaceFirstRow(
  rows: readonly DbRowRecord[],
  targetId: string,
  update: (row: DbRowRecord) => DbRowRecord,
): DbRowRecord[] {
  let replaced = false
  return rows.map((item) => {
    if (item.id !== targetId || replaced) return item
    replaced = true
    return update(item)
  })
}

function resolveOptionalPatchField<T>(patchValue: T | null | undefined, priorValue: T | undefined): T | undefined {
  if (patchValue === null) return undefined
  return patchValue === undefined ? priorValue : patchValue
}

function resolveCsvUntrashIds(
  ports: KnowledgePorts,
  dbPageId: string,
  spaceId: string,
  rows: readonly DbRowRecord[],
  allowDetachedRestore: boolean,
): { readonly untrashIds: string[]; readonly stripDetachedOnlyIds: string[] } {
  assertUniqueBatchRowPages(rows)
  const untrashIds: string[] = []
  const stripDetachedOnlyIds: string[] = []
  for (const row of rows) {
    assertRowPageAssignable(ports, spaceId, dbPageId, row, { allowDetachedRestore })
    if (row.rowPageId === undefined) continue
    const linked = ports.space.getPage(row.rowPageId)
    if (linked === undefined || linked.spaceId !== spaceId || linked.lifecycle !== 'trashed') continue
    const detached = ports.domain.table('doc_trash').get(linked.id)?.detachedRow
    if (detached === undefined) continue
    if (detached.trashedByRowDelete === false) stripDetachedOnlyIds.push(linked.id)
    else untrashIds.push(linked.id)
  }
  return { untrashIds, stripDetachedOnlyIds }
}

function withoutUnlinkedIds(existing: readonly string[] | undefined, removeIds: Iterable<string>): string[] | undefined {
  if (existing === undefined || existing.length === 0) return undefined
  const removeSet = new Set(removeIds)
  const next = existing.filter(id => !removeSet.has(id))
  return next.length === 0 ? undefined : next
}

function allocateUniqueRowId(existingRows: readonly DbRowRecord[]): string {
  const used = new Set(existingRows.map(row => row.id))
  let candidate = `r-${randomUUID().slice(0, 8)}`
  while (used.has(candidate)) candidate = `r-${randomUUID().slice(0, 8)}`
  return candidate
}

function splitRowsById(
  rows: readonly DbRowRecord[],
  removeSet: ReadonlySet<string>,
): { readonly deletedRows: DbRowRecord[]; readonly keptRows: DbRowRecord[] } {
  const removedIds = new Set<string>()
  const deletedRows: DbRowRecord[] = []
  const keptRows: DbRowRecord[] = []
  for (const row of rows) {
    if (removeSet.has(row.id) && !removedIds.has(row.id)) {
      removedIds.add(row.id)
      deletedRows.push(row)
    } else {
      keptRows.push(row)
    }
  }
  return { deletedRows, keptRows }
}

function mergeRestoredRow(row: DbRowRecord, linked: Page): DbRowRecord {
  const { icon: _prevIcon, ...restRow } = row
  const expectedIcon = linked.icon ?? row.icon
  const values = cloneDbValues(row.values)
  return {
    ...restRow,
    title: linked.title,
    area: [...row.area],
    rowPageId: linked.id,
    ...(expectedIcon === undefined ? {} : { icon: expectedIcon }),
    ...(values === undefined ? {} : { values }),
  }
}

/** One database doc rewrite and the patch that announces it. */
interface DbUpdate {
  readonly record: DocDbRow
  readonly patch: EntityPatch
  readonly clearTrashIds?: readonly string[]
}

/** Stores every updated database record and trash deletions in one atomic transaction. */
async function commitDbUpdates(
  ports: KnowledgePorts,
  updates: readonly DbUpdate[],
  extraClearTrashIds?: readonly string[],
): Promise<EntityPatch[]> {
  const hasTrashDeletes = (extraClearTrashIds?.length ?? 0) > 0
  if (updates.length === 0 && !hasTrashDeletes) return []
  await ports.domain.transaction((tx) => {
    for (const { record, clearTrashIds } of updates) {
      tx.table('doc_db').put(record.pageId, record)
      if (clearTrashIds !== undefined) {
        for (const trashId of clearTrashIds) tx.table('doc_trash').delete(trashId)
      }
    }
    if (extraClearTrashIds !== undefined) {
      for (const trashId of extraClearTrashIds) tx.table('doc_trash').delete(trashId)
    }
  })
  return updates.map(update => update.patch)
}

function dbPatch(id: string, rev: number): EntityPatch {
  return { kind: DOC_KIND, id: EntityId(id), rev, op: 'put' }
}

async function saveDocDb(
  ports: KnowledgePorts,
  page: Page,
  actor: WorkspaceActor,
  next: {
    readonly views: readonly DbViewRecord[]
    readonly schema: readonly DbPropertyRecord[]
    readonly rows: readonly DbRowRecord[]
    readonly templates?: readonly DbRowTemplateRecord[] | undefined
    readonly unlinkedPageIds?: readonly string[] | undefined
  },
): Promise<number> {
  const stored = ports.domain.table('doc_db').get(page.id)
  const unlinkedPageIds = 'unlinkedPageIds' in next ? next.unlinkedPageIds : stored?.unlinkedPageIds
  const templates = 'templates' in next ? next.templates : stored?.templates
  const rev = nextDbRev(ports, page, next.rows)
  await ports.domain.transaction((tx) => {
    const record: DocDbRow = {
      pageId: page.id,
      spaceId: actor.spaceId,
      views: [...next.views],
      schema: [...next.schema],
      rows: [...next.rows],
      ...(templates === undefined || templates.length === 0 ? {} : { templates: [...templates] }),
      ...(unlinkedPageIds === undefined || unlinkedPageIds.length === 0 ? {} : { unlinkedPageIds: [...unlinkedPageIds] }),
      rev,
    }
    tx.table('doc_db').put(page.id, record)
  })
  return rev
}

/**
 * Synchronize database rows across a Space whenever one or more linked Space pages are renamed, re-iconed,
 * have metadata changed, are trashed/restored, or are purged.
 * @param ports - Host services.
 * @param spaceId - Space containing the databases and linked pages.
 * @param pageIds - Linked page ids that changed.
 * @param action - Row synchronization action (`patch`, `touch`, or `remove`).
 * @param detachedRows - Optional deleted row snapshots captured before clearing `doc_trash` during restore.
 * @param extraClearTrashIds - Optional `doc_trash` ids to delete atomically inside the same transaction.
 * @param preResolvedLinks - Optional projected row links captured before renaming or trashing child pages.
 * @returns entity patches for every affected database doc.
 */
export async function syncDatabaseRowsForPages(
  ports: KnowledgePorts,
  spaceId: string,
  pageIds: readonly string[],
  action: DbRowSyncAction,
  detachedRows?: ReadonlyMap<string, NonNullable<DocTrashRow['detachedRow']>>,
  extraClearTrashIds?: readonly string[],
  preResolvedLinks?: ReadonlyMap<string, ReadonlyMap<number, string>>,
): Promise<EntityPatch[]> {
  if (pageIds.length === 0 && (extraClearTrashIds?.length ?? 0) === 0) return []
  const targetSet = new Set(pageIds)
  const updates: DbUpdate[] = []

  for (const [, stored] of ports.domain.table('doc_db').entries()) {
    if (stored.spaceId !== spaceId || !isLiveDbDoc(ports, spaceId, stored.pageId)) continue
    const dbPage = ports.space.getPage(stored.pageId)!
    const preForDb = preResolvedLinks?.get(stored.pageId)
    const preClaimedPages = new Set(preForDb?.values() ?? [])

    // Resolve any legacy orphan rows using pre-mutation bindings first, then exact trimmed title match
    // excluding globally claimed pages, explicitly unlinked pages, and detached snapshots.
    const orphanChildren = unclaimedActiveChildren(ports, dbPage, stored.rows, stored.unlinkedPageIds)
      .filter(child => !preClaimedPages.has(child.id))
    const resolvedRows = stored.rows.map((row, idx) => {
      if (row.rowPageId !== undefined) return row
      const preLinkedId = preForDb?.get(idx)
      if (preLinkedId !== undefined) return { ...row, rowPageId: preLinkedId }
      const matched = takeMatchingChild(orphanChildren, row.title)
      return matched !== undefined && targetSet.has(matched.id) ? { ...row, rowPageId: matched.id } : row
    })

    const restoredForDb: DbRowRecord[] = []
    if (action.kind === 'touch' && detachedRows !== undefined && detachedRows.size > 0) {
      for (const id of pageIds) {
        const detached = detachedRows.get(id)
        if (detached === undefined || detached.dbPageId !== stored.pageId) continue
        const linked = ports.space.getPage(id)
        if (linked === undefined || linked.spaceId !== spaceId || linked.lifecycle !== 'active') continue
        if (resolvedRows.some(row => row.rowPageId === id || row.id === detached.row.id)) continue
        if (restoredForDb.some(row => row.rowPageId === id || row.id === detached.row.id)) continue
        restoredForDb.push(mergeRestoredRow(detached.row, linked))
      }
    }

    const removedUnlinked = action.kind === 'remove' ? withoutUnlinkedIds(stored.unlinkedPageIds, targetSet) : stored.unlinkedPageIds
    const unlinkedChanged = action.kind === 'remove' && (removedUnlinked?.length ?? 0) !== (stored.unlinkedPageIds?.length ?? 0)
    if (!resolvedRows.some(row => row.rowPageId !== undefined && targetSet.has(row.rowPageId)) && restoredForDb.length === 0 && !unlinkedChanged) continue

    let nextRows: DbRowRecord[]
    if (action.kind === 'remove') {
      nextRows = resolvedRows.filter(row => row.rowPageId === undefined || !targetSet.has(row.rowPageId))
    } else if (action.kind === 'touch') {
      nextRows = [...resolvedRows, ...restoredForDb]
    } else {
      nextRows = resolvedRows.map((row) => {
        if (row.rowPageId === undefined || !targetSet.has(row.rowPageId)) return row
        const next: DbRowRecord = { ...row }
        if (action.title !== undefined) next.title = action.title
        if (action.icon !== undefined) {
          if (action.icon === null) delete next.icon
          else next.icon = action.icon
        }
        if (action.status !== undefined && action.status !== null) {
          next.status = normalizeDocStatusToDb(action.status)
        }
        if (action.owner !== undefined) {
          next.owner = action.owner ?? ''
        }
        if (action.cover !== undefined) {
          if (action.cover === null) delete next.cover
          else next.cover = action.cover
        }
        return next
      })
    }

    const { unlinkedPageIds: _oldUnlinked, ...restStored } = stored
    const rev = nextDbRev(ports, dbPage, nextRows)
    updates.push({
      record: {
        ...restStored,
        rows: nextRows,
        ...(removedUnlinked === undefined || removedUnlinked.length === 0 ? {} : { unlinkedPageIds: removedUnlinked }),
        rev,
      },
      patch: dbPatch(dbPage.id, rev),
    })
  }

  return commitDbUpdates(ports, updates, extraClearTrashIds)
}

/**
 * Append a linked database row for a newly created child page whose parent is a database doc.
 * @param ports - Host services.
 * @param dbPage - Parent database page.
 * @param childPage - Newly created child page.
 * @param actor - Acting principal.
 * @returns entity patch for the updated database doc.
 */
export async function appendLinkedDbRow(
  ports: KnowledgePorts,
  dbPage: Page,
  childPage: Page,
  actor: WorkspaceActor,
): Promise<EntityPatch> {
  const current = readStoredDocDb(ports, dbPage.id)
  if (current.rows.some(row => row.rowPageId === childPage.id)) {
    const existingRev = ports.domain.table('doc_db').get(dbPage.id)?.rev ?? Math.max(1, Date.parse(dbPage.updatedAt))
    return dbPatch(dbPage.id, existingRev)
  }
  const today = new Date(ports.now()).toISOString().slice(0, 10)
  const row: DbRowRecord = {
    id: `r-${randomUUID().slice(0, 8)}`,
    title: childPage.title,
    status: 'todo',
    owner: actor.id,
    date: today,
    area: [],
    risk: 'low',
    ...(childPage.icon === null ? {} : { icon: childPage.icon }),
    rowPageId: childPage.id,
  }
  const rev = await saveDocDb(ports, dbPage, actor, { ...current, rows: [...current.rows, row] })
  return dbPatch(dbPage.id, rev)
}

/**
 * Reconcile persisted `doc_db` rows for every active database in `spaceId` against direct `SpaceRegistry`
 * page mutations (for example pages created, renamed, re-iconed, or purged through `canti_content_*` tools).
 * Performs no writes when every row is already synchronized.
 * @param ports - Host services.
 * @param spaceId - Space whose databases should be checked.
 * @param options - Optional per-database lock wrapper to serialize reconciliation against DB actions.
 * @returns entity patches for every database doc whose stored rows changed.
 */
export async function reconcileSpaceDatabasesFromLedger(
  ports: KnowledgePorts,
  spaceId: string,
  options?: { readonly withDbLock?: <T>(dbPageId: string, fn: () => Promise<T>) => Promise<T> },
): Promise<EntityPatch[]> {
  const dbPageIds = ports.space.listPages(spaceId)
    .filter(page => page.lifecycle === 'active' && page.organizationRole === 'database')
    .map(page => page.id)
  if (dbPageIds.length === 0) return []

  const patches: EntityPatch[] = []
  const reconcileOne = async (dbPageId: string): Promise<void> => {
    const pages = ports.space.listPages(spaceId)
    const dbPage = pages.find(page => page.id === dbPageId)
    if (dbPage === undefined || dbPage.lifecycle !== 'active' || dbPage.organizationRole !== 'database') return

    const today = new Date(ports.now()).toISOString().slice(0, 10)
    const stored = ports.domain.table('doc_db').get(dbPage.id)
    const base = stored !== undefined
      ? { views: stored.views, schema: stored.schema, rows: stored.rows }
      : { views: [...DEFAULT_DB_VIEWS], schema: [...DEFAULT_DB_SCHEMA], rows: [] as DbRowRecord[] }

    let changed = false
    const nextRows: DbRowRecord[] = []
    const clearTrashIds: string[] = []
    for (const row of base.rows) {
      if (row.rowPageId === undefined) {
        nextRows.push(row)
        continue
      }
      const linked = ports.space.getPage(row.rowPageId)
      if (linked === undefined || linked.spaceId !== spaceId || linked.lifecycle === 'purged') {
        changed = true
        continue
      }
      if (linked.lifecycle === 'active') {
        const expectedIcon = linked.icon ?? row.icon
        if (row.title !== linked.title || row.icon !== expectedIcon) {
          const { icon: _prevIcon, ...restRow } = row
          nextRows.push({
            ...restRow,
            title: linked.title,
            ...(expectedIcon === undefined ? {} : { icon: expectedIcon }),
          })
          changed = true
          continue
        }
      }
      nextRows.push(row)
    }

    const claimed = new Set<string>()
    for (const row of nextRows) {
      if (row.rowPageId !== undefined) claimed.add(row.rowPageId)
    }
    // Track claims across ALL live DBs in the Space so moving a child page under another DB never creates a dual owner.
    const liveDbClaims = new Set<string>(claimed)
    for (const [, otherDb] of ports.domain.table('doc_db').entries()) {
      if (otherDb.spaceId !== spaceId || otherDb.pageId === dbPage.id || !isLiveDbDoc(ports, spaceId, otherDb.pageId)) continue
      for (const otherRow of otherDb.rows) {
        if (otherRow.rowPageId !== undefined) liveDbClaims.add(otherRow.rowPageId)
      }
    }

    // Reconcile ALL active pages in spaceId that carry a pending detachedRow snapshot owned by this DB,
    // including root-level or moved pages whose parentId is not dbPage.id.
    for (const [, trash] of ports.domain.table('doc_trash').entries()) {
      if (trash.spaceId !== spaceId || trash.detachedRow?.dbPageId !== dbPage.id) continue
      const activePage = ports.space.getPage(trash.pageId)
      if (activePage === undefined || activePage.spaceId !== spaceId || activePage.lifecycle !== 'active') continue
      if (liveDbClaims.has(trash.pageId)) {
        // Another row (in this DB or another live DB) already owns the active page; clear the superseded snapshot.
        clearTrashIds.push(trash.pageId)
        changed = true
        continue
      }
      const restoredId = nextRows.some(existing => existing.id === trash.detachedRow!.row.id)
        ? allocateUniqueRowId(nextRows)
        : trash.detachedRow.row.id
      nextRows.push(mergeRestoredRow({ ...trash.detachedRow.row, id: restoredId }, activePage))
      claimed.add(trash.pageId)
      liveDbClaims.add(trash.pageId)
      clearTrashIds.push(trash.pageId)
      changed = true
    }

    const pendingDetachedIds = new Set<string>()
    for (const [, trash] of ports.domain.table('doc_trash').entries()) {
      if (trash.spaceId === spaceId && trash.detachedRow !== undefined) pendingDetachedIds.add(trash.pageId)
    }

    const unlinkedSet = new Set(stored?.unlinkedPageIds ?? [])
    const nextUnlinked = stored?.unlinkedPageIds?.filter((id) => {
      const linked = ports.space.getPage(id)
      return linked !== undefined && linked.spaceId === spaceId && linked.lifecycle !== 'purged' && !claimed.has(id)
    })
    if ((nextUnlinked?.length ?? 0) !== (stored?.unlinkedPageIds?.length ?? 0)) changed = true
    const unclaimed = pages
      .filter(page =>
        page.parentId === dbPage.id
        && page.lifecycle === 'active'
        && page.kind === 'content'
        && !liveDbClaims.has(page.id)
        && !pendingDetachedIds.has(page.id)
        && !unlinkedSet.has(page.id)
        && !isBlockedByInFlightGuard(ports, dbPage.id, page.id))
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt) || left.id.localeCompare(right.id))

    if (unclaimed.length > 0) {
      const orphanCandidates = [...unclaimed]
      for (let index = 0; index < nextRows.length && orphanCandidates.length > 0; index += 1) {
        const row = nextRows[index]!
        if (row.rowPageId !== undefined) continue
        const matched = takeMatchingChild(orphanCandidates, row.title)
        if (matched === undefined) continue
        const expectedIcon = matched.icon ?? row.icon
        const { icon: _prevIcon, ...restRow } = row
        nextRows[index] = {
          ...restRow,
          title: matched.title,
          rowPageId: matched.id,
          ...(expectedIcon === undefined ? {} : { icon: expectedIcon }),
        }
        claimed.add(matched.id)
        liveDbClaims.add(matched.id)
        changed = true
      }
      for (const child of unclaimed) {
        if (liveDbClaims.has(child.id)) continue
        nextRows.push({
          id: allocateUniqueRowId(nextRows),
          title: child.title,
          status: 'todo',
          owner: child.createdBy ?? '',
          date: today,
          area: [],
          risk: 'low',
          ...(child.icon === null ? {} : { icon: child.icon }),
          rowPageId: child.id,
        })
        claimed.add(child.id)
        liveDbClaims.add(child.id)
        changed = true
      }
    }

    if (!changed) return
    const rev = nextDbRev(ports, dbPage, nextRows)
    const committed = await commitDbUpdates(ports, [{
      record: {
        pageId: dbPage.id,
        spaceId,
        views: [...base.views],
        schema: [...base.schema],
        rows: nextRows,
        ...(stored?.templates === undefined ? {} : { templates: stored.templates }),
        ...(nextUnlinked === undefined || nextUnlinked.length === 0 ? {} : { unlinkedPageIds: nextUnlinked }),
        rev,
      },
      patch: dbPatch(dbPage.id, rev),
      ...(clearTrashIds.length === 0 ? {} : { clearTrashIds }),
    }])
    patches.push(...committed)
  }

  for (const dbPageId of dbPageIds) {
    if (options?.withDbLock !== undefined) {
      await options.withDbLock(dbPageId, () => reconcileOne(dbPageId))
    } else {
      await reconcileOne(dbPageId)
    }
  }

  return patches
}

const dbCellValueField: SemanticField<DbCellValue> = {
  meta: {
    type: 'string|number|boolean|array<string>',
    required: true,
    description: 'Database cell value (string, number, boolean, or string array).',
  },
  parse(raw, fieldName) {
    if (typeof raw === 'string' || typeof raw === 'boolean') return { ok: true, value: raw }
    if (typeof raw === 'number' && Number.isFinite(raw)) return { ok: true, value: raw }
    if (Array.isArray(raw) && raw.every((item): item is string => typeof item === 'string')) {
      return { ok: true, value: [...raw] }
    }
    return { ok: false, message: `Field '${fieldName}' must be a string, finite number, boolean, or string array.` }
  },
}

const dbViewFilterValueField: SemanticField<DbViewFilterValue> = {
  meta: {
    type: 'string|number|boolean|array<string>|null',
    required: true,
    description: 'Database view filter comparison value.',
  },
  parse(raw, fieldName) {
    if (raw === null || typeof raw === 'string' || typeof raw === 'boolean') return { ok: true, value: raw }
    if (typeof raw === 'number' && Number.isFinite(raw)) return { ok: true, value: raw }
    if (Array.isArray(raw) && raw.every((item): item is string => typeof item === 'string')) {
      return { ok: true, value: [...raw] }
    }
    return { ok: false, message: `Field '${fieldName}' must be a string, finite number, boolean, string array, or null.` }
  },
}

/**
 * Build reusable semantic schema fields for database views, property columns, and row payloads.
 * @param sk - Workspace domain schema kit.
 * @returns declarative combinators shared by `docs.ts` and `db.ts`.
 */
export function buildDbSchemaFields(sk: SchemaKit) {
  const dbViewFilterField = sk.struct({
    property: sk.string({ min: 1 }),
    op: sk.enum(DB_FILTER_OPS),
    value: sk.optional(dbViewFilterValueField),
  }, { description: 'Saved database view filter predicate.' })

  const dbViewSortField = sk.struct({
    property: sk.string({ min: 1 }),
    dir: sk.enum(['asc', 'desc'] as const),
  }, { description: 'Saved database view sort rule.' })

  const dbChartConfigField = sk.struct({
    type: sk.optional(sk.enum(DB_CHART_TYPES)),
    xProperty: sk.optional(sk.string({ min: 1 })),
    yProperty: sk.optional(sk.string({ min: 1 })),
    groupProperty: sk.optional(sk.string({ min: 1 })),
    aggregation: sk.optional(sk.enum(DB_CHART_AGGREGATIONS)),
    showLegend: sk.optional(sk.boolean()),
    showValues: sk.optional(sk.boolean()),
  }, { description: 'Saved chart axis and aggregation configuration.' })

  const dbViewFilterGroupField = sk.struct({
    logic: sk.enum(['and', 'or'] as const),
    filters: sk.array(dbViewFilterField),
  }, { description: 'Nested filter group combined via AND or OR.' })

  const dbViewField = sk.struct({
    id: sk.string({ min: 1 }),
    name: sk.string({ min: 1 }),
    kind: sk.enum(DB_VIEW_KINDS),
    filters: sk.optional(sk.array(dbViewFilterField)),
    filterLogic: sk.optional(sk.enum(['and', 'or'] as const)),
    filterGroups: sk.optional(sk.array(dbViewFilterGroupField)),
    sorts: sk.optional(sk.array(dbViewSortField)),
    groupBy: sk.optional(sk.nullable(sk.string({ min: 1 }))),
    hiddenProperties: sk.optional(sk.array(sk.string({ min: 1 }))),
    chartConfig: sk.optional(dbChartConfigField),
    colWidths: sk.optional(sk.record(sk.number({ min: 48, max: 960 }))),
    colCalcs: sk.optional(sk.record(sk.string({ min: 1 }))),
  }, { description: 'Saved database view tab with optional per-view filters, sorts, grouping, hidden properties, column widths/calcs, and chart config.' })

  const dbPropertyField = sk.struct({
    id: sk.string({ min: 1 }),
    name: sk.string({ min: 1 }),
    type: sk.enum(DB_PROP_TYPES),
    show: sk.boolean(),
    locked: sk.optional(sk.boolean()),
    options: sk.optional(sk.array(sk.string({ min: 1 }))),
    optionColors: sk.optional(sk.record(sk.string({ min: 1 }))),
    format: sk.optional(sk.string()),
  }, { description: 'Database property column definition.' })

  const dbRowTemplateField = sk.struct({
    id: sk.string({ min: 1 }),
    name: sk.string({ min: 1 }),
    title: sk.string(),
    icon: sk.optional(sk.string()),
    body: sk.optional(sk.string()),
    values: sk.optional(sk.record(dbCellValueField)),
  }, { description: 'Reusable database row template.' })

  const rowCommonFields = {
    title: sk.optional(sk.string({ aliases: ['name'], description: 'Row title.' })),
    status: sk.optional(sk.enum(DB_ROW_STATUSES, {
      valueAliases: { in_progress: 'progress', 'in progress': 'progress', completed: 'done', open: 'todo' },
      description: 'Row workflow status.',
    })),
    owner: sk.optional(sk.string({ aliases: ['ownerId'], description: 'Row owner id or label.' })),
    date: sk.optional(sk.string({ description: 'Row target date string (YYYY-MM-DD).' })),
    endDate: sk.optional(sk.string({ description: 'Optional row end date string (YYYY-MM-DD).' })),
    area: sk.optional(sk.array(sk.string(), { description: 'Area tags.' })),
    risk: sk.optional(sk.enum(DB_ROW_RISKS, { description: 'Risk level.' })),
    note: sk.optional(sk.string({ description: 'Short row note.' })),
    task: sk.optional(sk.string({ description: 'Linked task id.' })),
    hue: sk.optional(sk.number({ int: true, min: 0, max: 360, description: 'Card accent hue (0-360).' })),
    cover: sk.optional(sk.string({ description: 'Cover identifier.' })),
    icon: sk.optional(sk.string({ description: 'Row icon.' })),
    rowPageId: sk.optional(sk.string({ min: 1, description: 'Linked Space page id.' })),
  } as const

  const rowCreateFields = {
    ...rowCommonFields,
    values: sk.optional(sk.record(dbCellValueField, { description: 'Custom property cell values keyed by column id or name; a name without a column adds one.' })),
  } as const

  const restorePageField = sk.struct({
    pageId: sk.string({ min: 1 }),
    removeCreatedPage: sk.optional(sk.boolean()),
    initialHeadRevisionId: sk.optional(sk.string({ min: 1 })),
    restoreTitle: sk.optional(sk.boolean()),
    title: sk.optional(sk.string()),
    restoreIcon: sk.optional(sk.boolean()),
    icon: sk.optional(sk.nullable(sk.string())),
    restoreMeta: sk.optional(sk.boolean()),
    metaExisted: sk.optional(sk.boolean()),
    status: sk.optional(sk.enum(DOC_STATUSES)),
    project: sk.optional(sk.string({ min: 1 })),
    owner: sk.optional(sk.string({ min: 1 })),
    goal: sk.optional(sk.string({ min: 1 })),
    agent: sk.optional(sk.string({ min: 1 })),
    cover: sk.optional(sk.string({ min: 1 })),
  }, { description: 'Internal undo-only page snapshot restoration payload.' })

  const rowPatchFields = {
    ...rowCommonFields,
    endDate: sk.optional(sk.nullable(sk.string({ description: 'Optional row end date string (YYYY-MM-DD); null clears.' }))),
    note: sk.optional(sk.nullable(sk.string({ description: 'Short row note; null clears.' }))),
    task: sk.optional(sk.nullable(sk.string({ description: 'Linked task id; null clears.' }))),
    hue: sk.optional(sk.nullable(sk.number({ int: true, min: 0, max: 360, description: 'Card accent hue (0-360); null clears.' }))),
    cover: sk.optional(sk.nullable(sk.string({ description: 'Cover identifier; null clears.' }))),
    icon: sk.optional(sk.nullable(sk.string({ description: 'Row icon; null clears.' }))),
    rowPageId: sk.optional(sk.nullable(sk.string({ min: 1, description: 'Linked Space page id; null clears.' }))),
    restorePage: sk.optional(restorePageField),
    values: sk.optional(sk.record(sk.nullable(dbCellValueField), {
      description: 'Custom property cell value patch keyed by column id or name (null clears a cell; a name without a column adds one).',
    })),
  } as const

  const dbInitialRowField = sk.struct({
    id: sk.optional(sk.string({ min: 1 })),
    ...rowCreateFields,
  }, { description: 'Initial row to populate when creating a database doc.' })

  const dbImportRowField = sk.struct({
    id: sk.optional(sk.string({ min: 1 })),
    at: sk.optional(sk.number({ int: true, min: 0, description: 'Optional 0-based insertion index when restoring deleted rows.' })),
    ...rowCreateFields,
    title: sk.string({ aliases: ['name'], description: 'Row title.' }),
    createdAt: sk.optional(sk.number()),
    createdBy: sk.optional(sk.string()),
    editedAt: sk.optional(sk.number()),
    editedBy: sk.optional(sk.string()),
    uid: sk.optional(sk.number({ int: true, min: 1 })),
  }, { description: 'Imported row with required title.' })

  const dbSchemaRowPatchField = sk.struct({
    rowId: sk.string({ min: 1 }),
    status: sk.optional(sk.enum(DB_ROW_STATUSES)),
    owner: sk.optional(sk.string()),
    date: sk.optional(sk.string()),
    endDate: sk.optional(sk.nullable(sk.string())),
    area: sk.optional(sk.array(sk.string())),
    risk: sk.optional(sk.enum(DB_ROW_RISKS)),
    values: sk.optional(sk.record(sk.nullable(dbCellValueField))),
  }, { description: 'Atomic row value update applied alongside a schema change.' })

  return { dbViewField, dbPropertyField, dbRowTemplateField, rowCreateFields, rowPatchFields, dbInitialRowField, dbImportRowField, dbSchemaRowPatchField }
}

/**
 * Populate initial views, schema columns, and/or rows for a newly created database doc atomically.
 * @param ports - Host services.
 * @param page - Newly created database page.
 * @param actor - Acting member or agent.
 * @param init - Optional initial views, schema, and rows.
 * @returns persisted database revision.
 */
export async function initializeDocDb(
  ports: KnowledgePorts,
  page: Page,
  actor: WorkspaceActor,
  init: {
    readonly views?: readonly DbViewRecord[] | undefined
    readonly schema?: readonly DbPropertyRecord[] | undefined
    readonly rows?: readonly Partial<DbRowRecord>[] | undefined
  },
): Promise<number> {
  const today = new Date(ports.now()).toISOString().slice(0, 10)
  const views = init.views !== undefined && init.views.length > 0 ? init.views.map(cleanDbView) : [...DEFAULT_DB_VIEWS]
  const schema = init.schema !== undefined && init.schema.length > 0 ? init.schema.map(cleanSchemaCol) : [...DEFAULT_DB_SCHEMA]
  const rows: DbRowRecord[] = (init.rows ?? []).map((row) => {
    const values = cloneDbValues(row.values)
    return {
      id: row.id ?? `r-${randomUUID().slice(0, 8)}`,
      title: row.title ?? 'Untitled',
      status: row.status ?? 'todo',
      owner: row.owner ?? actor.id,
      date: row.date ?? today,
      ...(row.endDate === undefined ? {} : { endDate: row.endDate }),
      area: row.area === undefined ? [] : [...row.area],
      risk: row.risk ?? 'low',
      ...optionalRowFields(row, values),
    }
  })
  assertUniqueRowIds([], rows)
  assertUniqueBatchRowPages(rows)
  for (const row of rows) assertRowPageAssignable(ports, actor.spaceId, page.id, row)
  return saveDocDb(ports, page, actor, { views, schema, rows })
}

/**
 * Register database row and view actions on `workspace`.
 * @param workspace - Workspace domain service.
 * @param ports - Host services.
 * @returns one disposer that removes every database action registration.
 */
export function registerDb(workspace: WorkspaceDomainService, ports: KnowledgePorts): () => void {
  const sk = workspace.schemaKit
  const { dbViewField, dbPropertyField, dbRowTemplateField, rowCreateFields, rowPatchFields, dbImportRowField, dbSchemaRowPatchField } = buildDbSchemaFields(sk)
  const docIdField = sk.entityRef(DOC_KIND, { aliases: ['id', 'pageId'], description: 'Database doc id.' })
  const dbLockKey = (_input: { readonly docId: string }, actor: WorkspaceActor): readonly string[] => [docSpaceLockKey(actor.spaceId)]

  const createDbRowFields = {
    docId: docIdField,
    rowId: sk.optional(sk.string({ min: 1, description: 'Optional explicit row id.' })),
    ...rowCreateFields,
  }
  const createDbRowInput = sk.object(createDbRowFields, { description: 'Create a row inside a database doc.' })
  type CreateDbRowInput = InferObject<typeof createDbRowFields>

  const updateDbRowIdFields = {
    docId: docIdField,
    rowId: sk.string({ min: 1, description: 'Row id to update.' }),
  }
  const updateDbRowInput = sk.patchEnvelope(updateDbRowIdFields, rowPatchFields, {
    description: 'Update a database row (accepts nested `patch` or flat fields).',
  })
  type UpdateDbRowInput = InferObject<typeof updateDbRowIdFields> & { readonly patch: InferObject<typeof rowPatchFields> }

  const openDbRowPageFields = {
    docId: docIdField,
    rowId: sk.string({ min: 1, description: 'Row id whose linked Space page to open.' }),
  }
  const openDbRowPageInput = sk.object(openDbRowPageFields, { description: 'Open or lazily create the Space page for a database row.' })
  type OpenDbRowPageInput = InferObject<typeof openDbRowPageFields>

  const deleteDbRowsFields = {
    docId: docIdField,
    rowIds: sk.array(sk.string({ min: 1 }), { min: 1, description: 'Row ids to remove.' }),
  }
  const deleteDbRowsInput = sk.object(deleteDbRowsFields, { description: 'Delete rows from a database doc.' })
  type DeleteDbRowsInput = InferObject<typeof deleteDbRowsFields>

  const duplicateDbRowFields = {
    docId: docIdField,
    rowId: sk.string({ min: 1, description: 'Source row id to duplicate.' }),
    suffix: sk.optional(sk.string({ description: 'Optional title suffix (defaults to " (copy)").' })),
  }
  const duplicateDbRowInput = sk.object(duplicateDbRowFields, { description: 'Duplicate a database row.' })
  type DuplicateDbRowInput = InferObject<typeof duplicateDbRowFields>

  const saveDbViewsFields = {
    docId: docIdField,
    views: sk.optional(sk.array(dbViewField, { min: 1, description: 'Saved database views.' })),
    schema: sk.optional(sk.array(dbPropertyField, { min: 1, description: 'Database property columns.' })),
    templates: sk.optional(sk.array(dbRowTemplateField, { description: 'Database row templates.' })),
    rowPatches: sk.optional(sk.array(dbSchemaRowPatchField, { description: 'Optional atomic row cell adjustments paired with a schema change.' })),
  }
  const saveDbViewsInput = sk.object(saveDbViewsFields, { description: 'Save database views, property schema columns, and/or row templates.' })
  type SaveDbViewsInput = InferObject<typeof saveDbViewsFields>

  const reorderDbRowsFields = {
    docId: docIdField,
    rowIds: sk.array(sk.string({ min: 1 }), { min: 1, description: 'Desired ordered row ids.' }),
  }
  const reorderDbRowsInput = sk.object(reorderDbRowsFields, { description: 'Reorder rows of a database doc.' })
  type ReorderDbRowsInput = InferObject<typeof reorderDbRowsFields>

  const importDbCsvFields = {
    docId: docIdField,
    rows: sk.array(dbImportRowField, { description: 'Rows to append into the database doc.' }),
  }
  const importDbCsvInput = sk.object(importDbCsvFields, { description: 'Bulk-import rows into a database doc.' })
  type ImportDbCsvInput = InferObject<typeof importDbCsvFields>

  const target = (page: Page) => ({ kind: DOC_KIND, id: EntityId(page.id), label: page.title })
  const disposers = [
    workspace.registerAction('createDbRow', {
      authority: 'routine',
      aliases: ['addDbRow'],
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Add a row to a database doc.',
      lockKeys: dbLockKey,
      input: createDbRowInput,
      plan(input, actor) {
        const page = ownDbDoc(ports, input.docId, actor)
        const rowId = input.rowId ?? `r-${randomUUID().slice(0, 8)}`
        assertUniqueRowIds(readStoredDocDb(ports, page.id).rows, [{ id: rowId }])
        assertRowPageAssignable(ports, actor.spaceId, page.id, { id: rowId, rowPageId: input.rowPageId })
        return {
          target: target(page),
          text: { key: 'doc.db-row-created', params: { rowId, title: input.title ?? 'Untitled' } },
          async apply() {
            const stored = ports.domain.table('doc_db').get(page.id)
            const current = stored !== undefined
              ? { views: stored.views, schema: stored.schema, rows: stored.rows }
              : { views: [...DEFAULT_DB_VIEWS], schema: [...DEFAULT_DB_SCHEMA], rows: [] as DbRowRecord[] }
            assertUniqueRowIds(current.rows, [{ id: rowId }])
            assertRowPageAssignable(ports, actor.spaceId, page.id, { id: rowId, rowPageId: input.rowPageId })
            const nowMs = ports.now()
            const today = new Date(nowMs).toISOString().slice(0, 10)
            const seq = nextUniqueRowSeq(current.rows)
            const fit = fitAgentRows(actor, current, [input])
            const values = cloneDbValues(fit.values[0])
            const row: DbRowRecord = {
              id: rowId,
              title: input.title ?? 'Untitled',
              status: input.status ?? 'todo',
              owner: input.owner ?? actor.id,
              date: input.date ?? today,
              ...(input.endDate === undefined ? {} : { endDate: input.endDate }),
              area: input.area ?? [],
              risk: input.risk ?? 'low',
              ...(input.note === undefined ? {} : { note: input.note }),
              ...(input.task === undefined ? {} : { task: input.task }),
              ...(input.hue === undefined ? {} : { hue: input.hue }),
              ...(input.cover === undefined ? {} : { cover: input.cover }),
              ...(input.icon === undefined ? {} : { icon: input.icon }),
              ...(input.rowPageId === undefined ? {} : { rowPageId: input.rowPageId }),
              createdAt: nowMs,
              createdBy: actor.id,
              editedAt: nowMs,
              editedBy: actor.id,
              uid: seq,
              ...(values === undefined ? {} : { values }),
            }
            const nextUnlinked = input.rowPageId === undefined ? stored?.unlinkedPageIds : withoutUnlinkedIds(stored?.unlinkedPageIds, [input.rowPageId])
            const rev = await saveDocDb(ports, page, actor, {
              ...current, schema: [...current.schema, ...fit.added], rows: [...current.rows, row], unlinkedPageIds: nextUnlinked,
            })
            return { value: { id: rowId }, patches: [dbPatch(page.id, rev)] }
          },
          inverse: outcome => ({ action: 'deleteDbRows', input: { docId: page.id, rowIds: [outcome.value.id] } }),
        }
      },
    } satisfies ActionDefinition<CreateDbRowInput, { id: string }>),

    workspace.registerAction('updateDbRow', {
      authority: 'routine',
      aliases: ['editDbRow'],
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Update fields or custom cell values of a database row.',
      lockKeys: dbLockKey,
      input: updateDbRowInput,
      plan(input, actor, context) {
        const isUndo = context?.isUndo === true
        const page = ownDbDoc(ports, input.docId, actor)
        const current = readStoredDocDb(ports, page.id)
        const prior = current.rows.find(row => row.id === input.rowId)
        if (prior === undefined) throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
        const priorProjected = readDocDb(ports, page.id).rows.find(row => row.id === input.rowId)
        const effectivePriorLinkedPageId = prior.rowPageId ?? priorProjected?.rowPageId
        if (input.patch.rowPageId !== undefined && input.patch.rowPageId !== null) {
          assertRowPageAssignable(ports, actor.spaceId, page.id, { id: input.rowId, rowPageId: input.patch.rowPageId }, { ignoreSameRow: true })
        }
        const patchValues = fitAgentRows(actor, current, [input.patch]).values[0]
        const inverseValues: Record<string, DbCellValue | null> | undefined = patchValues === undefined
          ? undefined
          : Object.fromEntries(
            Object.keys(patchValues).map((key) => {
              const prev = prior.values?.[key]
              return [key, prev === undefined ? null : Array.isArray(prev) ? [...prev] : prev]
            }),
          )
        const inverseTargetId = input.patch.rowPageId !== undefined && input.patch.rowPageId !== null
          ? input.patch.rowPageId
          : effectivePriorLinkedPageId
        const priorTargetPage = inverseTargetId === undefined ? undefined : ports.space.getPage(inverseTargetId)
        const priorTargetPageSnapshot = priorTargetPage !== undefined && priorTargetPage.spaceId === actor.spaceId
          ? {
            pageId: priorTargetPage.id,
            title: priorTargetPage.title,
            icon: priorTargetPage.icon,
          }
          : undefined
        const priorTargetMetaSnapshot = priorTargetPageSnapshot === undefined
          ? undefined
          : (() => {
            const meta = ports.domain.table('doc_meta').get(priorTargetPageSnapshot.pageId)
            return meta === undefined ? undefined : structuredClone(meta)
          })()
        type RestorePageInput = NonNullable<InferObject<typeof rowPatchFields>['restorePage']>
        const buildRestorePage = (createdPageId: string | undefined): RestorePageInput | undefined => {
          if (createdPageId !== undefined) {
            const headRevisionId = ports.space.getPage(createdPageId)?.headRevisionId
            return {
              pageId: createdPageId,
              removeCreatedPage: true,
              ...(headRevisionId === undefined ? {} : { initialHeadRevisionId: headRevisionId }),
            }
          }
          if (priorTargetPageSnapshot === undefined) return undefined
          const touchesTitle = input.patch.title !== undefined
          const touchesIcon = input.patch.icon !== undefined
          const touchesMeta = input.patch.owner !== undefined || input.patch.status !== undefined || input.patch.cover !== undefined
          if (!touchesTitle && !touchesIcon && !touchesMeta) return undefined
          return {
            pageId: priorTargetPageSnapshot.pageId,
            ...(touchesTitle ? { restoreTitle: true, title: priorTargetPageSnapshot.title } : {}),
            ...(touchesIcon ? { restoreIcon: true, icon: priorTargetPageSnapshot.icon } : {}),
            ...(touchesMeta
              ? priorTargetMetaSnapshot === undefined
                ? { restoreMeta: true, metaExisted: false }
                : {
                  restoreMeta: true,
                  metaExisted: true,
                  ...(priorTargetMetaSnapshot.status === undefined ? {} : { status: priorTargetMetaSnapshot.status }),
                  ...(priorTargetMetaSnapshot.project === undefined ? {} : { project: priorTargetMetaSnapshot.project }),
                  ...(priorTargetMetaSnapshot.owner === undefined ? {} : { owner: priorTargetMetaSnapshot.owner }),
                  ...(priorTargetMetaSnapshot.goal === undefined ? {} : { goal: priorTargetMetaSnapshot.goal }),
                  ...(priorTargetMetaSnapshot.agent === undefined ? {} : { agent: priorTargetMetaSnapshot.agent }),
                  ...(priorTargetMetaSnapshot.cover === undefined ? {} : { cover: priorTargetMetaSnapshot.cover }),
                }
              : {}),
          }
        }
        return {
          target: target(page),
          text: { key: 'doc.db-row-updated', params: { rowId: prior.id, title: input.patch.title ?? prior.title, ...(input.patch.status === undefined ? {} : { status: input.patch.status }) } },
          async apply() {
            const stored = ports.domain.table('doc_db').get(page.id)
            const before = readLatestDb(stored)
            const fit = fitAgentRows(actor, before, [input.patch])
            const latest = { ...before, schema: [...before.schema, ...fit.added] }
            const p = { ...input.patch, values: fit.values[0] }
            const restorePage = isUndo ? p.restorePage : undefined
            if (p.rowPageId !== undefined && p.rowPageId !== null) {
              assertRowPageAssignable(ports, actor.spaceId, page.id, { id: input.rowId, rowPageId: p.rowPageId }, { ignoreSameRow: true })
            }
            const orphanChildren = unclaimedActiveChildren(ports, page, latest.rows, stored?.unlinkedPageIds)
            const liveProjectedRow = readDocDb(ports, page.id).rows.find(row => row.id === input.rowId)
            let updatedRow: DbRowRecord | undefined
            let priorLinkedPageId: string | undefined
            let createdLinkedPageId: string | undefined
            let releaseCreateGuard: (() => void) | undefined
            let matched = false
            try {
              const rows = await Promise.all(latest.rows.map(async (row) => {
                if (row.id !== input.rowId || matched) return row
                matched = true
                priorLinkedPageId = row.rowPageId ?? liveProjectedRow?.rowPageId
                const nextValues = mergeDbValues(row.values, p.values)
                const {
                  values: _prevValues,
                  endDate: _prevEndDate,
                  note: _prevNote,
                  task: _prevTask,
                  hue: _prevHue,
                  cover: _prevCover,
                  icon: _prevIcon,
                  rowPageId: _prevRowPageId,
                  ...restRow
                } = row
                let resolvedRowPageId = resolveOptionalPatchField(p.rowPageId, row.rowPageId)
                if (p.rowPageId !== null && resolvedRowPageId === undefined) {
                  const matchedChild = takeMatchingChild(orphanChildren, row.title)
                  if (matchedChild !== undefined) {
                    resolvedRowPageId = matchedChild.id
                  } else if (p.title !== undefined && p.title.trim() !== '') {
                    releaseCreateGuard = enterInFlightDbChildGuard(ports, actor.spaceId, page.id)
                    const created = await guard(() => ports.space.createPage({
                      spaceId: actor.spaceId,
                      title: p.title!.trim(),
                      parentId: page.id,
                      actorId: spaceActorId(ports, actor),
                      authorPrincipalId: actor.id,
                      requestId: randomUUID(),
                      kind: 'content',
                      bodyKind: 'prose',
                      mediaType: 'text/markdown',
                      text: (p.note ?? row.note) ? `${p.note ?? row.note}\n` : '',
                    }))
                    resolvedRowPageId = created.page.id
                    createdLinkedPageId = created.page.id
                  }
                }
                const linkedOnAttach = p.rowPageId !== undefined && p.rowPageId !== null && p.title === undefined
                  ? ports.space.getPage(p.rowPageId)
                  : undefined
                const nextTitle = p.title ?? (linkedOnAttach !== undefined && linkedOnAttach.spaceId === actor.spaceId ? linkedOnAttach.title : undefined)
                const nextEndDate = resolveOptionalPatchField(p.endDate, row.endDate)
                const nextNote = resolveOptionalPatchField(p.note, row.note)
                const nextTask = resolveOptionalPatchField(p.task, row.task)
                const nextHue = resolveOptionalPatchField(p.hue, row.hue)
                const nextCover = resolveOptionalPatchField(p.cover, row.cover)
                const nextIcon = resolveOptionalPatchField(p.icon, row.icon)
                const nextRow: DbRowRecord = {
                  ...restRow,
                  ...(nextTitle === undefined ? {} : { title: nextTitle }),
                  ...(p.status === undefined ? {} : { status: p.status }),
                  ...(p.owner === undefined ? {} : { owner: p.owner }),
                  ...(p.date === undefined ? {} : { date: p.date }),
                  ...(nextEndDate === undefined ? {} : { endDate: nextEndDate }),
                  ...(p.area === undefined ? {} : { area: [...p.area] }),
                  ...(p.risk === undefined ? {} : { risk: p.risk }),
                  ...(nextNote === undefined ? {} : { note: nextNote }),
                  ...(nextTask === undefined ? {} : { task: nextTask }),
                  ...(nextHue === undefined ? {} : { hue: nextHue }),
                  ...(nextCover === undefined ? {} : { cover: nextCover }),
                  ...(nextIcon === undefined ? {} : { icon: nextIcon }),
                  ...(resolvedRowPageId === undefined ? {} : { rowPageId: resolvedRowPageId }),
                  ...(isUndo ? {} : { editedAt: ports.now(), editedBy: actor.id }),
                  ...(nextValues === undefined ? {} : { values: nextValues }),
                }
                updatedRow = nextRow
                return nextRow
              }))
              if (updatedRow === undefined) throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
              const unlinkedSet = new Set(stored?.unlinkedPageIds ?? [])
              if (restorePage?.removeCreatedPage === true) {
                unlinkedSet.delete(restorePage.pageId)
              } else if (p.rowPageId === null && priorLinkedPageId !== undefined) {
                unlinkedSet.add(priorLinkedPageId)
              } else if (p.rowPageId !== undefined && p.rowPageId !== null) {
                if (priorLinkedPageId !== undefined && priorLinkedPageId !== p.rowPageId) {
                  unlinkedSet.add(priorLinkedPageId)
                }
                unlinkedSet.delete(p.rowPageId)
              } else if (updatedRow.rowPageId !== undefined) {
                unlinkedSet.delete(updatedRow.rowPageId)
              }
              const nextUnlinked = unlinkedSet.size === 0 ? undefined : [...unlinkedSet]

              const metaTargetPageId = restorePage?.pageId ?? updatedRow.rowPageId ?? (p.rowPageId === null ? priorLinkedPageId : undefined)
              const linked = metaTargetPageId === undefined ? undefined : ports.space.getPage(metaTargetPageId)
              const validLinked = linked !== undefined && linked.spaceId === actor.spaceId && linked.lifecycle !== 'purged' ? linked : undefined
              const rollbackPageSnap = validLinked === undefined ? undefined : {
                title: validLinked.title,
                icon: validLinked.icon,
                updatedAt: validLinked.updatedAt,
              }
              const rollbackMetaSnap = validLinked === undefined ? undefined : ports.domain.table('doc_meta').get(validLinked.id)
              const priorMetaClone = rollbackMetaSnap === undefined ? undefined : structuredClone(rollbackMetaSnap)
              let pagePropsMutated = false
              let metaMutated = false
              let linkedChanged = validLinked !== undefined && createdLinkedPageId === validLinked.id
              const rollbackLinked = async (): Promise<void> => {
                if (validLinked !== undefined) {
                  if (metaMutated) {
                    try {
                      await ports.domain.transaction((tx) => {
                        if (priorMetaClone !== undefined) tx.table('doc_meta').put(validLinked.id, priorMetaClone)
                        else tx.table('doc_meta').delete(validLinked.id)
                      })
                    } catch (_rollbackError) {
                      // Best-effort rollback restores doc_meta after a failed linked row update.
                    }
                  }
                  if (pagePropsMutated && rollbackPageSnap !== undefined) {
                    try {
                      await ports.space.restorePageSnapshot(validLinked.id, rollbackPageSnap)
                    } catch (_rollbackError) {
                      // Best-effort rollback restores page title, icon, and updatedAt.
                    }
                  }
                }
                if (createdLinkedPageId !== undefined) {
                  try {
                    await ports.space.deletePage(createdLinkedPageId)
                  } catch (_rollbackError) {
                    // Best-effort cleanup removes a newly created implicit page when doc_meta or doc_db aborts.
                  }
                }
              }

              if (restorePage?.removeCreatedPage === true && validLinked !== undefined) {
                const hasActiveComments = ports.space.listComments(validLinked.id).some(comment => comment.deletedAt === null)
                const hasActiveChildren = ports.space.listPages(actor.spaceId).some(child => child.parentId === validLinked.id && child.lifecycle !== 'purged')
                const hasBodyEdits = ports.space.listRevisions(validLinked.id).length > 1
                  || (restorePage.initialHeadRevisionId !== undefined && validLinked.headRevisionId !== restorePage.initialHeadRevisionId)
                if (hasActiveComments || hasActiveChildren || hasBodyEdits) {
                  throw new SpaceStateError('activity/changed-since', `implicit page '${validLinked.id}' changed since creation`)
                }
                // Delete the implicit page atomically BEFORE saving doc_db so delete aborts leave both stores untouched.
                const deletedSnap = ports.space.snapshotDeletedPage(validLinked.id)
                await ports.space.deletePage(validLinked.id)
                try {
                  await saveDocDb(ports, page, actor, { ...latest, rows, unlinkedPageIds: nextUnlinked })
                } catch (error) {
                  if (deletedSnap !== undefined) {
                    try {
                      await ports.space.restoreDeletedPage(deletedSnap)
                    } catch (_rollbackError) {
                      // Best-effort rollback restores the deleted implicit page and its revisions.
                    }
                  }
                  throw error
                }
              } else {
                try {
                  // Restore or update linked page title/icon and doc_meta BEFORE saving doc_db so an aborted
                  // page or metadata write never leaves the row unlinked or out of sync.
                  if (validLinked !== undefined) {
                    if (restorePage !== undefined) {
                      const titlePatch = restorePage.restoreTitle === true && restorePage.title !== undefined
                        ? { title: restorePage.title }
                        : {}
                      const iconPatch = restorePage.restoreIcon === true ? { icon: restorePage.icon ?? null } : {}
                      if (Object.keys(titlePatch).length > 0 || Object.keys(iconPatch).length > 0) {
                        await guard(() => ports.space.updatePage(validLinked.id, { ...titlePatch, ...iconPatch }))
                        pagePropsMutated = true
                        linkedChanged = true
                      }
                      if (restorePage.restoreMeta === true) {
                        await ports.domain.transaction((tx) => {
                          if (restorePage.metaExisted === false) {
                            tx.table('doc_meta').delete(validLinked.id)
                          } else {
                            const metaRev = nextDbRev(ports, ports.space.getPage(validLinked.id)!)
                            tx.table('doc_meta').put(validLinked.id, {
                              pageId: validLinked.id,
                              spaceId: actor.spaceId,
                              rev: metaRev,
                              ...(restorePage.status === undefined ? {} : { status: restorePage.status }),
                              ...(restorePage.project === undefined ? {} : { project: restorePage.project }),
                              ...(restorePage.owner === undefined ? {} : { owner: restorePage.owner }),
                              ...(restorePage.goal === undefined ? {} : { goal: restorePage.goal }),
                              ...(restorePage.agent === undefined ? {} : { agent: restorePage.agent }),
                              ...(restorePage.cover === undefined ? {} : { cover: restorePage.cover }),
                            })
                          }
                        })
                        metaMutated = true
                        linkedChanged = true
                      }
                    } else {
                      if ((p.title !== undefined && p.rowPageId !== null && createdLinkedPageId !== validLinked.id) || p.icon !== undefined) {
                        const titlePatch = p.title === undefined || p.rowPageId === null || createdLinkedPageId === validLinked.id
                          ? {}
                          : { title: p.title.trim() || 'Untitled' }
                        const iconPatch = p.icon === undefined ? {} : { icon: p.icon === null || p.icon === '' ? null : p.icon }
                        if (Object.keys(titlePatch).length > 0 || Object.keys(iconPatch).length > 0) {
                          await guard(() => ports.space.updatePage(validLinked.id, { ...titlePatch, ...iconPatch }))
                          pagePropsMutated = true
                          linkedChanged = true
                        }
                      }
                      if (p.owner !== undefined || p.status !== undefined || p.cover !== undefined) {
                        const priorMeta = ports.domain.table('doc_meta').get(validLinked.id)
                        const nextOwner = p.owner !== undefined ? (p.owner.trim() === '' ? undefined : p.owner) : priorMeta?.owner
                        const nextMetaCover = p.cover !== undefined
                          ? (p.cover === null || p.cover.trim() === '' ? undefined : p.cover)
                          : priorMeta?.cover
                        const nextStatus = p.status !== undefined && isDocStatus(p.status) ? p.status : priorMeta?.status
                        const metaRev = nextDbRev(ports, ports.space.getPage(validLinked.id)!)
                        await ports.domain.transaction((tx) => {
                          tx.table('doc_meta').put(validLinked.id, {
                            pageId: validLinked.id,
                            spaceId: actor.spaceId,
                            rev: metaRev,
                            ...(nextStatus === undefined ? {} : { status: nextStatus }),
                            ...(priorMeta?.project === undefined ? {} : { project: priorMeta.project }),
                            ...(nextOwner === undefined ? {} : { owner: nextOwner }),
                            ...(priorMeta?.goal === undefined ? {} : { goal: priorMeta.goal }),
                            ...(priorMeta?.agent === undefined ? {} : { agent: priorMeta.agent }),
                            ...(nextMetaCover === undefined ? {} : { cover: nextMetaCover }),
                          })
                        })
                        metaMutated = true
                        linkedChanged = true
                      }
                    }
                  }
                  await saveDocDb(ports, page, actor, { ...latest, rows, unlinkedPageIds: nextUnlinked })
                } catch (error) {
                  await rollbackLinked()
                  throw error
                }
              }
              const patches: EntityPatch[] = [dbPatch(page.id, currentLinkedRev(ports, ports.space.getPage(page.id)!))]
              if (linkedChanged && validLinked !== undefined && restorePage?.removeCreatedPage !== true) {
                const latestLinked = ports.space.getPage(validLinked.id)
                if (latestLinked !== undefined) patches.push(dbPatch(validLinked.id, currentLinkedRev(ports, latestLinked)))
              }
              // Track the detached or repointed prior page revision in touched so undo cannot clobber later edits to it.
              if (priorLinkedPageId !== undefined && (p.rowPageId === null || (p.rowPageId !== undefined && p.rowPageId !== priorLinkedPageId))) {
                const priorPage = ports.space.getPage(priorLinkedPageId)
                if (
                  priorPage !== undefined
                  && priorPage.spaceId === actor.spaceId
                  && priorPage.lifecycle !== 'purged'
                  && !patches.some(patch => patch.id === priorLinkedPageId)
                ) {
                  patches.push(dbPatch(priorLinkedPageId, currentLinkedRev(ports, priorPage)))
                }
              }
              return {
                value: { ...(createdLinkedPageId === undefined ? {} : { createdLinkedPageId }) },
                patches,
              }
            } finally {
              releaseCreateGuard?.()
            }
          },
          inverse: (outcome) => {
            const restorePayload = buildRestorePage(outcome.value.createdLinkedPageId)
            return {
              action: 'updateDbRow',
              input: {
                docId: page.id,
                rowId: input.rowId,
                patch: {
                  ...(input.patch.title !== undefined || (input.patch.rowPageId !== undefined && input.patch.rowPageId !== null)
                    ? { title: prior.title }
                    : {}),
                  ...(input.patch.status === undefined ? {} : { status: prior.status }),
                  ...(input.patch.owner === undefined ? {} : { owner: prior.owner }),
                  ...(input.patch.date === undefined ? {} : { date: prior.date }),
                  ...(input.patch.endDate === undefined ? {} : { endDate: prior.endDate ?? null }),
                  ...(input.patch.area === undefined ? {} : { area: [...prior.area] }),
                  ...(input.patch.risk === undefined ? {} : { risk: prior.risk }),
                  ...(input.patch.note === undefined ? {} : { note: prior.note ?? null }),
                  ...(input.patch.task === undefined ? {} : { task: prior.task ?? null }),
                  ...(input.patch.hue === undefined ? {} : { hue: prior.hue ?? null }),
                  ...(input.patch.cover === undefined ? {} : { cover: prior.cover ?? null }),
                  ...(input.patch.icon === undefined ? {} : { icon: prior.icon ?? null }),
                  ...(outcome.value.createdLinkedPageId !== undefined
                    ? { rowPageId: null }
                    : input.patch.rowPageId !== undefined
                      ? { rowPageId: effectivePriorLinkedPageId ?? null }
                      : effectivePriorLinkedPageId === undefined && input.patch.title !== undefined && input.patch.title.trim() === ''
                        ? { rowPageId: null }
                        : {}),
                  ...(restorePayload === undefined ? {} : { restorePage: restorePayload }),
                  ...(inverseValues === undefined ? {} : { values: inverseValues }),
                },
              },
            }
          },
        }
      },
    } satisfies ActionDefinition<UpdateDbRowInput, { createdLinkedPageId?: string }>),

    workspace.registerAction('deleteDbRows', {
      authority: 'routine',
      aliases: ['removeDbRows'],
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Delete one or more rows from a database doc.',
      lockKeys: dbLockKey,
      input: deleteDbRowsInput,
      plan(input, actor) {
        const page = ownDbDoc(ports, input.docId, actor)
        const removeSet = new Set(input.rowIds)
        const storedPlan = ports.domain.table('doc_db').get(page.id)
        const current = readStoredDocDb(ports, page.id)
        const projectedPlanLinks = resolveRowLinkByIndex(ports, page, current.rows, storedPlan?.unlinkedPageIds)
        const projectedPlanRows = current.rows.map((row, idx) =>
          row.rowPageId === undefined && removeSet.has(row.id) && projectedPlanLinks.has(idx)
            ? { ...row, rowPageId: projectedPlanLinks.get(idx)! }
            : row)
        const { deletedRows: removed } = splitRowsById(projectedPlanRows, removeSet)
        if (removed.length === 0) throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
        let removedEntries = projectedPlanRows.flatMap((row, at) => removeSet.has(row.id) ? [{ row, at }] : [])
        return {
          target: target(page),
          text: { key: 'doc.db-rows-deleted', params: { count: removed.length } },
          async apply() {
            const stored = ports.domain.table('doc_db').get(page.id)
            const priorStored = stored === undefined ? undefined : structuredClone(stored)
            const latest = readLatestDb(stored)
            // Materialize pre-deletion projected rowPageId bindings for rows being deleted so detached snapshots survive.
            const projectedLinks = resolveRowLinkByIndex(ports, page, latest.rows, stored?.unlinkedPageIds)
            const projectedRows = latest.rows.map((row, idx) =>
              row.rowPageId === undefined && removeSet.has(row.id) && projectedLinks.has(idx)
                ? { ...row, rowPageId: projectedLinks.get(idx)! }
                : row)
            removedEntries = projectedRows.flatMap((row, at) => removeSet.has(row.id) ? [{ row, at }] : [])
            const { deletedRows, keptRows: rows } = splitRowsById(projectedRows, removeSet)
            const trashEntries: { readonly id: string; readonly row: DbRowRecord; readonly shouldTrash: boolean; readonly prior: DocTrashRow | undefined }[] = []
            for (const row of deletedRows) {
              if (row.rowPageId === undefined) continue
              const linked = ports.space.getPage(row.rowPageId)
              if (linked === undefined || linked.spaceId !== actor.spaceId || linked.lifecycle === 'purged') continue
              const priorTrash = ports.domain.table('doc_trash').get(linked.id)
              if (linked.lifecycle === 'trashed' && priorTrash?.detachedRow !== undefined) continue
              trashEntries.push({
                id: linked.id,
                row,
                shouldTrash: linked.lifecycle === 'active',
                prior: priorTrash === undefined ? undefined : structuredClone(priorTrash),
              })
            }
            const restoreTrash = (tx: { table(name: 'doc_trash'): { put(k: string, v: DocTrashRow): void; delete(k: string): void } }): void => {
              for (const entry of trashEntries) {
                if (entry.prior !== undefined) tx.table('doc_trash').put(entry.id, entry.prior)
                else tx.table('doc_trash').delete(entry.id)
              }
            }
            // Record detached snapshots before removing rows or trashing pages so reconciliation never
            // observes an unclaimed active child without its original row metadata.
            if (trashEntries.length > 0) {
              await ports.domain.transaction((tx) => {
                for (const { id, row, shouldTrash, prior } of trashEntries) {
                  tx.table('doc_trash').put(id, prior !== undefined
                    ? { ...prior, detachedRow: { dbPageId: page.id, row: structuredClone(row), trashedByRowDelete: shouldTrash } }
                    : {
                      pageId: id,
                      spaceId: actor.spaceId,
                      with: id,
                      by: actor.id,
                      detachedRow: { dbPageId: page.id, row: structuredClone(row), trashedByRowDelete: shouldTrash },
                    })
                }
              })
            }
            let rev: number
            try {
              rev = await saveDocDb(ports, page, actor, { ...latest, rows })
            } catch (error) {
              if (trashEntries.length > 0) {
                await ports.domain.transaction((tx) => { restoreTrash(tx) })
              }
              throw error
            }
            const toTrashIds = trashEntries.filter(entry => entry.shouldTrash).map(entry => entry.id)
            try {
              if (toTrashIds.length > 0) {
                await guard(() => ports.space.trashPages(toTrashIds))
              }
            } catch (error) {
              await ports.domain.transaction((tx) => {
                if (priorStored !== undefined) tx.table('doc_db').put(page.id, priorStored)
                else tx.table('doc_db').delete(page.id)
                restoreTrash(tx)
              })
              throw error
            }
            const patches: EntityPatch[] = [dbPatch(page.id, rev)]
            for (const entry of trashEntries) {
              if (!entry.shouldTrash) continue
              const trashedPage = ports.space.getPage(entry.id)
              if (trashedPage !== undefined) patches.push(dbPatch(entry.id, currentLinkedRev(ports, trashedPage)))
            }
            return { value: { count: deletedRows.length }, patches }
          },
          inverse: () => ({
            action: 'importDbCsv',
            input: {
              docId: page.id,
              rows: removedEntries.map(({ row: r, at }) => {
                const values = cloneDbValues(r.values)
                return {
                  id: r.id,
                  at,
                  title: r.title,
                  status: r.status,
                  owner: r.owner,
                  date: r.date,
                  ...(r.endDate === undefined ? {} : { endDate: r.endDate }),
                  area: [...r.area],
                  risk: r.risk,
                  ...(r.note === undefined ? {} : { note: r.note }),
                  ...(r.task === undefined ? {} : { task: r.task }),
                  ...(r.hue === undefined ? {} : { hue: r.hue }),
                  ...(r.cover === undefined ? {} : { cover: r.cover }),
                  ...(r.icon === undefined ? {} : { icon: r.icon }),
                  ...(r.rowPageId === undefined ? {} : { rowPageId: r.rowPageId }),
                  ...(r.createdAt === undefined ? {} : { createdAt: r.createdAt }),
                  ...(r.createdBy === undefined ? {} : { createdBy: r.createdBy }),
                  ...(r.editedAt === undefined ? {} : { editedAt: r.editedAt }),
                  ...(r.editedBy === undefined ? {} : { editedBy: r.editedBy }),
                  ...(r.uid === undefined ? {} : { uid: r.uid }),
                  ...(values === undefined ? {} : { values }),
                }
              }),
            },
          }),
        }
      },
    } satisfies ActionDefinition<DeleteDbRowsInput, { count: number }>),

    workspace.registerAction('duplicateDbRow', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Duplicate an existing row in a database doc.',
      lockKeys: dbLockKey,
      input: duplicateDbRowInput,
      plan(input, actor) {
        const page = ownDbDoc(ports, input.docId, actor)
        const current = readStoredDocDb(ports, page.id)
        const source = current.rows.find(row => row.id === input.rowId)
        if (source === undefined) throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
        const copyId = `r-${randomUUID().slice(0, 8)}`
        const suffix = input.suffix ?? ' (copy)'
        return {
          target: target(page),
          text: { key: 'doc.db-row-duplicated', params: { rowId: source.id, title: source.title } },
          async apply() {
            const stored = ports.domain.table('doc_db').get(page.id)
            const latest = readLatestDb(stored)
            const index = latest.rows.findIndex(row => row.id === input.rowId)
            const liveSource = index >= 0 ? latest.rows[index]! : source
            const values = cloneDbValues(liveSource.values)
            const nowMs = ports.now()
            const { values: _srcValues, rowPageId: _srcPage, ...restSource } = liveSource
            const copy: DbRowRecord = {
              ...restSource,
              id: copyId,
              title: `${liveSource.title}${suffix}`,
              area: [...liveSource.area],
              createdAt: nowMs,
              createdBy: actor.id,
              editedAt: nowMs,
              editedBy: actor.id,
              uid: nextUniqueRowSeq(latest.rows),
              ...(values === undefined ? {} : { values }),
            }
            const rows = index < 0
              ? [...latest.rows, copy]
              : [...latest.rows.slice(0, index + 1), copy, ...latest.rows.slice(index + 1)]
            const rev = await saveDocDb(ports, page, actor, { ...latest, rows })
            return { value: { id: copyId }, patches: [dbPatch(page.id, rev)] }
          },
          inverse: outcome => ({ action: 'deleteDbRows', input: { docId: page.id, rowIds: [outcome.value.id] } }),
        }
      },
    } satisfies ActionDefinition<DuplicateDbRowInput, { id: string }>),

    workspace.registerAction('saveDbViews', {
      authority: 'routine',
      aliases: ['updateDbSchema', 'saveDbSchema'],
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Update views, property schema columns, and/or row templates of a database doc.',
      lockKeys: dbLockKey,
      input: saveDbViewsInput,
      plan(input, actor) {
        const page = ownDbDoc(ports, input.docId, actor)
        const prior = readStoredDocDb(ports, page.id)
        const buildInversePatches = (rows: readonly DbRowRecord[]): JsonRecord[] | undefined => {
          if (input.rowPatches === undefined || input.rowPatches.length === 0) return undefined
          const byId = new Map(rows.map(r => [r.id, r]))
          const out: JsonRecord[] = []
          for (const patch of input.rowPatches) {
            const prev = byId.get(patch.rowId)
            if (prev === undefined) continue
            const inv: JsonRecord = { rowId: prev.id }
            if (patch.status !== undefined) inv['status'] = prev.status
            if (patch.owner !== undefined) inv['owner'] = prev.owner
            if (patch.date !== undefined) inv['date'] = prev.date
            if (patch.endDate !== undefined) inv['endDate'] = prev.endDate ?? null
            if (patch.area !== undefined) inv['area'] = [...prev.area]
            if (patch.risk !== undefined) inv['risk'] = prev.risk
            if (patch.values !== undefined) {
              const vals: JsonRecord = {}
              for (const key of Object.keys(patch.values)) {
                const oldVal = prev.values?.[key]
                vals[key] = oldVal === undefined ? null : Array.isArray(oldVal) ? [...oldVal] : oldVal
              }
              inv['values'] = vals
            }
            out.push(inv)
          }
          return out.length === 0 ? undefined : out
        }
        let inverseRowPatches = buildInversePatches(prior.rows)
        return {
          target: target(page),
          text: { key: 'doc.db-views-saved', params: { title: page.title } },
          async apply() {
            const stored = ports.domain.table('doc_db').get(page.id)
            const latest = readLatestDb(stored)
            inverseRowPatches = buildInversePatches(latest.rows)
            let nextRows = latest.rows
            if (input.rowPatches !== undefined && input.rowPatches.length > 0) {
              const patchById = new Map(input.rowPatches.map(p => [p.rowId, p]))
              const nowMs = ports.now()
              nextRows = latest.rows.map((row) => {
                const patch = patchById.get(row.id)
                if (patch === undefined) return row
                const mergedValues: Record<string, DbCellValue> = {}
                if (row.values !== undefined) {
                  for (const [k, v] of Object.entries(row.values)) {
                    mergedValues[k] = Array.isArray(v) ? [...v] : v
                  }
                }
                if (patch.values !== undefined) {
                  for (const [k, v] of Object.entries(patch.values)) {
                    if (v === null) Reflect.deleteProperty(mergedValues, k)
                    else mergedValues[k] = Array.isArray(v) ? [...v] : v
                  }
                }
                const hasValues = Object.keys(mergedValues).length > 0
                const nextEndDate = patch.endDate === undefined ? row.endDate : (patch.endDate ?? undefined)
                const { values: _prevValues, endDate: _prevEndDate, ...restRow } = row
                return {
                  ...restRow,
                  ...(patch.status === undefined ? {} : { status: patch.status }),
                  ...(patch.owner === undefined ? {} : { owner: patch.owner }),
                  ...(patch.date === undefined ? {} : { date: patch.date }),
                  ...(nextEndDate === undefined ? {} : { endDate: nextEndDate }),
                  ...(patch.area === undefined ? {} : { area: [...patch.area] }),
                  ...(patch.risk === undefined ? {} : { risk: patch.risk }),
                  editedAt: nowMs,
                  editedBy: actor.id,
                  ...(hasValues ? { values: mergedValues } : {}),
                }
              })
            }
            const rev = await saveDocDb(ports, page, actor, {
              views: input.views === undefined ? latest.views : input.views.map(cleanDbView),
              schema: input.schema === undefined ? latest.schema : input.schema.map(cleanSchemaCol),
              rows: nextRows,
              ...(input.templates === undefined
                ? (latest.templates === undefined ? {} : { templates: latest.templates })
                : { templates: input.templates.map(cleanRowTemplate) }),
            })
            return { value: null, patches: [dbPatch(page.id, rev)] }
          },
          inverse: () => ({
            action: 'saveDbViews',
            input: {
              docId: page.id,
              views: prior.views.map(toJsonDbView),
              schema: prior.schema.map(toJsonSchemaCol),
              ...(prior.templates === undefined ? { templates: [] } : { templates: prior.templates.map(toJsonRowTemplate) }),
              ...(inverseRowPatches === undefined ? {} : { rowPatches: inverseRowPatches }),
            },
          }),
        }
      },
    } satisfies ActionDefinition<SaveDbViewsInput, null>),

    workspace.registerAction('reorderDbRows', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Reorder rows of a database doc while preserving every stored row.',
      lockKeys: dbLockKey,
      input: reorderDbRowsInput,
      plan(input, actor) {
        const page = ownDbDoc(ports, input.docId, actor)
        const prior = readStoredDocDb(ports, page.id)
        const priorOrder = prior.rows.map(r => r.id)
        return {
          target: target(page),
          text: { key: 'doc.db-rows-reordered', params: { title: page.title } },
          async apply() {
            const stored = ports.domain.table('doc_db').get(page.id)
            const latest = readLatestDb(stored)
            const byId = new Map(latest.rows.map(r => [r.id, r]))
            const placed = new Set<string>()
            const ordered: DbRowRecord[] = []
            for (const id of input.rowIds) {
              const found = byId.get(id)
              if (found !== undefined && !placed.has(id)) {
                placed.add(id)
                ordered.push(found)
              }
            }
            for (const row of latest.rows) {
              if (!placed.has(row.id)) ordered.push(row)
            }
            const rev = await saveDocDb(ports, page, actor, { ...latest, rows: ordered })
            return { value: null, patches: [dbPatch(page.id, rev)] }
          },
          inverse: () => ({
            action: 'reorderDbRows',
            input: { docId: page.id, rowIds: priorOrder },
          }),
        }
      },
    } satisfies ActionDefinition<ReorderDbRowsInput, null>),

    workspace.registerAction('importDbCsv', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Bulk-import rows into a database doc.',
      lockKeys: dbLockKey,
      input: importDbCsvInput,
      plan(input, actor, context) {
        const isUndo = context?.isUndo === true
        const page = ownDbDoc(ports, input.docId, actor)
        const nowMs = ports.now()
        const today = new Date(nowMs).toISOString().slice(0, 10)
        const existingRows = readStoredDocDb(ports, page.id).rows
        let nextSeq = nextUniqueRowSeq(existingRows)
        const fit = fitAgentRows(actor, readStoredDocDb(ports, page.id), input.rows)
        const added: DbRowRecord[] = input.rows.map((row, index) => {
          const values = cloneDbValues(fit.values[index])
          const rowMeta = isUndo
            ? row
            : {
              ...row,
              createdAt: row.createdAt ?? nowMs,
              createdBy: row.createdBy ?? actor.id,
              editedAt: row.editedAt ?? nowMs,
              editedBy: row.editedBy ?? actor.id,
              uid: row.uid ?? nextSeq++,
            }
          return {
            id: row.id ?? `r-${randomUUID().slice(0, 8)}`,
            title: row.title,
            status: row.status ?? 'todo',
            owner: row.owner ?? actor.id,
            date: row.date ?? today,
            ...(row.endDate === undefined ? {} : { endDate: row.endDate }),
            area: row.area ?? [],
            risk: row.risk ?? 'low',
            ...optionalRowFields(rowMeta, values),
          }
        })
        assertUniqueRowIds(existingRows, added)
        resolveCsvUntrashIds(ports, page.id, actor.spaceId, added, isUndo)
        return {
          target: target(page),
          text: { key: 'doc.db-csv-imported', params: { count: added.length } },
          async apply() {
            const stored = ports.domain.table('doc_db').get(page.id)
            const priorStored = stored === undefined ? undefined : structuredClone(stored)
            const before = readLatestDb(stored)
            const latest = { ...before, schema: [...before.schema, ...fit.added] }
            assertUniqueRowIds(latest.rows, added)
            const { untrashIds, stripDetachedOnlyIds } = resolveCsvUntrashIds(ports, page.id, actor.spaceId, added, isUndo)
            const importedPageIds = added.flatMap(row => row.rowPageId === undefined ? [] : [row.rowPageId])
            const nextUnlinked = withoutUnlinkedIds(stored?.unlinkedPageIds, importedPageIds)
            const hasPositions = input.rows.some(row => row.at !== undefined)
            let nextRows: DbRowRecord[]
            if (!hasPositions) {
              nextRows = [...latest.rows, ...added]
            } else {
              nextRows = [...latest.rows]
              const positioned: { readonly row: DbRowRecord; readonly at: number; readonly seq: number }[] = []
              const appended: DbRowRecord[] = []
              input.rows.forEach((raw, seq) => {
                const built = added[seq]!
                if (raw.at !== undefined) positioned.push({ row: built, at: raw.at, seq })
                else appended.push(built)
              })
              positioned.sort((a, b) => a.at - b.at || a.seq - b.seq)
              for (const item of positioned) {
                const idx = Math.max(0, Math.min(item.at, nextRows.length))
                nextRows.splice(idx, 0, item.row)
              }
              if (appended.length > 0) nextRows.push(...appended)
            }
            const priorPageSnapshots = new Map<string, PageLifecycleSnapshot>()
            for (const id of untrashIds) {
              const priorPage = ports.space.getPage(id)
              if (priorPage !== undefined) priorPageSnapshots.set(id, capturePageLifecycleSnapshot(priorPage))
            }
            // Save restored rows BEFORE untrashing pages or deleting doc_trash snapshots so a failing
            // doc_db write leaves both the trashed pages and their detached snapshots intact.
            let rev = await saveDocDb(ports, page, actor, { ...latest, rows: nextRows, unlinkedPageIds: nextUnlinked })
            const untrashedDone: string[] = []
            try {
              for (const id of untrashIds) {
                await guard(() => ports.space.untrashPage(id))
                untrashedDone.push(id)
              }
              if (untrashIds.length > 0 || stripDetachedOnlyIds.length > 0) {
                rev = nextDbRev(ports, page, nextRows)
                const finalRecord: DocDbRow = {
                  pageId: page.id,
                  spaceId: actor.spaceId,
                  views: [...latest.views],
                  schema: [...latest.schema],
                  rows: nextRows,
                  ...(latest.templates === undefined || latest.templates.length === 0 ? {} : { templates: [...latest.templates] }),
                  ...(nextUnlinked === undefined || nextUnlinked.length === 0 ? {} : { unlinkedPageIds: [...nextUnlinked] }),
                  rev,
                }
                await ports.domain.transaction((tx) => {
                  tx.table('doc_db').put(page.id, finalRecord)
                  for (const id of untrashIds) tx.table('doc_trash').delete(id)
                  for (const id of stripDetachedOnlyIds) {
                    const existingTrash = ports.domain.table('doc_trash').get(id)
                    if (existingTrash === undefined) continue
                    const { detachedRow: _detached, ...keptTrash } = existingTrash
                    tx.table('doc_trash').put(id, keptTrash)
                  }
                })
              }
            } catch (error) {
              for (const id of [...untrashedDone].reverse()) {
                const snap = priorPageSnapshots.get(id)
                if (snap === undefined) continue
                try {
                  await ports.space.restorePageSnapshot(id, snap)
                } catch (_rollbackError) {
                  // Best-effort rollback restores exact prior page state and updatedAt so undo retries remain valid.
                }
              }
              await ports.domain.transaction((tx) => {
                if (priorStored !== undefined) tx.table('doc_db').put(page.id, priorStored)
                else tx.table('doc_db').delete(page.id)
              })
              throw error
            }
            const patches: EntityPatch[] = [dbPatch(page.id, rev)]
            for (const id of untrashIds) {
              const untrashedPage = ports.space.getPage(id)
              if (untrashedPage !== undefined) patches.push(dbPatch(id, currentLinkedRev(ports, untrashedPage)))
            }
            return { value: { count: added.length, ids: added.map(row => row.id) }, patches }
          },
          inverse: outcome => outcome.value.ids.length === 0 ? undefined : ({
            action: 'deleteDbRows',
            input: { docId: page.id, rowIds: outcome.value.ids },
          }),
        }
      },
    } satisfies ActionDefinition<ImportDbCsvInput, { count: number; ids: string[] }>),

    workspace.registerAction('openDbRowPage', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Open or lazily create the linked Space page for a database row.',
      lockKeys: dbLockKey,
      input: openDbRowPageInput,
      plan(input, actor) {
        const page = ownDbDoc(ports, input.docId, actor)
        const current = readStoredDocDb(ports, page.id)
        const targetRow = current.rows.find(row => row.id === input.rowId)
        if (targetRow === undefined) throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
        return {
          target: target(page),
          text: { key: 'doc.db-row-opened', params: { rowId: targetRow.id, title: targetRow.title || 'Untitled' } },
          async apply() {
            const stored = ports.domain.table('doc_db').get(page.id)
            const latest = readLatestDb(stored)
            const row = latest.rows.find(item => item.id === input.rowId)
            if (row === undefined) throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
            if (row.rowPageId !== undefined) {
              const existing = ports.space.getPage(row.rowPageId)
              if (existing !== undefined && existing.spaceId === actor.spaceId && existing.lifecycle === 'active') {
                return { value: { pageId: existing.id }, patches: [] }
              }
            }
            const matchedChild = takeMatchingChild(unclaimedActiveChildren(ports, page, latest.rows, stored?.unlinkedPageIds), row.title)
            if (matchedChild !== undefined) {
              const rows = replaceFirstRow(latest.rows, row.id, item => ({ ...item, rowPageId: matchedChild.id, title: matchedChild.title }))
              const rev = await saveDocDb(ports, page, actor, { ...latest, rows })
              return { value: { pageId: matchedChild.id }, patches: [dbPatch(page.id, rev)] }
            }
            return withInFlightDbChildGuard(ports, actor.spaceId, page.id, async () => {
              const created = await guard(() => ports.space.createPage({
                spaceId: actor.spaceId,
                title: row.title.trim() || 'Untitled',
                parentId: page.id,
                actorId: spaceActorId(ports, actor),
                authorPrincipalId: actor.id,
                requestId: randomUUID(),
                kind: 'content',
                bodyKind: 'prose',
                mediaType: 'text/markdown',
                text: row.note ? `${row.note}\n` : '',
              }))
              const rows = replaceFirstRow(latest.rows, row.id, item => ({ ...item, rowPageId: created.page.id }))
              let rev: number
              try {
                rev = await saveDocDb(ports, page, actor, { ...latest, rows })
              } catch (error) {
                try {
                  await ports.space.deletePage(created.page.id)
                } catch (_rollbackError) {
                  // Best-effort cleanup removes a newly created row page when doc_db aborts.
                }
                throw error
              }
              const pageRev = Math.max(1, Date.parse(created.page.updatedAt))
              return {
                value: { pageId: created.page.id },
                patches: [dbPatch(page.id, rev), dbPatch(created.page.id, pageRev)],
              }
            })
          },
        }
      },
    } satisfies ActionDefinition<OpenDbRowPageInput, { pageId: string }>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
