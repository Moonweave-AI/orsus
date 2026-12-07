/**
 * In-process model tools backed by {@link ScholarService}: `scholar_search` and `scholar_lookup`.
 * @module @moonweaveai/cantilune-experimental-scholar/tools
 */

import { defineTool, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import type { ScholarService } from './types.ts'

/** Registered tool name for searching scholarly literature across polite-pool sources. */
export const SCHOLAR_SEARCH_TOOL = 'scholar_search'

/** Registered tool name for looking up a single scholarly paper by source-native identifier. */
export const SCHOLAR_LOOKUP_TOOL = 'scholar_lookup'

/** All model tool names registered by the scholar plugin. */
export const SCHOLAR_TOOL_NAMES = [SCHOLAR_SEARCH_TOOL, SCHOLAR_LOOKUP_TOOL] as const

const SEARCH_SOURCES = [
  'openalex',
  'semantic-scholar',
  'crossref',
  'arxiv',
  'europe-pmc',
  'pubmed',
  'openreview',
  'dblp',
  'huggingface',
] as const

const LOOKUP_SOURCES = [
  'openalex',
  'semantic-scholar',
  'crossref',
  'arxiv',
  'europe-pmc',
  'pubmed',
  'openreview',
  'huggingface',
] as const

/**
 * Create the attested read-only model tools backed by `ctx.scholar`.
 * @param service - mounted scholar service.
 * @returns tool definitions ready for `ctx.tools.register()`.
 */
export function createScholarTools(service: ScholarService): readonly ToolDefinition[] {
  const searchTool = defineTool({
    name: SCHOLAR_SEARCH_TOOL,
    description: 'Search academic papers from OpenAlex, Semantic Scholar, Crossref, arXiv, Europe PMC, PubMed, OpenReview, DBLP, or Hugging Face.',
    parameters: {
      source: {
        type: 'string',
        required: true,
        enum: [...SEARCH_SOURCES],
        description: 'Scholarly database to search (default recommendation: openalex or arxiv).',
      },
      query: {
        type: 'string',
        required: true,
        description: 'Search query text.',
      },
      limit: {
        type: 'integer',
        description: 'Maximum number of papers to return.',
      },
      publishedBefore: {
        type: 'string',
        description: 'Optional YYYY-MM-DD point-in-time cutoff date.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          json: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.json }],
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = await service.search({
        source: args.source,
        query: args.query,
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        ...(args.publishedBefore === undefined ? {} : { publishedBefore: args.publishedBefore }),
      }, exec.signal)
      return { json: JSON.stringify(result) }
    },
  })

  const lookupTool = defineTool({
    name: SCHOLAR_LOOKUP_TOOL,
    description: 'Fetch one academic paper record by its source-native identifier (arXiv id, DOI, OpenAlex work id, PMID, or OpenReview note id).',
    parameters: {
      source: {
        type: 'string',
        required: true,
        enum: [...LOOKUP_SOURCES],
        description: 'Scholarly database to query.',
      },
      id: {
        type: 'string',
        required: true,
        description: 'Source-native paper identifier.',
      },
      publishedBefore: {
        type: 'string',
        description: 'Optional YYYY-MM-DD point-in-time cutoff date.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          json: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.json }],
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = await service.lookup({
        source: args.source,
        id: args.id,
        ...(args.publishedBefore === undefined ? {} : { publishedBefore: args.publishedBefore }),
      }, exec.signal)
      return { json: JSON.stringify(result) }
    },
  })

  return [searchTool, lookupTool]
}
