/**
 * Model tools of the build domain pack: `build_ifc_query`, `build_check_compliance`, and `build_check_dimensions`.
 * @module @moonweaveai/cantilune-experimental-pack-build/tools
 */

import { defineTool, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { PackBuildError } from './errors.ts'
import type { CadConstraintRule, CadPartSpec } from './cad/checker.ts'
import type { IfcEditSpec } from './ifc/types.ts'
import type { BuildPackService } from './service.ts'

/** Registered tool name for IFC-SPF querying, schema validation, and non-destructive editing. */
export const BUILD_IFC_QUERY_TOOL = 'build_ifc_query'

/** Registered tool name for rule-based IFC building compliance screening. */
export const BUILD_CHECK_COMPLIANCE_TOOL = 'build_check_compliance'

/** Registered tool name for code-CAD part dimension and constraint checking. */
export const BUILD_CHECK_DIMENSIONS_TOOL = 'build_check_dimensions'

function toJsonValue(value: object): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

/**
 * Build the `build_ifc_query` model tool.
 * @param service - build pack service backing IFC parsing, querying, validation, and editing.
 * @returns tool definition ready for `ctx.tools.register()`.
 */
export function createIfcQueryTool(service: BuildPackService): ToolDefinition {
  return defineTool({
    name: BUILD_IFC_QUERY_TOOL,
    description: [
      'Parse, query, validate, or non-destructively edit an ISO 10303-21 STEP/IFC-SPF (.ifc) model.',
      'action "query" returns entity counts and filtered walls, slabs, doors, windows, spaces, and attached property sets.',
      'action "validate" checks HEADER declarations (FILE_SCHEMA IFC2X3/IFC4/IFC4X3), duplicate #ids, entity arity, and broken #ref links.',
      'action "edit" updates or appends a property set value or direct attribute (name, description, overallWidth, overallHeight) while preserving untouched entities verbatim.',
      'Never use this tool to apply a professional engineering or architectural stamp or seal.',
    ].join(' '),
    parameters: {
      action: { type: 'string', required: true, enum: ['query', 'validate', 'edit'] },
      ifcText: { type: 'string', required: true, description: 'Full ISO 10303-21 IFC-SPF file text.' },
      types: { type: 'array', items: { type: 'string' }, description: 'query: IFC entity type names (for example IFCDOOR, IFCWALL, IFCSPACE).' },
      entityId: { type: 'integer', description: 'query/edit: target STEP entity #id.' },
      globalId: { type: 'string', description: 'query/edit: target IFC GlobalId.' },
      nameContains: { type: 'string', description: 'query: case-insensitive substring matched against Name/LongName.' },
      propertyName: { type: 'string', description: 'query/edit: property name inside a property set (for example FireRating).' },
      propertyValue: { type: 'string', description: 'query: expected property value filter.' },
      limit: { type: 'integer', description: 'query: maximum number of entities returned.' },
      editKind: { type: 'string', enum: ['property', 'attribute'], description: 'edit: whether to modify a property-set entry or direct entity attribute.' },
      propertySetName: { type: 'string', description: 'edit (property): property set name such as Pset_WallCommon.' },
      attribute: { type: 'string', enum: ['name', 'description', 'overallHeight', 'overallWidth'], description: 'edit (attribute): attribute name.' },
      newValue: {
        oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
        description: 'edit: new scalar value for the property or attribute.',
      },
      ifcValueType: { type: 'string', description: 'edit (property): optional IFC type wrapper such as IFCLABEL or IFCPOSITIVELENGTHMEASURE.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true },
          result: { type: 'json', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: args => ({ action: args.action }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      if (args.action === 'query') {
        const result = service.queryIfc(args.ifcText, {
          types: args.types,
          entityId: args.entityId,
          globalId: args.globalId,
          nameContains: args.nameContains,
          propertyName: args.propertyName,
          propertyValue: args.propertyValue,
          limit: args.limit,
        })
        return Promise.resolve({ action: 'query', result: toJsonValue(result) })
      }
      if (args.action === 'validate') {
        const result = service.validateIfc(args.ifcText)
        return Promise.resolve({ action: 'validate', result: toJsonValue(result) })
      }
      const kind = args.editKind ?? (args.attribute !== undefined ? 'attribute' : 'property')
      if (args.newValue === undefined) {
        throw new PackBuildError('build_ifc_query edit requires newValue.', 'BUILD_IFC_INVALID_EDIT')
      }
      let edit: IfcEditSpec
      if (kind === 'attribute') {
        if (args.attribute === undefined) {
          throw new PackBuildError('build_ifc_query attribute edit requires attribute.', 'BUILD_IFC_INVALID_EDIT')
        }
        if (typeof args.newValue === 'boolean') {
          throw new PackBuildError('build_ifc_query attribute edit requires a string or number newValue.', 'BUILD_IFC_INVALID_EDIT')
        }
        edit = {
          kind: 'attribute',
          entityId: args.entityId,
          globalId: args.globalId,
          attribute: args.attribute,
          value: args.newValue,
        }
      } else {
        if (args.propertySetName === undefined || args.propertyName === undefined) {
          throw new PackBuildError('build_ifc_query property edit requires propertySetName and propertyName.', 'BUILD_IFC_INVALID_EDIT')
        }
        edit = {
          kind: 'property',
          entityId: args.entityId,
          globalId: args.globalId,
          propertySetName: args.propertySetName,
          propertyName: args.propertyName,
          value: args.newValue,
          ifcValueType: args.ifcValueType,
        }
      }
      const result = service.editIfcProperty(args.ifcText, edit)
      return Promise.resolve({ action: 'edit', result: toJsonValue(result) })
    },
    presentCall: args => ({
      card: 'generic',
      kind: 'other',
      title: args.action === 'edit' ? 'Edit IFC model' : args.action === 'validate' ? 'Validate IFC schema' : 'Query IFC model',
    }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'IFC operation complete' },
  })
}

/**
 * Build the `build_check_compliance` model tool.
 * @param service - build pack service backing compliance checks.
 * @returns tool definition ready for `ctx.tools.register()`.
 */
export function createCheckComplianceTool(service: BuildPackService): ToolDefinition {
  return defineTool({
    name: BUILD_CHECK_COMPLIANCE_TOOL,
    description: [
      'Run advisory rule-based building compliance checks on an IFC-SPF model: egress door minimum clear width, corridor clearance, ceiling height, and fire-rating completeness.',
      'All default thresholds come from plugin configuration and may be overridden per call in millimeters.',
      'Results are advisory screening aids only and never constitute a licensed PE or architect stamp.',
    ].join(' '),
    parameters: {
      ifcText: { type: 'string', required: true, description: 'Full ISO 10303-21 IFC-SPF file text.' },
      minEgressDoorClearWidthMm: { type: 'number', description: 'Optional minimum egress door clear width override in mm.' },
      minCorridorClearWidthMm: { type: 'number', description: 'Optional minimum corridor clear width override in mm.' },
      minCeilingHeightMm: { type: 'number', description: 'Optional minimum space ceiling height override in mm.' },
      requireFireRating: { type: 'boolean', description: 'Optional override for fire-rating completeness check.' },
      fireRatedWallKeywords: { type: 'array', items: { type: 'string' }, description: 'Optional keywords identifying fire-rated assemblies.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          passed: { type: 'boolean', required: true },
          schema: { type: 'string' },
          lengthUnit: { type: 'string', required: true },
          checkedCounts: { type: 'json', required: true },
          thresholdsUsed: { type: 'json', required: true },
          findings: { type: 'json', required: true },
          disclaimer: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ passed: value.passed, findings: Array.isArray(value.findings) ? value.findings.length : 0 }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const report = service.checkCompliance(args.ifcText, {
        minEgressDoorClearWidthMm: args.minEgressDoorClearWidthMm,
        minCorridorClearWidthMm: args.minCorridorClearWidthMm,
        minCeilingHeightMm: args.minCeilingHeightMm,
        requireFireRating: args.requireFireRating,
        fireRatedWallKeywords: args.fireRatedWallKeywords,
      })
      return Promise.resolve({
        passed: report.passed,
        ...report.schema === undefined ? {} : { schema: report.schema },
        lengthUnit: report.lengthUnit,
        checkedCounts: toJsonValue(report.checkedCounts),
        thresholdsUsed: toJsonValue(report.thresholdsUsed),
        findings: toJsonValue(report.findings),
        disclaimer: report.disclaimer,
      })
    },
    presentCall: () => ({ card: 'generic', kind: 'other', title: 'Check IFC building compliance' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Compliance check finished' },
  })
}

/**
 * Build the `build_check_dimensions` model tool.
 * @param service - build pack service backing code-CAD dimension and constraint checks.
 * @returns tool definition ready for `ctx.tools.register()`.
 */
export function createCheckDimensionsTool(service: BuildPackService): ToolDefinition {
  return defineTool({
    name: BUILD_CHECK_DIMENSIONS_TOOL,
    description: [
      'Verify a code-CAD part specification (from CadQuery, build123d, OpenSCAD, or FreeCAD) against bounding-box tolerances, minimum wall thickness, hole edge clearances, hole-to-hole spacing, volume/mass tolerances, and custom parametric constraints.',
    ].join(' '),
    parameters: {
      name: { type: 'string', required: true, description: 'Part identifier or name.' },
      unit: { type: 'string', enum: ['mm', 'cm', 'm'], description: 'Linear unit for boundingBox and targetBoundingBox; defaults to mm.' },
      boundingBox: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: {
          x: { type: 'number', required: true },
          y: { type: 'number', required: true },
          z: { type: 'number', required: true },
        },
      },
      targetBoundingBox: {
        type: 'object',
        additionalProperties: false,
        properties: {
          x: { type: 'number' },
          y: { type: 'number' },
          z: { type: 'number' },
          toleranceMm: { type: 'number' },
        },
      },
      minMeasuredWallThicknessMm: { type: 'number' },
      requiredMinWallThicknessMm: { type: 'number' },
      walls: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', required: true },
            thicknessMm: { type: 'number', required: true },
          },
        },
      },
      holes: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true },
            x: { type: 'number', required: true },
            y: { type: 'number', required: true },
            diameterMm: { type: 'number', required: true },
            edgeClearanceMm: { type: 'number' },
          },
        },
      },
      requiredMinHoleEdgeClearanceMm: { type: 'number' },
      requiredMinHoleSpacingMm: { type: 'number' },
      volumeMm3: { type: 'number' },
      targetVolumeMm3: { type: 'number' },
      volumeTolerancePercent: { type: 'number' },
      densityGPerCm3: { type: 'number' },
      massGrams: { type: 'number' },
      targetMassGrams: { type: 'number' },
      massTolerancePercent: { type: 'number' },
      constraints: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true },
            kind: { type: 'string', required: true, enum: ['min', 'max', 'equal'] },
            observed: { type: 'number', required: true },
            limit: { type: 'number' },
            target: { type: 'number' },
            tolerance: { type: 'number' },
            unit: { type: 'string', required: true },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          partName: { type: 'string', required: true },
          passed: { type: 'boolean', required: true },
          score: { type: 'number', required: true },
          checksEvaluated: { type: 'integer', required: true },
          checksPassed: { type: 'integer', required: true },
          metrics: { type: 'json', required: true },
          violations: { type: 'json', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ passed: value.passed, score: value.score }),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const constraints: CadConstraintRule[] | undefined = args.constraints?.map((rule) => {
        if (rule.kind === 'equal') {
          if (rule.target === undefined || rule.tolerance === undefined) {
            throw new PackBuildError(`CAD equal constraint "${rule.id}" requires target and tolerance.`, 'BUILD_CAD_INVALID')
          }
          return { id: rule.id, kind: 'equal', observed: rule.observed, target: rule.target, tolerance: rule.tolerance, unit: rule.unit }
        }
        if (rule.limit === undefined) {
          throw new PackBuildError(`CAD ${rule.kind} constraint "${rule.id}" requires limit.`, 'BUILD_CAD_INVALID')
        }
        return { id: rule.id, kind: rule.kind, observed: rule.observed, limit: rule.limit, unit: rule.unit }
      })

      const spec: CadPartSpec = {
        name: args.name,
        unit: args.unit,
        boundingBox: args.boundingBox,
        targetBoundingBox: args.targetBoundingBox,
        minMeasuredWallThicknessMm: args.minMeasuredWallThicknessMm,
        requiredMinWallThicknessMm: args.requiredMinWallThicknessMm,
        walls: args.walls,
        holes: args.holes,
        requiredMinHoleEdgeClearanceMm: args.requiredMinHoleEdgeClearanceMm,
        requiredMinHoleSpacingMm: args.requiredMinHoleSpacingMm,
        volumeMm3: args.volumeMm3,
        targetVolumeMm3: args.targetVolumeMm3,
        volumeTolerancePercent: args.volumeTolerancePercent,
        densityGPerCm3: args.densityGPerCm3,
        massGrams: args.massGrams,
        targetMassGrams: args.targetMassGrams,
        massTolerancePercent: args.massTolerancePercent,
        constraints,
      }
      const report = service.checkDimensions(spec)
      return Promise.resolve({
        partName: report.partName,
        passed: report.passed,
        score: report.score,
        checksEvaluated: report.checksEvaluated,
        checksPassed: report.checksPassed,
        metrics: toJsonValue(report.metrics),
        violations: toJsonValue(report.violations),
      })
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: `Check CAD dimensions: ${args.name}` }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'CAD dimension check finished' },
  })
}
