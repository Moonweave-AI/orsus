/** Parameter and result schemas of the memory tools. The canonical results are the logged model-visible text. */

import type { MemoryToolLimits } from './limits.ts'

const SCOPE_LAYER_ENUM = ['session', 'agent', 'project', 'space', 'global'] as const
const MEMORY_KIND_ENUM = ['fact', 'episode', 'procedure', 'preference'] as const
const EPISTEMIC_STATUS_ENUM = ['hypothesis', 'supported', 'disputed', 'superseded', 'invalidated'] as const
const RECONCILIATION_OP_ENUM = ['ADD', 'UPDATE', 'DELETE', 'NOOP'] as const

const SOURCE_CITATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ref: { type: 'string', required: true },
    observationId: { type: 'string' },
    excerpt: { type: 'string', required: true },
    sourceId: { type: 'string' },
    recordedAt: { type: 'string' },
  },
} as const

const AS_OF_OBJECT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: 'Bitemporal point-in-time slice with independent validity instant (validAt) and knowledge recording cutoff (recordedAt).',
  properties: {
    validAt: { type: 'string', description: 'ISO 8601 date or date-time when the facts held in reality.' },
    recordedAt: { type: 'string', description: 'ISO 8601 date or date-time cutoff for what memory had recorded.' },
  },
} as const

const RETAIN_RECEIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: 'Structured retain receipt returned by the memory engine.',
  properties: {
    factId: { type: 'string', required: true },
    revision: { type: 'integer', required: true },
    observationId: { type: 'string', required: true },
    scope: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        layer: { type: 'string', required: true, enum: SCOPE_LAYER_ENUM },
        id: { type: 'string', required: true },
      },
    },
    operation: { type: 'string', required: true, enum: RECONCILIATION_OP_ENUM },
    recordedAt: { type: 'string', required: true },
    contentSha256: { type: 'string', required: true },
    segmentationJobId: {
      oneOf: [{ type: 'string' }, { type: 'null' }],
    },
  },
} as const

const DELETION_CLOSURE_RECEIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: 'Structured D_closure deletion receipt produced after human-approved forgetting.',
  properties: {
    deletionReceiptId: { type: 'string', required: true },
    deletionEpoch: { type: 'integer', required: true },
    readBarrierActive: { type: 'boolean', required: true },
    purgedFactsCount: { type: 'integer', required: true },
    purgedEpisodesCount: { type: 'integer', required: true },
    purgedChunksCount: { type: 'integer', required: true },
    purgedEdgesCount: { type: 'integer', required: true },
    purgedObservationsCount: { type: 'integer', required: true },
    revalidatedFactIds: { type: 'array', required: true, items: { type: 'string' } },
    purgedProjections: { type: 'array', required: true, items: { type: 'string' } },
    backupRetentionNotice: { type: 'string', required: true },
    completedAt: { type: 'string', required: true },
  },
} as const

const SOURCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: 'The Session event the fact was derived from.',
  properties: {
    session: { type: 'string', required: true },
    seq: { type: 'integer', required: true },
  },
} as const

const SCOPE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    layer: { type: 'string', required: true, enum: SCOPE_LAYER_ENUM },
    id: { type: 'string', required: true },
  },
} as const

const RELATION_LINK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sourceEntity: { type: 'string', required: true },
    relation: { type: 'string', required: true },
    targetEntity: { type: 'string', required: true },
    weight: { type: 'number' },
  },
} as const

const FACT_PROPERTIES = {
  id: { type: 'string', required: true },
  entities: { type: 'array', required: true, items: { type: 'string' } },
  validFrom: { type: 'string', required: true, description: 'ISO 8601 instant the fact became true.' },
  source: { ...SOURCE_SCHEMA, required: true },
  trust: { type: 'string', required: true, enum: ['verified', 'internal', 'untrusted'] },
  scope: SCOPE_SCHEMA,
  kind: { type: 'string', enum: MEMORY_KIND_ENUM },
} as const

const CONTRADICTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    entity: { type: 'string', required: true },
    predicate: { type: 'string', required: true },
    preferred: { type: 'string', required: true, description: 'Id of the most trusted member; among equals, the latest.' },
    facts: { type: 'array', required: true, items: { type: 'string' }, description: 'Ids of every member; each appears in facts.' },
  },
} as const

const TRACE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: 'Structured retrieval pipeline trace with per-stage scoring breakdown.',
  properties: {
    query: { type: 'string', required: true },
    scopesSearched: { type: 'array', required: true, items: SCOPE_SCHEMA },
    seedEntities: { type: 'array', required: true, items: { type: 'string' } },
    pprHops: { type: 'integer', required: true },
    candidatesEvaluated: { type: 'integer', required: true },
    contradictionsDetected: { type: 'integer', required: true },
    tokenBudgetUsed: { type: 'integer', required: true },
    tokenBudgetMax: { type: 'integer', required: true },
    durationMs: { type: 'number', required: true },
    scoreBreakdown: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          factId: { type: 'string', required: true },
          statement: { type: 'string', required: true },
          scopeLayer: { type: 'string', required: true, enum: SCOPE_LAYER_ENUM },
          scopeId: { type: 'string', required: true },
          trust: { type: 'string', required: true, enum: ['verified', 'internal', 'untrusted'] },
          ppr: { type: 'number', required: true },
          fts: { type: 'number', required: true },
          vector: { type: 'number', required: true },
          recency: { type: 'number', required: true },
          entityBonus: { type: 'number', required: true },
          trustWeight: { type: 'number', required: true },
          total: { type: 'number', required: true },
        },
      },
    },
  },
} as const

/**
 * Parameters of `memory_recall`.
 * @param limits - the recall sizes the description states.
 * @returns the parameter schema.
 */
export function recallParameters(limits: Pick<MemoryToolLimits, 'defaultRecallLimit' | 'maxRecallLimit' | 'defaultTokenBudget' | 'maxTokenBudget'>): {
  readonly query: { readonly type: 'string'; readonly required: true; readonly description: string }
  readonly limit: { readonly type: 'integer'; readonly description: string }
  readonly asOf: {
    readonly oneOf: readonly [
      { readonly type: 'string'; readonly description: string },
      typeof AS_OF_OBJECT_SCHEMA,
    ]
    readonly description: string
  }
  readonly withGaps: { readonly type: 'boolean'; readonly description: string }
  readonly tokenBudget: { readonly type: 'integer'; readonly description: string }
  readonly entities: { readonly type: 'array'; readonly items: { readonly type: 'string' }; readonly description: string }
  readonly layers: { readonly type: 'array'; readonly items: { readonly type: 'string'; readonly enum: typeof SCOPE_LAYER_ENUM }; readonly description: string }
  readonly kinds: { readonly type: 'array'; readonly items: { readonly type: 'string'; readonly enum: typeof MEMORY_KIND_ENUM }; readonly description: string }
  readonly minTrust: { readonly type: 'string'; readonly enum: readonly ['verified', 'internal', 'untrusted']; readonly description: string }
  readonly projectId: { readonly type: 'string'; readonly description: string }
  readonly spaceId: { readonly type: 'string'; readonly description: string }
} {
  return {
    query: { type: 'string', required: true, description: 'What to look for, in plain words.' },
    limit: {
      type: 'integer',
      description: `Most candidate facts and, separately, candidate episodes to consider, from 1 to ${limits.maxRecallLimit}. Defaults to ${limits.defaultRecallLimit}.`,
    },
    asOf: {
      oneOf: [
        { type: 'string', description: 'ISO 8601 date or date-time applied to both validAt and recordedAt.' },
        AS_OF_OBJECT_SCHEMA,
      ],
      description: 'ISO 8601 date/date-time or `{ validAt?, recordedAt? }` bitemporal point-in-time slice to recall as of: what you knew and what held at that instant. Omit for now.',
    },
    withGaps: {
      type: 'boolean',
      description: 'When true, include unresolved evidence gaps from bounded evidence-gap search alongside composed context and source receipts.',
    },
    tokenBudget: {
      type: 'integer',
      description: `Estimated tokens the returned statements and summaries may use, from 1 to ${limits.maxTokenBudget}. Defaults to the size set in memory settings. Ids, dates, and other fields of each item are not counted, so the result is larger than the budget; limit bounds how many items carry them. When omitted is above 0 in the result, raise it and retry.`,
    },
    entities: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional entity names to seed exact match and multi-hop Personalized PageRank traversal.',
    },
    layers: {
      type: 'array',
      items: { type: 'string', enum: SCOPE_LAYER_ENUM },
      description: 'Optional scope layers to search (session, agent, project, space, global). Omit to search the full inherited hierarchy.',
    },
    kinds: {
      type: 'array',
      items: { type: 'string', enum: MEMORY_KIND_ENUM },
      description: 'Optional record kinds to include (fact, preference, procedure, episode).',
    },
    minTrust: {
      type: 'string',
      enum: ['verified', 'internal', 'untrusted'] as const,
      description: 'Least trusted level admitted (verified, internal, or untrusted). Omit to include all trust tiers.',
    },
    projectId: {
      type: 'string',
      description: 'Optional project identifier matching the calling Session’s authorized project.',
    },
    spaceId: {
      type: 'string',
      description: 'Optional space identifier matching the calling Session’s authorized space.',
    },
  } as const
}

