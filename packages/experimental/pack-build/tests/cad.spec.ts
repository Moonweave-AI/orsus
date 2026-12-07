import { describe, expect, it } from 'vitest'
import { EvidenceActorId } from '@moonweaveai/cantilune-experimental-evidence'
import { SessionId } from '@moonweaveai/cantilune-session'
import type { MeasurementReport } from '@moonweaveai/cantilune-experimental-evolve'
import { Config, resolveConfig } from '../src/config.ts'
import { checkCadDimensions } from '../src/cad/checker.ts'
import {
  createCadEvolveRequest,
  createCadFeatureExtractor,
  evaluateCadParameterCandidate,
} from '../src/cad/evolve-hook.ts'

const CONFIG = resolveConfig(Config({}))

describe('code-CAD dimension and constraint checker', () => {
  it('passes a compliant parametric bracket and computes derived mass and clearances', () => {
    const report = checkCadDimensions({
      name: 'motor-mount-v2',
      boundingBox: { x: 80.02, y: 50.0, z: 12.0 },
      targetBoundingBox: { x: 80, y: 50, z: 12, toleranceMm: 0.1 },
      walls: [
        { label: 'base-plate', thicknessMm: 3.0 },
        { label: 'side-gusset', thicknessMm: 2.2 },
      ],
      holes: [
        { id: 'M4-1', x: 10, y: 10, diameterMm: 4.2 },
        { id: 'M4-2', x: 70, y: 10, diameterMm: 4.2 },
      ],
      volumeMm3: 20_000,
      targetVolumeMm3: 20_500,
      densityGPerCm3: 2.7,
      targetMassGrams: 54,
      constraints: [
        { id: 'fillet-radius', kind: 'min', observed: 2.0, limit: 1.5, unit: 'mm' },
        { id: 'overhang-angle', kind: 'max', observed: 42, limit: 45, unit: 'deg' },
        { id: 'bolt-pitch', kind: 'equal', observed: 60.02, target: 60, tolerance: 0.05, unit: 'mm' },
      ],
    }, CONFIG)

    expect(report.passed).toBe(true)
    expect(report.score).toBe(1)
    expect(report.violations).toEqual([])
    expect(report.metrics.massGrams).toBe(54)
    expect(report.metrics.minWallThicknessMm).toBe(2.2)
    expect(report.metrics.minHoleEdgeClearanceMm).toBe(7.9)
    expect(report.metrics.minHoleSpacingMm).toBe(55.8)
  })

  it('catches bounding-box, wall-thickness, hole-clearance, hole-spacing, mass, and custom violations', () => {
    const report = checkCadDimensions({
      name: 'thin-bracket',
      unit: 'cm',
      boundingBox: { x: 6.2, y: 4.0, z: 1.0 },
      targetBoundingBox: { x: 6.0, y: 4.0, z: 1.0, toleranceMm: 0.5 },
      minMeasuredWallThicknessMm: 0.8,
      holes: [
        { id: 'H1', x: 3.0, y: 20.0, diameterMm: 4.0 },
        { id: 'H2', x: 7.5, y: 20.0, diameterMm: 4.0 },
      ],
      volumeMm3: 10_000,
      densityGPerCm3: 2.7,
      massGrams: 40,
      targetMassGrams: 27,
      constraints: [
        { id: 'rib-count', kind: 'min', observed: 1, limit: 2, unit: 'count' },
      ],
    }, CONFIG)

    expect(report.passed).toBe(false)
    const rules = report.violations.map(v => v.ruleId)
    expect(rules).toContain('bounding-box-tolerance')
    expect(rules).toContain('min-wall-thickness')
    expect(rules).toContain('hole-edge-clearance')
    expect(rules).toContain('hole-spacing')
    expect(rules).toContain('mass-volume-consistency')
    expect(rules).toContain('mass-tolerance')
    expect(rules).toContain('custom-constraint')
  })

  it('rejects malformed CAD specifications loudly', () => {
    expect(() => checkCadDimensions({ name: '   ', boundingBox: { x: 10, y: 10, z: 10 } }, CONFIG))
      .toThrow(expect.objectContaining({ code: 'BUILD_CAD_INVALID' }))
    expect(() => checkCadDimensions({ name: 'bad-box', boundingBox: { x: -1, y: 10, z: 10 } }, CONFIG))
      .toThrow(expect.objectContaining({ code: 'BUILD_CAD_INVALID' }))
  })
})

