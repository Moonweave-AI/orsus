/**
 * Read-only provider of `ctx.workforce` over stored lifecycle records and unfinished assemblies.
 * @module @moonweaveai/cantilune-experimental-workforce/records
 */

import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import type { roleTemplateDomainSpec } from './assembly-progress.ts'
import type { workforceRecordDomainSpec } from './schema.ts'
import type { ResidentId, WorkforceRecord, WorkforceService } from './types.ts'

/** Reads the open domains on every call. It writes nothing. */
export class WorkforceRecords implements WorkforceService {
  /**
   * @param storedRecords - open lifecycle record domain, owned by the caller.
   * @param progress - open assembly progress domain, owned by the caller.
   * @param residents - resolves the resident an unfinished assembly provisioned.
   */
  constructor(
    private readonly storedRecords: Domain<typeof workforceRecordDomainSpec>,
    private readonly progress: Domain<typeof roleTemplateDomainSpec>,
    private readonly residents: Pick<ResidentService, 'get'>,
  ) {}

  /** @inheritDoc */
  record(residentId: ResidentId): WorkforceRecord | undefined {
    return structuredClone(this.storedRecords.table('records').get(residentId))
  }

  /** @inheritDoc */
  records(): readonly WorkforceRecord[] {
    return structuredClone([...this.storedRecords.table('records').entries()].map(([, row]) => row)
      .sort((a, b) => a.hiredAt - b.hiredAt || a.residentId.localeCompare(b.residentId)))
  }

  /** @inheritDoc */
  assembling(residentId: ResidentId): boolean {
    const page = this.residents.get(residentId)?.charter.personaPage
    if (page === undefined) return false
    return [...this.storedRecords.table('assemblies').entries()].some(([requisitionId]) => {
      const created = this.progress.table('assembly_progress').get(requisitionId)?.personaPage
      return created !== undefined && created.spaceId === page.spaceId && created.pageId === page.pageId
    })
  }
}
