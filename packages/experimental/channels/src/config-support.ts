/**
 * Validation helpers shared by the per-adapter configuration resolvers.
 * @module @moonweaveai/cantilune-experimental-channels/config-support
 */

import { credentialRef, type CredentialRef } from '@moonweaveai/cantilune-credentials'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import type { PrincipalConfig } from './config.ts'
import { PRINCIPAL_ROLES } from './ids.ts'
import type { PrincipalSeed } from './service.ts'

/** `cordis.yml` schema of one configured sender. */
export const principalConfig: z<PrincipalConfig> = z.object({
  externalId: z.string().required(),
  role: z.union([z.const('owner'), z.const('member'), z.const('contact'), z.const('unknown')]).required(),
})

/** Load-time validation schema of one configured sender. */
export const principalSchema = zod.object({
  externalId: zod.string().min(1),
  role: zod.enum(PRINCIPAL_ROLES),
}).strict()

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Fail loud on invalid adapter configuration.
 * @param adapter - configuration key of the adapter.
 * @param problem - what is wrong, naming the field and never a value.
 * @throws Error always, with the adapter key and the problem.
 */
export function fail(adapter: string, problem: string): never {
  throw new Error(`channels: adapters.${adapter} ${problem}`)
}

/**
 * Require a field of an enabled adapter.
 * @param adapter - configuration key of the adapter.
 * @param name - field name.
 * @param value - configured value.
 * @returns the value.
 * @throws Error when the value is absent.
 */
export function requireField<T>(adapter: string, name: string, value: T | undefined): T {
  if (value === undefined) fail(adapter, `needs \`${name}\` when enabled`)
  return value
}

/**
 * Check a field that holds a credential reference name.
 * @param adapter - configuration key of the adapter.
 * @param name - field name.
 * @param value - configured reference name.
 * @returns the branded reference.
 * @throws Error when the text is not a credential reference name.
 */
export function credentialOf(adapter: string, name: string, value: string): CredentialRef {
  try {
    return credentialRef(value)
  } catch (error: unknown) {
    throw new Error(`channels: adapters.${adapter}.${name} is not a credential reference name`, { cause: error })
  }
}

/**
 * Check and convert configured principals.
 * @param adapter - configuration key of the adapter.
 * @param principals - configured standings.
 * @param valid - whether one platform sender id is well formed.
 * @param expectation - names the accepted id form for the error.
 * @param roles - roles the adapter accepts; absent means every role.
 * @returns the standings handed to the service.
 * @throws Error for a malformed id, an unaccepted role, or a sender listed twice.
 */
export function seedsOf(
  adapter: string,
  principals: readonly PrincipalConfig[] | undefined,
  valid: (externalId: string) => boolean,
  expectation: string,
  roles?: readonly PrincipalConfig['role'][],
): readonly PrincipalSeed[] {
  const seen = new Set<string>()
  for (const principal of principals ?? []) {
    if (!valid(principal.externalId)) fail(adapter, `principals must list ${expectation}`)
    if (roles !== undefined && !roles.includes(principal.role)) fail(adapter, `principals must have the role ${roles.join(' or ')}`)
    if (seen.has(principal.externalId)) fail(adapter, 'principals list a sender twice')
    seen.add(principal.externalId)
  }
  return (principals ?? []).map(({ externalId, role }) => ({ externalId, role }))
}

/**
 * Validate a webhook route path.
 * @param adapter - configuration key of the adapter.
 * @param value - configured path.
 * @returns the path.
 * @throws Error when the path is absent, relative, the root, or carries a trailing slash, query, or fragment.
 */
export function resolvePath(adapter: string, value: string | undefined): string {
  const path = requireField(adapter, 'path', value)
  if (!path.startsWith('/') || path === '/' || path.endsWith('/') || path.includes('?') || path.includes('#')) {
    fail(adapter, 'path must be an absolute non-root pathname without a trailing slash, query, or fragment')
  }
  return path
}

/**
 * Validate a platform URL.
 * @param adapter - configuration key of the adapter.
 * @param field - field name for the error.
 * @param value - configured or default URL.
 * @returns the URL without a trailing slash.
 * @throws Error when the URL is not `https` or loopback `http`, or carries credentials, a query, or a fragment.
 */
export function resolveBaseUrl(adapter: string, field: string, value: string): string {
  const url = URL.parse(value)
  if (url === null || (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)))) {
    fail(adapter, `${field} must be an https URL, or an http URL on a loopback host`)
  }
  if (url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
    fail(adapter, `${field} must not carry credentials, a query, or a fragment`)
  }
  return url.href.replace(/\/+$/, '')
}
