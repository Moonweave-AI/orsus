/**
 * Code-CAD part dimension and constraint checker: validates bounding box tolerances, minimum wall thickness,
 * hole edge clearances and inter-hole spacing, volume/mass tolerances, and parametric rules.
 * @module @moonweaveai/cantilune-experimental-pack-build/cad/checker
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { ResolvedConfig } from '../config.ts'
import { PackBuildError } from '../errors.ts'

/** Linear unit accepted on code-CAD part specifications. */
export type CadUnit = 'mm' | 'cm' | 'm'

/** Axis-aligned 3D bounding box extents. */
export interface CadBoundingBox {
  readonly x: number
  readonly y: number
  readonly z: number
}

/** Optional target bounding box dimensions with optional symmetric tolerance override. */
export interface CadBoundingBoxTarget {
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly z?: number | undefined
  readonly toleranceMm?: number | undefined
}

/** Named wall thickness sample measured on a CAD part. */
export interface CadWallMeasurement {
  readonly label: string
  readonly thicknessMm: number
}

/** Circular hole feature located on the XY plane of a CAD part. */
export interface CadHoleSpec {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly diameterMm: number
  /** Optional explicit edge clearance in millimeters; derived from `(x, y)` and bounding box when omitted. */
  readonly edgeClearanceMm?: number | undefined
}

/** Custom parametric constraint rule evaluated against numeric measurements. */
export type CadConstraintRule =
  | {
    readonly id: string
    readonly kind: 'min'
    readonly observed: number
    readonly limit: number
    readonly unit: string
  }
  | {
    readonly id: string
    readonly kind: 'max'
    readonly observed: number
    readonly limit: number
    readonly unit: string
  }
  | {
    readonly id: string
    readonly kind: 'equal'
    readonly observed: number
    readonly target: number
    readonly tolerance: number
    readonly unit: string
  }

/** Input specification for {@link checkCadDimensions}. */
export interface CadPartSpec {
  /** Part identifier or label. */
  readonly name: string
  /** Linear unit for `boundingBox` and `targetBoundingBox`; defaults to `'mm'`. */
  readonly unit?: CadUnit | undefined
  /** Measured bounding box extents in `unit`. */
  readonly boundingBox: CadBoundingBox
  /** Optional target bounding box extents in `unit`. */
  readonly targetBoundingBox?: CadBoundingBoxTarget | undefined
  /** Optional minimum measured wall thickness in millimeters (checked alongside `walls`). */
  readonly minMeasuredWallThicknessMm?: number | undefined
  /** Optional override for minimum required wall thickness in millimeters. */
  readonly requiredMinWallThicknessMm?: number | undefined
  /** Named wall thickness measurements in millimeters. */
  readonly walls?: readonly CadWallMeasurement[] | undefined
  /** Circular hole features for edge-clearance and hole-to-hole spacing checks. */
  readonly holes?: readonly CadHoleSpec[] | undefined
  /** Optional override for minimum hole edge clearance in millimeters. */
  readonly requiredMinHoleEdgeClearanceMm?: number | undefined
  /** Optional override for minimum hole-to-hole web spacing in millimeters. */
  readonly requiredMinHoleSpacingMm?: number | undefined
  /** Measured solid volume in cubic millimeters (`mm^3`). */
  readonly volumeMm3?: number | undefined
  /** Target solid volume in cubic millimeters (`mm^3`). */
  readonly targetVolumeMm3?: number | undefined
  /** Optional percentage tolerance for volume check; defaults to config `defaultMassTolerancePercent`. */
  readonly volumeTolerancePercent?: number | undefined
  /** Material density in `g/cm^3` (for example `2.7` for aluminum 6061, `1.24` for PLA). */
  readonly densityGPerCm3?: number | undefined
  /** Measured mass in grams; derived from `volumeMm3 * densityGPerCm3 / 1000` when omitted. */
  readonly massGrams?: number | undefined
  /** Target mass in grams. */
  readonly targetMassGrams?: number | undefined
  /** Optional percentage tolerance for mass check; defaults to config `defaultMassTolerancePercent`. */
  readonly massTolerancePercent?: number | undefined
  /** Additional custom parametric constraints. */
  readonly constraints?: readonly CadConstraintRule[] | undefined
}

