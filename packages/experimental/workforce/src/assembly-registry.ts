/**
 * Provider of `ctx.roleTemplates`: versioned role templates over the `role_template` domain.
 * @module @moonweaveai/dsh-experimental-workforce/assembly-registry
 */

import { isDeepStrictEqual } from 'node:util'
import type { RequisitionId } from './types.ts'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { roleTemplateSchema, templateKey } from './assembly-schema.ts'
import type { roleTemplateDomainSpec } from './assembly-schema.ts'
import { TemplateConflict, TemplateInvalid } from './assembly-errors.ts'
import { normalizeRoleName } from './assembly-types.ts'
import type { RoleTemplate, RoleTemplateId, RoleTemplateService } from './assembly-types.ts'

/** Stores role template versions and serves the latest of each id. */
export class RoleTemplateRegistry implements RoleTemplateService {
  /**
   * @param domain - the open `role_template` domain, closed by the caller.
   * @param maxStoredVersions - maximum total template versions retained in the domain.
   */
  constructor(private readonly domain: Domain<typeof roleTemplateDomainSpec>, private readonly maxStoredVersions: number) {}

  /** @inheritDoc */
  get(id: RoleTemplateId, version?: number): RoleTemplate | undefined {
    if (version !== undefined) return this.domain.table('templates').get(templateKey(id, version))
    return this.latest().get(id)
  }

  /** @inheritDoc */
  forRole(role: string): RoleTemplate | undefined {
    const wanted = normalizeRoleName(role)
    return [...this.latest().values()].find(template => normalizeRoleName(template.name) === wanted)
  }

  /** @inheritDoc */
  forAssembly(requisitionId: RequisitionId): RoleTemplate | undefined {
    const progress = this.domain.table('assembly_progress').get(requisitionId)
    return progress === undefined ? undefined : this.get(progress.template.id, progress.template.version)
  }

  /** @inheritDoc */
  personaForAssembly(requisitionId: RequisitionId) {
    return this.domain.table('assembly_progress').get(requisitionId)?.personaPage
  }

  /** @inheritDoc */
  list(): readonly RoleTemplate[] {
    return [...this.latest().values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  /** @inheritDoc */
  async register(template: RoleTemplate): Promise<RoleTemplate> {
    const parsed = roleTemplateSchema.safeParse(template)
    if (!parsed.success) {
      throw new TemplateInvalid(parsed.error.issues.map(issue => `${issue.path.join('.') || 'template'}: ${issue.message}`).join('; '))
    }
    const stored = parsed.data
    return this.domain.transaction((tx) => {
      const table = tx.table('templates')
      const rows = [...table.entries()]
      if (rows.length >= this.maxStoredVersions) throw new TemplateConflict('the stored template version limit was reached')
      const latest = latestOf(rows)
      const wanted = normalizeRoleName(stored.name)
      for (const row of latest.values()) {
        if (row.id !== stored.id && normalizeRoleName(row.name) === wanted) {
          throw new TemplateConflict(`template '${row.id}' already serves the role '${row.name}'`)
        }
      }
      const highest = latest.get(stored.id)?.version ?? 0
      if (stored.version <= highest) {
        throw new TemplateConflict(`version ${String(stored.version)} of '${stored.id}' is not above the stored version ${String(highest)}`)
      }
      table.put(templateKey(stored.id, stored.version), stored)
      return stored
    })
  }

  /**
   * Install missing built-ins. A shipped successor may supersede its exact unmodified predecessor.
   * @param seeds - current templates to store.
   * @param previous - complete predecessor templates eligible for a version upgrade.
   */
  async seed(seeds: readonly RoleTemplate[], previous: readonly RoleTemplate[] = []): Promise<void> {
    for (const seed of seeds) {
      const existing = this.get(seed.id)
      if (existing === undefined) {
        if (this.forRole(seed.name) === undefined) await this.register(seed)
      } else if (existing.version < seed.version && previous.some(template => isDeepStrictEqual(template, existing))) {
        await this.register(seed)
      }
    }
  }

  private latest(): Map<RoleTemplateId, RoleTemplate> {
    return latestOf(this.domain.table('templates').entries())
  }
}

function latestOf(rows: Iterable<readonly [string, RoleTemplate]>): Map<RoleTemplateId, RoleTemplate> {
  const latest = new Map<RoleTemplateId, RoleTemplate>()
  for (const [, row] of [...rows].sort((a, b) => a[1].version - b[1].version)) latest.set(row.id, row)
  return latest
}
