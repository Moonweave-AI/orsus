/**
 * ISO 10303-21 (STEP / IFC-SPF) tokenizer, recursive-descent parser, serializer, and property-graph extractor.
 * @module @moonweaveai/cantilune-experimental-pack-build/ifc/parser
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { PackBuildError } from '../errors.ts'
import type {
  IfcDocument,
  IfcEntity,
  IfcExtractedProperty,
  IfcHeader,
  IfcLengthUnit,
  IfcValue,
} from './types.ts'

/** Parsing limits passed from validated plugin configuration. */
export interface IfcParseLimits {
  /** Largest accepted IFC-SPF text length in UTF-16 code units. */
  readonly maxIfcChars: number
  /** Largest accepted number of entities in the `DATA` section. */
  readonly maxIfcEntities: number
}

interface Token {
  readonly kind: 'ident' | 'ref' | 'string' | 'number' | 'enum' | 'punct'
  readonly text: string
  readonly start: number
  readonly end: number
}

function parseFail(message: string): never {
  throw new PackBuildError(`IFC-SPF parse error: ${message}`, 'BUILD_IFC_PARSE')
}

function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || ch === '_'
}

function isIdentChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return isIdentStart(ch) || (code >= 48 && code <= 57) || ch === '-'
}

function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return code >= 48 && code <= 57
}

function tokenizeStep(source: string): Token[] {
  const tokens: Token[] = []
  const length = source.length
  let index = 0

  while (index < length) {
    const ch = source[index] as string
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      index += 1
      continue
    }
    if (ch === '/' && source[index + 1] === '*') {
      const close = source.indexOf('*/', index + 2)
      if (close < 0) parseFail(`unterminated block comment at offset ${String(index)}`)
      index = close + 2
      continue
    }
    if (ch === '(' || ch === ')' || ch === ',' || ch === ';' || ch === '=' || ch === '$' || ch === '*') {
      tokens.push({ kind: 'punct', text: ch, start: index, end: index + 1 })
      index += 1
      continue
    }
    if (ch === '#') {
      const start = index
      index += 1
      const digitsStart = index
      while (index < length && isDigit(source[index] as string)) index += 1
      if (index === digitsStart) parseFail(`expected entity id digits after '#' at offset ${String(start)}`)
      tokens.push({ kind: 'ref', text: source.slice(digitsStart, index), start, end: index })
      continue
    }
    if (ch === "'") {
      const start = index
      index += 1
      let value = ''
      let closed = false
      while (index < length) {
        const cur = source[index] as string
        if (cur === "'") {
          if (source[index + 1] === "'") {
            value += "'"
            index += 2
            continue
          }
          index += 1
          closed = true
          break
        }
        value += cur
        index += 1
      }
      if (!closed) parseFail(`unterminated string literal starting at offset ${String(start)}`)
      tokens.push({ kind: 'string', text: value, start, end: index })
      continue
    }
    if (ch === '.') {
      const start = index
      index += 1
      const nameStart = index
      while (index < length && source[index] !== '.' && source[index] !== '\n' && source[index] !== '\r') index += 1
      if (index >= length || source[index] !== '.' || index === nameStart) {
        parseFail(`malformed enumeration literal at offset ${String(start)}`)
      }
      const text = source.slice(nameStart, index)
      index += 1
      tokens.push({ kind: 'enum', text, start, end: index })
      continue
    }
    if (ch === '+' || ch === '-' || isDigit(ch)) {
      const start = index
      if (ch === '+' || ch === '-') index += 1
      const digitsStart = index
      while (index < length && isDigit(source[index] as string)) index += 1
      if (index < length && source[index] === '.') {
        index += 1
        while (index < length && isDigit(source[index] as string)) index += 1
      }
      if (index === digitsStart) parseFail(`malformed number literal at offset ${String(start)}`)
      if (index < length && (source[index] === 'E' || source[index] === 'e')) {
        index += 1
        if (index < length && (source[index] === '+' || source[index] === '-')) index += 1
        const expStart = index
        while (index < length && isDigit(source[index] as string)) index += 1
        if (index === expStart) parseFail(`malformed exponent in number literal at offset ${String(start)}`)
      }
      tokens.push({ kind: 'number', text: source.slice(start, index), start, end: index })
      continue
    }
    if (isIdentStart(ch)) {
      const start = index
      index += 1
      while (index < length && isIdentChar(source[index] as string)) index += 1
      tokens.push({ kind: 'ident', text: source.slice(start, index), start, end: index })
      continue
    }
    parseFail(`unexpected character "${ch}" at offset ${String(index)}`)
  }
  return tokens
}