/** Result of `memory_recall`. */
export const RECALL_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: { type: 'integer', required: true, description: 'The candidate limit applied; a result of this size may omit further matches.' },
    count: { type: 'integer', required: true, description: 'Number of facts returned.' },
    trustFloor: {
      type: 'string',
      required: true,
      enum: ['verified', 'internal', 'untrusted'],
      description: 'The least trusted level among the returned memory evidence.',
    },
    tokens: { type: 'integer', required: true, description: 'Estimated tokens the statements, summaries, and procedures use.' },
    omitted: { type: 'integer', required: true, description: 'Matches left out because they did not fit the token budget.' },
    asOf: {
      type: 'object',
      additionalProperties: false,
      description: 'Resolved bitemporal cutoffs applied when asOf was requested.',
      properties: {
        validAt: { type: 'string', required: true },
        recordedAt: { type: 'string' },
      },
    },
    context: { type: 'string', description: 'Authorized memory context with any available dated observations, relevant facts, and supporting excerpts.' },
    unresolvedGaps: {
      type: 'array',
      items: { type: 'string' },
      description: 'Unresolved evidence gaps reported by the memory engine.',
    },
    readerReceipt: {
      type: 'object',
      additionalProperties: false,
      properties: {
        contextPackId: { type: 'string', required: true },
        queryId: { type: 'string', required: true },
        recordedTimeCutoff: { type: 'string', required: true },
        presentedIds: { type: 'array', required: true, items: { type: 'string' } },
        renderedHash: { type: 'string' },
      },
    },
    sourceEvidence: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          memoryVersionId: { type: 'string', required: true },
          ref: { type: 'string', required: true },
          observationId: { type: 'string', required: true },
          scope: { ...SCOPE_SCHEMA, required: true },
          text: { type: 'string', required: true },
          start: { type: 'integer', required: true },
          end: { type: 'integer', required: true },
          sourceContentHash: { type: 'string', required: true },
          offsetUnit: { type: 'string', required: true, enum: ['unicode_code_point'] },
          sourceCoordinateSpace: { type: 'string', enum: ['canonical_v1', 'literal_v2'] },
          renderedStart: { type: 'integer', required: true },
          renderedEnd: { type: 'integer', required: true },
          excerptHash: { type: 'string', required: true },
          eventTime: { type: 'string' },
          recordedAt: { type: 'string' },
          speakerId: { type: 'string' },
          speakerRole: { type: 'string' },
          speakerIdentityKind: { type: 'string', enum: ['declared', 'role', 'unavailable'] },
        },
      },
    },
    facts: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...FACT_PROPERTIES,
          statement: { type: 'string', required: true },
          invalidAt: { type: 'string', description: 'ISO 8601 instant the fact stopped holding (past) or will stop holding (scheduled); absent while it has no end.' },
          recordedFrom: { type: 'string', description: 'ISO 8601 instant when this fact version was recorded.' },
          recordedTo: { type: 'string', description: 'ISO 8601 instant when this fact version was superseded or retracted.' },
          epistemicStatus: { type: 'string', enum: EPISTEMIC_STATUS_ENUM },
          sourceCitations: { type: 'array', items: SOURCE_CITATION_SCHEMA },
          untrusted: { type: 'boolean', required: true, description: 'True when the fact came from unverified content.' },
          score: { type: 'number', required: true, description: 'Relevance, comparable only within this result; 0 for a fact included only because it conflicts with a match.' },
        },
      },
    },
    episodes: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          session: { type: 'string', required: true },
          fromSeq: { type: 'integer', required: true },
          toSeq: { type: 'integer', required: true },
          summary: { type: 'string', required: true },
          recordedAt: { type: 'string', required: true, description: 'ISO 8601 instant the summary was stored.' },
          trust: { type: 'string', required: true, enum: ['verified', 'internal', 'untrusted'] },
          untrusted: { type: 'boolean', required: true, description: 'True when the summary came from unverified content.' },
          score: { type: 'number', required: true, description: 'Relevance, comparable only within this result.' },
        },
      },
    },
    procedures: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          name: { type: 'string', required: true },
          skill: { type: 'string', required: true },
          description: { type: 'string', required: true },
          trust: { type: 'string', required: true, enum: ['verified', 'internal', 'untrusted'] },
          untrusted: { type: 'boolean', required: true },
          successes: { type: 'integer', required: true },
          failures: { type: 'integer', required: true },
          score: { type: 'number', required: true },
          scope: SCOPE_SCHEMA,
        },
      },
    },
    contradictions: {
      type: 'array',
      required: true,
      description: 'Facts that disagree about one subject and predicate at that instant. Prefer the preferred fact unless a human says otherwise.',
      items: CONTRADICTION_SCHEMA,
    },
    trace: TRACE_SCHEMA,
  },
} as const

