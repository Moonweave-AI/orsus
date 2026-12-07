/**
 * Deployment configuration shared by every connector module: the schema loaded from `cordis.yml`, explicit
 * resolution with the defaults, and the validators the provider modules reuse.
 * @module @moonweaveai/cantilune-experimental-connectors/config
 */

import { credentialRef, type CredentialRef } from '@moonweaveai/cantilune-credentials'
import { isIP } from 'node:net'
import z from '@moonweaveai/schemastery'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { ConnectorError } from './errors.ts'

/** Settings of the connectors service as written in `cordis.yml`; omitted settings take the defaults in {@link resolveConnectorsConfig}. */
export interface ConfigInput {
  /** Whether the push listener binds. Off by default; accounts without a listener still sync by polling and start-up catch-up. */
  listener?: boolean | null
  /** Bind address of the listener; an IP literal. */
  listenHost?: string | null
  /** Bind port of the listener; `0` picks a free port. */
  listenPort?: number | null
  /** Largest accepted push body in bytes; larger pushes get 413. */
  maxPushBodyBytes?: number | null
  /** Deadline for reading one push request in milliseconds. */
  pushTimeoutMs?: number | null
  /** Largest size in UTF-8 bytes of one admitted event's serialized `data`. */
  maxDataBytes?: number | null
  /** Residents that receive connector events; empty routes by duty triggers alone. */
  residents?: string[] | null
  /** Seconds an event proposal stays valid for `connector_create_event`. */
  proposalTtlSeconds?: number | null
  /** Most event proposals held at once; the oldest is dropped past it. */
  maxProposals?: number | null
  /** Longest message body returned to the model, in UTF-16 code units. */
  maxBodyChars?: number | null
  /** Most results one search returns. */
  maxSearchResults?: number | null
  /** Deadline of one provider call in milliseconds. */
  httpTimeoutMs?: number | null
  /** Largest provider response body in bytes. */
  maxResponseBytes?: number | null
}

/** Resolved service settings with every field present. */
export interface ConnectorsSpec {
  readonly listener: boolean
  readonly listenHost: string
  readonly listenPort: number
  readonly maxPushBodyBytes: number
  readonly pushTimeoutMs: number
  readonly maxDataBytes: number
  readonly residents: readonly ResidentId[]
  readonly proposalTtlSeconds: number
  readonly maxProposals: number
  readonly maxBodyChars: number
  readonly maxSearchResults: number
  readonly httpTimeoutMs: number
  readonly maxResponseBytes: number
}

/** Loader schema of the service settings. */
export const Config: z<ConfigInput> = z.object({
  listener: z.boolean(),
  listenHost: z.string(),
  listenPort: z.number().step(1),
  maxPushBodyBytes: z.number().step(1),
  pushTimeoutMs: z.number().step(1),
  maxDataBytes: z.number().step(1),
  residents: z.array(String),
  proposalTtlSeconds: z.number().step(1),
  maxProposals: z.number().step(1),
  maxBodyChars: z.number().step(1),
  maxSearchResults: z.number().step(1),
  httpTimeoutMs: z.number().step(1),
  maxResponseBytes: z.number().step(1),
})

/**
 * Fail a configuration check.
 * @param scope - module whose setting failed, such as `connectors` or `connectors/google`.
 * @param message - what is wrong, without secret values.
 * @returns never.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID`.
 */
export function configFail(scope: string, message: string): never {
  throw new ConnectorError(`${scope}: ${message}`, 'CONNECTOR_CONFIG_INVALID')
}

/**
 * Require an integer in range.
 * @param scope - module name for the message.
 * @param field - setting name.
 * @param value - candidate; `undefined` takes `fallback`.
 * @param fallback - default.
 * @param min - smallest accepted value.
 * @param max - largest accepted value.
 * @returns the value.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when out of range.
 */
export function integer(
  scope: string,
  field: string,
  value: number | null | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const chosen = value ?? fallback
  if (!Number.isInteger(chosen) || chosen < min || chosen > max) configFail(scope, `\`${field}\` must be an integer from ${min} to ${max}`)
  return chosen
}

/**
 * Require non-blank text without control characters.
 * @param scope - module name for the message.
 * @param field - setting name.
 * @param value - candidate.
 * @returns the text.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when blank or containing control characters.
 */
export function text(scope: string, field: string, value: string | null | undefined): string {
  if (value === undefined || value === null || value.trim() === '' || /[\u0000-\u001f\u007f]/.test(value)) configFail(scope, `\`${field}\` is required and must be plain text`)
  return value
}

/**
 * Require an absolute http or https URL without credentials, query, or fragment, and drop a trailing slash.
 * @param scope - module name for the message.
 * @param field - setting name.
 * @param value - candidate; `undefined` takes `fallback`.
 * @param fallback - default.
 * @returns the URL text.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when not a plain http or https URL.
 */
export function baseUrl(scope: string, field: string, value: string | null | undefined, fallback: string): string {
  const raw = value ?? fallback
  let url: URL | undefined
  try {
    url = new URL(raw)
  } catch (error: unknown) {
    // An unparsable URL is a configuration error reported below with the field name only.
    void error
  }
  if (url === undefined || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.search !== '' || url.hash !== '') {
    configFail(scope, `\`${field}\` must be an absolute http or https URL without credentials or query`)
  }
  return raw.replace(/\/+$/, '')
}

