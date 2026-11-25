/**
 * Role template vocabulary, the `ctx.roleTemplates` Service Definition, and the ports the assembler uses.
 * @module @moonweaveai/dsh-experimental-workforce/assembly-types
 */

import type { RequisitionId } from './types.ts'
import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'
import type {
  ActionClass, AutonomyLevel, BudgetPolicy, DutySpec, PageRef, PresetId,
} from '@moonweaveai/dsh-experimental-resident/types'

/** Identifies one role template across versions. */
export type RoleTemplateId = Branded<'RoleTemplateId'>

/**
 * Brand a role template id.
 * @param value - id chosen by the template author, for example `analyst`.
 * @returns the same string with its compile-time brand.
 */
export function RoleTemplateId(value: string): RoleTemplateId {
  return brandString<RoleTemplateId>(value)
}

/** Role classes that have a role evaluation set. The union is closed; end a switch with `assertNever`. */
export const EVALUATION_ROLE_CLASSES = ['analyst', 'pm', 'engineer', 'reviewer', 'librarian'] as const

/** Role class of the evaluation set that a probation run reads. */
export type EvaluationRoleClass = (typeof EVALUATION_ROLE_CLASSES)[number]

/** Which tasks of a role class evaluate a probationary resident. */
export interface EvaluationSet {
  /** Directory of the role's task files under the role evaluation set. */
  readonly roleClass: EvaluationRoleClass
  /** Task ids to run; empty runs every task of the class. */
  readonly taskIds: readonly string[]
}

/** Budget that always names a daily cost limit, because every resident gets a budget account. */
export interface TemplateBudget extends BudgetPolicy {
  /** Daily cost limit in US dollars. */
  readonly dailyCostLimitUsd: number
}

/** A reusable definition of a role: what a resident of that role starts with before requisition overrides. */
export interface RoleTemplate {
  readonly id: RoleTemplateId
  /** Role title the template serves; a requisition selects it by this name, ignoring case and extra spaces. */
  readonly name: string
  /** Starts at 1; a registration must carry a higher version than every stored version of the id. */
  readonly version: number
  /** Agent preset of the resident's charter. */
  readonly presetId: PresetId
  /** Markdown that opens the resident's persona page. */
  readonly persona: string
  /** Skills the persona page lists; requisition skills are added to them. */
  readonly skills: readonly string[]
  /** Standing duties of the charter. */
  readonly defaultDuties: readonly DutySpec[]
  /** Autonomy matrix of the charter; the resident registry still enforces the autonomy caps. */
  readonly defaultAutonomy: Readonly<Record<ActionClass, AutonomyLevel>>
  /** Budget used for every field the requisition leaves out. */
  readonly defaultBudget: TemplateBudget
  /** Tasks that evaluate a probationary resident. */
  readonly evaluationSet: EvaluationSet
}

/**
 * Reference stored on the registry role that a template filled.
 * @param template - the template, or its id and version.
 * @returns text of the form `<id>@<version>`.
 */
export function templateRef(template: Pick<RoleTemplate, 'id' | 'version'>): string {
  return `${template.id}@${String(template.version)}`
}

/**
 * Normalize a role title for template selection.
 * @param role - role title from a requisition or a template.
 * @returns the title in lower case with runs of whitespace collapsed to one space.
 */
export function normalizeRoleName(role: string): string {
  return role.trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Role template Service Definition. The provider stores every registered version; consumers read the latest
 * version for assembly and evaluation, and author new versions.
 */
export interface RoleTemplateService {
  /**
   * Read one template.
   * @param id - template id.
   * @param version - version to read; omitted, the latest.
   * @returns the template, or `undefined` when the id or version is unknown.
   */
  get(id: RoleTemplateId, version?: number): RoleTemplate | undefined

  /**
   * Read the latest template that serves a role title.
   * @param role - role title, compared by {@link normalizeRoleName}.
   * @returns the template, or `undefined` when none serves the role.
   */
  forRole(role: string): RoleTemplate | undefined

  /**
   * Read the historical template pinned during assembly of a requisition.
   * @param requisitionId - requisition whose assembly progress records the template version.
   * @returns the pinned template, or undefined when progress or that version is missing.
   */
  forAssembly(requisitionId: RequisitionId): RoleTemplate | undefined

  /**
   * Find the persona page saved for an in-progress or completed assembly.
   * @param requisitionId - requisition whose assembly created the page.
   * @returns the durable page reference once that step has completed.
   */
  personaForAssembly(requisitionId: RequisitionId): PageRef | undefined

  /**
   * Read the latest version of every template.
   * @returns templates ordered by name.
   */
  list(): readonly RoleTemplate[]

  /**
   * Store a template version. Earlier versions stay readable by `get`, so a resident assembled from them
   * keeps a resolvable reference.
   * @param template - the new version.
   * @returns the stored template.
   * @throws TemplateInvalid when a field violates the stored schema or a charter rule.
   * @throws TemplateConflict when the version is not above the stored versions, or another id already serves the name.
   */
  register(template: RoleTemplate): Promise<RoleTemplate>
}

/** Fields of a persona page the assembler asks the Space to create. */
export interface PersonaPageRequest {
  /** Stable per requisition; the same request returns the same page. */
  readonly requestId: string
  readonly title: string
  /** Markdown body. */
  readonly text: string
}

/** Creates persona pages. The assembly plugin adapts `ctx.spaceRegistry`; tests substitute it. */
export interface PersonaPageWriter {
  /**
   * Create a persona page, or return the page an earlier call with the same request id created.
   * @param request - title, body, and request id.
   * @returns the page.
   */
  create(request: PersonaPageRequest): Promise<PageRef>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Role templates the workforce assembler composes residents from. */
    roleTemplates: RoleTemplateService
  }
}
