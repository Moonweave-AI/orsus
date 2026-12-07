/** Validated deployment configuration and its explicit defaults for `history_recall`. @module @moonweaveai/cantilune-tool-recall/config */

import z from '@moonweaveai/schemastery'

/** Deployment limits on what one `history_recall` call returns. */
export interface Config {
  /** Maximum characters of recalled transcript per call; longer segments continue through `offset`. Defaults to 12000. */
  pageChars?: number
  /** Maximum segments one listing returns: the newest `maxSegments`, listed oldest to newest. Defaults to 50. */
  maxSegments?: number
  /** Maximum characters of each segment's summary shown in a listing. Defaults to 160. */
  previewChars?: number
}

/** Config as written in `cordis.yml`. */
export type ConfigInput = Config

/** Limits after defaulting; every field is a positive safe integer. */
export interface ResolvedConfig {
  readonly pageChars: number
  readonly maxSegments: number
  readonly previewChars: number
}

/** Loader schema for the plugin's configuration. */
export const Config: z<ConfigInput, Config> = z.object({
  pageChars: z.number().step(1).min(1),
  maxSegments: z.number().step(1).min(1),
  previewChars: z.number().step(1).min(1),
})

const DEFAULT_PAGE_CHARS = 12_000
const DEFAULT_MAX_SEGMENTS = 50
const DEFAULT_PREVIEW_CHARS = 160

/**
 * Apply defaults and validate every limit before the tool registers.
 * @param config - loader configuration.
 * @returns the complete limits.
 * @throws {TypeError} when a limit is not a positive safe integer.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  const resolved = {
    pageChars: config.pageChars ?? DEFAULT_PAGE_CHARS,
    maxSegments: config.maxSegments ?? DEFAULT_MAX_SEGMENTS,
    previewChars: config.previewChars ?? DEFAULT_PREVIEW_CHARS,
  }
  for (const [field, value] of Object.entries(resolved)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new TypeError(`tool-recall: ${field} must be a positive safe integer`)
    }
  }
  return resolved
}
