/** OpenAI Structured Outputs projection of the gateway's canonical schema. */
import { isPlainRecord, validateSchemaNode } from './json-schema-validation.ts'
import { type JsonSchemaDefinition, type JsonSchemaNode, ModelGatewayError, type ValidationIssue } from './types.ts'

const KEYWORDS = new Set([
  'anyOf', 'type', 'enum', 'properties', 'required', 'additionalProperties', 'items',
  'minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum',
])
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
const OPENAI_SCHEMA_PROJECTION_VERSION = 'openai-strict.v1'

function incompatible(reason: string): never {
  throw new ModelGatewayError('CONFIGURATION_ERROR', `Unsupported OpenAI Structured Outputs schema: ${reason}`)
}

function exceedsLimit(reason: string): never {
  throw new ModelGatewayError('CONFIGURATION_ERROR', `OpenAI Structured Outputs schema exceeds the ${reason} limit`, {
    details: { reason: 'openai_schema_limit' },
  })
}

function acceptsNull(node: JsonSchemaNode): boolean {
  if (node.anyOf !== undefined) return node.anyOf.some(acceptsNull)
  const allowedByType = node.type === undefined || node.type === 'null'
    || (typeof node.type !== 'string' && node.type.includes('null'))
  return allowedByType && (node.enum === undefined || node.enum.includes(null))
}

interface SchemaSize {
  properties: number
  characters: number
  enumValues: number
}

function projectNode(node: JsonSchemaNode, optional: boolean, size: SchemaSize, depth: number): JsonSchemaNode {
  if (depth > 10) exceedsLimit('nesting')
  if (Object.keys(node).some(key => !KEYWORDS.has(key))) incompatible('unsupported schema keyword')
  if (node.anyOf !== undefined) {
    if (Object.keys(node).length !== 1 || node.anyOf.length === 0) {
      incompatible('anyOf must contain alternatives and have no sibling keywords')
    }
    const branches = node.anyOf.map(branch => projectNode(branch, false, size, depth + 1))
    if (optional && !acceptsNull(node)) branches.push({ type: 'null' })
    return { anyOf: branches }
  }
  const inferredTypes = node.enum?.map(value => value === null ? 'null' : typeof value) ?? []
  const declaredTypes = typeof node.type === 'string' ? [node.type] : node.type ?? [...new Set(inferredTypes)]
  const nonNullTypes = declaredTypes.filter(type => type !== 'null')
  if (declaredTypes.length === 0 || new Set(declaredTypes).size !== declaredTypes.length
    || declaredTypes.some(type => !TYPES.has(type)) || nonNullTypes.length > 1) {
    incompatible('expected one explicit type, optionally nullable')
  }
  const type = nonNullTypes[0] ?? 'null'
  if (type !== 'object' && (node.properties !== undefined || node.required !== undefined
    || node.additionalProperties !== undefined)) incompatible('object keywords on a non-object schema')
  if (type !== 'array' && node.items !== undefined) incompatible('array items on a non-array schema')

  const projectedType = declaredTypes.length === 1 ? type : declaredTypes
  const projected = optional && !acceptsNull(node)
    ? {
      ...node,
      type: [type, 'null'],
      ...(node.enum === undefined ? {} : { enum: [...new Set([...node.enum, null])] }),
    }
    : { ...node, type: projectedType }
  if (projected.enum !== undefined) {
    const characters = projected.enum.reduce<number>((sum, value) => sum + (typeof value === 'string' ? value.length : 0), 0)
    size.enumValues += projected.enum.length
    size.characters += characters
    if (projected.enum.length > 250 && characters > 15_000) exceedsLimit('enum string size')
    if (size.enumValues > 1000) exceedsLimit('enum count')
  }
  if (type === 'object') {
    if (node.additionalProperties === true) incompatible('open object properties cannot be constrained')
    const required = node.required ?? []
    const entries = Object.entries(node.properties ?? {})
    size.properties += entries.length
    size.characters += entries.reduce((sum, [key]) => sum + key.length, 0)
    if (size.properties > 5000) exceedsLimit('property count')
    if (new Set(required).size !== required.length || required.some(key => !Object.hasOwn(node.properties ?? {}, key))) {
      incompatible('required fields must name distinct declared properties')
    }
    return {
      ...projected,
      properties: Object.fromEntries(entries.map(([key, child]) => [key, projectNode(child, !required.includes(key), size, depth + 1)])),
      required: entries.map(([key]) => key),
      additionalProperties: false,
    }
  }
  if (type === 'array') {
    if (node.items === undefined) incompatible('array items need an explicit schema')
    return { ...projected, items: projectNode(node.items, false, size, depth + 1) }
  }
  return projected
}

function restoreCanonical(value: unknown, node: JsonSchemaNode, wire: JsonSchemaNode): unknown {
  if (node.anyOf !== undefined && wire.anyOf !== undefined) {
    for (const [index, branch] of node.anyOf.entries()) {
      const wireBranch = wire.anyOf[index]
      if (wireBranch === undefined) continue
      const issues: ValidationIssue[] = []
      validateSchemaNode(value, wireBranch, '$', issues)
      if (issues.length === 0) return restoreCanonical(value, branch, wireBranch)
    }
    return value
  }
  if (Array.isArray(value) && node.items !== undefined && wire.items !== undefined) {
    const { items } = node
    const wireItems = wire.items
    return value.map(item => restoreCanonical(item, items, wireItems))
  }
  if (!isPlainRecord(value) || node.properties === undefined || wire.properties === undefined) return value
  const properties = node.properties
  const wireProperties = wire.properties
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    const field = Object.hasOwn(properties, key) ? properties[key] : undefined
    const wireField = Object.hasOwn(wireProperties, key) ? wireProperties[key] : undefined
    if (field === undefined || wireField === undefined) return [[key, child]]
    if (child === null && node.required?.includes(key) !== true && !acceptsNull(field)) return []
    return [[key, restoreCanonical(child, field, wireField)]]
  }))
}

/**
 * Compile closed, all-required OpenAI wire objects with nested alternatives. Restore canonical optional fields after wire validation.
 * @param definition - Canonical local schema.
 * @returns The OpenAI wire schema and its canonical decoder.
 */
export function compileOpenAiSchema(definition: JsonSchemaDefinition): {
  readonly version: string
  readonly schema: JsonSchemaDefinition
  readonly restore: (value: unknown) => unknown
} {
  if (definition.schema.type !== 'object' || definition.schema.anyOf !== undefined) {
    incompatible('root must be a non-nullable object without anyOf')
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(definition.name)) incompatible('schema name must have 1–64 letters, digits, hyphens or underscores')
  const size: SchemaSize = { properties: 0, characters: 0, enumValues: 0 }
  const schema = projectNode(definition.schema, false, size, 1)
  if (size.characters > 120_000) exceedsLimit('string size')
  return {
    version: OPENAI_SCHEMA_PROJECTION_VERSION,
    schema: { ...definition, schema },
    restore: value => restoreCanonical(value, definition.schema, schema),
  }
}

/**
 * Check whether a supported schema fits the OpenAI wire limits.
 * @param definition - Canonical schema of a structured request.
 * @returns Whether the compiled schema fits the provider's size limits. Throws for unsupported schemas.
 */
export function fitsOpenAiSchemaLimits(definition: JsonSchemaDefinition): boolean {
  try {
    compileOpenAiSchema(definition)
    return true
  } catch (error) {
    if (error instanceof ModelGatewayError && error.details?.['reason'] === 'openai_schema_limit') return false
    throw error
  }
}
