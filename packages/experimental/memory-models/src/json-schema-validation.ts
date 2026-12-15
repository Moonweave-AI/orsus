/** Runtime validation shared by canonical and native structured output schemas. */
import type { JsonSchemaNode, ValidationIssue } from './types.ts'

/**
 * Check whether a parsed JSON value is an object.
 * @param value - Value to inspect.
 * @returns Whether the value has object properties.
 */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function matchesSingleJsonType(value: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case 'null':
      return value === null
    case 'boolean':
      return typeof value === 'boolean'
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'array':
      return Array.isArray(value)
    case 'object':
      return isPlainRecord(value)
    default:
      return false
  }
}

function escapePointerSegment(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1')
}

function validateAlternatives(
  value: unknown,
  branches: readonly JsonSchemaNode[],
  path: string,
  issues: ValidationIssue[],
): void {
  let nearest: ValidationIssue[] | undefined
  const enumMismatches = (violations: readonly ValidationIssue[]): number =>
    violations.filter(issue => issue.code === 'ENUM_MISMATCH').length
  for (const branch of branches) {
    const branchIssues: ValidationIssue[] = []
    validateSchemaNode(value, branch, path, branchIssues)
    if (branchIssues.length === 0) return
    // Prefer matching discriminator enums when branches have equally many violations.
    if (nearest === undefined || branchIssues.length < nearest.length
      || (branchIssues.length === nearest.length && enumMismatches(branchIssues) < enumMismatches(nearest))) {
      nearest = branchIssues
    }
  }
  issues.push({
    layer: 'schema',
    path,
    code: 'ANY_OF_MISMATCH',
    message: `Value at ${path} does not match any allowed branch`,
  })
  for (const issue of nearest ?? []) issues.push(issue)
}

/**
 * Recursively validate a parsed JSON value against a {@link JsonSchemaNode} (Layer 2).
 * @param value - parsed JSON value.
 * @param node - JSON Schema node.
 * @param path - JSON Pointer path for diagnostics.
 * @param issues - accumulator array for schema violations.
 * @returns void.
 */
export function validateSchemaNode(
  value: unknown,
  node: JsonSchemaNode,
  path: string,
  issues: ValidationIssue[],
): void {
  if (node.type !== undefined) {
    const allowedTypes: readonly string[] = typeof node.type === 'string' ? [node.type] : node.type
    const matches = allowedTypes.some(t => matchesSingleJsonType(value, t))
    if (!matches) {
      issues.push({
        layer: 'schema',
        path,
        code: 'TYPE_MISMATCH',
        message: `Expected type ${allowedTypes.join('|')} at ${path}`,
      })
      return
    }
  }

  if (node.enum !== undefined) {
    const allowed = node.enum.some(entry => entry === value)
    if (!allowed) {
      issues.push({
        layer: 'schema',
        path,
        code: 'ENUM_MISMATCH',
        message: `Value at ${path} is not in allowed enum [${node.enum.map(String).join(', ')}]`,
      })
    }
  }

  if (node.anyOf !== undefined) validateAlternatives(value, node.anyOf, path, issues)

  if (typeof value === 'string') {
    if (node.minLength !== undefined && value.length < node.minLength) {
      issues.push({
        layer: 'schema',
        path,
        code: 'MIN_LENGTH',
        message: `String length ${value.length} < minLength ${node.minLength} at ${path}`,
      })
    }
    if (node.maxLength !== undefined && value.length > node.maxLength) {
      issues.push({
        layer: 'schema',
        path,
        code: 'MAX_LENGTH',
        message: `String length ${value.length} > maxLength ${node.maxLength} at ${path}`,
      })
    }
  }

  if (typeof value === 'number') {
    if (node.minimum !== undefined && value < node.minimum) {
      issues.push({
        layer: 'schema',
        path,
        code: 'MINIMUM',
        message: `Number ${value} < minimum ${node.minimum} at ${path}`,
      })
    }
    if (node.maximum !== undefined && value > node.maximum) {
      issues.push({
        layer: 'schema',
        path,
        code: 'MAXIMUM',
        message: `Number ${value} > maximum ${node.maximum} at ${path}`,
      })
    }
  }

  if (Array.isArray(value)) {
    if (node.minItems !== undefined && value.length < node.minItems) {
      issues.push({
        layer: 'schema',
        path,
        code: 'MIN_ITEMS',
        message: `Array length ${value.length} < minItems ${node.minItems} at ${path}`,
      })
    }
    if (node.maxItems !== undefined && value.length > node.maxItems) {
      issues.push({
        layer: 'schema',
        path,
        code: 'MAX_ITEMS',
        message: `Array length ${value.length} > maxItems ${node.maxItems} at ${path}`,
      })
    }
    if (node.items !== undefined) {
      for (let idx = 0; idx < value.length; idx += 1) {
        validateSchemaNode(value[idx], node.items, `${path}/${idx}`, issues)
      }
    }
  }

  if (isPlainRecord(value)) {
    const properties = node.properties ?? {}
    for (const reqKey of node.required ?? []) {
      if (!Object.hasOwn(value, reqKey)) {
        issues.push({
          layer: 'schema',
          path: `${path}/${escapePointerSegment(reqKey)}`,
          code: 'REQUIRED_FIELD_MISSING',
          message: `Missing required property '${reqKey}' at ${path}`,
        })
      }
    }
    for (const [k, v] of Object.entries(value)) {
      const childSchema = Object.hasOwn(properties, k) ? properties[k] : undefined
      if (childSchema === undefined) {
        if (node.additionalProperties === false) {
          issues.push({
            layer: 'schema',
            path: `${path}/${escapePointerSegment(k)}`,
            code: 'ADDITIONAL_PROPERTY_FORBIDDEN',
            message: `Unexpected property '${k}' forbidden by additionalProperties: false at ${path}`,
          })
        }
        continue
      }
      validateSchemaNode(v, childSchema, `${path}/${escapePointerSegment(k)}`, issues)
    }
  }
}
