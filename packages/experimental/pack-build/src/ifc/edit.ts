/**
 * Non-destructive STEP/IFC-SPF property and attribute editor that preserves untouched entities verbatim and
 * re-validates emitted ISO 10303-21 syntax and reference integrity.
 * @module @moonweaveai/cantilune-experimental-pack-build/ifc/edit
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { PackBuildError } from '../errors.ts'
import {
  extractIfcPropertyMap,
  parseIfc,
  serializeIfcEntity,
  stringAttr,
  type IfcParseLimits,
} from './parser.ts'
import type {
  IfcDocument,
  IfcEditResult,
  IfcEditSpec,
  IfcEditableAttribute,
  IfcEntity,
  IfcValue,
} from './types.ts'
import { validateIfcSchema } from './validate.ts'

const IFC_GUID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$'

function editFail(message: string): never {
  throw new PackBuildError(`IFC-SPF edit error: ${message}`, 'BUILD_IFC_INVALID_EDIT')
}

function deterministicIfcGuid(seed: string): string {
  // Deterministic 22-character IFC base64 GlobalId derived from seed without external randomness.
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < seed.length; i += 1) {
    const ch = seed.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0
  }
  const chars: string[] = []
  for (let i = 0; i < 22; i += 1) {
    h1 = Math.imul(h1 ^ (i + 17), 0x27d4eb2d) >>> 0
    h2 = Math.imul(h2 ^ (h1 >>> 16), 0x165667b1) >>> 0
    const idx = ((h1 ^ h2) >>> 0) % IFC_GUID_CHARS.length
    chars.push(IFC_GUID_CHARS[idx] as string)
  }
  // Standard IFC GlobalId starts with 0..3 for the 128-bit UUID representation.
  chars[0] = IFC_GUID_CHARS[(h1 >>> 0) % 4] as string
  return chars.join('')
}

function resolveTargetEntity(doc: IfcDocument, entityId?: number, globalId?: string): IfcEntity {
  if (entityId === undefined && globalId === undefined) {
    editFail('supply either entityId or globalId to target an IFC entity')
  }
  if (entityId !== undefined) {
    const entity = doc.byId.get(entityId)
    if (entity === undefined) editFail(`target entity #${String(entityId)} does not exist`)
    if (globalId !== undefined && stringAttr(entity, 0) !== globalId) {
      editFail(`target entity #${String(entityId)} does not match GlobalId "${globalId}"`)
    }
    return entity
  }
  const byGuid = doc.entities.find(entity => stringAttr(entity, 0) === globalId)
  if (byGuid === undefined) editFail(`no IFC entity matches GlobalId "${globalId ?? ''}"`)
  return byGuid
}

function formatStepNumber(value: number): string {
  if (!Number.isFinite(value)) editFail('numeric IFC value must be finite')
  const text = String(value)
  return text.includes('.') || text.includes('e') || text.includes('E') ? text : `${text}.`
}

function buildTypedNominalValue(value: string | number | boolean, explicitType?: string): IfcValue {
  if (typeof value === 'boolean') {
    const typeName = (explicitType ?? 'IFCBOOLEAN').trim().toUpperCase()
    return { kind: 'typed', typeName, value: { kind: 'enum', value: value ? 'T' : 'F' } }
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) editFail('property numeric value must be finite')
    const typeName = (explicitType ?? 'IFCREAL').trim().toUpperCase()
    const raw = typeName === 'IFCINTEGER' ? String(Math.trunc(value)) : formatStepNumber(value)
    return { kind: 'typed', typeName, value: { kind: 'number', value, raw } }
  }
  const typeName = (explicitType ?? 'IFCLABEL').trim().toUpperCase()
  return { kind: 'typed', typeName, value: { kind: 'string', value } }
}

function maxEntityId(doc: IfcDocument): number {
  let max = 0
  for (const entity of doc.entities) {
    if (entity.id > max) max = entity.id
  }
  return max
}

function replaceEntityInSource(source: string, entity: IfcEntity, replacement: string): string {
  return `${source.slice(0, entity.start)}${replacement}${source.slice(entity.end)}`
}

function appendEntitiesBeforeDataEnd(source: string, dataEndOffset: number, lines: readonly string[]): string {
  const before = source.slice(0, dataEndOffset)
  const after = source.slice(dataEndOffset)
  const needsLeadingNewline = before.length > 0 && !before.endsWith('\n')
  const block = `${needsLeadingNewline ? '\n' : ''}${lines.join('\n')}\n`
  return `${before}${block}${after}`
}

function attributeIndexFor(entity: IfcEntity, attribute: IfcEditableAttribute): number {
  switch (attribute) {
    case 'name':
      return 2
    case 'description':
      return 3
    case 'overallHeight':
      if (entity.type !== 'IFCDOOR' && entity.type !== 'IFCDOORSTANDARDCASE' && entity.type !== 'IFCWINDOW' && entity.type !== 'IFCWINDOWSTANDARDCASE') {
        editFail(`attribute "overallHeight" is only editable on IFCDOOR or IFCWINDOW entities, not ${entity.type}`)
      }
      return 8
    case 'overallWidth':
      if (entity.type !== 'IFCDOOR' && entity.type !== 'IFCDOORSTANDARDCASE' && entity.type !== 'IFCWINDOW' && entity.type !== 'IFCWINDOWSTANDARDCASE') {
        editFail(`attribute "overallWidth" is only editable on IFCDOOR or IFCWINDOW entities, not ${entity.type}`)
      }
      return 9
    default:
      return assertNever(attribute, 'pack-build: unknown IFC editable attribute')
  }
}

function applyAttributeEdit(doc: IfcDocument, target: IfcEntity, attribute: IfcEditableAttribute, value: string | number): {
  readonly ifcText: string
  readonly result: Omit<IfcEditResult, 'ifcText'>
} {
  const index = attributeIndexFor(target, attribute)
  if (index >= target.args.length) {
    editFail(`entity #${String(target.id)} (${target.type}) has only ${String(target.args.length)} attributes; cannot set index ${String(index)}`)
  }
  let replacementArg: IfcValue
  if (attribute === 'name' || attribute === 'description') {
    if (typeof value !== 'string') editFail(`attribute "${attribute}" requires a string value`)
    replacementArg = { kind: 'string', value }
  } else {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      editFail(`attribute "${attribute}" requires a positive finite number`)
    }
    replacementArg = { kind: 'number', value, raw: formatStepNumber(value) }
  }
  const updatedArgs = target.args.map((arg, idx) => idx === index ? replacementArg : arg)
  const serialized = serializeIfcEntity(target.id, target.type, updatedArgs)
  return {
    ifcText: replaceEntityInSource(doc.raw, target, serialized),
    result: {
      targetEntityId: target.id,
      action: 'updated-attribute',
      modifiedEntityIds: [target.id],
      addedEntityIds: [],
    },
  }
}

function findAttachedPropertySet(doc: IfcDocument, targetId: number, propertySetName: string): IfcEntity | undefined {
  const needle = propertySetName.trim().toLowerCase()
  for (const rel of doc.entities) {
    if (rel.type !== 'IFCRELDEFINESBYPROPERTIES') continue
    const related = rel.args[4]
    const defRef = rel.args[5]
    if (related?.kind !== 'list' || defRef?.kind !== 'ref') continue
    const linksTarget = related.items.some(item => item.kind === 'ref' && item.id === targetId)
    if (!linksTarget) continue
    const pset = doc.byId.get(defRef.id)
    if (pset?.type !== 'IFCPROPERTYSET') continue
    const name = stringAttr(pset, 2)
    if (name !== undefined && name.trim().toLowerCase() === needle) return pset
  }
  return undefined
}

/**
 * Apply a non-destructive property or attribute edit to an IFC-SPF document and re-validate the resulting output.
 * @param content - source ISO 10303-21 IFC-SPF text.
 * @param edit - property or attribute edit specification.
 * @param limits - validated parser size and entity-count limits.
 * @returns emitted valid IFC-SPF text and modified/added entity metadata.
 * @throws PackBuildError `BUILD_IFC_PARSE` or `BUILD_IFC_INVALID_EDIT` when input or edit is invalid.
 */
