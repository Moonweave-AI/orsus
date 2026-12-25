/**
 * Secrets of connections: one grant record `integrations/<connection>` in the credential store, which keeps them
 * apart for each signed-in account. Values are read for one request and never cached.
 * @module @moonweaveai/orsus-experimental-integrations/vault
 */

import { credentialKey, type CredentialProvider, type CredentialRecord } from '@moonweaveai/orsus-credentials'
import { z } from 'zod'
import { IntegrationError, localizedIntegrationError } from './errors.ts'
import type { Vault, VaultRecord } from './internal.ts'
import type { ConnectionId } from './types.ts'

/** Scope of the credential records of this package. */
export const VAULT_SCOPE = 'integrations'

const stored = z.object({
  values: z.record(z.string(), z.string()),
  tokens: z.object({
    accessToken: z.string(),
    refreshToken: z.string().optional(),
    expiresAt: z.number().optional(),
  }).optional(),
  webhookSecret: z.string().optional(),
})

/**
 * Name the credential record of a connection.
 * @param id - connection.
 * @returns the record key.
 */
export function vaultKey(id: ConnectionId): ReturnType<typeof credentialKey> {
  return credentialKey(VAULT_SCOPE, id)
}

function parse(record: CredentialRecord | undefined): VaultRecord | undefined {
  if (record === undefined) return undefined
  const result = record.kind === 'grant' ? stored.safeParse(record.payload) : undefined
  if (result?.success !== true) {
    throw new IntegrationError('The stored sign-in of this account cannot be read. Disconnect it and connect again.', 'INTEGRATION_FAILED', { problem: 'signed-out' })
  }
  return result.data as VaultRecord
}

/**
 * Bind the vault to the credential store.
 * @param credentials - `ctx.credentials`.
 * @returns the vault.
 */
export function createVault(
  credentials: Pick<CredentialProvider, 'readRecord' | 'modifyRecord' | 'deleteRecord'> & { principalScope?(): string | null },
): Vault {
  const scopeOf = (): string | null => credentials.principalScope?.() ?? null
  const assertScope = (expectedScope: string | null | undefined): void => {
    const current = scopeOf()
    if (current === 'signed-out') throw localizedIntegrationError('error.signInRequired', 'INTEGRATION_NOT_ALLOWED')
    if (expectedScope !== undefined && current !== expectedScope) {
      throw localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED')
    }
  }
  return {
    scope: scopeOf,
    async read(id) {
      return parse(await credentials.readRecord(vaultKey(id)))
    },
    async modify(id, change, expectedScope) {
      assertScope(expectedScope)
      let next: VaultRecord | undefined
      await credentials.modifyRecord(vaultKey(id), async (current) => {
        assertScope(expectedScope)
        next = await change(parse(current))
        assertScope(expectedScope)
        return { kind: 'grant', payload: next }
      })
      if (next === undefined) throw new IntegrationError('The sign-in could not be stored', 'INTEGRATION_FAILED')
      return next
    },
    remove: id => credentials.deleteRecord(vaultKey(id)),
  }
}
