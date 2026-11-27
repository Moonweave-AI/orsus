/**
 * Dashboard card documents stored as the text of an ordinary content-page revision.
 * The page `kind` stays `content`. `mediaType` is {@link DASHBOARD_MEDIA_TYPE}.
 * This is not the saved database view kind `dashboard`, which still stores no `config`.
 * @module @moonweaveai/dsh-experimental-client-ui-goals-dashboards/dashboards/document
 */

import { z } from 'zod'
import { DASHBOARD_TASK_STATUSES, type DashboardCard, type DashboardDocument } from './types.ts'

export { DASHBOARD_TASK_STATUSES } from './types.ts'

export type { DashboardCard, DashboardChartSource, DashboardDocument, DashboardMetricSource, DashboardTaskStatus } from './types.ts'

/** Media type of a dashboard card document. */
export const DASHBOARD_MEDIA_TYPE = 'application/vnd.cantilune.dashboard+json'

/** Bounds for one dashboard document. Callers pass deployment limits; the defaults match the client plugin. */
export interface DashboardLimits {
  /** Most cards in one document. */
  readonly maxCards: number
  /** Longest card title, id, page id, author id, or source id, in UTF-16 code units. */
  readonly maxTitleLength: number
  /** Longest agent-summary body, in UTF-16 code units. */
  readonly maxSummaryLength: number
  /** Most source page ids on one agent-summary card. */
  readonly maxSources: number
}

/** Defaults used when a caller does not pass limits. */
export const DEFAULT_DASHBOARD_LIMITS: DashboardLimits = {
  maxCards: 24,
  maxTitleLength: 80,
  maxSummaryLength: 4000,
  maxSources: 16,
}

/** The revision text is not a dashboard document. `reason` is the only caller-facing detail. */
export class DashboardDocumentError extends Error {
  override readonly name = 'DashboardDocumentError'

  /**
   * @param reason - `json` when the text is not JSON, `schema` when a field is invalid, `duplicate` when two cards share an id.
   */
  constructor(readonly reason: 'json' | 'schema' | 'duplicate') {
    super(reason)
  }
}

const PLAIN_KINDS = ['task-list', 'burndown', 'workload'] as const

const RETIRED_KINDS = ['signal-radar', 'workforce'] as const

/**
 * Card of a removed kind that stored revisions may still hold. Reads drop it and writes refuse it;
 * the stored revision text is never rewritten.
 */
function retiredCardSchema(limits: DashboardLimits) {
  const name = z.string().min(1).max(limits.maxTitleLength)
  return z.strictObject({ id: name, title: name, kind: z.enum(RETIRED_KINDS) })
}

function cardSchema(limits: DashboardLimits): z.ZodType<DashboardCard> {
  const name = z.string().min(1).max(limits.maxTitleLength)
  const plain = PLAIN_KINDS.map(kind => z.strictObject({ id: name, title: name, kind: z.literal(kind) }))
  return z.discriminatedUnion('kind', [
    z.strictObject({
      id: name,
      title: name,
      kind: z.literal('metric'),
      source: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('tasks'), status: z.enum(DASHBOARD_TASK_STATUSES).optional() }),
        z.strictObject({ kind: z.literal('objective'), objectiveId: name }),
      ]),
    }),
    z.strictObject({ id: name, title: name, kind: z.literal('line'), source: z.enum(['task-status', 'objectives', 'goal-history']) }),
    z.strictObject({ id: name, title: name, kind: z.literal('bar'), source: z.enum(['task-status', 'objectives']) }),
    z.strictObject({ id: name, title: name, kind: z.literal('pie'), source: z.enum(['task-status', 'objectives']) }),
    ...plain,
    z.strictObject({
      id: name,
      title: name,
      kind: z.literal('agent-summary'),
      body: z.string().max(limits.maxSummaryLength),
      authorId: name,
      generatedAt: z.iso.datetime({ precision: 3 }),
      sources: z.array(name).max(limits.maxSources),
    }),
    z.strictObject({ id: name, title: name, kind: z.literal('embedded-page'), pageId: name }),
  ])
}

/**
 * Parse a revision body into a dashboard document.
 * A stored `signal-radar` or `workforce` card is validated, then left out of the result.
 * @param text - revision text.
 * @param limits - size bounds. Omitted bounds use {@link DEFAULT_DASHBOARD_LIMITS}.
 * @returns the document without retired cards. Unknown fields are rejected.
 * @throws DashboardDocumentError when the text is not a document of this version.
 */
export function parseDashboardDocument(text: string, limits: DashboardLimits = DEFAULT_DASHBOARD_LIMITS): DashboardDocument {
  const cards = readCards(text, z.union([cardSchema(limits), retiredCardSchema(limits)]), limits)
  return { cards: cards.filter((card): card is DashboardCard => card.kind !== 'signal-radar' && card.kind !== 'workforce') }
}

/**
 * Serialize a document after validating it. Retired card kinds are rejected.
 * @param document - card document.
 * @param limits - size bounds. Omitted bounds use {@link DEFAULT_DASHBOARD_LIMITS}.
 * @returns canonical JSON text suitable for a page revision.
 * @throws DashboardDocumentError when `document` is not valid under `limits`.
 */
export function serializeDashboardDocument(document: DashboardDocument, limits: DashboardLimits = DEFAULT_DASHBOARD_LIMITS): string {
  return JSON.stringify({ cards: readCards(JSON.stringify(document), cardSchema(limits), limits) })
}

function readCards<C extends { readonly id: string }>(text: string, card: z.ZodType<C>, limits: DashboardLimits): readonly C[] {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (invalid: unknown) {
    // JSON.parse rejects malformed text with SyntaxError. Any other throw is not a document failure.
    if (!(invalid instanceof SyntaxError)) throw invalid
    throw new DashboardDocumentError('json')
  }
  const parsed = z.strictObject({ cards: z.array(card).max(limits.maxCards) }).safeParse(value)
  if (!parsed.success) throw new DashboardDocumentError('schema')
  const ids = new Set<string>()
  for (const row of parsed.data.cards) {
    if (ids.has(row.id)) throw new DashboardDocumentError('duplicate')
    ids.add(row.id)
  }
  return parsed.data.cards
}
