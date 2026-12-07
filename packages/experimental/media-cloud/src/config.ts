/**
 * Settings and validation shared by the hosted media providers.
 * @module @moonweaveai/cantilune-experimental-media-cloud/config
 */

import { isCredentialRefName } from '@moonweaveai/cantilune-credentials'
import type { MediaModel, MediaProvider, MediaProviderMethods } from '@moonweaveai/cantilune-experimental-media'
import z from '@moonweaveai/schemastery'

/** Request limits every hosted provider shares. */
export interface TransportConfig {
  /** Longest wait for one HTTP request, in milliseconds. */
  timeoutMs: number
  /** Retries for repeatable requests; 0 disables retries. */
  maxRetries: number
  /** Delay before the first retry in milliseconds; each later retry doubles it. */
  retryDelayMs: number
  /** Largest response body one request may read, in bytes. */
  maxResponseBytes: number
}

/** Largest `timeoutMs`. */
export const TIMEOUT_MS_LIMIT = 600_000

/** Largest `maxRetries`. */
export const MAX_RETRIES_LIMIT = 5

/** Largest `retryDelayMs`. */
export const RETRY_DELAY_MS_LIMIT = 60_000

/** Largest `maxResponseBytes`. */
export const MAX_RESPONSE_BYTES_LIMIT = 256 * 1024 * 1024

/** Schema fields of {@link TransportConfig}. Defaults: 120 s timeout, 2 retries, 1 s delay, 32 MiB response. */
export const transportFields = {
  timeoutMs: z.number().step(1).min(1000).max(TIMEOUT_MS_LIMIT).default(120_000),
  maxRetries: z.number().step(1).min(0).max(MAX_RETRIES_LIMIT).default(2),
  retryDelayMs: z.number().step(1).min(0).max(RETRY_DELAY_MS_LIMIT).default(1000),
  maxResponseBytes: z.number().step(1).min(1024).max(MAX_RESPONSE_BYTES_LIMIT).default(32 * 1024 * 1024),
}

/** A provider that generates and edits images. */
export type ImageProvider = MediaProvider & Pick<MediaProviderMethods, 'generateImage' | 'editImage'>

/** A provider that also synthesizes speech. */
export type ImageSpeechProvider = ImageProvider & Pick<MediaProviderMethods, 'synthesizeSpeech'>

/** A model the adapter can offer, with its default prices. */
export type CatalogModel = MediaModel

/**
 * Whether a host name is a loopback address, where plain HTTP is allowed.
 * @param hostname - host name from a parsed URL.
 * @returns true for `localhost`, `127.0.0.1`, and `[::1]`.
 */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

/**
 * Refuse a base URL that is not an absolute HTTPS URL (HTTP only for loopback) without credentials or a query.
 * @param label - config path prefix for messages, such as `media-cloud/openai`.
 * @param baseUrl - configured endpoint.
 * @throws Error naming the setting.
 */
export function validateBaseUrl(label: string, baseUrl: string): void {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch (error) {
    throw new Error(`${label}: \`baseUrl\` is not a URL.`, { cause: error })
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname))
  if (!secure) throw new Error(`${label}: \`baseUrl\` must use https, or http for a loopback host.`)
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new Error(`${label}: \`baseUrl\` must not carry credentials, a query or a fragment. Store the key in the credential store.`)
  }
}

/**
 * Refuse a credential reference that the credential store cannot address.
 * @param label - config path prefix for messages.
 * @param ref - configured reference name.
 * @throws Error when the name is not a POSIX shell identifier.
 */
export function validateCredentialRef(label: string, ref: string): void {
  if (!isCredentialRefName(ref)) {
    throw new Error(`${label}: \`apiKeyRef\` must name a credential such as OPENAI_API_KEY. Put the key itself in the credential store.`)
  }
}

/**
 * Refuse an empty or unknown model list and prices for models that are not offered.
 * @param label - config path prefix for messages.
 * @param models - enabled model ids.
 * @param priceMicros - price override per model id.
 * @param catalog - models the adapter knows.
 * @throws Error naming the setting.
 */
export function validateModelChoices(
  label: string,
  models: readonly string[],
  priceMicros: Readonly<Record<string, number>>,
  catalog: readonly CatalogModel[],
): void {
  const known = catalog.map(model => model.id)
  if (models.length === 0) throw new Error(`${label}: \`models\` is empty. Name at least one of: ${known.join(', ')}.`)
  const unknown = models.find(id => !known.includes(id))
  if (unknown !== undefined) throw new Error(`${label}: unknown model "${unknown}". Choose from: ${known.join(', ')}.`)
  for (const [id, micros] of Object.entries(priceMicros)) {
    if (!models.includes(id)) throw new Error(`${label}: \`priceMicros\` names "${id}", which is not in \`models\`.`)
    if (!Number.isSafeInteger(micros) || micros < 0) throw new Error(`${label}: \`priceMicros.${id}\` must be a non-negative whole number.`)
  }
}

/**
 * Refuse a setting name the adapter does not define, which the loader schema would otherwise keep silently.
 * @param label - config path prefix for messages.
 * @param config - schema output.
 * @param own - setting names of the adapter besides the shared transport settings.
 * @throws Error naming the unknown key.
 */
export function rejectUnknownKeys(label: string, config: object, own: readonly string[]): void {
  const known = [...own, ...Object.keys(transportFields)]
  const unknown = Object.keys(config).find(key => !known.includes(key))
  if (unknown !== undefined) throw new Error(`${label}: unknown config key "${unknown}".`)
}

/**
 * Validate the settings every hosted adapter has after route defaults.
 * @param label - config path prefix for messages.
 * @param settings - provider id, credential reference, endpoint and model choices.
 * @param catalog - models the adapter knows.
 * @throws Error naming the offending setting.
 */
export function validateHosted(
  label: string,
  settings: { id: string; apiKeyRef: string; baseUrl: string; models: readonly string[]; priceMicros: Readonly<Record<string, number>> },
  catalog: readonly CatalogModel[],
): void {
  if (settings.id.trim().length === 0) throw new Error(`${label}: \`id\` is empty.`)
  validateCredentialRef(label, settings.apiKeyRef)
  validateBaseUrl(label, settings.baseUrl)
  validateModelChoices(label, settings.models, settings.priceMicros, catalog)
}

/**
 * Select the enabled catalog models and apply price overrides.
 * @param catalog - models the adapter knows.
 * @param models - enabled model ids, already checked by {@link validateModelChoices}.
 * @param priceMicros - price override per model id; applies to every operation of that model.
 * @returns the enabled models in catalog order, so the first model serving an operation stays the default.
 */
export function selectModels(
  catalog: readonly CatalogModel[],
  models: readonly string[],
  priceMicros: Readonly<Record<string, number>>,
): readonly MediaModel[] {
  return catalog.filter(model => models.includes(model.id)).map((model) => {
    const override = priceMicros[model.id]
    if (override === undefined) return model
    const prices = Object.fromEntries(Object.entries(model.prices).map(([operation, price]) => [operation, { ...price, micros: override }]))
    return { ...model, prices }
  })
}
