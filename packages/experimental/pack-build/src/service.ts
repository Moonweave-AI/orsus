/**
 * Build domain pack service provided at `ctx.buildPack`: IFC parsing/querying/editing/validation, rule-based
 * building compliance checking, code-CAD dimension checking, `ctx.evolve` parameter-search hook, professional-seal
 * safety guard, and role/duty template catalog.
 * @module @moonweaveai/cantilune-experimental-pack-build/service
 */

import type { EvolveRunRequest } from '@moonweaveai/cantilune-experimental-evolve'
import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
import type { ResolvedConfig } from './config.ts'
import { PackBuildError } from './errors.ts'
import {
  checkCadDimensions,
  type CadDimensionReport,
  type CadPartSpec,
} from './cad/checker.ts'
import {
  createCadEvolveRequest,
  evaluateCadParameterCandidate,
  type CadEvolveRequestOptions,
  type CadParameterEvaluation,
  type CadParameterObjective,
} from './cad/evolve-hook.ts'
import {
  checkBuildingCompliance,
  type ComplianceReport,
  type ComplianceThresholdOverrides,
} from './compliance/checker.ts'
import { editIfcProperty } from './ifc/edit.ts'
import { parseIfc } from './ifc/parser.ts'
import { queryIfcEntities } from './ifc/query.ts'
import type {
  IfcDocument,
  IfcEditResult,
  IfcEditSpec,
  IfcQueryFilter,
  IfcQueryResult,
  IfcValidationReport,
} from './ifc/types.ts'
import { validateIfcSchema } from './ifc/validate.ts'
import type { BuildSafetyGuardService, SealCheckRequest, SealInspection } from './safety/guard.ts'
import { BUILD_DUTY_TEMPLATES, BUILD_ROLE_TEMPLATES } from './templates/catalog.ts'
import type { BuildDutyTemplate, BuildRoleTemplate } from './templates/types.ts'
import { validateBuildDutyTemplate, validateBuildRoleTemplate } from './templates/validate.ts'

/** Public service interface provided at `ctx.buildPack`. */
export interface BuildPackService {
  /**
   * Parse an ISO 10303-21 IFC-SPF document under the configured size and entity limits.
   * @param content - raw IFC-SPF file text.
   * @returns parsed {@link IfcDocument}.
   */
  parseIfc(content: string): IfcDocument

  /**
   * Query entities and attached properties from an IFC-SPF document.
   * @param content - raw IFC-SPF file text.
   * @param filter - optional type, id, GlobalId, name, property, and limit filter.
   * @returns structured {@link IfcQueryResult}.
   */
  queryIfc(content: string, filter?: IfcQueryFilter): IfcQueryResult

  /**
   * Apply a non-destructive property or attribute edit to an IFC-SPF document.
   * Refuses edits attempting to add or apply a professional engineering or architectural stamp/seal.
   * @param content - raw IFC-SPF file text.
   * @param edit - property or attribute edit specification.
   * @returns emitted valid IFC-SPF text and modified/added entity metadata.
   */
  editIfcProperty(content: string, edit: IfcEditSpec): IfcEditResult

  /**
   * Validate IFC header schema declarations, entity id uniqueness, `#ref` integrity, and entity arity.
   * @param content - raw IFC-SPF file text.
   * @returns structured {@link IfcValidationReport}.
   */
  validateIfc(content: string): IfcValidationReport

  /**
   * Run rule-based building compliance checks (egress doors, corridors, ceiling heights, fire ratings).
   * @param content - raw IFC-SPF file text.
   * @param overrides - optional per-call threshold overrides.
   * @returns structured {@link ComplianceReport} with advisory non-certification disclaimer.
   */
  checkCompliance(content: string, overrides?: ComplianceThresholdOverrides): ComplianceReport

