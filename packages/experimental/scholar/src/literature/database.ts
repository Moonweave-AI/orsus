/**
 * Writes one Space database row per paper through the workspace action service.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/database
 */

import { createHash } from 'node:crypto'
import { EntityId, type WorkspaceActor, type WorkspaceDomainService } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { LiteratureError } from './errors.ts'
import type { Candidate, ExtractionRoute, PaperAnalysis } from './types.ts'

/** Columns of the literature database in display order. `name` is the row title. */
export const LITERATURE_COLUMNS = [
  { id: 'name', name: 'Paper', type: 'text', show: true, locked: true },
  { id: 'problem', name: 'Problem', type: 'text', show: true },
  { id: 'idea', name: 'Core idea', type: 'text', show: true },
  { id: 'equations', name: 'Key equations', type: 'text', show: false },
  { id: 'datasets', name: 'Datasets', type: 'multi', show: true },
  { id: 'baselines', name: 'Baselines', type: 'multi', show: true },
  { id: 'numbers', name: 'Headline numbers', type: 'multi', show: true },
  { id: 'limitations', name: 'Limitations', type: 'multi', show: false },
  { id: 'code', name: 'Code', type: 'url', show: true },
  { id: 'figures', name: 'Figures and tables', type: 'multi', show: false },
  { id: 'link', name: 'Link', type: 'url', show: true },
  { id: 'route', name: 'Full text from', type: 'text', show: false },
  { id: 'score', name: 'Relevance', type: 'number', show: true },
] as const

/** Where the database document id is remembered between runs. */
export interface DatabaseStore {
  /** @returns the stored document id for the Space, or `undefined`. */
  get(spaceId: string): string | undefined
  /**
   * @param spaceId - Space the database lives in.
   * @param docId - document id to remember.
   * @returns resolution once stored.
   */
  set(spaceId: string, docId: string): Promise<void>
}

/** Settings of the writer. */
export interface DatabaseOptions {
  /** Workspace action service. */
  readonly workspace: Pick<WorkspaceDomainService, 'act' | 'get'>
  /** Remembered document id. */
  readonly store: DatabaseStore
  /** Space that holds the database. */
  readonly spaceId: string
  /** Title of a database the writer creates. */
  readonly title: string
}

/** Fields a row carries besides the analysis. */
export interface RowMeta {
  /** Relevance score of the paper. */
  readonly score: number
  /** Extraction route that supplied the text. */
  readonly route: ExtractionRoute
}

/** Writes literature rows. */
export interface LiteratureDatabase {
  /**
   * Write the row of one paper, replacing the cells of an existing row for the same paper.
   * @param resident - resident that acts in the Space.
   * @param candidate - the paper.
   * @param analysis - database fields.
   * @param meta - score and route.
   * @returns the row id.
   * @throws {LiteratureError} `LITERATURE_DATABASE_FAILED` when the workspace refuses an action.
   */
  upsert(resident: string, candidate: Candidate, analysis: PaperAnalysis, meta: RowMeta): Promise<string>
}

function rowIdOf(candidate: Candidate): string {
  return `lit-${createHash('sha256').update(candidate.key).digest('hex').slice(0, 16)}`
}

function refused(step: string, status: string): LiteratureError {
  return new LiteratureError(`the Space refused to ${step} (${status})`, 'LITERATURE_DATABASE_FAILED')
}

function rowIds(entity: unknown): readonly string[] {
  if (typeof entity !== 'object' || entity === null || !('db' in entity)) return []
  const db = entity.db
  if (typeof db !== 'object' || db === null || !('rows' in db) || !Array.isArray(db.rows)) return []
  return db.rows.flatMap((row: unknown) => typeof row === 'object' && row !== null && 'id' in row && typeof row.id === 'string' ? [row.id] : [])
}

/**
 * Build the writer over the workspace action service.
 * @param options - workspace, remembered document id, Space, and title.
 * @returns the writer; the database is created on the first write and its columns are set once.
 */
export function createLiteratureDatabase(options: DatabaseOptions): LiteratureDatabase {
  let creating: Promise<string> | undefined
  const actor = (resident: string): WorkspaceActor => ({ kind: 'agent', id: resident, spaceId: options.spaceId })

  async function ensure(resident: string): Promise<string> {
    const known = options.store.get(options.spaceId)
    if (known !== undefined && options.workspace.get('doc', EntityId(known), actor(resident)) !== undefined) return known
    const created = await options.workspace.act('createDoc', { title: options.title, kind: 'db' }, actor(resident))
    if (!created.ok) throw refused('create the literature database', created.status)
    const value = created.value
    const docId = typeof value === 'object' && value !== null && !Array.isArray(value) && typeof value['id'] === 'string' ? value['id'] : undefined
    if (docId === undefined) throw refused('create the literature database', 'no document id')
    const columns = await options.workspace.act('saveDbViews', { docId, schema: LITERATURE_COLUMNS }, actor(resident))
    if (!columns.ok) throw refused('set the literature columns', columns.status)
    await options.store.set(options.spaceId, docId)
    return docId
  }

  return {
    async upsert(resident, candidate, analysis, meta) {
      creating ??= ensure(resident).finally(() => { creating = undefined })
      const docId = await creating
      const rowId = rowIdOf(candidate)
      const values = {
        problem: analysis.problem,
        idea: analysis.coreIdea,
        equations: analysis.keyEquations.join('\n'),
        datasets: [...analysis.datasets],
        baselines: [...analysis.baselines],
        numbers: [...analysis.headlineNumbers],
        limitations: [...analysis.limitations],
        figures: [...analysis.figures],
        route: meta.route,
        score: meta.score,
        ...analysis.codeUrl === undefined ? {} : { code: analysis.codeUrl },
        ...candidate.url === undefined ? {} : { link: candidate.url },
      }
      const exists = rowIds(options.workspace.get('doc', EntityId(docId), actor(resident))).includes(rowId)
      const result = exists
        ? await options.workspace.act('updateDbRow', { docId, rowId, patch: { title: candidate.title, values } }, actor(resident))
        : await options.workspace.act('createDbRow', { docId, id: rowId, title: candidate.title, values }, actor(resident))
      if (!result.ok) throw refused('write the paper row', result.status)
      return rowId
    },
  }
}
