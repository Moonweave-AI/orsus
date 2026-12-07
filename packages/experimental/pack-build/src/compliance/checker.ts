/**
 * Rule-based building compliance checker over parsed IFC-SPF models: egress door clear width, corridor clearance,
 * minimum ceiling height, and fire-rating completeness, using thresholds from validated plugin configuration.
 * @module @moonweaveai/cantilune-experimental-pack-build/compliance/checker
 */

import type { ResolvedConfig } from '../config.ts'
import { PackBuildError } from '../errors.ts'
import { extractIfcPropertyMap, numberAttr, stringAttr, toMillimeters } from '../ifc/parser.ts'
import type { IfcDocument, IfcExtractedProperty, IfcLengthUnit } from '../ifc/types.ts'

/** Advisory notice attached to every compliance report: rule checks never substitute for a licensed PE/RA seal. */
export const ADVISORY_DISCLAIMER =
  'Advisory engineering check only: automated rule checks are not a building permit review and do not constitute a Professional Engineer (PE) or Registered Architect (RA) stamp or certification.'

/** Built-in compliance rule identifiers. */
export type ComplianceRuleId =
  | 'egress-door-clear-width'
  | 'corridor-clear-width'
  | 'ceiling-height'
  | 'fire-rating-completeness'

/** Configurable thresholds applied during one compliance check run. */
export interface ComplianceThresholds {
  /** Minimum clear width required for egress doors, in millimeters. */
  readonly minEgressDoorClearWidthMm: number
  /** Minimum clear width required for corridors, in millimeters. */
  readonly minCorridorClearWidthMm: number
  /** Minimum clear ceiling height required for spaces, in millimeters. */
  readonly minCeilingHeightMm: number
  /** Whether fire-rated elements must carry a non-empty `FireRating` property. */
  readonly requireFireRating: boolean
  /** Lowercase keywords identifying fire-rated assemblies. */
  readonly fireRatedWallKeywords: readonly string[]
}

/** Optional per-call threshold overrides; omitted fields take the validated plugin {@link ResolvedConfig} values. */
export interface ComplianceThresholdOverrides {
  readonly minEgressDoorClearWidthMm?: number | undefined
  readonly minCorridorClearWidthMm?: number | undefined
  readonly minCeilingHeightMm?: number | undefined
  readonly requireFireRating?: boolean | undefined
  readonly fireRatedWallKeywords?: readonly string[] | undefined
}

/** One violation or advisory finding produced by {@link checkBuildingCompliance}. */
export interface ComplianceFinding {
  /** Rule that failed. */
  readonly ruleId: ComplianceRuleId
  /** Severity of the finding (`'error'` fails the report). */
  readonly severity: 'error' | 'warning'
  /** STEP `#id` of the offending IFC entity. */
  readonly entityId: number
  /** IFC `GlobalId` of the entity, when present. */
  readonly globalId: string | undefined
  /** Entity `Name` or `LongName`, when present. */
  readonly entityName: string | undefined
  /** Observed numeric value in millimeters or text value, or `null` when missing. */
  readonly observed: number | string | null
  /** Required threshold in millimeters or required constraint label. */
  readonly required: number | string
  /** Unit of measurement (`'mm'` or `'property'`). */
  readonly unit: 'mm' | 'property'
  /** Actionable finding message. */
  readonly message: string
}

/** Counts of IFC elements inspected by each compliance rule. */
export interface ComplianceCheckedCounts {
  readonly doors: number
  readonly corridors: number
  readonly spaces: number
  readonly fireRatedElements: number
}

/** Complete structured report returned by {@link checkBuildingCompliance}. */
export interface ComplianceReport {
  /** `true` iff zero error-level findings were produced. */
  readonly passed: boolean
  /** Declared IFC schema from the document header, or `undefined`. */
  readonly schema: string | undefined
  /** Length unit detected from `IFCSIUNIT`. */
  readonly lengthUnit: IfcLengthUnit
  /** Element counts inspected per category. */
  readonly checkedCounts: ComplianceCheckedCounts
  /** Thresholds actually applied during the check. */
  readonly thresholdsUsed: ComplianceThresholds
  /** Findings in deterministic entity order. */
  readonly findings: readonly ComplianceFinding[]
  /** Explicit non-certification notice. */
  readonly disclaimer: string
}

const DOOR_TYPES: ReadonlySet<string> = new Set(['IFCDOOR', 'IFCDOORSTANDARDCASE'])
const FIRE_ELEMENT_TYPES: ReadonlySet<string> = new Set([
  'IFCWALL',
  'IFCWALLSTANDARDCASE',
  'IFCSLAB',
  'IFCDOOR',
  'IFCDOORSTANDARDCASE',
])

const CORRIDOR_NAME_PATTERN = /\b(?:corridor|hallway|passage|egress\s+aisle|exit\s+access)\b/iu
const INVALID_FIRE_RATING_VALUES: ReadonlySet<string> = new Set(['', 'none', 'n/a', 'na', 'tbd', 'unknown', 'unrated', '-'])