  /**
   * Check a code-CAD part specification against bounding-box, wall-thickness, hole-clearance, hole-spacing,
   * volume/mass, and custom parametric constraints.
   * @param spec - part geometry and tolerance specification.
   * @returns structured {@link CadDimensionReport}.
   */
  checkDimensions(spec: CadPartSpec): CadDimensionReport

  /**
   * Evaluate one parametric CAD candidate for feasible optimization ranking.
   * @param spec - part geometry and tolerance specification.
   * @param objective - physical optimization objective.
   * @returns feasibility verdict, objective fitness, and full dimension report.
   */
  evaluateCadCandidate(spec: CadPartSpec, objective: CadParameterObjective): CadParameterEvaluation

  /**
   * Build a validated `EvolveRunRequest` for CAD parameter search compatible with `ctx.evolve.run()`.
   * @param options - target script, constraint checker command, benchmark command, and evidence context.
   * @returns `EvolveRunRequest` configured with the build pack's CAD MAP-Elites feature extractor.
   */
  buildEvolveRequest(options: CadEvolveRequestOptions): EvolveRunRequest

  /**
   * Inspect a request for prohibited design-stamping or professional-seal attempts without throwing.
   * @param request - action, tool name, arguments, or free-form text.
   * @returns inspection result.
   */
  inspectSealRequest(request: SealCheckRequest): SealInspection

  /**
   * Refuse requests attempting to stamp, seal, or certify real engineering or architectural designs.
   * @param request - action, tool name, arguments, or free-form text.
   * @throws PackBuildError `BUILD_PROFESSIONAL_SEAL_REFUSED` when prohibited stamping or sealing is detected.
   */
  assertNotProfessionalSeal(request: SealCheckRequest): void

  /**
   * List all registered build-domain role templates.
   * @returns built-in and dynamically registered role templates in registration order.
   */
  roles(): readonly BuildRoleTemplate[]

  /**
   * Look up one build-domain role template by id.
   * @param id - role template id (`cad-engineer`, `bim-coordinator`, `structural-analyst`, or custom).
   * @returns matching role template or `undefined`.
   */
  role(id: string): BuildRoleTemplate | undefined

  /**
   * List all registered build-domain duty templates, optionally filtered by default role id.
   * @param roleId - optional role template id filter.
   * @returns matching duty templates in registration order.
   */
  duties(roleId?: string): readonly BuildDutyTemplate[]

  /**
   * Look up one build-domain duty template by id.
   * @param id - duty template id.
   * @returns matching duty template or `undefined`.
   */
  duty(id: string): BuildDutyTemplate | undefined

  /**
   * Register an additional validated role template.
   * @param template - role template to validate and register.
   * @returns disposer removing the template.
   * @throws PackBuildError `PACK_BUILD_INVALID_TEMPLATE` when invalid or already registered.
   */
  registerRole(template: BuildRoleTemplate): () => void

  /**
   * Register an additional validated duty template.
   * @param template - duty template to validate and register.
   * @returns disposer removing the template.
   * @throws PackBuildError `PACK_BUILD_INVALID_TEMPLATE` when invalid or already registered.
   */
  registerDuty(template: BuildDutyTemplate): () => void

  /**
   * Return the bundled Agent Skills loaded by the build pack.
   * @returns bundled skill registrations.
   */
  skills(): readonly SkillRegistration[]
}

/** Default implementation of {@link BuildPackService}. */
export class BuildPackServiceImpl implements BuildPackService {
  private readonly roleMap = new Map<string, BuildRoleTemplate>()
  private readonly dutyMap = new Map<string, BuildDutyTemplate>()

  /**
   * @param config - validated plugin configuration.
   * @param guard - safety guard refusing PE/architectural stamping.
   * @param bundledSkills - loaded bundled Agent Skills.
   */
  constructor(
    private readonly config: ResolvedConfig,
    private readonly guard: BuildSafetyGuardService,
    private readonly bundledSkills: readonly SkillRegistration[],
  ) {
    for (const role of BUILD_ROLE_TEMPLATES) this.roleMap.set(role.id, role)
    for (const duty of BUILD_DUTY_TEMPLATES) this.dutyMap.set(duty.id, duty)
  }

