/**
 * Validated configuration of the design pack: token limits, CSS export prefix, contrast thresholds,
 * SVG hygiene limits, Figma Dev-seat gate, and shared-file publish patterns.
 * @module @moonweaveai/cantilune-experimental-pack-design/config
 */

import z from '@moonweaveai/schemastery'
import { PackDesignError } from './errors.ts'

/** WCAG 2.1 conformance target level. */
export type WcagLevel = 'AA' | 'AAA'

/** Deployment configuration of `@moonweaveai/cantilune-experimental-pack-design`; every field has a default. */
export interface Config {
  /** Largest DTCG token JSON document accepted in UTF-8 bytes. */
  maxTokenJsonBytes: number
  /** Maximum nesting depth of DTCG token groups. */
  maxTokenDepth: number
  /** Maximum transitive hops when resolving DTCG token aliases. */
  maxAliasDepth: number
  /** Maximum total leaf tokens accepted in one DTCG document. */
  maxTokens: number
  /** Prefix applied to exported CSS custom properties (for example `ds` yields `--ds-color-primary`). */
  cssVariablePrefix: string
  /** Default WCAG 2.1 conformance level when a contrast request omits one. */
  defaultWcagLevel: WcagLevel
  /** Minimum absolute APCA Lc value required for normal body text. */
  minApcaBodyLc: number
  /** Minimum absolute APCA Lc value required for large text and UI elements. */
  minApcaLargeLc: number
  /** Largest SVG payload accepted for asset inspection in UTF-8 bytes. */
  maxSvgBytes: number
  /** Maximum element count allowed in a checked SVG asset before flagging bloat. */
  maxSvgElements: number
  /** Regular expression patterns matching tool names that publish to shared design files (`publish` action class). */
  publishToolPatterns: string[]
  /** Whether the Figma MCP integration is explicitly enabled after owner Dev-seat confirmation (D10). */
  enableFigmaMcp: boolean
}

/** Config as written in `cordis.yml`: every field may be omitted. */
export type ConfigInput = Partial<Config>

/** Default tool-name patterns that mutate or publish to shared Penpot/Figma libraries. */
export const DEFAULT_PUBLISH_TOOL_PATTERNS: readonly string[] = [
  '^design_publish$',
  '^mcp__(penpot|figma)__.*(publish|commit|push|sync_library|update_shared|export_to_library|write_file|delete_file)',
]

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxTokenJsonBytes: z.number().step(1).default(524_288),
  maxTokenDepth: z.number().step(1).default(16),
  maxAliasDepth: z.number().step(1).default(16),
  maxTokens: z.number().step(1).default(4096),
  cssVariablePrefix: z.string().default('ds'),
  defaultWcagLevel: z.union([z.const('AA'), z.const('AAA')]).default('AA'),
  minApcaBodyLc: z.number().default(60),
  minApcaLargeLc: z.number().default(45),
  maxSvgBytes: z.number().step(1).default(262_144),
  maxSvgElements: z.number().step(1).default(500),
  publishToolPatterns: z.array(z.string()).default([...DEFAULT_PUBLISH_TOOL_PATTERNS]),
  enableFigmaMcp: z.boolean().default(false),
})

/** Configuration after validation, with compiled regular expressions. */
export interface ResolvedConfig extends Config {
  /** Compiled {@link Config.publishToolPatterns}. */
  readonly publishTools: readonly RegExp[]
}

const CSS_PREFIX_PATTERN = /^[a-z][a-z0-9-]*$/u

function fail(key: string, rule: string): never {
  throw new PackDesignError(`pack-design: ${key} ${rule}`, 'PACK_DESIGN_CONFIG')
}

function positiveInt(key: string, value: number, max?: number): void {
  if (!Number.isInteger(value) || value < 1) fail(key, 'must be a positive integer')
  if (max !== undefined && value > max) fail(key, `must be at most ${String(max)}`)
}

function finiteInRange(key: string, value: number, min: number, max: number): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    fail(key, `must be a finite number between ${String(min)} and ${String(max)}`)
  }
}

function compilePattern(source: string, key: string): RegExp {
  if (source.trim() === '') fail(key, 'must not contain an empty pattern')
  try {
    return new RegExp(source, 'iu')
  } catch (error: unknown) {
    throw new PackDesignError(`pack-design: ${key} entry is not a valid regular expression: ${source}`, 'PACK_DESIGN_CONFIG', { cause: error })
  }
}

/**
 * Validate a design pack configuration and compile its publish-tool matchers.
 * @param config - configuration with schema defaults applied.
 * @returns the validated configuration with compiled patterns.
 * @throws PackDesignError `PACK_DESIGN_CONFIG` when any numeric limit, prefix, threshold, or pattern is invalid.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  positiveInt('maxTokenJsonBytes', config.maxTokenJsonBytes)
  positiveInt('maxTokenDepth', config.maxTokenDepth, 64)
  positiveInt('maxAliasDepth', config.maxAliasDepth, 64)
  positiveInt('maxTokens', config.maxTokens)
  positiveInt('maxSvgBytes', config.maxSvgBytes)
  positiveInt('maxSvgElements', config.maxSvgElements)
  if (!CSS_PREFIX_PATTERN.test(config.cssVariablePrefix)) {
    fail('cssVariablePrefix', 'must start with a lowercase letter and contain only lowercase letters, digits, or hyphens')
  }
  finiteInRange('minApcaBodyLc', config.minApcaBodyLc, 0, 108)
  finiteInRange('minApcaLargeLc', config.minApcaLargeLc, 0, 108)
  if (config.minApcaLargeLc > config.minApcaBodyLc) {
    fail('minApcaLargeLc', 'must not exceed minApcaBodyLc')
  }
  if (config.publishToolPatterns.length === 0) {
    fail('publishToolPatterns', 'must list at least one pattern')
  }
  return Object.assign({}, config, {
    publishTools: config.publishToolPatterns.map(source => compilePattern(source, 'publishToolPatterns')),
  })
}
