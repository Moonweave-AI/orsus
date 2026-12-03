/** Parameter and result schemas of the memory tools. The canonical results are the logged model-visible text. */

import type { MemoryToolLimits } from './limits.ts'

const SOURCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: 'The Session event the fact was derived from.',
  properties: {
    session: { type: 'string', required: true },
    seq: { type: 'integer', required: true },
  },
} as const

const FACT_PROPERTIES = {
  id: { type: 'string', required: true },
  entities: { type: 'array', required: true, items: { type: 'string' } },
  validFrom: { type: 'string', required: true, description: 'ISO 8601 instant the fact became true.' },
  source: { ...SOURCE_SCHEMA, required: true },
  trust: { type: 'string', required: true, enum: ['verified', 'internal', 'untrusted'] },
} as const

/**
 * Parameters of `memory_recall`.
 * @param limits - the recall sizes the description states.
 * @returns the parameter schema.
 */
export function recallParameters(limits: Pick<MemoryToolLimits, 'defaultRecallLimit' | 'maxRecallLimit'>): {
  readonly query: { readonly type: 'string'; readonly required: true; readonly description: string }
  readonly limit: { readonly type: 'integer'; readonly description: string }
} {
  return {
    query: { type: 'string', required: true, description: 'What to look for, in plain words.' },
    limit: {
      type: 'integer',
      description: `Most facts to return, from 1 to ${limits.maxRecallLimit}. Defaults to ${limits.defaultRecallLimit}.`,
    },
  } as const
}

/** Result of `memory_recall`. */
export const RECALL_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: { type: 'integer', required: true, description: 'The limit applied; a result of this size may omit further matches.' },
    count: { type: 'integer', required: true },
    items: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...FACT_PROPERTIES,
          statement: { type: 'string', required: true },
          invalidAt: { type: 'string', description: 'ISO 8601 instant a scheduled withdrawal takes effect; absent for most facts.' },
          untrusted: { type: 'boolean', required: true, description: 'True when the fact came from unverified content.' },
          score: { type: 'number', required: true, description: 'Relevance, comparable only within this result.' },
        },
      },
    },
  },
} as const

/** Parameters of `memory_remember`. */
export const REMEMBER_PARAMETERS = {
  statement: { type: 'string', required: true, description: 'One self-contained sentence stating the fact.' },
  entities: {
    type: 'array',
    required: true,
    items: { type: 'string' },
    description: 'Names the fact is about, such as people, projects, or systems. May be empty.',
  },
  validFrom: { type: 'string', description: 'ISO 8601 date or date-time the fact became true. Omit for now.' },
  cites: {
    type: 'array',
    items: { type: 'string' },
    description: 'Ids of the earlier tool calls whose results this fact relies on. A fact that relies on fetched or received content is stored untrusted.',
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
    confirmation: { type: 'string', description: 'Id of the pending confirmation item; present only when verified storage was requested.' },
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
      enum: ['pending', 'already-pending'],
      description: 'pending: recorded now. already-pending: an earlier request for this fact is still waiting.',
    },
  },
} as const
