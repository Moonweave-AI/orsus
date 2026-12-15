/** Structured output alternatives through local validation and provider schema projection. */
import { describe, expect, it } from 'vitest'
import {
  compileOpenAiSchema,
  convertJsonSchemaToGeminiSchema,
  type JsonSchemaDefinition,
  type JsonSchemaNode,
  validateStructuredOutput,
} from '../src/index.ts'

const createAction: JsonSchemaNode = {
  type: 'object',
  additionalProperties: false,
  properties: {
    op: { type: 'string', enum: ['create'] },
    title: { type: 'string' },
  },
  required: ['op'],
}
const linkAction: JsonSchemaNode = {
  type: 'object',
  additionalProperties: false,
  properties: {
    op: { type: 'string', enum: ['link'] },
    target: { type: 'string' },
  },
  required: ['op', 'target'],
}
const action: JsonSchemaNode = { anyOf: [createAction, linkAction] }
const definition: JsonSchemaDefinition = {
  name: 'nested_actions',
  version: '1',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      actions: { type: 'array', items: action },
      preview: action,
    },
    required: ['actions'],
  },
}

describe('nested structured output alternatives', () => {
  it('validates each action against its operation-specific fields', () => {
    const valid = { actions: [{ op: 'create' }, { op: 'link', target: 'known' }] }
    expect(validateStructuredOutput(JSON.stringify(valid), definition)).toMatchObject({ valid: true, parsed: valid })
    const invalid = { actions: [{ op: 'link' }] }
    expect(validateStructuredOutput(JSON.stringify(invalid), definition)).toMatchObject({
      valid: false,
      failedLayer: 'schema',
      issues: [
        { code: 'ANY_OF_MISMATCH', path: '$/actions/0' },
        { code: 'REQUIRED_FIELD_MISSING', path: '$/actions/0/target' },
      ],
    })
  })

  it('keeps native OpenAI objects closed and restores absent canonical values by branch', () => {
    const wire = compileOpenAiSchema(definition)
    expect(wire.schema.schema.properties?.actions?.items?.anyOf).toEqual([
      {
        ...createAction,
        properties: { ...createAction.properties, title: { type: ['string', 'null'] } },
        required: ['op', 'title'],
      },
      linkAction,
    ])
    expect(wire.schema.schema.properties?.preview?.anyOf?.at(-1)).toEqual({ type: 'null' })
    const native = { actions: [{ op: 'create', title: null }, { op: 'link', target: 'known' }], preview: null }
    expect(validateStructuredOutput(JSON.stringify(native), definition, { wire })).toMatchObject({
      valid: true,
      parsed: { actions: [{ op: 'create' }, { op: 'link', target: 'known' }] },
    })
    const invalid = { actions: [{ op: 'create', title: null, target: 'foreign' }], preview: null }
    expect(validateStructuredOutput(JSON.stringify(invalid), definition, { wire })).toMatchObject({
      valid: false,
      failedLayer: 'schema',
      issues: [
        { code: 'ANY_OF_MISMATCH', path: '$/actions/0' },
        { code: 'ADDITIONAL_PROPERTY_FORBIDDEN', path: '$/actions/0/target' },
      ],
    })
  })

  it('rejects root alternatives and sibling keywords on OpenAI alternatives', () => {
    expect(() => compileOpenAiSchema({ ...definition, schema: action })).toThrow(/root must be a non-nullable object/)
    const schema = {
      ...definition.schema,
      properties: { preview: { ...action, type: 'object' } },
      required: ['preview'],
    }
    expect(() => compileOpenAiSchema({ ...definition, schema })).toThrow(/anyOf must contain alternatives/)
  })

  it('projects each alternative in Google Gemini responseSchema', () => {
    expect(convertJsonSchemaToGeminiSchema(action)).toEqual({
      anyOf: [
        { type: 'OBJECT', properties: { op: { type: 'STRING', enum: ['create'] }, title: { type: 'STRING' } }, required: ['op'] },
        { type: 'OBJECT', properties: { op: { type: 'STRING', enum: ['link'] }, target: { type: 'STRING' } }, required: ['op', 'target'] },
      ],
    })
  })
})