class StepCursor {
  private pos = 0

  constructor(private readonly tokens: readonly Token[]) {}

  peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset]
  }

  next(): Token {
    const token = this.tokens[this.pos]
    if (token === undefined) parseFail('unexpected end of IFC-SPF document')
    this.pos += 1
    return token
  }

  expectPunct(expected: string): Token {
    const token = this.next()
    if (token.kind !== 'punct' || token.text !== expected) {
      parseFail(`expected "${expected}" but found "${token.text}" at offset ${String(token.start)}`)
    }
    return token
  }

  expectKeyword(expected: string): Token {
    const token = this.next()
    if (token.kind !== 'ident' || token.text.toUpperCase() !== expected) {
      parseFail(`expected "${expected}" but found "${token.text}" at offset ${String(token.start)}`)
    }
    return token
  }

  parseArgList(): IfcValue[] {
    this.expectPunct('(')
    const args: IfcValue[] = []
    if (this.peek()?.kind === 'punct' && this.peek()?.text === ')') {
      this.next()
      return args
    }
    while (true) {
      args.push(this.parseValue())
      const next = this.peek()
      if (next?.kind === 'punct' && next.text === ',') {
        this.next()
        continue
      }
      this.expectPunct(')')
      return args
    }
  }

  parseValue(): IfcValue {
    const token = this.next()
    if (token.kind === 'punct') {
      if (token.text === '$') return { kind: 'null' }
      if (token.text === '*') return { kind: 'derived' }
      if (token.text === '(') {
        const items: IfcValue[] = []
        if (this.peek()?.kind === 'punct' && this.peek()?.text === ')') {
          this.next()
          return { kind: 'list', items }
        }
        while (true) {
          items.push(this.parseValue())
          const sep = this.peek()
          if (sep?.kind === 'punct' && sep.text === ',') {
            this.next()
            continue
          }
          this.expectPunct(')')
          return { kind: 'list', items }
        }
      }
      parseFail(`unexpected punctuation "${token.text}" at offset ${String(token.start)}`)
    }
    if (token.kind === 'ref') {
      const id = Number.parseInt(token.text, 10)
      if (!Number.isSafeInteger(id) || id < 1) parseFail(`invalid entity reference #${token.text}`)
      return { kind: 'ref', id }
    }
    if (token.kind === 'string') return { kind: 'string', value: token.text }
    if (token.kind === 'enum') return { kind: 'enum', value: token.text.toUpperCase() }
    if (token.kind === 'number') {
      const value = Number(token.text)
      if (!Number.isFinite(value)) parseFail(`invalid numeric literal "${token.text}" at offset ${String(token.start)}`)
      return { kind: 'number', value, raw: token.text }
    }
    // Typed parameter: IFCLABEL('1HR') or IFCBOOLEAN(.T.)
    const typeName = token.text.toUpperCase()
    this.expectPunct('(')
    const inner = this.parseValue()
    this.expectPunct(')')
    return { kind: 'typed', typeName, value: inner }
  }
}

function stringListFrom(value: IfcValue | undefined): string[] {
  if (value?.kind !== 'list') return []
  return value.items.flatMap(item => item.kind === 'string' ? [item.value] : [])
}

function stringFrom(value: IfcValue | undefined): string | undefined {
  return value?.kind === 'string' ? value.value : undefined
}

