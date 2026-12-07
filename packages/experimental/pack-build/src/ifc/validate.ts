/**
 * ISO 10303-21 / IFC schema and reference-integrity validator.
 * @module @moonweaveai/cantilune-experimental-pack-build/ifc/validate
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { stringAttr } from './parser.ts'
import type { IfcDocument, IfcValidationIssue, IfcValidationReport, IfcValue } from './types.ts'

/** IFC schema identifiers accepted by {@link validateIfcSchema}. */
export const SUPPORTED_IFC_SCHEMAS: ReadonlySet<string> = new Set([
  'IFC2X3',
  'IFC4',
  'IFC4X1',
  'IFC4X2',
  'IFC4X3',
  'IFC4X3_ADD1',
  'IFC4X3_ADD2',
])

/** Minimum positional attribute counts for common architectural and property IFC entities. */
const MIN_ENTITY_ARITY: Readonly<Record<string, number>> = {
  IFCPROJECT: 9,
  IFCSITE: 9,
  IFCBUILDING: 9,
  IFCBUILDINGSTOREY: 9,
  IFCSPACE: 8,
  IFCWALL: 8,
  IFCWALLSTANDARDCASE: 8,
  IFCSLAB: 8,
  IFCDOOR: 10,
  IFCDOORSTANDARDCASE: 10,
  IFCWINDOW: 10,
  IFCWINDOWSTANDARDCASE: 10,
  IFCPROPERTYSET: 5,
  IFCPROPERTYSINGLEVALUE: 4,
  IFCRELDEFINESBYPROPERTIES: 6,
}

/** IFC root-derived types whose attribute 0 is an IFC GlobalId. */
const ROOT_ENTITY_TYPES: ReadonlySet<string> = new Set(Object.keys(MIN_ENTITY_ARITY).filter(type => type !== 'IFCPROPERTYSINGLEVALUE'))

function collectRefs(value: IfcValue, out: number[]): void {
  switch (value.kind) {
    case 'ref':
      out.push(value.id)
      return
    case 'list':
      for (const item of value.items) collectRefs(item, out)
      return
    case 'typed':
      collectRefs(value.value, out)
      return
    case 'null':
    case 'derived':
    case 'string':
    case 'number':
    case 'enum':
      return
    default:
      assertNever(value, 'pack-build: unknown IFC value kind')
  }
}

/**
 * Validate IFC header schema declarations, entity id uniqueness, `#ref` integrity, `IFCPROJECT` presence,
 * `GlobalId` uniqueness, and minimum attribute arity on common IFC entities.
 * @param doc - parsed IFC document.
 * @returns validation report whose `valid` flag is `true` iff zero error-level issues exist.
 */
export function validateIfcSchema(doc: IfcDocument): IfcValidationReport {
  const issues: IfcValidationIssue[] = []

  const headerTypes = new Set(doc.header.rawStatements.map(stmt => stmt.type))
  if (!headerTypes.has('FILE_DESCRIPTION')) {
    issues.push({
      severity: 'error',
      code: 'MISSING_FILE_DESCRIPTION',
      message: 'HEADER section is missing FILE_DESCRIPTION.',
    })
  }
  if (!headerTypes.has('FILE_NAME')) {
    issues.push({
      severity: 'error',
      code: 'MISSING_FILE_NAME',
      message: 'HEADER section is missing FILE_NAME.',
    })
  }
  if (doc.header.schemas.length === 0) {
    issues.push({
      severity: 'error',
      code: 'MISSING_FILE_SCHEMA',
      message: 'HEADER section is missing FILE_SCHEMA.',
    })
  } else {
    for (const schema of doc.header.schemas) {
      if (!SUPPORTED_IFC_SCHEMAS.has(schema)) {
        issues.push({
          severity: 'error',
          code: 'UNSUPPORTED_SCHEMA',
          message: `Unsupported IFC schema "${schema}"; expected one of ${[...SUPPORTED_IFC_SCHEMAS].join(', ')}.`,
        })
      }
    }
  }

  for (const duplicateId of doc.duplicateIds) {
    issues.push({
      severity: 'error',
      code: 'DUPLICATE_ENTITY_ID',
      entityId: duplicateId,
      message: `Duplicate STEP entity id #${String(duplicateId)} in DATA section.`,
    })
  }

  let hasProject = false
  const seenGlobalIds = new Map<string, number>()

  for (const entity of doc.entities) {
    if (entity.type === 'IFCPROJECT') hasProject = true

    const minArity = MIN_ENTITY_ARITY[entity.type]
    if (minArity !== undefined && entity.args.length < minArity) {
      issues.push({
        severity: 'error',
        code: 'INVALID_ATTRIBUTE_ARITY',
        entityId: entity.id,
        message: `Entity #${String(entity.id)} (${entity.type}) has ${String(entity.args.length)} attributes; expected at least ${String(minArity)}.`,
      })
    }

    if (ROOT_ENTITY_TYPES.has(entity.type)) {
      const guid = stringAttr(entity, 0)
      if (guid !== undefined && guid !== '') {
        const previousId = seenGlobalIds.get(guid)
        if (previousId !== undefined) {
          issues.push({
            severity: 'warning',
            code: 'DUPLICATE_GLOBAL_ID',
            entityId: entity.id,
            message: `Entity #${String(entity.id)} repeats GlobalId "${guid}" already used by #${String(previousId)}.`,
          })
        } else {
          seenGlobalIds.set(guid, entity.id)
        }
      }
    }

    const refs: number[] = []
    for (const arg of entity.args) collectRefs(arg, refs)
    for (const refId of refs) {
      if (!doc.byId.has(refId)) {
        issues.push({
          severity: 'error',
          code: 'BROKEN_ENTITY_REF',
          entityId: entity.id,
          missingRefId: refId,
          message: `Entity #${String(entity.id)} (${entity.type}) references missing entity #${String(refId)}.`,
        })
      }
    }
  }

  if (!hasProject) {
    issues.push({
      severity: 'warning',
      code: 'MISSING_IFC_PROJECT',
      message: 'DATA section contains no IFCPROJECT root entity.',
    })
  }

  const valid = issues.every(issue => issue.severity !== 'error')
  return {
    valid,
    schema: doc.schema,
    entityCount: doc.entities.length,
    issues,
  }
}
