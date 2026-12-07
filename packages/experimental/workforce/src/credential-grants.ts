/**
 * Durable per-resident credential grants. Offboarding revokes them; rehire installs only names on the new approval.
 * Secret values are not stored.
 * @module @moonweaveai/cantilune-experimental-workforce/credential-grants
 */

import { randomUUID } from 'node:crypto'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import { defineDomain, domainTable, type Domain } from '@moonweaveai/cantilune-storage-domain'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { z } from 'zod'
import { WorkforceError } from './errors.ts'
import type { ApprovalRef } from './types.ts'

/** Identifies one issued credential grant. A revoked id is never reused. */
export type CredentialGrantId = Branded<'CredentialGrantId'>

/**
 * Brand a credential grant id.
 * @param value - id minted for a new grant or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function CredentialGrantId(value: string): CredentialGrantId {
  return brandString<CredentialGrantId>(value)
}

/** An active grant. `credential` is a name, not a secret. */
export interface ActiveCredentialGrant {
  readonly residentId: ResidentId
  readonly credential: string
  readonly approvalRequestId: string
  readonly issuedAt: number
  readonly state: 'active'
}

/** A revoked grant. The id stays stored so a later rehire cannot reactivate it. */
export interface RevokedCredentialGrant {
  readonly residentId: ResidentId
  readonly credential: string
  readonly approvalRequestId: string
  readonly issuedAt: number
  readonly state: 'revoked'
  readonly revokedAt: number
}

/** One stored credential grant. */
export type StoredCredentialGrant = ActiveCredentialGrant | RevokedCredentialGrant

/** A stored grant plus the id that addresses it. */
export type CredentialGrantRecord = StoredCredentialGrant & { readonly id: CredentialGrantId }

const residentIdSchema = z.string().min(1).transform(ResidentId)
const grantFields = {
  residentId: residentIdSchema,
  credential: z.string().min(1),
  approvalRequestId: z.string().min(1),
  issuedAt: z.number().int().nonnegative(),
}
const storedGrantSchema: z.ZodType<StoredCredentialGrant> = z.discriminatedUnion('state', [
  z.strictObject({ ...grantFields, state: z.literal('active') }),
  z.strictObject({ ...grantFields, state: z.literal('revoked'), revokedAt: z.number().int().nonnegative() }),
])

/** Per-resident credential grants. Version 1 is the first form of this domain; it does not migrate an older domain. */
export const credentialGrantDomainSpec = defineDomain({
  name: 'workforce_credential_grant',
  version: 1,
  layout: 'single',
  tables: { grants: domainTable<CredentialGrantId, StoredCredentialGrant>(storedGrantSchema) },
})

/** A credential name or approval field cannot be stored. Nothing was written. */
export class CredentialGrantInvalid extends WorkforceError {
  readonly code = 'credential-grant-invalid'

  /** @param reason - the violated rule. */
  constructor(readonly reason: string) {
    super(`Credential grant rejected: ${reason}.`)
  }
}

/** Read and write the credential-grant domain for one host. */
export interface ResidentCredentialGrants {
  /**
   * Store one active grant, or return the active grant already stored for this resident, approval, and name.
   * @param resident - identity receiving the grant.
   * @param credential - credential name. Blank text is rejected. Secret values are not accepted here.
   * @param approval - human approval that covers this name.
   * @returns the stored grant id. A revoked row with the same approval and name is left revoked and is not returned.
   */
  issue(resident: ResidentId, credential: string, approval: ApprovalRef): Promise<CredentialGrantId>
  /**
   * Issue each name in order.
   * @param resident - identity receiving the grants.
   * @param approval - human approval that covers every name.
   * @param credentials - credential names. An empty list stores nothing.
   * @returns one id per name. A repeated name returns the active id from earlier in the list.
   */
  install(resident: ResidentId, approval: ApprovalRef, credentials: readonly string[]): Promise<readonly CredentialGrantId[]>
  /**
   * Report whether this id currently authorizes the resident.
   * @param resident - identity that must own the grant.
   * @param id - grant id to test.
   * @returns true only when the id is stored, owned by `resident`, and `active`.
   */
  allows(resident: ResidentId, id: CredentialGrantId): boolean
  /**
   * Report whether a resident may read or replace a credential. A name configured as open is permitted without a
   * grant; every other name, including one that no grant has ever named, needs an active grant for this resident.
   * @param resident - identity asking for the credential.
   * @param credential - credential name, matching the stored grant name.
   * @returns true when the name is open or `resident` holds an active grant for it.
   */
  permits(resident: ResidentId, credential: string): boolean
  /**
   * Mark every active grant for the resident revoked. No active grant leaves storage unchanged.
   * @param resident - identity whose active grants to revoke.
   */
  revokeResident(resident: ResidentId): Promise<void>
  /**
   * Read the resident's grants, including revoked ones.
   * @param resident - identity whose grants to read.
   * @returns copies, newest id order not guaranteed, each carrying its storage id.
   */
  grantsFor(resident: ResidentId): readonly CredentialGrantRecord[]
}