/**
 * Detect the primary IFC length unit (`mm`, `cm`, or `m`) from `IFCSIUNIT` entities in a parsed document.
 * @param entities - parsed entities from the `DATA` section.
 * @returns detected length unit, defaulting to `'mm'` when no `IFCSIUNIT` length entry is present.
 */
export function detectIfcLengthUnit(entities: readonly IfcEntity[]): IfcLengthUnit {
  for (const entity of entities) {
    if (entity.type !== 'IFCSIUNIT') continue
    const unitType = entity.args[1]
    const prefix = entity.args[2]
    const unitName = entity.args[3]
    if (unitType?.kind !== 'enum' || unitType.value !== 'LENGTHUNIT') continue
    if (unitName?.kind !== 'enum' || unitName.value !== 'METRE') continue
    if (prefix?.kind === 'null' || prefix === undefined) return 'm'
    if (prefix.kind === 'enum' && prefix.value === 'MILLI') return 'mm'
    if (prefix.kind === 'enum' && prefix.value === 'CENTI') return 'cm'
  }
  return 'mm'
}

/**
 * Parse an ISO 10303-21 (STEP / IFC-SPF) text document into a typed AST and entity index.
 * @param content - raw IFC-SPF file text.
 * @param limits - validated size and entity-count limits from plugin configuration.
 * @returns parsed {@link IfcDocument}.
 * @throws PackBuildError `BUILD_IFC_PARSE` when the document exceeds limits or violates ISO 10303-21 structure.
 */
export function parseIfc(content: string, limits: IfcParseLimits): IfcDocument {
  if (content.trim() === '') parseFail('document is empty')
  if (content.length > limits.maxIfcChars) {
    parseFail(`document length ${String(content.length)} exceeds maxIfcChars (${String(limits.maxIfcChars)})`)
  }
  const tokens = tokenizeStep(content)
  const cursor = new StepCursor(tokens)

  cursor.expectKeyword('ISO-10303-21')
  cursor.expectPunct(';')
  cursor.expectKeyword('HEADER')
  cursor.expectPunct(';')

  const rawStatements: Array<{ readonly type: string; readonly args: readonly IfcValue[] }> = []
  let descriptions: string[] = []
  let implementationLevel: string | undefined
  let fileName: string | undefined
  let timestamp: string | undefined
  let schemas: string[] = []

  while (true) {
    const next = cursor.peek()
    if (next === undefined) parseFail('unterminated HEADER section (missing ENDSEC;)')
    if (next.kind === 'ident' && next.text.toUpperCase() === 'ENDSEC') {
      cursor.next()
      cursor.expectPunct(';')
      break
    }
    const stmtToken = cursor.next()
    if (stmtToken.kind !== 'ident') parseFail(`expected header statement name at offset ${String(stmtToken.start)}`)
    const stmtType = stmtToken.text.toUpperCase()
    const args = cursor.parseArgList()
    cursor.expectPunct(';')
    rawStatements.push({ type: stmtType, args })
    if (stmtType === 'FILE_DESCRIPTION') {
      descriptions = stringListFrom(args[0])
      implementationLevel = stringFrom(args[1])
    } else if (stmtType === 'FILE_NAME') {
      fileName = stringFrom(args[0])
      timestamp = stringFrom(args[1])
    } else if (stmtType === 'FILE_SCHEMA') {
      schemas = stringListFrom(args[0]).map(schema => schema.trim().toUpperCase()).filter(schema => schema !== '')
    }
  }

  cursor.expectKeyword('DATA')
  cursor.expectPunct(';')

  const entities: IfcEntity[] = []
  const byId = new Map<number, IfcEntity>()
  const duplicateIds: number[] = []
  let dataEndOffset = -1

  while (true) {
    const next = cursor.peek()
    if (next === undefined) parseFail('unterminated DATA section (missing ENDSEC;)')
    if (next.kind === 'ident' && next.text.toUpperCase() === 'ENDSEC') {
      dataEndOffset = next.start
      cursor.next()
      cursor.expectPunct(';')
      break
    }
    if (next.kind !== 'ref') {
      parseFail(`expected entity instance #id in DATA section but found "${next.text}" at offset ${String(next.start)}`)
    }
    if (entities.length >= limits.maxIfcEntities) {
      parseFail(`entity count exceeds maxIfcEntities (${String(limits.maxIfcEntities)})`)
    }
    const idToken = cursor.next()
    const id = Number.parseInt(idToken.text, 10)
    if (!Number.isSafeInteger(id) || id < 1) parseFail(`invalid entity id #${idToken.text}`)
    cursor.expectPunct('=')
    const typeToken = cursor.next()
    if (typeToken.kind !== 'ident') parseFail(`expected IFC entity type after #${String(id)}= at offset ${String(typeToken.start)}`)
    const type = typeToken.text.toUpperCase()
    const args = cursor.parseArgList()
    const semi = cursor.expectPunct(';')
    const entity: IfcEntity = {
      id,
      type,
      args,
      raw: content.slice(idToken.start, semi.end),
      start: idToken.start,
      end: semi.end,
    }
    entities.push(entity)
    if (byId.has(id)) duplicateIds.push(id)
    else byId.set(id, entity)
  }

  cursor.expectKeyword('END-ISO-10303-21')
  cursor.expectPunct(';')
  const trailing = cursor.peek()
  if (trailing !== undefined) {
    parseFail(`unexpected token "${trailing.text}" after END-ISO-10303-21; at offset ${String(trailing.start)}`)
  }

  const header: IfcHeader = {
    descriptions,
    implementationLevel,
    fileName,
    timestamp,
    schemas,
    rawStatements,
  }

  return {
    raw: content,
    header,
    schema: schemas[0],
    entities,
    byId,
    duplicateIds,
    lengthUnit: detectIfcLengthUnit(entities),
    dataEndOffset,
  }
}

