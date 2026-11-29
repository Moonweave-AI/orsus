/** How the configuration field reader treats schema nodes that omit optional parts. */

import { describe, expect, it } from 'vitest'
import { configFields, valueText } from '../src/client/config-form.ts'

describe('configFields on sparse schema nodes', () => {
  it('reads an array without an item type as JSON', () => {
    const schema = { uid: 1, refs: { 1: { type: 'object', dict: { items: 2 } }, 2: { type: 'array' } } }
    expect(configFields(schema, {})).toMatchObject([{ key: 'items', kind: 'json' }])
  })

  it('lays out no fields for a union without branches', () => {
    expect(configFields({ uid: 1, refs: { 1: { type: 'union' } } }, {})).toEqual([])
  })

  it('treats an object branch without keys as scoring zero', () => {
    const schema = { uid: 1, refs: { 1: { type: 'union', list: [2, 3] }, 2: { type: 'object' }, 3: { type: 'object' } } }
    expect(configFields(schema, {})).toEqual([])
  })

  it('reads a union field without members as JSON', () => {
    const schema = { uid: 1, refs: { 1: { type: 'object', dict: { mode: 2 } }, 2: { type: 'union' } } }
    expect(configFields(schema, {})).toMatchObject([{ key: 'mode', kind: 'json' }])
  })
})

describe('valueText', () => {
  it('serializes an object stored under a text field on one line', () => {
    const field = { key: 'name', kind: 'text', required: false, secret: false, options: [] } as const
    expect(valueText(field, { a: 1 })).toBe('{"a":1}')
  })
})
