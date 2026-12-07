/** Durable projection fingerprints and metadata checkpoints. Domain records remain authoritative. */
import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'

/** Metadata only: no source bodies, credentials, or retained file bytes. */
export const projectGraphDomainSpec = defineDomain({ name: 'project_graph', version: 1, tables: {
  observations: domainTable(z.object({ scope: z.string(), revision: z.string(), createdAt: z.string(), history: z.boolean().default(true),
    nodes: z.record(z.string(), z.string()), edges: z.record(z.string(), z.string()) })),
  checkpoints: domainTable(z.object({ scope: z.string(), requestId: z.string(), fingerprint: z.string(),
    id: z.string(), title: z.string(), createdAt: z.string(), history: z.boolean().default(true), graphRevision: z.string(),
    consistency: z.literal('observed'), recoverability: z.literal('metadata-only'), sourceWatermarks: z.record(z.string(), z.string()) })),
} })
