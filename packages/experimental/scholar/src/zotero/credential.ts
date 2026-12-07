/**
 * API key access for the Zotero client.
 * @module @moonweaveai/cantilune-experimental-scholar/zotero/credential
 */

import { credentialRef, type CredentialProvider } from '@moonweaveai/cantilune-credentials'
import { ZoteroError } from './errors.ts'
import type { ZoteroKeyReader } from './types.ts'

/**
 * Build a key reader over the credential service. The reader resolves the current value on every call, so a rotated key
 * applies to the next request, and the key reaches nothing but the `Zotero-API-Key` header.
 * @param credentials - the `ctx.credentials` service.
 * @param reference - credential reference name that holds the key.
 * @returns the reader; it rejects `ZOTERO_CREDENTIAL_MISSING` with the reference name, never a value.
 */
export function zoteroKeyReader(credentials: Pick<CredentialProvider, 'resolve'>, reference: string): ZoteroKeyReader {
  const ref = credentialRef(reference)
  return async () => {
    const resolved = await credentials.resolve(ref)
    if (resolved === undefined) throw new ZoteroError(`credential ${reference} has no value for this caller`, 'ZOTERO_CREDENTIAL_MISSING')
    return resolved.value
  }
}
