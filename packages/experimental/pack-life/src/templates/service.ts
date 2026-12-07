/**
 * Daily-life template catalog and simulated trial service provided at `ctx.packLife`.
 * @module @moonweaveai/cantilune-experimental-pack-life/templates/service
 */

import type { CharterDraft, DutySpec } from '@moonweaveai/cantilune-experimental-resident/types'
import type { CommerceGuardService } from '../commerce/guard.ts'
import type { ResolvedConfig } from '../config.ts'
import { PackLifeError } from '../errors.ts'
import { runLifeTrial } from '../trial/runner.ts'
import type { LifeTrialReport, TrialRunOptions } from '../trial/types.ts'
import { LIFE_DUTY_TEMPLATES } from './duties.ts'
import { LIFE_ROLE_TEMPLATES } from './roles.ts'
import type { CharterDraftOptions, LifeDutyTemplate, LifeRoleTemplate } from './types.ts'
import { toCharterDraft, toDutySpec, validateDutyTemplate, validateRoleTemplate } from './validate.ts'

/** Public service interface provided at `ctx.packLife`. */
export interface PackLifeService {
  /**
   * List every registered daily-life role template.
   * @returns built-in and dynamically registered role templates in registration order.
   */
  roles(): readonly LifeRoleTemplate[]

  /**
   * Look up one daily-life role template by id.
   * @param id - role template id, such as `chief-of-staff` or `finance-clerk`.
   * @returns the matching template, or `undefined` when not registered.
   */
  role(id: string): LifeRoleTemplate | undefined

  /**
   * List registered daily-life duty templates, optionally filtered by default role id.
   * @param roleId - optional role template id to filter by.
   * @returns matching duty templates in registration order.
   */
  duties(roleId?: string): readonly LifeDutyTemplate[]

  /**
   * Look up one daily-life duty template by id.
   * @param id - duty template id, such as `morning-brief` or `bill-subscription-review`.
   * @returns the matching template, or `undefined` when not registered.
   */
  duty(id: string): LifeDutyTemplate | undefined

  /**
   * Register an additional validated role template.
   * @param template - role template to validate and add.
   * @returns a disposer that removes the template.
   * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when validation fails or the id is already registered.
   */
  registerRole(template: LifeRoleTemplate): () => void

  /**
   * Register an additional validated duty template.
   * @param template - duty template to validate and add.
   * @returns a disposer that removes the template.
   * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when validation fails or the id is already registered.
   */
  registerDuty(template: LifeDutyTemplate): () => void

  /**
   * Materialize a registered duty template into a resident {@link DutySpec}.
   * @param dutyId - registered duty template id.
   * @param timeZone - optional IANA time zone overriding the pack default.
   * @returns the validated `DutySpec`.
   * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when the duty is unknown or the time zone is invalid.
   */
  buildDutySpec(dutyId: string, timeZone?: string): DutySpec

  /**
   * Materialize a registered role template and its registered duties into a resident {@link CharterDraft}.
   * @param roleId - registered role template id.
   * @param options - deployment bindings (preset, persona page, owner, optional scopes and budget).
   * @returns the charter draft ready for `ctx.residents.provision()`.
   * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when the role or any referenced duty is missing or options are invalid.
   */
  buildCharterDraft(roleId: string, options: CharterDraftOptions): CharterDraft

  /**
   * Run the deterministic fake-clock simulated daily-life trial over the registered role and duty templates.
   * @param options - optional overrides for days, spend cap, useful rate threshold, seed, or time zone.
   * @returns the structured trial report.
   * @throws PackLifeError `PACK_LIFE_CONFIG`, `PACK_LIFE_INVALID_TEMPLATE`, or `COMMERCE_PAYMENT_POLICY` when configuration
   *   or safety preconditions fail.
   */
  runTrial(options?: TrialRunOptions): Promise<LifeTrialReport>
}

/** Default implementation of {@link PackLifeService}. */
export class PackLifeServiceImpl implements PackLifeService {
  private readonly roleMap = new Map<string, LifeRoleTemplate>()
  private readonly dutyMap = new Map<string, LifeDutyTemplate>()

  /**
   * @param config - validated pack configuration.
   * @param guard - commerce guard used during simulated trial runs.
   */
  constructor(private readonly config: ResolvedConfig, private readonly guard: CommerceGuardService) {
    for (const role of LIFE_ROLE_TEMPLATES) this.roleMap.set(role.id, role)
    for (const duty of LIFE_DUTY_TEMPLATES) this.dutyMap.set(duty.id, duty)
  }

  roles(): readonly LifeRoleTemplate[] {
    return [...this.roleMap.values()]
  }

  role(id: string): LifeRoleTemplate | undefined {
    return this.roleMap.get(id)
  }

  duties(roleId?: string): readonly LifeDutyTemplate[] {
    const all = [...this.dutyMap.values()]
    return roleId === undefined ? all : all.filter(duty => duty.defaultRole === roleId)
  }

  duty(id: string): LifeDutyTemplate | undefined {
    return this.dutyMap.get(id)
  }

  registerRole(template: LifeRoleTemplate): () => void {
    validateRoleTemplate(template)
    if (this.roleMap.has(template.id)) {
      throw new PackLifeError(`pack-life template role "${template.id}": already registered`, 'PACK_LIFE_INVALID_TEMPLATE')
    }
    this.roleMap.set(template.id, template)
    return () => {
      if (this.roleMap.get(template.id) === template) this.roleMap.delete(template.id)
    }
  }

  registerDuty(template: LifeDutyTemplate): () => void {
    validateDutyTemplate(template)
    if (this.dutyMap.has(template.id)) {
      throw new PackLifeError(`pack-life template duty "${template.id}": already registered`, 'PACK_LIFE_INVALID_TEMPLATE')
    }
    this.dutyMap.set(template.id, template)
    return () => {
      if (this.dutyMap.get(template.id) === template) this.dutyMap.delete(template.id)
    }
  }

  buildDutySpec(dutyId: string, timeZone?: string): DutySpec {
    const template = this.dutyMap.get(dutyId)
    if (template === undefined) {
      throw new PackLifeError(`pack-life template duty "${dutyId}": not registered`, 'PACK_LIFE_INVALID_TEMPLATE')
    }
    return toDutySpec(template, timeZone ?? this.config.timeZone)
  }

  buildCharterDraft(roleId: string, options: CharterDraftOptions): CharterDraft {
    const template = this.roleMap.get(roleId)
    if (template === undefined) {
      throw new PackLifeError(`pack-life template role "${roleId}": not registered`, 'PACK_LIFE_INVALID_TEMPLATE')
    }
    return toCharterDraft(template, this.duties(), options, this.config.timeZone)
  }

  runTrial(options?: TrialRunOptions): Promise<LifeTrialReport> {
    return runLifeTrial(this.config, this.roles(), this.duties(), options, this.guard)
  }
}
