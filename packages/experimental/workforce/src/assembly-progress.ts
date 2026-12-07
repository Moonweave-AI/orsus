/**
 * Read-only declaration of the committed `role_template` domain. Admission reads which persona page an unfinished
 * assembly created. Both tables stay declared, and template rows are kept without validation or rewriting.
 * @module @moonweaveai/cantilune-experimental-workforce/assembly-progress
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'

const text = z.string().min(1)

/** The stored fields of one assembly that admission reads; other stored fields are kept. */
export const assemblyProgressSchema = z.looseObject({
  requisitionId: text,
  personaPage: z.object({ spaceId: text, pageId: text }).optional(),
})

/** Role template domain: stored template versions and assembly progress. */
export const roleTemplateDomainSpec = defineDomain({
  name: 'role_template',
  version: 1,
  layout: 'single',
  tables: {
    templates: domainTable(z.unknown()),
    assembly_progress: domainTable(assemblyProgressSchema),
  },
})