/** Parameters of `memory_remember`. */
export const REMEMBER_PARAMETERS = {
  statement: { type: 'string', required: true, description: 'One self-contained sentence stating the fact, preference, or procedure.' },
  entities: {
    type: 'array',
    required: true,
    items: { type: 'string' },
    description: 'Names the memory is about, such as people, projects, or systems. May be empty.',
  },
  layer: {
    type: 'string',
    enum: SCOPE_LAYER_ENUM,
    description: 'Target scope layer: global, space, project, agent, or session. Defaults to agent for residents and session for work sessions.',
  },
  scopeId: {
    type: 'string',
    description: 'Identifier for the selected scope layer (e.g. project id, space id, or user id).',
  },
  kind: {
    type: 'string',
    enum: MEMORY_KIND_ENUM,
    description: 'Category of memory record: fact, episode, procedure, or preference. Defaults to fact.',
  },
  entity: {
    type: 'string',
    description: 'Optional primary subject for single-valued conflict detection.',
  },
  predicate: {
    type: 'string',
    description: 'Optional single-valued predicate paired with entity for conflict detection.',
  },
  relations: {
    type: 'array',
    items: RELATION_LINK_SCHEMA,
    description: 'Optional bi-temporal entity-relation edges to record in the memory knowledge graph.',
  },
  procedureName: {
    type: 'string',
    description: 'Optional unique procedure name when kind is procedure.',
  },
  skill: {
    type: 'string',
    description: 'Optional skill identifier linked when kind is procedure.',
  },
  validFrom: { type: 'string', description: 'ISO 8601 date or date-time the fact became true. Omit for now.' },
  cites: {
    type: 'array',
    items: { type: 'string' },
    description: 'Ids of the earlier tool calls whose results this fact relies on. A fact that relies on fetched or received content is stored untrusted.',
  },
  tags: {
    type: 'array',
    items: { type: 'string' },
    description: 'Optional custom categorization tags attached to the memory.',
  },
  pinned: {
    type: 'boolean',
    description: 'Protect this memory against automatic decay and silent overwrites.',
  },
  retract: {
    type: 'boolean',
    description: 'When true, treat this write as a retraction of matching active facts in the scope.',
  },
  requestVerified: {
    type: 'boolean',
    description: 'Ask a human to confirm the fact as verified. Until a human approves the request, it is stored at its computed trust (internal or untrusted).',
  },
} as const