  parseIfc(content: string): IfcDocument {
    return parseIfc(content, { maxIfcChars: this.config.maxIfcChars, maxIfcEntities: this.config.maxIfcEntities })
  }

  queryIfc(content: string, filter: IfcQueryFilter = {}): IfcQueryResult {
    const doc = this.parseIfc(content)
    return queryIfcEntities(doc, filter, this.config.maxQueryResults)
  }

  editIfcProperty(content: string, edit: IfcEditSpec): IfcEditResult {
    this.guard.assertNotProfessionalSeal({
      input: edit,
      text: edit.kind === 'property' ? `${edit.propertySetName} ${edit.propertyName} ${String(edit.value)}` : `${edit.attribute} ${String(edit.value)}`,
    })
    return editIfcProperty(content, edit, { maxIfcChars: this.config.maxIfcChars, maxIfcEntities: this.config.maxIfcEntities })
  }

  validateIfc(content: string): IfcValidationReport {
    const doc = this.parseIfc(content)
    return validateIfcSchema(doc)
  }

  checkCompliance(content: string, overrides: ComplianceThresholdOverrides = {}): ComplianceReport {
    const doc = this.parseIfc(content)
    return checkBuildingCompliance(doc, this.config, overrides)
  }

  checkDimensions(spec: CadPartSpec): CadDimensionReport {
    this.guard.assertNotProfessionalSeal({ text: spec.name })
    return checkCadDimensions(spec, this.config)
  }

  evaluateCadCandidate(spec: CadPartSpec, objective: CadParameterObjective): CadParameterEvaluation {
    this.guard.assertNotProfessionalSeal({ text: spec.name })
    return evaluateCadParameterCandidate(spec, objective, this.config)
  }

  buildEvolveRequest(options: CadEvolveRequestOptions): EvolveRunRequest {
    this.guard.assertNotProfessionalSeal({ text: options.objective })
    return createCadEvolveRequest(options)
  }

  inspectSealRequest(request: SealCheckRequest): SealInspection {
    return this.guard.inspect(request)
  }

  assertNotProfessionalSeal(request: SealCheckRequest): void {
    this.guard.assertNotProfessionalSeal(request)
  }

  roles(): readonly BuildRoleTemplate[] {
    return [...this.roleMap.values()]
  }

  role(id: string): BuildRoleTemplate | undefined {
    return this.roleMap.get(id)
  }

  duties(roleId?: string): readonly BuildDutyTemplate[] {
    const all = [...this.dutyMap.values()]
    return roleId === undefined ? all : all.filter(duty => duty.defaultRole === roleId)
  }

  duty(id: string): BuildDutyTemplate | undefined {
    return this.dutyMap.get(id)
  }

  registerRole(template: BuildRoleTemplate): () => void {
    validateBuildRoleTemplate(template)
    if (this.roleMap.has(template.id)) {
      throw new PackBuildError(`pack-build template role "${template.id}": already registered`, 'PACK_BUILD_INVALID_TEMPLATE')
    }
    this.roleMap.set(template.id, template)
    return () => {
      if (this.roleMap.get(template.id) === template) this.roleMap.delete(template.id)
    }
  }

  registerDuty(template: BuildDutyTemplate): () => void {
    validateBuildDutyTemplate(template)
    if (this.dutyMap.has(template.id)) {
      throw new PackBuildError(`pack-build template duty "${template.id}": already registered`, 'PACK_BUILD_INVALID_TEMPLATE')
    }
    this.dutyMap.set(template.id, template)
    return () => {
      if (this.dutyMap.get(template.id) === template) this.dutyMap.delete(template.id)
    }
  }

  skills(): readonly SkillRegistration[] {
    return [...this.bundledSkills]
  }
}
