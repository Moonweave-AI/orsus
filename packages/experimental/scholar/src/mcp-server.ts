/**
 * MCP stdio server over a {@link ScholarService}: the same operations as `ctx.scholar`, for environments that hold no Host services.
 * @module @moonweaveai/dsh-experimental-scholar/mcp-server
 */

import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { StdioServerTransport, serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type { Readable, Writable } from 'node:stream'
import { z } from 'zod'
import { createMemoryCacheStore } from './cache.ts'
import { Config, resolveScholarSpec } from './config.ts'
import { ScholarError } from './errors.ts'
import { SCHOLAR_SOURCES } from './ids.ts'
import { ScholarServiceImpl } from './service.ts'
import { createFetchTransport } from './transport.ts'
import type { ScholarService, ScholarTransport } from './types.ts'

/** Name of the environment variable that carries the server's configuration as one JSON object validated by {@link Config}. */
export const MCP_CONFIG_ENV = 'DSH_SCHOLAR_MCP_CONFIG'

const sourceSchema = z.enum(SCHOLAR_SOURCES)
const cutoffSchema = z.string().describe('Drop records published after this day (YYYY-MM-DD) and records with no date.').optional()

function json(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

async function guarded(run: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return json(await run())
  } catch (error: unknown) {
    if (!(error instanceof ScholarError)) throw error
    return { content: [{ type: 'text', text: `${error.code}: ${error.message}` }], isError: true }
  }
}

/**
 * Build the MCP server for a service. Every tool is read-only and reports `ScholarError` failures as tool errors.
 * @param service - service the tools call.
 * @returns the server, not yet connected.
 */
export function createScholarMcpServer(service: ScholarService): McpServer {
  const server = new McpServer({ name: 'scholar', version: '1.0.0' }, { capabilities: { tools: {} } })
  const readOnly = { readOnlyHint: true, openWorldHint: true }

  server.registerTool('scholar_search', {
    title: 'Search scholarly sources',
    description: `Search one scholarly source (${SCHOLAR_SOURCES.filter(source => source !== 'unpaywall').join(', ')}) and return normalized records. Results are cached and requests are rate limited per source.`,
    inputSchema: z.object({
      source: sourceSchema.describe('Source to query; unpaywall has no search, use openalex.'),
      query: z.string().describe('Free-text query.'),
      limit: z.number().int().optional().describe('Most records to return.'),
      publishedBefore: cutoffSchema,
    }),
    annotations: readOnly,
  }, args => guarded(() => service.search(args)))

  server.registerTool('scholar_lookup', {
    title: 'Look up one scholarly record',
    description: 'Fetch one record by its source-native identifier: OpenAlex work id or DOI, Semantic Scholar paper id or DOI:/ARXIV:/PMID: prefixed id, Crossref DOI, arXiv id, Europe PMC SRC:ID, PubMed PMID, OpenReview note id, Hugging Face arXiv id.',
    inputSchema: z.object({
      source: sourceSchema,
      id: z.string().describe('Identifier in the form the source documents.'),
      publishedBefore: cutoffSchema,
    }),
    annotations: readOnly,
  }, args => guarded(() => service.lookup(args)))

  server.registerTool('scholar_open_access', {
    title: 'Find free full text of a DOI',
    description: 'Look up free full-text locations of a DOI through Unpaywall.',
    inputSchema: z.object({ doi: z.string().describe('DOI, with or without https://doi.org/.') }),
    annotations: readOnly,
  }, args => guarded(() => service.openAccess(args)))

  server.registerTool('scholar_daily_papers', {
    title: 'List Hugging Face daily papers',
    description: 'List the papers Hugging Face features on one day.',
    inputSchema: z.object({
      date: z.string().optional().describe('Day as YYYY-MM-DD; today when omitted.'),
      limit: z.number().int().optional().describe('Most records to return.'),
    }),
    annotations: readOnly,
  }, args => guarded(() => service.dailyPapers(args)))

  return server
}

/** Inputs of {@link startScholarMcpServer}. */
export interface StartScholarMcpServerOptions {
  /** Process environment; {@link MCP_CONFIG_ENV} holds the configuration. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** Stream the server reads JSON-RPC from. */
  readonly stdin: Readable
  /** Stream the server writes JSON-RPC to. */
  readonly stdout: Writable
  /** Network port; defaults to the runtime `fetch`. */
  readonly transport?: ScholarTransport | undefined
  /** Time source; defaults to the system clock. */
  readonly clock?: Clock | undefined
}

/**
 * Validate the environment configuration and serve MCP over the given streams with an in-memory cache.
 * @param options - environment, streams, and optional transport and clock.
 * @returns the connection handle; `close()` ends the connection and aborts requests in flight.
 * @throws Error naming the offending key or the missing variable, without echoing configuration values.
 */
export async function startScholarMcpServer(options: StartScholarMcpServerOptions): Promise<StdioServerHandle> {
  const raw = options.env[MCP_CONFIG_ENV]
  if (raw === undefined) throw new Error(`scholar MCP server: ${MCP_CONFIG_ENV} must hold the configuration as JSON`)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // The text may hold the contact address, so it is not echoed.
    throw new Error(`scholar MCP server: ${MCP_CONFIG_ENV} is not valid JSON`)
  }
  const checked = await Config['~standard'].validate(parsed)
  // Validator messages can quote the rejected value, which may be the contact address, so they are not forwarded.
  if (checked.issues !== undefined) {
    throw new Error(`scholar MCP server: ${MCP_CONFIG_ENV} does not match the scholar plugin configuration`)
  }
  const service = new ScholarServiceImpl({
    // The schema validated and defaulted the value above.
    spec: resolveScholarSpec(checked.value as Config),
    transport: options.transport ?? createFetchTransport(),
    store: createMemoryCacheStore(),
    clock: options.clock ?? systemClock,
  })
  const handle = serveStdio(() => createScholarMcpServer(service), { transport: new StdioServerTransport(options.stdin, options.stdout) })
  return {
    close: async () => {
      await service.dispose()
      await handle.close()
    },
  }
}
