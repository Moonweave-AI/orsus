/**
 * Credential access for provider modules.
 * @module @moonweaveai/cantilune-experimental-connectors/credential
 */

import type { CredentialProvider } from '@moonweaveai/cantilune-credentials'
import { ConnectorError } from './errors.ts'
import type { SecretReader } from './types.ts'

/**
 * Build a reader over the credential service. The reader resolves the current value on every call, so a rotated
 * token applies to the next provider call.
 * @param credentials - the `ctx.credentials` service.
 * @returns the reader; it rejects `CONNECTOR_CREDENTIAL_MISSING` with the credential name, never its value.
 */
export function credentialReader(credentials: Pick<CredentialProvider, 'resolve'>): SecretReader {
  return async (ref) => {
    const resolved = await credentials.resolve(ref)
    if (resolved === undefined) throw new ConnectorError(`credential ${ref} has no value`, 'CONNECTOR_CREDENTIAL_MISSING')
    return resolved.value
  }
}