/**
 * Require a credential name.
 * @param scope - module name for the message.
 * @param field - setting name.
 * @param value - candidate.
 * @returns the branded reference.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when not a POSIX identifier.
 */
export function credential(scope: string, field: string, value: string | null | undefined): CredentialRef {
  try {
    return credentialRef(text(scope, field, value))
  } catch (error: unknown) {
    if (error instanceof ConnectorError) throw error
    return configFail(scope, `\`${field}\` must name a credential as a POSIX identifier`)
  }
}

/**
 * Validate the residents list.
 * @param scope - module name for the message.
 * @param value - candidate; `undefined` is empty.
 * @returns branded residents without repeats.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` for a blank or repeated entry.
 */
export function residents(scope: string, value: readonly string[] | null | undefined): readonly ResidentId[] {
  const seen = new Set<string>()
  return (value ?? []).map((id) => {
    if (id.trim() === '' || seen.has(id)) configFail(scope, '`residents` entries must be non-blank and unique')
    seen.add(id)
    return ResidentId(id)
  })
}

/**
 * Resolve the service settings.
 * @param input - settings from `cordis.yml`.
 * @returns settings with every field present.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when a setting is out of range.
 */
export function resolveConnectorsConfig(input: ConfigInput): ConnectorsSpec {
  const scope = 'connectors'
  const listenHost = input.listenHost ?? '127.0.0.1'
  if (isIP(listenHost) === 0) configFail(scope, '`listenHost` must be an IPv4 or IPv6 address')
  return {
    listener: input.listener ?? false,
    listenHost,
    listenPort: integer(scope, 'listenPort', input.listenPort, 0, 0, 65_535),
    maxPushBodyBytes: integer(scope, 'maxPushBodyBytes', input.maxPushBodyBytes, 1_048_576, 1, 64 * 1_048_576),
    pushTimeoutMs: integer(scope, 'pushTimeoutMs', input.pushTimeoutMs, 10_000, 1, 600_000),
    maxDataBytes: integer(scope, 'maxDataBytes', input.maxDataBytes, 65_536, 1, 4_194_304),
    residents: residents(scope, input.residents),
    proposalTtlSeconds: integer(scope, 'proposalTtlSeconds', input.proposalTtlSeconds, 3_600, 1, 604_800),
    maxProposals: integer(scope, 'maxProposals', input.maxProposals, 50, 1, 10_000),
    maxBodyChars: integer(scope, 'maxBodyChars', input.maxBodyChars, 20_000, 1, 1_000_000),
    maxSearchResults: integer(scope, 'maxSearchResults', input.maxSearchResults, 25, 1, 200),
    httpTimeoutMs: integer(scope, 'httpTimeoutMs', input.httpTimeoutMs, 15_000, 1, 300_000),
    maxResponseBytes: integer(scope, 'maxResponseBytes', input.maxResponseBytes, 4_194_304, 1, 64 * 1_048_576),
  }
}

/** Settings every provider module shares, as written in `cordis.yml`. */
export interface AccountConfigInput {
  /** Whether the account runs. Off by default; an off module registers nothing. */
  enabled?: boolean | null
  /** Account instance name; it is the CloudEvents source instance and the push URL route segment. */
  instance?: string | null
  /** Seconds before a watch expires at which it is renewed. */
  renewBeforeSeconds?: number | null
  /** Seconds before a failed renewal or sync repeats. */
  retrySeconds?: number | null
  /** Most changes one sync or resync emits. */
  resyncLimit?: number | null
  /** Most pages one sync reads. */
  maxPagesPerSync?: number | null
}

/** Resolved settings every provider module shares. */
export interface AccountSpec {
  readonly enabled: boolean
  readonly instance: string
  readonly renewBeforeMs: number
  readonly retryMs: number
  readonly resyncLimit: number
  readonly maxPagesPerSync: number
}

/**
 * Resolve the settings every provider module shares.
 * @param scope - module name for messages.
 * @param input - settings from `cordis.yml`.
 * @returns settings with every field present; `instance` is validated only when `enabled`.
 * @throws ConnectorError `CONNECTOR_CONFIG_INVALID` when a setting is out of range.
 */
export function resolveAccountSpec(scope: string, input: AccountConfigInput): AccountSpec {
  const enabled = input.enabled ?? false
  const instance = enabled ? text(scope, 'instance', input.instance) : (input.instance ?? '')
  if (enabled && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(instance)) configFail(scope, '`instance` must use letters, digits, `.`, `_`, and `-`')
  return {
    enabled,
    instance,
    renewBeforeMs: integer(scope, 'renewBeforeSeconds', input.renewBeforeSeconds, 3_600, 1, 604_800) * 1000,
    retryMs: integer(scope, 'retrySeconds', input.retrySeconds, 60, 1, 86_400) * 1000,
    resyncLimit: integer(scope, 'resyncLimit', input.resyncLimit, 50, 1, 1_000),
    maxPagesPerSync: integer(scope, 'maxPagesPerSync', input.maxPagesPerSync, 20, 1, 1_000),
  }
}

/** Loader schema fields every provider module shares. */
export const accountConfigFields = {
  enabled: z.boolean(),
  instance: z.string(),
  renewBeforeSeconds: z.number().step(1),
  retrySeconds: z.number().step(1),
  resyncLimit: z.number().step(1),
  maxPagesPerSync: z.number().step(1),
} as const