/**
 * Serialize a typed STEP/IFC-SPF value back to valid ISO 10303-21 syntax.
 * @param value - STEP attribute value AST.
 * @returns canonical STEP representation.
 */
export function serializeIfcValue(value: IfcValue): string {
  switch (value.kind) {
    case 'null':
      return '$'
    case 'derived':
      return '*'
    case 'ref':
      return `#${String(value.id)}`
    case 'string':
      return `'${value.value.replaceAll("'", "''")}'`
    case 'number':
      return value.raw
    case 'enum':
      return `.${value.value}.`
    case 'list':
      return `(${value.items.map(serializeIfcValue).join(',')})`
    case 'typed':
      return `${value.typeName}(${serializeIfcValue(value.value)})`
    default:
      return assertNever(value, 'pack-build: unknown IFC value kind')
  }
}

/**
 * Serialize one IFC entity instance as `#id=IFCTYPE(args);`.
 * @param id - positive STEP instance id.
 * @param type - uppercase IFC entity type.
 * @param args - positional attribute values.
 * @returns valid ISO 10303-21 DATA statement.
 */
export function serializeIfcEntity(id: number, type: string, args: readonly IfcValue[]): string {
  return `#${String(id)}=${type.toUpperCase()}(${args.map(serializeIfcValue).join(',')});`
}

/**
 * Convert an {@link IfcValue} nominal property value into a plain JavaScript scalar and optional IFC wrapper type.
 * @param value - nominal value attribute of an `IFCPROPERTYSINGLEVALUE`.
 * @returns unwrapped scalar value and optional IFC type name.
 */
export function unwrapNominalValue(value: IfcValue | undefined): {
  readonly scalar: string | number | boolean | null
  readonly valueType: string | undefined
} {
  if (value === undefined || value.kind === 'null' || value.kind === 'derived') {
    return { scalar: null, valueType: undefined }
  }
  if (value.kind === 'typed') {
    const inner = unwrapNominalValue(value.value)
    return { scalar: inner.scalar, valueType: value.typeName }
  }
  if (value.kind === 'string') return { scalar: value.value, valueType: undefined }
  if (value.kind === 'number') return { scalar: value.value, valueType: undefined }
  if (value.kind === 'enum') {
    if (value.value === 'T') return { scalar: true, valueType: undefined }
    if (value.value === 'F') return { scalar: false, valueType: undefined }
    if (value.value === 'U') return { scalar: null, valueType: undefined }
    return { scalar: value.value, valueType: undefined }
  }
  return { scalar: serializeIfcValue(value), valueType: undefined }
}