/** Explicitly resolved code-CAD part specification with all tolerances materialized in millimeters. */
export interface ResolvedCadPartSpec {
  readonly name: string
  readonly boundingBoxMm: CadBoundingBox
  readonly targetBoundingBoxMm?: {
    readonly x?: number | undefined
    readonly y?: number | undefined
    readonly z?: number | undefined
    readonly toleranceMm: number
  } | undefined
  readonly minMeasuredWallThicknessMm?: number | undefined
  readonly requiredMinWallThicknessMm: number
  readonly walls: readonly CadWallMeasurement[]
  readonly holes: readonly CadHoleSpec[]
  readonly requiredMinHoleEdgeClearanceMm: number
  readonly requiredMinHoleSpacingMm: number
  readonly volumeMm3?: number | undefined
  readonly targetVolumeMm3?: number | undefined
  readonly volumeTolerancePercent: number
  readonly densityGPerCm3?: number | undefined
  readonly massGrams?: number | undefined
  readonly targetMassGrams?: number | undefined
  readonly massTolerancePercent: number
  readonly constraints: readonly CadConstraintRule[]
}

/** Categories of code-CAD dimension and constraint violations. */
export type CadViolationRuleId =
  | 'bounding-box-tolerance'
  | 'min-wall-thickness'
  | 'hole-edge-clearance'
  | 'hole-spacing'
  | 'volume-tolerance'
  | 'mass-tolerance'
  | 'mass-volume-consistency'
  | 'custom-constraint'

/** One failed dimensional or geometric constraint check. */
export interface CadViolation {
  readonly ruleId: CadViolationRuleId
  readonly feature: string
  readonly observed: number
  readonly expected: number
  readonly tolerance?: number | undefined
  readonly unit: string
  readonly message: string
}

/** Computed geometric metrics returned by {@link checkCadDimensions}. */
export interface CadDimensionMetrics {
  readonly boundingBoxMm: CadBoundingBox
  readonly minWallThicknessMm: number | undefined
  readonly minHoleEdgeClearanceMm: number | undefined
  readonly minHoleSpacingMm: number | undefined
  readonly volumeMm3: number | undefined
  readonly massGrams: number | undefined
}

/** Structured verdict returned by {@link checkCadDimensions}. */
export interface CadDimensionReport {
  readonly partName: string
  readonly passed: boolean
  /** Fraction of evaluated checks that passed, in `[0, 1]`. */
  readonly score: number
  readonly checksEvaluated: number
  readonly checksPassed: number
  readonly metrics: CadDimensionMetrics
  readonly violations: readonly CadViolation[]
}

/** Subset of validated plugin configuration required for CAD tolerance defaults. */
export type CadToleranceConfig = Pick<
  ResolvedConfig,
  'defaultLengthToleranceMm' | 'minWallThicknessMm' | 'minHoleEdgeClearanceMm' | 'minHoleSpacingMm' | 'defaultMassTolerancePercent'
>

function cadFail(message: string): never {
  throw new PackBuildError(`pack-build CAD spec invalid: ${message}`, 'BUILD_CAD_INVALID')
}

function scaleToMm(value: number, unit: CadUnit): number {
  switch (unit) {
    case 'mm':
      return value
    case 'cm':
      return value * 10
    case 'm':
      return value * 1000
    default:
      return assertNever(unit, 'pack-build: unknown CAD unit')
  }
}

function assertPositive(field: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) cadFail(`${field} must be a positive finite number`)
}

function assertNonNegative(field: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) cadFail(`${field} must be a non-negative finite number`)
}

/**
 * Resolve and validate a {@link CadPartSpec} against plugin tolerance defaults, converting bounding box extents to millimeters.
 * @param spec - raw part specification.
 * @param config - validated plugin configuration providing default tolerances.
 * @returns resolved specification with explicit tolerances and millimeter extents.
 * @throws PackBuildError `BUILD_CAD_INVALID` when dimensions, tolerances, holes, or material properties are invalid.
 */