export function editIfcProperty(content: string, edit: IfcEditSpec, limits: IfcParseLimits): IfcEditResult {
  const doc = parseIfc(content, limits)
  const target = resolveTargetEntity(doc, edit.entityId, edit.globalId)

  let updatedText: string
  let meta: Omit<IfcEditResult, 'ifcText'>

  switch (edit.kind) {
    case 'attribute': {
      const applied = applyAttributeEdit(doc, target, edit.attribute, edit.value)
      updatedText = applied.ifcText
      meta = applied.result
      break
    }
    case 'property': {
      const psetName = edit.propertySetName.trim()
      const propName = edit.propertyName.trim()
      if (psetName === '') editFail('propertySetName must not be empty')
      if (propName === '') editFail('propertyName must not be empty')

      const propsMap = extractIfcPropertyMap(doc)
      const existingProp = (propsMap.get(target.id) ?? []).find(
        prop => prop.propertySet.trim().toLowerCase() === psetName.toLowerCase()
          && prop.name.trim().toLowerCase() === propName.toLowerCase(),
      )

      if (existingProp !== undefined) {
        const propEntity = doc.byId.get(existingProp.propertyEntityId)
        if (propEntity === undefined) editFail(`existing property entity #${String(existingProp.propertyEntityId)} not found`)
        const nominal = buildTypedNominalValue(edit.value, edit.ifcValueType ?? existingProp.valueType)
        const updatedArgs: IfcValue[] = [
          propEntity.args[0] ?? { kind: 'string', value: propName },
          propEntity.args[1] ?? { kind: 'null' },
          nominal,
          propEntity.args[3] ?? { kind: 'null' },
        ]
        updatedText = replaceEntityInSource(doc.raw, propEntity, serializeIfcEntity(propEntity.id, propEntity.type, updatedArgs))
        meta = {
          targetEntityId: target.id,
          action: 'updated-property',
          modifiedEntityIds: [propEntity.id],
          addedEntityIds: [],
        }
        break
      }

      const nextIdStart = maxEntityId(doc) + 1
      const nominal = buildTypedNominalValue(edit.value, edit.ifcValueType)
      const attachedPset = findAttachedPropertySet(doc, target.id, psetName)

      if (attachedPset !== undefined) {
        const propId = nextIdStart
        const newPropLine = serializeIfcEntity(propId, 'IFCPROPERTYSINGLEVALUE', [
          { kind: 'string', value: propName },
          { kind: 'null' },
          nominal,
          { kind: 'null' },
        ])
        const hasProps = attachedPset.args[4]
        const existingItems = hasProps?.kind === 'list' ? hasProps.items : []
        const updatedPsetArgs = attachedPset.args.map((arg, idx) =>
          idx === 4 ? { kind: 'list', items: [...existingItems, { kind: 'ref', id: propId }] } satisfies IfcValue : arg)
        const updatedPsetLine = serializeIfcEntity(attachedPset.id, attachedPset.type, updatedPsetArgs)
        const withUpdatedPset = replaceEntityInSource(doc.raw, attachedPset, updatedPsetLine)
        const delta = updatedPsetLine.length - attachedPset.raw.length
        updatedText = appendEntitiesBeforeDataEnd(withUpdatedPset, doc.dataEndOffset + delta, [newPropLine])
        meta = {
          targetEntityId: target.id,
          action: 'added-property',
          modifiedEntityIds: [attachedPset.id],
          addedEntityIds: [propId],
        }
        break
      }

      const propId = nextIdStart
      const psetId = nextIdStart + 1
      const relId = nextIdStart + 2
      const ownerHistoryRef: IfcValue = doc.entities.find(entity => entity.type === 'IFCOWNERHISTORY') !== undefined
        ? { kind: 'ref', id: (doc.entities.find(entity => entity.type === 'IFCOWNERHISTORY') as IfcEntity).id }
        : { kind: 'null' }

      const newPropLine = serializeIfcEntity(propId, 'IFCPROPERTYSINGLEVALUE', [
        { kind: 'string', value: propName },
        { kind: 'null' },
        nominal,
        { kind: 'null' },
      ])
      const newPsetLine = serializeIfcEntity(psetId, 'IFCPROPERTYSET', [
        { kind: 'string', value: deterministicIfcGuid(`pset:${String(target.id)}:${psetName}:${String(psetId)}`) },
        ownerHistoryRef,
        { kind: 'string', value: psetName },
        { kind: 'null' },
        { kind: 'list', items: [{ kind: 'ref', id: propId }] },
      ])
      const newRelLine = serializeIfcEntity(relId, 'IFCRELDEFINESBYPROPERTIES', [
        { kind: 'string', value: deterministicIfcGuid(`rel:${String(target.id)}:${psetName}:${String(relId)}`) },
        ownerHistoryRef,
        { kind: 'null' },
        { kind: 'null' },
        { kind: 'list', items: [{ kind: 'ref', id: target.id }] },
        { kind: 'ref', id: psetId },
      ])

      updatedText = appendEntitiesBeforeDataEnd(doc.raw, doc.dataEndOffset, [newPropLine, newPsetLine, newRelLine])
      meta = {
        targetEntityId: target.id,
        action: 'added-pset',
        modifiedEntityIds: [],
        addedEntityIds: [propId, psetId, relId],
      }
      break
    }
    default:
      assertNever(edit, 'pack-build: unknown IFC edit kind')
  }

  // Re-parse and verify schema & #ref integrity of emitted IFC-SPF text.
  const reparsed = parseIfc(updatedText, limits)
  const validation = validateIfcSchema(reparsed)
  const brokenRefs = validation.issues.filter(issue => issue.code === 'BROKEN_ENTITY_REF' || issue.code === 'DUPLICATE_ENTITY_ID')
  if (brokenRefs.length > 0) {
    editFail(`emitted IFC-SPF failed integrity check: ${brokenRefs[0]?.message ?? 'broken reference'}`)
  }

  return {
    ifcText: updatedText,
    ...meta,
  }
}
