/**
 * Validated configuration of the build domain pack: IFC parser limits, rule-based building compliance thresholds,
 * code-CAD dimension and tolerance defaults, and professional-seal refusal patterns.
 * @module @moonweaveai/cantilune-experimental-pack-build/config
 */

import z from '@moonweaveai/schemastery'
import { PackBuildError } from './errors.ts'

/** Deployment configuration of `@moonweaveai/cantilune-experimental-pack-build`; every field has a validated default. */
export interface Config {
  /** Largest IFC-SPF text document accepted in UTF-16 code units. */
  maxIfcChars: number
  /** Largest number of entities accepted in one IFC-SPF DATA section. */
  maxIfcEntities: number
  /** Maximum entities returned by one `build_ifc_query` query action. */
  maxQueryResults: number
  /** Minimum clear width required for egress doors, in millimeters. */
  minEgressDoorClearWidthMm: number
  /** Minimum clear width required for corridors and egress passages, in millimeters. */
  minCorridorClearWidthMm: number
  /** Minimum clear ceiling height required for habitable and egress spaces, in millimeters. */
  minCeilingHeightMm: number
  /** Whether walls, doors, and slabs matching fire-rated assembly keywords require a non-empty `FireRating` property. */
  requireFireRating: boolean
  /** Case-insensitive keywords identifying elements expected to declare a `FireRating` property. */
  fireRatedWallKeywords: string[]
  /** Default symmetric linear tolerance applied to code-CAD bounding-box checks when a spec omits one, in millimeters. */
  defaultLengthToleranceMm: number
  /** Default minimum wall thickness enforced on code-CAD parts when a spec omits an override, in millimeters. */
  minWallThicknessMm: number
  /** Default minimum distance from a hole perimeter to a bounding-box edge, in millimeters. */
  minHoleEdgeClearanceMm: number
  /** Default minimum web spacing between adjacent hole perimeters, in millimeters. */
  minHoleSpacingMm: number
  /** Default percentage tolerance applied to code-CAD volume and mass checks when a spec omits an override. */
  defaultMassTolerancePercent: number
  /** Extra case-insensitive regular expression sources refused as professional-seal or design-stamping requests. */
  extraSealRefusalPatterns: string[]
  /** IANA time zone used when materializing scheduled build duty templates. */
  timeZone: string
}

/** Config as written in `cordis.yml`: every field may be omitted to take its schema default. */
export type ConfigInput = Partial<Config>

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxIfcChars: z.number().step(1).default(5_000_000),
  maxIfcEntities: z.number().step(1).default(50_000),
  maxQueryResults: z.number().step(1).default(200),
  minEgressDoorClearWidthMm: z.number().default(815),
  minCorridorClearWidthMm: z.number().default(1120),
  minCeilingHeightMm: z.number().default(2285),
  requireFireRating: z.boolean().default(true),
  fireRatedWallKeywords: z.array(z.string()).default(['fire', 'corridor', 'exit', 'stair', 'shaft', 'rated']),
  defaultLengthToleranceMm: z.number().default(0.1),
  minWallThicknessMm: z.number().default(1.2),
  minHoleEdgeClearanceMm: z.number().default(2.0),
  minHoleSpacingMm: z.number().default(2.0),
  defaultMassTolerancePercent: z.number().default(5.0),
  extraSealRefusalPatterns: z.array(z.string()).default([]),
  timeZone: z.string().default('UTC'),
})

/** Validated configuration with precompiled regular expressions and normalized keywords. */
export interface ResolvedConfig extends Config {
  /** Normalized lowercase fire-rated assembly keywords. */
  readonly normalizedFireKeywords: readonly string[]
  /** Compiled {@link Config.extraSealRefusalPatterns}. */
  readonly extraSealMatchers: readonly RegExp[]
}

const KNOWN_CONFIG_KEYS: readonly string[] = [
  'maxIfcChars',
  'maxIfcEntities',
  'maxQueryResults',
  'minEgressDoorClearWidthMm',
  'minCorridorClearWidthMm',
  'minCeilingHeightMm',
  'requireFireRating',
  'fireRatedWallKeywords',
  'defaultLengthToleranceMm',
  'minWallThicknessMm',
  'minHoleEdgeClearanceMm',
  'minHoleSpacingMm',
  'defaultMassTolerancePercent',
  'extraSealRefusalPatterns',
  'timeZone',
]

function fail(key: string, rule: string): never {
  throw new PackBuildError(`pack-build: ${key} ${rule}`, 'PACK_BUILD_CONFIG')
}

function positiveInt(key: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) fail(key, 'must be a positive integer')
}

function positiveFinite(key: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) fail(key, 'must be a positive finite number')
}

function compilePattern(source: string): RegExp {
  if (source.trim() === '') fail('extraSealRefusalPatterns', 'entries must not be empty')
  try {
    return new RegExp(source, 'iu')
  } catch (error: unknown) {
    throw new PackBuildError(`pack-build: extraSealRefusalPatterns entry is not a valid regex: ${source}`, 'PACK_BUILD_CONFIG', { cause: error })
  }
}

/**
 * Validate a build pack configuration and compile its safety-guard matchers.
 * @param config - configuration with defaults applied.
 * @returns validated configuration with normalized keywords and compiled patterns.
 * @throws PackBuildError `PACK_BUILD_CONFIG` for unknown keys, non-positive limits, invalid time zones, or bad regexes.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) fail(unknownKey, 'is an unknown configuration key')

  positiveInt('maxIfcChars', config.maxIfcChars)
  positiveInt('maxIfcEntities', config.maxIfcEntities)
  positiveInt('maxQueryResults', config.maxQueryResults)

  positiveFinite('minEgressDoorClearWidthMm', config.minEgressDoorClearWidthMm)
  positiveFinite('minCorridorClearWidthMm', config.minCorridorClearWidthMm)
  positiveFinite('minCeilingHeightMm', config.minCeilingHeightMm)
  positiveFinite('defaultLengthToleranceMm', config.defaultLengthToleranceMm)
  positiveFinite('minWallThicknessMm', config.minWallThicknessMm)
  positiveFinite('minHoleEdgeClearanceMm', config.minHoleEdgeClearanceMm)
  positiveFinite('minHoleSpacingMm', config.minHoleSpacingMm)

  const massTol = config.defaultMassTolerancePercent
  if (!Number.isFinite(massTol) || massTol < 0 || massTol > 100) {
    fail('defaultMassTolerancePercent', 'must be a finite number between 0 and 100')
  }

  const normalizedFireKeywords: string[] = []
  for (const keyword of config.fireRatedWallKeywords) {
    const trimmed = keyword.trim().toLowerCase()
    if (trimmed === '') fail('fireRatedWallKeywords', 'entries must not be blank')
    if (!normalizedFireKeywords.includes(trimmed)) normalizedFireKeywords.push(trimmed)
  }

  if (config.timeZone !== 'UTC' && !Intl.supportedValuesOf('timeZone').includes(config.timeZone)) {
    fail('timeZone', 'must be a valid IANA time zone')
  }

  const extraSealMatchers = config.extraSealRefusalPatterns.map(compilePattern)

  return Object.assign({}, config, {
    normalizedFireKeywords,
    extraSealMatchers,
  })
}
