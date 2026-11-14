/**
 * Stored-record schemas and the `role_template` domain: template versions and the assembly progress log.
 * @module @moonweaveai/dsh-experimental-workforce/assembly-schema
 */

import { z } from 'zod'
import { charterPatchSchema } from '@moonweaveai/dsh-experimental-resident'
import type { PageRef } from '@moonweaveai/dsh-experimental-resident/types'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { RoleId } from '@moonweaveai/dsh-experimental-org'
import { EVALUATION_ROLE_CLASSES, RoleTemplateId } from './assembly-types.ts'
import type { RoleTemplate, TemplateBudget } from './assembly-types.ts'
import { RequisitionId } from './types.ts'

const text = z.string().min(1)

/** One charter field, judged by the resident package's own charter schema so templates cannot drift from it. */
function charterField<K extends 'duties' | 'autonomy' | 'budget'>(key: K) {
  return z.unknown().transform((value, ctx) => {
    const parsed = charterPatchSchema.safeParse({ [key]: value })
    const field = parsed.success ? parsed.data[key] : undefined
    if (field === undefined) {
      ctx.addIssue({ code: 'custom', message: `not a valid charter ${key}` })
      return z.NEVER
    }
    return field
  })
}

/** Schema of a stored {@link RoleTemplate}. */
export const roleTemplateSchema: z.ZodType<RoleTemplate> = z.object({
  id: text.transform(value => RoleTemplateId(value)),
  name: text.refine(value => value.trim().length > 0, 'name must not be blank'),
  version: z.number().int().positive(),
  presetId: text,
  persona: text.refine(value => value.trim().length > 0, 'persona must not be blank'),
  skills: z.array(text),
  defaultDuties: charterField('duties'),
  defaultAutonomy: charterField('autonomy'),
  defaultBudget: charterField('budget').refine(
    (budget): budget is TemplateBudget => budget.dailyCostLimitUsd !== undefined && budget.dailyCostLimitUsd > 0,
    'defaultBudget needs a positive dailyCostLimitUsd',
  ),
  evaluationSet: z.object({ roleClass: z.enum(EVALUATION_ROLE_CLASSES), taskIds: z.array(text) }),
})

/** Where an assembly stands: the pinned template and the output of every step that finished. */
export interface AssemblyProgress {
  readonly requisitionId: RequisitionId
  /** Template version pinned when assembly started, so a later registration cannot change a retry. */
  readonly template: { readonly id: RoleTemplateId; readonly version: number }
  /** Registry role the resident fills. */
  readonly roleId?: RoleId | undefined
  readonly personaPage?: PageRef | undefined
}

/** Schema of a stored {@link AssemblyProgress}. */
export const assemblyProgressSchema: z.ZodType<AssemblyProgress> = z.object({
  requisitionId: text.transform(value => RequisitionId(value)),
  template: z.object({ id: text.transform(value => RoleTemplateId(value)), version: z.number().int().positive() }),
  roleId: text.transform(value => RoleId(value)).optional(),
  personaPage: z.object({ spaceId: text, pageId: text }).optional(),
})

/** Role template domain: template versions and assembly progress. */
export const roleTemplateDomainSpec = defineDomain({
  name: 'role_template',
  version: 1,
  layout: 'single',
  tables: {
    templates: domainTable<string, RoleTemplate>(roleTemplateSchema),
    assembly_progress: domainTable<RequisitionId, AssemblyProgress>(assemblyProgressSchema),
  },
})

/**
 * Storage key of one template version.
 * @param id - template id.
 * @param version - template version.
 * @returns the key; versions of one id sort together by version text, so read the version field to order them.
 */
export function templateKey(id: RoleTemplateId, version: number): string {
  return `${id}@${String(version).padStart(6, '0')}`
}