/**
 * Resolve effective compliance thresholds by merging optional per-call overrides with validated plugin config.
 * @param config - validated plugin configuration.
 * @param overrides - optional per-call threshold overrides.
 * @returns validated effective thresholds.
 * @throws PackBuildError `BUILD_COMPLIANCE_INVALID` when any override is non-positive or blank.
 */
export function resolveComplianceThresholds(
  config: Pick<
    ResolvedConfig,
    'minEgressDoorClearWidthMm' | 'minCorridorClearWidthMm' | 'minCeilingHeightMm' | 'requireFireRating' | 'normalizedFireKeywords'
  >,
  overrides: ComplianceThresholdOverrides = {},
): ComplianceThresholds {
  const minEgressDoorClearWidthMm = overrides.minEgressDoorClearWidthMm ?? config.minEgressDoorClearWidthMm
  const minCorridorClearWidthMm = overrides.minCorridorClearWidthMm ?? config.minCorridorClearWidthMm
  const minCeilingHeightMm = overrides.minCeilingHeightMm ?? config.minCeilingHeightMm
  const requireFireRating = overrides.requireFireRating ?? config.requireFireRating
  const rawKeywords = overrides.fireRatedWallKeywords ?? config.normalizedFireKeywords

  for (const [key, value] of [
    ['minEgressDoorClearWidthMm', minEgressDoorClearWidthMm],
    ['minCorridorClearWidthMm', minCorridorClearWidthMm],
    ['minCeilingHeightMm', minCeilingHeightMm],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new PackBuildError(`pack-build compliance: ${key} must be a positive finite number`, 'BUILD_COMPLIANCE_INVALID')
    }
  }

  const fireRatedWallKeywords: string[] = []
  for (const keyword of rawKeywords) {
    const normalized = keyword.trim().toLowerCase()
    if (normalized === '') {
      throw new PackBuildError('pack-build compliance: fireRatedWallKeywords entries must not be blank', 'BUILD_COMPLIANCE_INVALID')
    }
    if (!fireRatedWallKeywords.includes(normalized)) fireRatedWallKeywords.push(normalized)
  }

  return {
    minEgressDoorClearWidthMm,
    minCorridorClearWidthMm,
    minCeilingHeightMm,
    requireFireRating,
    fireRatedWallKeywords,
  }
}

function numericPropMm(
  props: readonly IfcExtractedProperty[],
  names: readonly string[],
  unit: IfcLengthUnit,
): number | undefined {
  for (const candidate of names) {
    const found = props.find(prop => prop.name.toLowerCase() === candidate.toLowerCase())
    if (found === undefined || typeof found.value !== 'number' || !Number.isFinite(found.value)) continue
    return toMillimeters(found.value, unit)
  }
  return undefined
}

function findPropertyCaseInsensitive(
  props: readonly IfcExtractedProperty[],
  name: string,
): IfcExtractedProperty | undefined {
  const needle = name.toLowerCase()
  return props.find(prop => prop.name.toLowerCase() === needle)
}

function isFireRatedCandidate(
  label: string,
  props: readonly IfcExtractedProperty[],
  keywords: readonly string[],
): boolean {
  if (findPropertyCaseInsensitive(props, 'FireRating') !== undefined) return true
  const lower = label.toLowerCase()
  return keywords.some(keyword => lower.includes(keyword))
}

/**
 * Execute rule-based building compliance checks on a parsed IFC-SPF document.
 * @param doc - parsed IFC document.
 * @param config - validated plugin configuration providing default thresholds.
 * @param overrides - optional per-call threshold overrides.
 * @returns structured {@link ComplianceReport} with findings and non-certification disclaimer.
 * @throws PackBuildError `BUILD_COMPLIANCE_INVALID` when any threshold override is invalid.
 */