export function resolveCadPartSpec(spec: CadPartSpec, config: CadToleranceConfig): ResolvedCadPartSpec {
  if (spec.name.trim() === '') cadFail('name must not be empty')
  const unit: CadUnit = spec.unit ?? 'mm'
  assertPositive('boundingBox.x', spec.boundingBox.x)
  assertPositive('boundingBox.y', spec.boundingBox.y)
  assertPositive('boundingBox.z', spec.boundingBox.z)

  const boundingBoxMm: CadBoundingBox = {
    x: scaleToMm(spec.boundingBox.x, unit),
    y: scaleToMm(spec.boundingBox.y, unit),
    z: scaleToMm(spec.boundingBox.z, unit),
  }

  let targetBoundingBoxMm: ResolvedCadPartSpec['targetBoundingBoxMm']
  if (spec.targetBoundingBox !== undefined) {
    const tol = spec.targetBoundingBox.toleranceMm ?? config.defaultLengthToleranceMm
    assertNonNegative('targetBoundingBox.toleranceMm', tol)
    if (spec.targetBoundingBox.x !== undefined) assertPositive('targetBoundingBox.x', spec.targetBoundingBox.x)
    if (spec.targetBoundingBox.y !== undefined) assertPositive('targetBoundingBox.y', spec.targetBoundingBox.y)
    if (spec.targetBoundingBox.z !== undefined) assertPositive('targetBoundingBox.z', spec.targetBoundingBox.z)
    targetBoundingBoxMm = {
      x: spec.targetBoundingBox.x === undefined ? undefined : scaleToMm(spec.targetBoundingBox.x, unit),
      y: spec.targetBoundingBox.y === undefined ? undefined : scaleToMm(spec.targetBoundingBox.y, unit),
      z: spec.targetBoundingBox.z === undefined ? undefined : scaleToMm(spec.targetBoundingBox.z, unit),
      toleranceMm: tol,
    }
  }

  const requiredMinWallThicknessMm = spec.requiredMinWallThicknessMm ?? config.minWallThicknessMm
  assertPositive('requiredMinWallThicknessMm', requiredMinWallThicknessMm)
  if (spec.minMeasuredWallThicknessMm !== undefined) {
    assertNonNegative('minMeasuredWallThicknessMm', spec.minMeasuredWallThicknessMm)
  }

  const walls = spec.walls ?? []
  for (const wall of walls) {
    if (wall.label.trim() === '') cadFail('wall label must not be empty')
    assertNonNegative(`walls[${wall.label}].thicknessMm`, wall.thicknessMm)
  }

  const requiredMinHoleEdgeClearanceMm = spec.requiredMinHoleEdgeClearanceMm ?? config.minHoleEdgeClearanceMm
  const requiredMinHoleSpacingMm = spec.requiredMinHoleSpacingMm ?? config.minHoleSpacingMm
  assertNonNegative('requiredMinHoleEdgeClearanceMm', requiredMinHoleEdgeClearanceMm)
  assertNonNegative('requiredMinHoleSpacingMm', requiredMinHoleSpacingMm)

  const holes = spec.holes ?? []
  for (const hole of holes) {
    if (hole.id.trim() === '') cadFail('hole id must not be empty')
    if (!Number.isFinite(hole.x) || !Number.isFinite(hole.y)) cadFail(`hole "${hole.id}" coordinates must be finite`)
    assertPositive(`holes[${hole.id}].diameterMm`, hole.diameterMm)
    if (hole.edgeClearanceMm !== undefined && !Number.isFinite(hole.edgeClearanceMm)) {
      cadFail(`holes[${hole.id}].edgeClearanceMm must be finite`)
    }
  }

  if (spec.volumeMm3 !== undefined) assertPositive('volumeMm3', spec.volumeMm3)
  if (spec.targetVolumeMm3 !== undefined) assertPositive('targetVolumeMm3', spec.targetVolumeMm3)
  const volumeTolerancePercent = spec.volumeTolerancePercent ?? config.defaultMassTolerancePercent
  if (!Number.isFinite(volumeTolerancePercent) || volumeTolerancePercent < 0 || volumeTolerancePercent > 100) {
    cadFail('volumeTolerancePercent must be between 0 and 100')
  }

  if (spec.densityGPerCm3 !== undefined) assertPositive('densityGPerCm3', spec.densityGPerCm3)
  if (spec.massGrams !== undefined) assertPositive('massGrams', spec.massGrams)
  if (spec.targetMassGrams !== undefined) assertPositive('targetMassGrams', spec.targetMassGrams)
  const massTolerancePercent = spec.massTolerancePercent ?? config.defaultMassTolerancePercent
  if (!Number.isFinite(massTolerancePercent) || massTolerancePercent < 0 || massTolerancePercent > 100) {
    cadFail('massTolerancePercent must be between 0 and 100')
  }

  const constraints = spec.constraints ?? []
  for (const rule of constraints) {
    if (rule.id.trim() === '') cadFail('constraint id must not be empty')
    if (!Number.isFinite(rule.observed)) cadFail(`constraint "${rule.id}" observed value must be finite`)
    if (rule.kind === 'equal') {
      if (!Number.isFinite(rule.target)) cadFail(`constraint "${rule.id}" target must be finite`)
      assertNonNegative(`constraint "${rule.id}" tolerance`, rule.tolerance)
    } else if (!Number.isFinite(rule.limit)) {
      cadFail(`constraint "${rule.id}" limit must be finite`)
    }
  }

  const derivedMass = spec.massGrams ?? (
    spec.volumeMm3 !== undefined && spec.densityGPerCm3 !== undefined
      ? (spec.volumeMm3 * spec.densityGPerCm3) / 1000
      : undefined
  )

  return {
    name: spec.name.trim(),
    boundingBoxMm,
    targetBoundingBoxMm,
    minMeasuredWallThicknessMm: spec.minMeasuredWallThicknessMm,
    requiredMinWallThicknessMm,
    walls,
    holes,
    requiredMinHoleEdgeClearanceMm,
    requiredMinHoleSpacingMm,
    volumeMm3: spec.volumeMm3,
    targetVolumeMm3: spec.targetVolumeMm3,
    volumeTolerancePercent,
    densityGPerCm3: spec.densityGPerCm3,
    massGrams: derivedMass,
    targetMassGrams: spec.targetMassGrams,
    massTolerancePercent,
    constraints,
  }
}