describe('code-CAD evolve parameter-search hook', () => {
  it('ranks feasible candidates by physical objective and zeros infeasible ones', () => {
    const light = evaluateCadParameterCandidate({
      name: 'light-bracket',
      boundingBox: { x: 60, y: 40, z: 10 },
      minMeasuredWallThicknessMm: 2.0,
      volumeMm3: 10_000,
      densityGPerCm3: 2.7,
    }, 'minimize-mass', CONFIG)

    const heavy = evaluateCadParameterCandidate({
      name: 'heavy-bracket',
      boundingBox: { x: 60, y: 40, z: 10 },
      minMeasuredWallThicknessMm: 2.0,
      volumeMm3: 20_000,
      densityGPerCm3: 2.7,
    }, 'minimize-mass', CONFIG)

    const invalid = evaluateCadParameterCandidate({
      name: 'too-thin',
      boundingBox: { x: 60, y: 40, z: 10 },
      minMeasuredWallThicknessMm: 0.5,
      volumeMm3: 5_000,
      densityGPerCm3: 2.7,
    }, 'minimize-mass', CONFIG)

    expect(light.feasible).toBe(true)
    expect(heavy.feasible).toBe(true)
    expect(light.fitness).toBeGreaterThan(heavy.fitness)
    expect(invalid.feasible).toBe(false)
    expect(invalid.fitness).toBe(0)
  })

  it('builds a valid EvolveRunRequest with a CAD MAP-Elites feature extractor', () => {
    const req = createCadEvolveRequest({
      objective: 'Minimize bracket mass while keeping wall thickness >= 2 mm',
      cwd: '/workspace/cad',
      targetPath: 'bracket.py',
      constraintCheckCommand: ['python3', 'check_bracket.py'],
      benchmarkCommand: ['python3', 'bench_bracket.py'],
      evidence: {
        createdBy: { kind: 'resident', id: EvidenceActorId('cad-1') },
        session: SessionId('sess-cad-1'),
        seq: 1,
      },
    })
    expect(req.evaluator.propertyTestCommand).toEqual(['python3', 'check_bracket.py'])
    expect(req.evaluator.benchmarkCommand).toEqual(['python3', 'bench_bracket.py'])
    expect(req.featureExtractor).toBeDefined()

    const extractor = createCadFeatureExtractor()
    const fakeMeasure = (median: number): MeasurementReport => ({
      correctness: { passed: true },
      stable: true,
      samples: [],
      instructions: { samples: [median], min: median, max: median, mean: median, median, relativeSpread: 0 },
      stabilityFindings: [],
      startedAt: 0,
      endedAt: 1,
    })
    const descriptor = extractor({
      source: 'a\nb\nc',
      patch: '',
      strategyTag: 'Rib Truss',
      measurement: fakeMeasure(700),
      seedMeasurement: fakeMeasure(1000),
    })
    expect(descriptor.bins).toEqual(['fast', 'compact', 'rib-truss'])

    expect(() => createCadEvolveRequest({
      objective: 'x',
      cwd: '/workspace',
      targetPath: '../escape.py',
      constraintCheckCommand: ['python3'],
      benchmarkCommand: ['python3'],
      evidence: { createdBy: { kind: 'resident', id: EvidenceActorId('a') }, session: SessionId('s'), seq: 0 },
    })).toThrow(expect.objectContaining({ code: 'BUILD_CAD_INVALID' }))
  })
})
