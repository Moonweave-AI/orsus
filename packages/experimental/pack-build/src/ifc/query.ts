/**
 * Query engine over parsed IFC-SPF documents: filters entities by type, id, GlobalId, name, and resolved property values.
 * @module @moonweaveai/cantilune-experimental-pack-build/ifc/query
 */

import { extractIfcPropertyMap, numberAttr, stringAttr } from './parser.ts'
import type {
  IfcDocument,
  IfcEntity,
  IfcEntitySummary,
  IfcExtractedProperty,
  IfcQueryFilter,
  IfcQueryResult,
} from './types.ts'

const DOOR_OR_WINDOW_TYPES: ReadonlySet<string> = new Set([
  'IFCDOOR',
  'IFCDOORSTANDARDCASE',
  'IFCWINDOW',
  'IFCWINDOWSTANDARDCASE',
])

const SPATIAL_LONG_NAME_TYPES: ReadonlySet<string> = new Set([
  'IFCSPACE',
  'IFCBUILDING',
  'IFCBUILDINGSTOREY',
  'IFCSITE',
])

function summarizeEntity(entity: IfcEntity, properties: readonly IfcExtractedProperty[]): IfcEntitySummary {
  const isOpening = DOOR_OR_WINDOW_TYPES.has(entity.type)
  const isSpatial = SPATIAL_LONG_NAME_TYPES.has(entity.type)
  return {
    id: entity.id,
    type: entity.type,
    globalId: stringAttr(entity, 0),
    name: stringAttr(entity, 2),
    description: stringAttr(entity, 3),
    overallHeight: isOpening ? numberAttr(entity, 8) : undefined,
    overallWidth: isOpening ? numberAttr(entity, 9) : undefined,
    longName: isSpatial ? stringAttr(entity, 7) : undefined,
    properties,
  }
}

/**
 * Query entities and attached properties from a parsed IFC-SPF document.
 * @param doc - parsed IFC document.
 * @param filter - optional type, id, GlobalId, name, property, and limit filters.
 * @param maxQueryResults - upper bound on returned entities from validated plugin configuration.
 * @returns query result including type counts, match count, and summarized entities.
 */
export function queryIfcEntities(
  doc: IfcDocument,
  filter: IfcQueryFilter = {},
  maxQueryResults: number,
): IfcQueryResult {
  const typeCounts: Record<string, number> = {}
  for (const entity of doc.entities) {
    typeCounts[entity.type] = (typeCounts[entity.type] ?? 0) + 1
  }

  const propertyMap = extractIfcPropertyMap(doc)
  const allowedTypes = filter.types !== undefined && filter.types.length > 0
    ? new Set(filter.types.map(type => type.trim().toUpperCase()))
    : undefined
  const nameNeedle = filter.nameContains?.trim().toLowerCase()
  const propNameNeedle = filter.propertyName?.trim().toLowerCase()
  const propValueNeedle = filter.propertyValue?.trim().toLowerCase()
  const effectiveLimit = filter.limit === undefined
    ? maxQueryResults
    : Math.max(1, Math.min(Math.trunc(filter.limit), maxQueryResults))

  const matched: IfcEntitySummary[] = []
  let matchedCount = 0

  for (const entity of doc.entities) {
    if (allowedTypes !== undefined && !allowedTypes.has(entity.type)) continue
    if (filter.entityId !== undefined && entity.id !== filter.entityId) continue
    const summary = summarizeEntity(entity, propertyMap.get(entity.id) ?? [])
    if (filter.globalId !== undefined && summary.globalId !== filter.globalId) continue
    if (nameNeedle !== undefined && nameNeedle !== '') {
      const haystacks = [summary.name, summary.longName, summary.description]
        .filter((item): item is string => item !== undefined)
        .map(item => item.toLowerCase())
      if (!haystacks.some(item => item.includes(nameNeedle))) continue
    }
    if (propNameNeedle !== undefined && propNameNeedle !== '') {
      const propMatches = summary.properties.some((prop) => {
        if (prop.name.toLowerCase() !== propNameNeedle) return false
        if (propValueNeedle === undefined) return true
        return String(prop.value ?? '').trim().toLowerCase() === propValueNeedle
      })
      if (!propMatches) continue
    }
    matchedCount += 1
    if (matched.length < effectiveLimit) matched.push(summary)
  }

  return {
    schema: doc.schema,
    lengthUnit: doc.lengthUnit,
    totalEntities: doc.entities.length,
    matchedCount,
    typeCounts,
    entities: matched,
  }
}
