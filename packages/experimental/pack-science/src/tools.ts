/**
 * In-process read-only scientific connector tools backed by {@link ScienceConnectorsService}.
 * @module @moonweaveai/cantilune-experimental-pack-science/tools
 */

import { defineTool, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import type { ScienceConnectorsService } from './types.ts'

/** Registered tool name for NCBI Entrez search. */
export const SCIENCE_NCBI_SEARCH_TOOL = 'science_ncbi_search'

/** Registered tool name for UniProtKB protein entry lookup. */
export const SCIENCE_UNIPROT_ENTRY_TOOL = 'science_uniprot_entry'

/** Registered tool name for RCSB PDB structure entry lookup. */
export const SCIENCE_PDB_ENTRY_TOOL = 'science_pdb_entry'

/** Registered tool name for ClinicalTrials.gov v2 study search. */
export const SCIENCE_CLINICAL_TRIALS_SEARCH_TOOL = 'science_clinical_trials_search'

/** All read-only model tool names registered by the science pack. */
export const SCIENCE_TOOL_NAMES = [
  SCIENCE_NCBI_SEARCH_TOOL,
  SCIENCE_UNIPROT_ENTRY_TOOL,
  SCIENCE_PDB_ENTRY_TOOL,
  SCIENCE_CLINICAL_TRIALS_SEARCH_TOOL,
] as const

const JSON_OUTPUT = {
  schema: {
    type: 'object' as const,
    additionalProperties: false,
    properties: {
      json: { type: 'string' as const, required: true as const },
    },
  },
  render: (_args: Record<string, unknown>, value: { json: string }) => [{ type: 'text' as const, text: value.json }],
}

/**
 * Create the attested read-only scientific connector model tools backed by `ctx.scienceConnectors`.
 * @param service - mounted science connectors service.
 * @returns tool definitions ready for `ctx.tools.register()`.
 */
export function createScienceTools(service: ScienceConnectorsService): readonly ToolDefinition[] {
  const ncbiSearchTool = defineTool({
    name: SCIENCE_NCBI_SEARCH_TOOL,
    description: 'Search an NCBI Entrez database (such as pubmed, gene, protein, or nuccore) and return matching UIDs with SHA-256 evidence.',
    parameters: {
      db: { type: 'string', required: true, description: 'NCBI Entrez database name (for example pubmed, gene, protein, nuccore).' },
      term: { type: 'string', required: true, description: 'Entrez search term.' },
      limit: { type: 'integer', description: 'Maximum matching UIDs to return.' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = await service.ncbiSearch({
        db: args.db,
        term: args.term,
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        signal: exec.signal,
      })
      return { json: JSON.stringify(result) }
    },
  })

  const uniprotEntryTool = defineTool({
    name: SCIENCE_UNIPROT_ENTRY_TOOL,
    description: 'Fetch a UniProtKB protein entry and its canonical amino acid sequence SHA-256 digest.',
    parameters: {
      accession: { type: 'string', required: true, description: 'UniProtKB accession (for example P69905).' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = await service.uniprotEntry({ accession: args.accession, signal: exec.signal })
      return { json: JSON.stringify(result) }
    },
  })

  const pdbEntryTool = defineTool({
    name: SCIENCE_PDB_ENTRY_TOOL,
    description: 'Fetch metadata for one RCSB PDB macromolecular structure entry.',
    parameters: {
      pdbId: { type: 'string', required: true, description: 'RCSB PDB identifier (for example 1CRN).' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = await service.pdbEntry({ pdbId: args.pdbId, signal: exec.signal })
      return { json: JSON.stringify(result) }
    },
  })

  const clinicalTrialsTool = defineTool({
    name: SCIENCE_CLINICAL_TRIALS_SEARCH_TOOL,
    description: 'Search clinical studies on ClinicalTrials.gov API v2 and return structured summaries with SHA-256 evidence.',
    parameters: {
      query: { type: 'string', required: true, description: 'Condition, intervention, or study search query.' },
      limit: { type: 'integer', description: 'Maximum studies to return.' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = await service.clinicalTrialsSearch({
        query: args.query,
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        signal: exec.signal,
      })
      return { json: JSON.stringify(result) }
    },
  })

  return [ncbiSearchTool, uniprotEntryTool, pdbEntryTool, clinicalTrialsTool]
}