/**
 * Ledger over `workforce_credential_grant`. Callers own the domain and close it.
 */
export class ResidentCredentialGrantLedger implements ResidentCredentialGrants {
  /**
   * @param domain - open credential-grant domain.
   * @param now - epoch milliseconds for `issuedAt` and `revokedAt`.
   * @param ids - mints raw id text. Omit it to use random UUID text.
   * @param openNames - credential names residents read without a grant. Every other name is denied until granted.
   */
  constructor(
    private readonly domain: Domain<typeof credentialGrantDomainSpec>,
    private readonly now: () => number,
    private readonly ids: () => string = randomUUID,
    private readonly openNames: ReadonlySet<string> = new Set(),
  ) {}

  /** @inheritdoc */
  issue(resident: ResidentId, credential: string, approval: ApprovalRef): Promise<CredentialGrantId> {
    if (credential.trim() === '') return Promise.reject(new CredentialGrantInvalid('a credential name is required'))
    if (approval.requestId.trim() === '') return Promise.reject(new CredentialGrantInvalid('an approval request id is required'))
    if (approval.principal.trim() === '') return Promise.reject(new CredentialGrantInvalid('an approval principal is required'))
    return this.domain.transaction((tx) => {
      const table = tx.table('grants')
      for (const [id, row] of table.entries()) {
        if (row.residentId === resident && row.approvalRequestId === approval.requestId
          && row.credential === credential && row.state === 'active') return id
      }
      const id = CredentialGrantId(this.ids())
      if (table.get(id) !== undefined) throw new CredentialGrantInvalid('a credential grant id is already stored')
      table.put(id, {
        residentId: resident, credential, approvalRequestId: approval.requestId, issuedAt: this.now(), state: 'active',
      })
      return id
    })
  }

  /** @inheritdoc */
  async install(resident: ResidentId, approval: ApprovalRef, credentials: readonly string[]): Promise<readonly CredentialGrantId[]> {
    const ids: CredentialGrantId[] = []
    for (const credential of credentials) ids.push(await this.issue(resident, credential, approval))
    return ids
  }

  /** @inheritdoc */
  allows(resident: ResidentId, id: CredentialGrantId): boolean {
    const row = this.domain.table('grants').get(id)
    return row !== undefined && row.residentId === resident && row.state === 'active'
  }

  /** @inheritdoc */
  permits(resident: ResidentId, credential: string): boolean {
    if (this.openNames.has(credential)) return true
    for (const [, row] of this.domain.table('grants').entries()) {
      if (row.residentId === resident && row.credential === credential && row.state === 'active') return true
    }
    return false
  }

  /** @inheritdoc */
  async revokeResident(resident: ResidentId): Promise<void> {
    const active = [...this.domain.table('grants').entries()].some(([, row]) => row.residentId === resident && row.state === 'active')
    if (!active) return
    const revokedAt = this.now()
    await this.domain.transaction((tx) => {
      const table = tx.table('grants')
      for (const [id, row] of table.entries()) {
        if (row.residentId === resident && row.state === 'active') {
          table.put(id, {
            residentId: row.residentId, credential: row.credential, approvalRequestId: row.approvalRequestId,
            issuedAt: row.issuedAt, state: 'revoked', revokedAt,
          })
        }
      }
    })
  }

  /** @inheritdoc */
  grantsFor(resident: ResidentId): readonly CredentialGrantRecord[] {
    return [...this.domain.table('grants').entries()]
      .filter(([, row]) => row.residentId === resident)
      .map(([id, row]) => ({ id, ...row }))
  }
}