function roundMetric(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

/**
 * Evaluate a code-CAD part specification against bounding-box, wall-thickness, hole-clearance, hole-spacing,
 * volume/mass, and custom parametric constraints.
 * @param spec - part geometry and tolerance specification.
 * @param config - validated plugin configuration supplying default tolerances.
 * @returns structured {@link CadDimensionReport}.
 * @throws PackBuildError `BUILD_CAD_INVALID` when the input spec is malformed.
 */
export function checkCadDimensions(spec: CadPartSpec, config: CadToleranceConfig): CadDimensionReport {
  const resolved = resolveCadPartSpec(spec, config)
  const violations: CadViolation[] = []
  let checksEvaluated = 0
  let checksPassed = 0

  const record = (passed: boolean, violation?: CadViolation): void => {
    checksEvaluated += 1
    if (passed) checksPassed += 1
    else if (violation !== undefined) violations.push(violation)
  }

  // 1. Bounding box checks
  if (resolved.targetBoundingBoxMm !== undefined) {
    const tol = resolved.targetBoundingBoxMm.toleranceMm
    for (const axis of ['x', 'y', 'z'] as const) {
      const target = resolved.targetBoundingBoxMm[axis]
      if (target === undefined) continue
      const observed = resolved.boundingBoxMm[axis]
      const diff = Math.abs(observed - target)
      record(diff <= tol + 1e-9, {
        ruleId: 'bounding-box-tolerance',
        feature: `boundingBox.${axis}`,
        observed: roundMetric(observed),
        expected: roundMetric(target),
        tolerance: tol,
        unit: 'mm',
        message: `Bounding box ${axis}-extent ${String(roundMetric(observed))} mm deviates from target ${String(roundMetric(target))} mm by ${String(roundMetric(diff))} mm (tolerance ±${String(tol)} mm).`,
      })
    }
  }

  // 2. Wall thickness checks
  let minWall: number | undefined
  const wallSamples: CadWallMeasurement[] = [
    ...resolved.walls,
    ...(resolved.minMeasuredWallThicknessMm === undefined
      ? []
      : [{ label: 'minMeasuredWall', thicknessMm: resolved.minMeasuredWallThicknessMm }]),
  ]
  for (const wall of wallSamples) {
    if (minWall === undefined || wall.thicknessMm < minWall) minWall = wall.thicknessMm
    record(wall.thicknessMm + 1e-9 >= resolved.requiredMinWallThicknessMm, {
      ruleId: 'min-wall-thickness',
      feature: wall.label,
      observed: roundMetric(wall.thicknessMm),
      expected: resolved.requiredMinWallThicknessMm,
      unit: 'mm',
      message: `Wall "${wall.label}" thickness ${String(roundMetric(wall.thicknessMm))} mm is below minimum ${String(resolved.requiredMinWallThicknessMm)} mm.`,
    })
  }

  // 3. Hole edge clearance and hole-to-hole spacing checks
  let minEdgeClearance: number | undefined
  for (const hole of resolved.holes) {
    const radius = hole.diameterMm / 2
    const derivedClearance = Math.min(
      hole.x - radius,
      resolved.boundingBoxMm.x - (hole.x + radius),
      hole.y - radius,
      resolved.boundingBoxMm.y - (hole.y + radius),
    )
    const clearance = hole.edgeClearanceMm ?? derivedClearance
    if (minEdgeClearance === undefined || clearance < minEdgeClearance) minEdgeClearance = clearance
    record(clearance + 1e-9 >= resolved.requiredMinHoleEdgeClearanceMm, {
      ruleId: 'hole-edge-clearance',
      feature: hole.id,
      observed: roundMetric(clearance),
      expected: resolved.requiredMinHoleEdgeClearanceMm,
      unit: 'mm',
      message: `Hole "${hole.id}" edge clearance ${String(roundMetric(clearance))} mm is below minimum ${String(resolved.requiredMinHoleEdgeClearanceMm)} mm.`,
    })
  }

  let minHoleSpacing: number | undefined
  for (let i = 0; i < resolved.holes.length; i += 1) {
    for (let j = i + 1; j < resolved.holes.length; j += 1) {
      const a = resolved.holes[i] as CadHoleSpec
      const b = resolved.holes[j] as CadHoleSpec
      const centerDist = Math.hypot(a.x - b.x, a.y - b.y)
      const ligament = centerDist - (a.diameterMm + b.diameterMm) / 2
      if (minHoleSpacing === undefined || ligament < minHoleSpacing) minHoleSpacing = ligament
      record(ligament + 1e-9 >= resolved.requiredMinHoleSpacingMm, {
        ruleId: 'hole-spacing',
        feature: `${a.id}<->${b.id}`,
        observed: roundMetric(ligament),
        expected: resolved.requiredMinHoleSpacingMm,
        unit: 'mm',
        message: `Spacing between holes "${a.id}" and "${b.id}" is ${String(roundMetric(ligament))} mm, below minimum ${String(resolved.requiredMinHoleSpacingMm)} mm.`,
      })
    }
  }

  // 4. Volume & mass tolerance checks
  if (resolved.volumeMm3 !== undefined && resolved.targetVolumeMm3 !== undefined) {
    const allowedDelta = (resolved.targetVolumeMm3 * resolved.volumeTolerancePercent) / 100
    const diff = Math.abs(resolved.volumeMm3 - resolved.targetVolumeMm3)
    record(diff <= allowedDelta + 1e-9, {
      ruleId: 'volume-tolerance',
      feature: 'volumeMm3',
      observed: roundMetric(resolved.volumeMm3),
      expected: roundMetric(resolved.targetVolumeMm3),
      tolerance: roundMetric(allowedDelta),
      unit: 'mm^3',
      message: `Part volume ${String(roundMetric(resolved.volumeMm3))} mm^3 deviates from target ${String(roundMetric(resolved.targetVolumeMm3))} mm^3 beyond ±${String(resolved.volumeTolerancePercent)}%.`,
    })
  }

  if (spec.massGrams !== undefined && resolved.volumeMm3 !== undefined && resolved.densityGPerCm3 !== undefined) {
    const theoreticalMass = (resolved.volumeMm3 * resolved.densityGPerCm3) / 1000
    const allowedDelta = (theoreticalMass * resolved.massTolerancePercent) / 100
    const diff = Math.abs(spec.massGrams - theoreticalMass)
    record(diff <= allowedDelta + 1e-9, {
      ruleId: 'mass-volume-consistency',
      feature: 'massGrams',
      observed: roundMetric(spec.massGrams),
      expected: roundMetric(theoreticalMass),
      tolerance: roundMetric(allowedDelta),
      unit: 'g',
      message: `Declared mass ${String(roundMetric(spec.massGrams))} g disagrees with volume×density ${String(roundMetric(theoreticalMass))} g beyond ±${String(resolved.massTolerancePercent)}%.`,
    })
  }

  if (resolved.massGrams !== undefined && resolved.targetMassGrams !== undefined) {
    const allowedDelta = (resolved.targetMassGrams * resolved.massTolerancePercent) / 100
    const diff = Math.abs(resolved.massGrams - resolved.targetMassGrams)
    record(diff <= allowedDelta + 1e-9, {
      ruleId: 'mass-tolerance',
      feature: 'massGrams',
      observed: roundMetric(resolved.massGrams),
      expected: roundMetric(resolved.targetMassGrams),
      tolerance: roundMetric(allowedDelta),
      unit: 'g',
      message: `Part mass ${String(roundMetric(resolved.massGrams))} g deviates from target ${String(roundMetric(resolved.targetMassGrams))} g beyond ±${String(resolved.massTolerancePercent)}%.`,
    })
  }

  // 5. Custom parametric constraints
  for (const rule of resolved.constraints) {
    switch (rule.kind) {
      case 'min':
        record(rule.observed + 1e-9 >= rule.limit, {
          ruleId: 'custom-constraint',
          feature: rule.id,
          observed: roundMetric(rule.observed),
          expected: roundMetric(rule.limit),
          unit: rule.unit,
          message: `Constraint "${rule.id}" observed ${String(roundMetric(rule.observed))} ${rule.unit} is below minimum ${String(roundMetric(rule.limit))} ${rule.unit}.`,
        })
        break
      case 'max':
        record(rule.observed <= rule.limit + 1e-9, {
          ruleId: 'custom-constraint',
          feature: rule.id,
          observed: roundMetric(rule.observed),
          expected: roundMetric(rule.limit),
          unit: rule.unit,
          message: `Constraint "${rule.id}" observed ${String(roundMetric(rule.observed))} ${rule.unit} exceeds maximum ${String(roundMetric(rule.limit))} ${rule.unit}.`,
        })
        break
      case 'equal': {
        const diff = Math.abs(rule.observed - rule.target)
        record(diff <= rule.tolerance + 1e-9, {
          ruleId: 'custom-constraint',
          feature: rule.id,
          observed: roundMetric(rule.observed),
          expected: roundMetric(rule.target),
          tolerance: rule.tolerance,
          unit: rule.unit,
          message: `Constraint "${rule.id}" observed ${String(roundMetric(rule.observed))} ${rule.unit} deviates from ${String(roundMetric(rule.target))} ${rule.unit} (tolerance ±${String(rule.tolerance)}).`,
        })
        break
      }
      default:
        assertNever(rule, 'pack-build: unknown CAD constraint kind')
    }
  }

  // If no target/feature checks were supplied, treat a valid positive bounding box as 1 passing check.
  if (checksEvaluated === 0) {
    checksEvaluated = 1
    checksPassed = 1
  }

  return {
    partName: resolved.name,
    passed: violations.length === 0,
    score: roundMetric(checksPassed / checksEvaluated),
    checksEvaluated,
    checksPassed,
    metrics: {
      boundingBoxMm: resolved.boundingBoxMm,
      minWallThicknessMm: minWall === undefined ? undefined : roundMetric(minWall),
      minHoleEdgeClearanceMm: minEdgeClearance === undefined ? undefined : roundMetric(minEdgeClearance),
      minHoleSpacingMm: minHoleSpacing === undefined ? undefined : roundMetric(minHoleSpacing),
      volumeMm3: resolved.volumeMm3 === undefined ? undefined : roundMetric(resolved.volumeMm3),
      massGrams: resolved.massGrams === undefined ? undefined : roundMetric(resolved.massGrams),
    },
    violations,
  }
}
