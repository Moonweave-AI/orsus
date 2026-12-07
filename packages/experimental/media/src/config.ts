/**
 * Deployment settings of `ctx.media`.
 * @module @moonweaveai/cantilune-experimental-media/config
 */

import z from '@moonweaveai/schemastery'
import type { MediaOperation } from './types.ts'

/** Model ids chosen per operation. An absent operation takes the first model of the provider that serves it. */
export type ModelChoices = Readonly<Partial<Record<MediaOperation, string>>>

/** Deployment settings of the media plugin. */
export interface Config {
  /** Id of the registered provider that serves every call. Required: the plugin refuses to load without it. */
  provider: string
  /** Model ids per operation. */
  models: ModelChoices
  /** Most images one call may request. */
  maxCount: number
  /** Longest prompt or speech text, in characters. */
  maxTextChars: number
  /** Highest estimated cost of one call, in US dollars. A dearer call is refused before the provider runs. */
  maxJobCostUsd: number
  /** Names of private persons the deployment refuses to depict. Matched case-insensitively against prompts. */
  refuseNamedPersons: string[]
}

/** Config as written in cordis.yml. Absent fields take the defaults of {@link Config}. */
export type ConfigInput = Pick<Config, 'provider'> & Partial<Omit<Config, 'provider'>>

/** Largest `maxCount`, and with it the largest batch one call can bill. */
export const MAX_COUNT_LIMIT = 16

/** Largest `maxTextChars`. */
export const MAX_TEXT_CHARS_LIMIT = 100_000

/** Largest `maxJobCostUsd`. */
export const MAX_JOB_COST_USD_LIMIT = 1_000

const modelChoices: z<ModelChoices> = z.object({
  generateImage: z.string(),
  editImage: z.string(),
  upscale: z.string(),
  synthesizeSpeech: z.string(),
})

/** Loader config schema. Defaults: `maxCount` 4, `maxTextChars` 4000, `maxJobCostUsd` 1, no refused names. */
export const Config: z<ConfigInput, Config> = z.object({
  provider: z.string().required(),
  models: modelChoices.default({}),
  maxCount: z.number().step(1).min(1).max(MAX_COUNT_LIMIT).default(4),
  maxTextChars: z.number().step(1).min(1).max(MAX_TEXT_CHARS_LIMIT).default(4000),
  maxJobCostUsd: z.number().min(0.0001).max(MAX_JOB_COST_USD_LIMIT).default(1),
  refuseNamedPersons: z.array(z.string()).default([]),
})

const KNOWN_KEYS = ['provider', 'models', 'maxCount', 'maxTextChars', 'maxJobCostUsd', 'refuseNamedPersons']
const KNOWN_MODEL_KEYS = ['generateImage', 'editImage', 'upscale', 'synthesizeSpeech']

/**
 * Refuse settings the schema would silently keep or that cannot select a provider.
 * @param config - schema output.
 * @throws Error naming the offending key. A missing provider is a load error.
 */
export function validateConfig(config: Config): void {
  const unknownKey = Object.keys(config).find(key => !KNOWN_KEYS.includes(key))
  if (unknownKey !== undefined) throw new Error(`media: unknown config key "${unknownKey}"`)
  if (config.provider.trim().length === 0) {
    throw new Error('media: `provider` is required. Name a registered media provider, for example a hosted provider or the test replay provider.')
  }
  const unknownModel = Object.keys(config.models).find(key => !KNOWN_MODEL_KEYS.includes(key))
  if (unknownModel !== undefined) throw new Error(`media: unknown config key "models.${unknownModel}"`)
  for (const [operation, model] of Object.entries(config.models)) {
    if (model.trim().length === 0) throw new Error(`media: \`models.${operation}\` is empty. Name a model or remove the key.`)
  }
  for (const name of config.refuseNamedPersons) {
    if (name.trim().length === 0) throw new Error('media: `refuseNamedPersons` contains an empty name.')
  }
}
