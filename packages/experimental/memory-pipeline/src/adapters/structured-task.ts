/**
 * OpenAI-strict structured JSON schemas shared by the native Cordis and evaluation model transports.
 * Every V9 schema uses a root `object` without `anyOf`, `additionalProperties: false`, and lists
 * all declared properties in `required` so `compileOpenAiSchema` accepts it verbatim.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/adapters/structured-task
 */

import type { JsonSchemaDefinition, JsonSchemaNode } from '@moonweaveai/orsus-experimental-memory-models'
import type { MemoryModelPort } from '../ports.ts'

const GENERIC_OBJECT_SCHEMA: JsonSchemaNode = {
  type: 'object',
  additionalProperties: true,
}

/** OpenAI-strict schema for Phase 1 multi-scale extraction (`extract_window.v9`). */
export const EXTRACT_WINDOW_V9_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    episodes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          narrative_text: { type: 'string', minLength: 1 },
          valid_from: { type: ['string', 'null'] },
          valid_to: { type: ['string', 'null'] },
          unit_indices: {
            type: 'array',
            items: { type: 'integer', minimum: 0 },
          },
        },
        required: ['narrative_text', 'valid_from', 'valid_to', 'unit_indices'],
        additionalProperties: false,
      },
    },
    assertions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          statement: { type: 'string', minLength: 1 },
          valid_from: { type: ['string', 'null'] },
          valid_to: { type: ['string', 'null'] },
          relations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                source: { type: 'string', minLength: 1 },
                relation: { type: 'string', minLength: 1 },
                target: { type: 'string', minLength: 1 },
              },
              required: ['source', 'relation', 'target'],
              additionalProperties: false,
            },
          },
          unit_indices: {
            type: 'array',
            items: { type: 'integer', minimum: 0 },
          },
          change_unit_index: { type: ['integer', 'null'], minimum: 0 },
        },
        required: ['statement', 'valid_from', 'valid_to', 'relations', 'unit_indices', 'change_unit_index'],
        additionalProperties: false,
      },
    },
  },
  required: ['episodes', 'assertions'],
  additionalProperties: false,
}

/** OpenAI-strict schema for Phase 2 bitemporal state reconciliation (`reconcile_state.v9`). */
export const RECONCILE_STATE_V9_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          assertion_index: { type: 'integer', minimum: 0 },
          op: { type: 'string', enum: ['ADD', 'UPDATE', 'EXTEND', 'INVALIDATE', 'NOOP'] },
          target_fact_ids: {
            type: 'array',
            items: { type: 'string' },
          },
          refined_statement: { type: ['string', 'null'] },
          effective_at: { type: ['string', 'null'] },
        },
        required: ['assertion_index', 'op', 'target_fact_ids', 'refined_statement', 'effective_at'],
        additionalProperties: false,
      },
    },
  },
  required: ['decisions'],
  additionalProperties: false,
}

/** OpenAI-strict schema for Phase 3 community synthesis (`synthesize_community.v9`). */
export const SYNTHESIZE_COMMUNITY_V9_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    summary_text: { type: 'string', minLength: 1 },
    valid_from: { type: ['string', 'null'] },
    valid_to: { type: ['string', 'null'] },
    cited_item_indices: {
      type: 'array',
      items: { type: 'integer', minimum: 0 },
    },
  },
  required: ['summary_text', 'valid_from', 'valid_to', 'cited_item_indices'],
  additionalProperties: false,
}

/** OpenAI-strict schema for Stage 1 dynamic temporal target resolution (`resolve_query_time.v9`). */
export const RESOLVE_QUERY_TIME_V9_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    mode: { type: 'string', enum: ['point', 'interval', 'longitudinal', 'current'] },
    start_utc: { type: ['string', 'null'] },
    end_utc: { type: ['string', 'null'] },
  },
  required: ['mode', 'start_utc', 'end_utc'],
  additionalProperties: false,
}

/** OpenAI-strict schema for Stage 2 evidence gap reflection (`assess_evidence_gap.v9`). */
export const ASSESS_EVIDENCE_GAP_V9_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    sufficient: { type: 'boolean' },
    gap_queries: {
      type: 'array',
      items: { type: 'string', minLength: 1 },
    },
  },
  required: ['sufficient', 'gap_queries'],
  additionalProperties: false,
}

const ANSWER_CITATIONS_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: { type: 'string', enum: ['entailed', 'contradicted', 'neutral'] },
    },
  },
  required: ['verdicts'],
  additionalProperties: false,
}

/**
 * Resolve a known memory task schema for grammar-constrained structured generation.
 * @param taskType - Generative task identifier.
 * @returns Task schema or a generic object schema for custom tasks.
 */
export function resolveV3TaskJsonSchema(taskType: string): JsonSchemaNode {
  switch (taskType) {
    case 'extract_window':
      return EXTRACT_WINDOW_V9_SCHEMA
    case 'reconcile_state':
      return RECONCILE_STATE_V9_SCHEMA
    case 'synthesize_community':
      return SYNTHESIZE_COMMUNITY_V9_SCHEMA
    case 'resolve_query_time':
      return RESOLVE_QUERY_TIME_V9_SCHEMA
    case 'assess_evidence_gap':
      return ASSESS_EVIDENCE_GAP_V9_SCHEMA
    case 'answer_citations':
      return ANSWER_CITATIONS_SCHEMA
    default:
      return GENERIC_OBJECT_SCHEMA
  }
}

/**
 * Resolve the wire schema for a task and the schema version recorded by its caller.
 * @param input - Pipeline model request.
 * @returns Schema used for provider constraints and validation.
 */
export function describeStructuredTask(input: Parameters<MemoryModelPort['generateJson']>[0]): JsonSchemaDefinition {
  return {
    name: input.task_type,
    version: input.schema_version,
    schema: input.response_schema ?? resolveV3TaskJsonSchema(input.task_type),
  }
}

/**
 * Describe the schema of a structured request before any source ids are bound to it.
 * @param input - Request as the model port receives it.
 * @returns Schema used for provider constraints and validation.
 */
export function describeRequestedTask(input: Parameters<NonNullable<MemoryModelPort['planStructuredRequest']>>[0]): JsonSchemaDefinition {
  return describeStructuredTask({
    role: input.role,
    task_type: input.task_type,
    prompt_version: input.prompt_version,
    schema_version: input.schema_version,
    system: input.system,
    user: input.user,
    input_source_ids: [],
    ...(input.response_schema === undefined ? {} : { response_schema: input.response_schema }),
    ...(input.max_output_tokens === undefined ? {} : { max_output_tokens: input.max_output_tokens }),
  })
}

/**
 * Determine whether a structured task may invoke transport-level JSON syntax repair.
 * @param request - Model request identity.
 * @returns True when syntax repair is permitted.
 */
export function allowsStructuredSyntaxRepair(
  request: Pick<Parameters<MemoryModelPort['generateJson']>[0], 'task_type'>,
): boolean {
  return request.task_type.length > 0 && request.task_type !== 'extract_window'
}

/**
 * Include the response schema in model instructions, including for routes without native schema controls.
 * @param system - Task instructions.
 * @param schema - Validated response structure.
 * @returns System prompt with its structured output specification.
 */
export function structuredTaskSystemPrompt(system: string, schema: JsonSchemaDefinition): string {
  return `${system}

Return only a JSON object matching this schema, without Markdown fences.
${JSON.stringify(schema.schema)}`
}
