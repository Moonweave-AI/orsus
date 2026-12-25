import { describe, expect, it } from 'vitest'
import { defineTool, jsonTextOutput, validateJsonSchemaValue } from '../src/index.ts'

describe('jsonTextOutput', () => {
  const tool = defineTool({
    name: 'json_text_probe',
    description: 'Return its argument as one JSON string.',
    parameters: { value: { type: 'integer', required: true } },
    output: jsonTextOutput,
    execute: async args => ({ json: JSON.stringify({ value: args.value }) }),
  })

  it('declares an object with one required json string', () => {
    expect(tool.output.schema).toEqual({
      type: 'object',
      additionalProperties: false,
      properties: { json: { type: 'string' } },
      required: ['json'],
    })
    expect(validateJsonSchemaValue(tool.output.schema, { json: '{}' }, 'value')).toEqual([])
    expect(validateJsonSchemaValue(tool.output.schema, {}, 'value')).not.toEqual([])
    expect(validateJsonSchemaValue(tool.output.schema, { json: '{}', extra: 1 }, 'value')).not.toEqual([])
  })

  it('renders the JSON string as one text block', async () => {
    expect(await tool.execute({ value: 3 }, {} as never)).toEqual({ json: '{"value":3}' })
    expect(tool.output.render({ value: 3 }, { json: '{"value":3}' })).toEqual([{ type: 'text', text: '{"value":3}' }])
  })
})
