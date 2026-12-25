/**
 * Secret extraction and scrubbing across operation results, errors, cursors, and change deliveries.
 * @module @moonweaveai/orsus-experimental-integrations/scrub
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { VaultRecord } from './internal.ts'
import type { AppDefinition, AppEvent, AuthMethod, AuthValues, EventData } from './types.ts'

/** Shortest sign-in value searched for in outputs; shorter texts occur by chance in normal words. */
export const MIN_SECRET_CHARS = 6

const RESERVED_SECRET_KEYS = ['accessToken', 'refreshToken', 'clientSecret', 'webhookSecret'] as const
const FALLBACK_SECRET_KEYS = ['token', 'password', 'secret', 'apiKey', 'secretAccessKey'] as const

function addCandidate(bag: Set<string>, candidate: string): void {
  if (candidate.length >= MIN_SECRET_CHARS) bag.add(candidate)
}

function addDerivedSecrets(bag: Set<string>, secret: string, userCandidates: readonly string[]): void {
  addCandidate(bag, secret)
  addCandidate(bag, encodeURIComponent(secret))
  const formEncoded = new URLSearchParams({ v: secret }).toString().slice(2)
  addCandidate(bag, formEncoded)
  addCandidate(bag, Buffer.from(secret, 'utf8').toString('base64'))
  addCandidate(bag, Buffer.from(`:${secret}`, 'utf8').toString('base64'))
  addCandidate(bag, Buffer.from(`apikey:${secret}`, 'utf8').toString('base64'))
  for (const user of userCandidates) {
    if (user !== '') addCandidate(bag, Buffer.from(`${user}:${secret}`, 'utf8').toString('base64'))
  }
}

function addAuthorizedSecrets(bag: Set<string>, method: AuthMethod, values: AuthValues): void {
  try {
    const signed = method.authorize({ method: 'GET', url: 'https://orsus.invalid/', headers: {} }, values)
    if (signed instanceof Promise) {
      void signed.catch(() => undefined)
      return
    }
    for (const headerValue of Object.values(signed.headers)) {
      const trimmed = headerValue.trim()
      addCandidate(bag, trimmed)
      const space = trimmed.indexOf(' ')
      if (space > 0) addCandidate(bag, trimmed.slice(space + 1).trim())
    }
    if (URL.canParse(signed.url)) {
      for (const [, paramValue] of new URL(signed.url).searchParams) addCandidate(bag, paramValue)
    }
  } catch (error: unknown) {
    // Synchronous probe uses a synthetic URL; custom signers that reject it still have field derivations above.
    void error
  }
}

/**
 * Collect raw and encoded secret strings for one sign-in method and its values, longest first.
 * @param method - sign-in method, or `undefined` when matching across fallback keys.
 * @param values - raw credential values.
 * @returns secret strings of at least {@link MIN_SECRET_CHARS} characters, ordered longest first.
 */
export function secretsOf(method: AuthMethod | undefined, values: AuthValues): readonly string[] {
  const secretKeys = new Set<string>(RESERVED_SECRET_KEYS)
  const userCandidates: string[] = []
  if (method !== undefined) {
    for (const field of method.fields) {
      if (field.kind === 'secret') secretKeys.add(field.key)
      else {
        const text = (values[field.key] ?? '').trim()
        if (text !== '') userCandidates.push(text)
      }
    }
  } else {
    for (const key of FALLBACK_SECRET_KEYS) secretKeys.add(key)
    for (const [key, val] of Object.entries(values)) {
      if (!secretKeys.has(key) && val.trim() !== '') userCandidates.push(val.trim())
    }
  }
  const bag = new Set<string>()
  for (const key of secretKeys) {
    const raw = values[key] ?? ''
    if (raw.length >= MIN_SECRET_CHARS) addDerivedSecrets(bag, raw, userCandidates)
  }
  if (method !== undefined && bag.size > 0) addAuthorizedSecrets(bag, method, values)
  return [...bag].toSorted((left, right) => right.length - left.length)
}

/**
 * Collect all secrets stored in a {@link VaultRecord} for an app connection.
 * @param app - registered app, when available.
 * @param methodId - connection sign-in method id.
 * @param record - stored vault record.
 * @returns secret strings ordered longest first.
 */
export function recordSecrets(
  app: AppDefinition | undefined, methodId: string, record: VaultRecord | undefined,
): readonly string[] {
  if (record === undefined) return []
  const method = app?.auth.find(item => item.id === methodId)
  const combined: Record<string, string> = {
    ...record.values,
    ...record.tokens === undefined
      ? {}
      : {
        accessToken: record.tokens.accessToken,
        ...record.tokens.refreshToken === undefined ? {} : { refreshToken: record.tokens.refreshToken },
      },
    ...record.webhookSecret === undefined ? {} : { webhookSecret: record.webhookSecret },
  }
  return secretsOf(method, combined)
}

/**
 * Replace every occurrence of any secret in `text` with `[secret]`.
 * @param text - input string.
 * @param secrets - secret strings to scrub.
 * @returns scrubbed string.
 */
export function scrubText(text: string, secrets: readonly string[]): string {
  return secrets.reduce((out, secret) => out.split(secret).join('[secret]'), text)
}

/**
 * Recursively scrub every string key and string value in a JSON structure.
 * @param value - JSON value.
 * @param secrets - secret strings to scrub.
 * @returns scrubbed JSON value.
 */
export function scrubJson(value: JsonValue, secrets: readonly string[]): JsonValue {
  if (secrets.length === 0) return value
  if (typeof value === 'string') return scrubText(value, secrets)
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => scrubJson(item, secrets))
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [scrubText(key, secrets), scrubJson(item, secrets)]))
}

/**
 * Scrub every text field of an {@link AppEvent} before storing or emitting it.
 * @param change - incoming event.
 * @param secrets - secret strings of the connection.
 * @returns event with secrets replaced by `[secret]`.
 */
export function scrubAppEvent<T extends AppEvent>(change: T, secrets: readonly string[]): T {
  if (secrets.length === 0) return change
  const data: Record<string, EventData[string]> = {}
  for (const [key, item] of Object.entries(change.data)) {
    data[scrubText(key, secrets)] = typeof item === 'string' ? scrubText(item, secrets) : item
  }
  return {
    ...change,
    title: scrubText(change.title, secrets),
    subject: scrubText(change.subject, secrets),
    ...change.url === undefined ? {} : { url: scrubText(change.url, secrets) },
    ...change.actor === undefined ? {} : { actor: scrubText(change.actor, secrets) },
    data,
  }
}