export function checkBuildingCompliance(
  doc: IfcDocument,
  config: Pick<
    ResolvedConfig,
    'minEgressDoorClearWidthMm' | 'minCorridorClearWidthMm' | 'minCeilingHeightMm' | 'requireFireRating' | 'normalizedFireKeywords'
  >,
  overrides: ComplianceThresholdOverrides = {},
): ComplianceReport {
  const thresholds = resolveComplianceThresholds(config, overrides)
  const propertyMap = extractIfcPropertyMap(doc)
  const findings: ComplianceFinding[] = []

  let doors = 0
  let corridors = 0
  let spaces = 0
  let fireRatedElements = 0

  for (const entity of doc.entities) {
    const props = propertyMap.get(entity.id) ?? []
    const globalId = stringAttr(entity, 0)
    const name = stringAttr(entity, 2)
    const description = stringAttr(entity, 3)
    const longName = entity.type === 'IFCSPACE' ? stringAttr(entity, 7) : undefined
    const displayName = name ?? longName ?? `${entity.type}#${String(entity.id)}`

    // 1. Egress door minimum clear width
    if (DOOR_TYPES.has(entity.type)) {
      doors += 1
      const clearWidthProp = numericPropMm(props, ['ClearWidth', 'EgressClearWidth', 'OverallWidth'], doc.lengthUnit)
      const attrWidth = numberAttr(entity, 9)
      const measuredMm = clearWidthProp ?? (attrWidth === undefined ? undefined : toMillimeters(attrWidth, doc.lengthUnit))

      if (measuredMm === undefined) {
        findings.push({
          ruleId: 'egress-door-clear-width',
          severity: 'error',
          entityId: entity.id,
          globalId,
          entityName: displayName,
          observed: null,
          required: thresholds.minEgressDoorClearWidthMm,
          unit: 'mm',
          message: `Door #${String(entity.id)} (${displayName}) has no OverallWidth or ClearWidth; minimum egress clear width is ${String(thresholds.minEgressDoorClearWidthMm)} mm.`,
        })
      } else if (measuredMm < thresholds.minEgressDoorClearWidthMm) {
        findings.push({
          ruleId: 'egress-door-clear-width',
          severity: 'error',
          entityId: entity.id,
          globalId,
          entityName: displayName,
          observed: measuredMm,
          required: thresholds.minEgressDoorClearWidthMm,
          unit: 'mm',
          message: `Door #${String(entity.id)} (${displayName}) width ${String(measuredMm)} mm is below minimum egress clear width ${String(thresholds.minEgressDoorClearWidthMm)} mm.`,
        })
      }
    }

    // 2. Corridor clearance & 3. Ceiling height on IFCSPACE
    if (entity.type === 'IFCSPACE') {
      spaces += 1
      const spaceText = [name, longName, description, stringAttr(entity, 4)].filter(Boolean).join(' ')
      const corridorWidthMm = numericPropMm(props, ['CorridorWidth', 'ClearWidth', 'Width'], doc.lengthUnit)
      const isCorridor = CORRIDOR_NAME_PATTERN.test(spaceText) || findPropertyCaseInsensitive(props, 'CorridorWidth') !== undefined

      if (isCorridor) {
        corridors += 1
        if (corridorWidthMm === undefined) {
          findings.push({
            ruleId: 'corridor-clear-width',
            severity: 'error',
            entityId: entity.id,
            globalId,
            entityName: displayName,
            observed: null,
            required: thresholds.minCorridorClearWidthMm,
            unit: 'mm',
            message: `Corridor space #${String(entity.id)} (${displayName}) is missing CorridorWidth/ClearWidth; minimum is ${String(thresholds.minCorridorClearWidthMm)} mm.`,
          })
        } else if (corridorWidthMm < thresholds.minCorridorClearWidthMm) {
          findings.push({
            ruleId: 'corridor-clear-width',
            severity: 'error',
            entityId: entity.id,
            globalId,
            entityName: displayName,
            observed: corridorWidthMm,
            required: thresholds.minCorridorClearWidthMm,
            unit: 'mm',
            message: `Corridor space #${String(entity.id)} (${displayName}) clear width ${String(corridorWidthMm)} mm is below minimum ${String(thresholds.minCorridorClearWidthMm)} mm.`,
          })
        }
      }

      const ceilingHeightMm = numericPropMm(
        props,
        ['CeilingHeight', 'ClearHeight', 'FinishCeilingHeight', 'Height'],
        doc.lengthUnit,
      )
      if (ceilingHeightMm !== undefined && ceilingHeightMm < thresholds.minCeilingHeightMm) {
        findings.push({
          ruleId: 'ceiling-height',
          severity: 'error',
          entityId: entity.id,
          globalId,
          entityName: displayName,
          observed: ceilingHeightMm,
          required: thresholds.minCeilingHeightMm,
          unit: 'mm',
          message: `Space #${String(entity.id)} (${displayName}) ceiling height ${String(ceilingHeightMm)} mm is below minimum ${String(thresholds.minCeilingHeightMm)} mm.`,
        })
      }
    }

    // 4. Fire-rating completeness on fire-rated walls, slabs, and doors
    if (thresholds.requireFireRating && FIRE_ELEMENT_TYPES.has(entity.type)) {
      const label = [name, description, stringAttr(entity, 4)].filter(Boolean).join(' ')
      if (isFireRatedCandidate(label, props, thresholds.fireRatedWallKeywords)) {
        fireRatedElements += 1
        const fireProp = findPropertyCaseInsensitive(props, 'FireRating')
        const rawRating = fireProp === undefined || fireProp.value === null ? '' : String(fireProp.value).trim()
        if (INVALID_FIRE_RATING_VALUES.has(rawRating.toLowerCase())) {
          findings.push({
            ruleId: 'fire-rating-completeness',
            severity: 'error',
            entityId: entity.id,
            globalId,
            entityName: displayName,
            observed: rawRating === '' ? null : rawRating,
            required: 'non-empty FireRating property',
            unit: 'property',
            message: `Fire-rated assembly #${String(entity.id)} (${displayName}) is missing a valid FireRating property.`,
          })
        }
      }
    }
  }

  return {
    passed: findings.every(finding => finding.severity !== 'error'),
    schema: doc.schema,
    lengthUnit: doc.lengthUnit,
    checkedCounts: { doors, corridors, spaces, fireRatedElements },
    thresholdsUsed: thresholds,
    findings,
    disclaimer: ADVISORY_DISCLAIMER,
  }
}
