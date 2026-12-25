import { describe, expect, it } from 'vitest'
import type { ToolResult } from '@moonweaveai/orsus-tools'
import { toolResultMetaField } from '../src/index.ts'

function result(meta: ToolResult['meta'], isError = false): ToolResult {
  return { content: [], isError, ...meta === undefined ? {} : { meta } }
}

describe('toolResultMetaField', () => {
  it('reads one field of object metadata', () => {
    expect(toolResultMetaField(result({ sources: 2, nested: { a: 1 } }), 'sources')).toBe(2)
    expect(toolResultMetaField(result({ sources: 2, nested: { a: 1 } }), 'nested')).toEqual({ a: 1 })
    expect(toolResultMetaField(result({ sources: 2 }), 'missing')).toBeUndefined()
  })

  it('reads failed calls and non-object metadata as absent', () => {
    expect(toolResultMetaField(result({ sources: 2 }, true), 'sources')).toBeUndefined()
    expect(toolResultMetaField(result(undefined), 'sources')).toBeUndefined()
    expect(toolResultMetaField(result(null), 'sources')).toBeUndefined()
    expect(toolResultMetaField(result(['sources']), '0')).toBeUndefined()
    expect(toolResultMetaField(result('sources'), 'length')).toBeUndefined()
  })
})