/**
 * Resolve all properties attached to each entity via `IFCRELDEFINESBYPROPERTIES` -> `IFCPROPERTYSET` -> `IFCPROPERTYSINGLEVALUE`.
 * @param doc - parsed IFC document.
 * @returns map from target entity `#id` to its extracted properties.
 */
export function extractIfcPropertyMap(doc: IfcDocument): Map<number, IfcExtractedProperty[]> {
  const result = new Map<number, IfcExtractedProperty[]>()

  for (const rel of doc.entities) {
    if (rel.type !== 'IFCRELDEFINESBYPROPERTIES') continue
    const relatedArg = rel.args[4]
    const definitionArg = rel.args[5]
    if (relatedArg?.kind !== 'list' || definitionArg?.kind !== 'ref') continue

    const pset = doc.byId.get(definitionArg.id)
    if (pset === undefined || pset.type !== 'IFCPROPERTYSET') continue
    const psetName = stringFrom(pset.args[2]) ?? `PropertySet#${String(pset.id)}`
    const hasProps = pset.args[4]
    if (hasProps?.kind !== 'list') continue

    const extracted: IfcExtractedProperty[] = []
    for (const item of hasProps.items) {
      if (item.kind !== 'ref') continue
      const prop = doc.byId.get(item.id)
      if (prop === undefined || prop.type !== 'IFCPROPERTYSINGLEVALUE') continue
      const propName = stringFrom(prop.args[0])
      if (propName === undefined) continue
      const unwrapped = unwrapNominalValue(prop.args[2])
      extracted.push({
        propertySet: psetName,
        name: propName,
        value: unwrapped.scalar,
        valueType: unwrapped.valueType,
        propertyEntityId: prop.id,
        propertySetEntityId: pset.id,
      })
    }

    if (extracted.length === 0) continue
    for (const target of relatedArg.items) {
      if (target.kind !== 'ref') continue
      const list = result.get(target.id) ?? []
      list.push(...extracted)
      result.set(target.id, list)
    }
  }

  return result
}

/**
 * Extract a numeric attribute value from an IFC entity if present.
 * @param entity - parsed IFC entity.
 * @param index - zero-based attribute index.
 * @returns finite numeric value or `undefined`.
 */
export function numberAttr(entity: IfcEntity, index: number): number | undefined {
  const arg = entity.args[index]
  if (arg === undefined) return undefined
  if (arg.kind === 'number') return arg.value
  if (arg.kind === 'typed' && arg.value.kind === 'number') return arg.value.value
  return undefined
}

/**
 * Extract a string attribute value from an IFC entity if present.
 * @param entity - parsed IFC entity.
 * @param index - zero-based attribute index.
 * @returns string value or `undefined`.
 */
export function stringAttr(entity: IfcEntity, index: number): string | undefined {
  const arg = entity.args[index]
  if (arg === undefined) return undefined
  if (arg.kind === 'string') return arg.value
  if (arg.kind === 'typed' && arg.value.kind === 'string') return arg.value.value
  return undefined
}

/**
 * Convert a linear measure in the document's declared {@link IfcLengthUnit} into millimeters.
 * @param value - linear value in document units.
 * @param unit - document length unit.
 * @returns value in millimeters.
 */
export function toMillimeters(value: number, unit: IfcLengthUnit): number {
  switch (unit) {
    case 'mm':
      return value
    case 'cm':
      return value * 10
    case 'm':
      return value * 1000
    default:
      return assertNever(unit, 'pack-build: unknown IFC length unit')
  }
}