/** Result of `memory_remember`. */
export const REMEMBER_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...FACT_PROPERTIES,
    operation: { type: 'string', enum: RECONCILIATION_OP_ENUM },
    governanceProposalId: { type: 'string' },
    keptInstead: {
      type: 'string',
      description: 'Nothing was stored: a person decided against this claim earlier and kept this statement. Tell the person, who can restore the claim on the Memory page.',
    },
    confirmation: { type: 'string', description: 'Id of the pending confirmation item; present only when verified storage was requested.' },
    procedureId: { type: 'string', description: 'Id of the stored procedure when kind is procedure.' },
    relationsCount: { type: 'integer', description: 'Number of entity-relation edges recorded with this write.' },
    retainReceipt: RETAIN_RECEIPT_SCHEMA,
  },
} as const

/** Parameters of `memory_request_forget`. */
export const FORGET_PARAMETERS = {
  factId: { type: 'string', required: true, description: 'The id of a fact returned by memory_recall or memory_remember.' },
  reason: { type: 'string', required: true, description: 'Why the fact is wrong or outdated.' },
} as const

/** Result of `memory_request_forget`. */
export const FORGET_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    requestId: { type: 'string', required: true },
    factId: { type: 'string', required: true },
    status: {
      type: 'string',
      required: true,
      enum: ['pending', 'already-pending', 'archived', 'forgotten'],
      description: 'pending: queued for reviewer; already-pending: an earlier request is waiting; archived: soft-archived with restore trail; forgotten: approved and purged via recursive D_closure deletion.',
    },
    archivedAt: { type: 'string', description: 'ISO 8601 instant when the fact was soft-archived.' },
    restorable: { type: 'boolean', description: 'True when the archived fact can be restored from history.' },
    deletionReceipt: DELETION_CLOSURE_RECEIPT_SCHEMA,
  },
} as const

/** Parameters of `memory_consolidate`. */
export const CONSOLIDATE_PARAMETERS = {
  layer: {
    type: 'string',
    enum: SCOPE_LAYER_ENUM,
    description: 'Optional scope layer to consolidate. Defaults to the caller default scope.',
  },
  scopeId: {
    type: 'string',
    description: 'Optional scope identifier paired with layer.',
  },
  promoteToLayer: {
    type: 'string',
    enum: ['agent', 'project', 'space', 'global'] as const,
    description: 'Optional broader layer to promote high-utility facts into during consolidation.',
  },
  promoteToScopeId: {
    type: 'string',
    description: 'Optional identifier of the promotion destination scope.',
  },
  windowHours: {
    type: 'integer',
    description: 'Hours before now to include in the consolidation window. Defaults to 720 (30 days).',
  },
} as const

/** Result of `memory_consolidate`. */
export const CONSOLIDATE_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    runId: { type: 'string' },
    scope: { ...SCOPE_SCHEMA, required: true },
    promoted: { type: 'integer', required: true },
    merged: { type: 'integer', required: true },
    invalidated: { type: 'array', required: true, items: { type: 'string' } },
    decayed: { type: 'integer', required: true },
    contradictions: { type: 'array', required: true, items: CONTRADICTION_SCHEMA },
    summary: { type: 'string', required: true },
  },
} as const
