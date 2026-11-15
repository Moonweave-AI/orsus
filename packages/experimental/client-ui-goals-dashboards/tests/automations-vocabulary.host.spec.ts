/** The editor offers the same kinds the engine stores. */
import { describe, expect, it } from 'vitest'
import { ACTION_KINDS as engineActions, HTTP_METHODS as engineMethods, MEMBER_FIELDS as engineMembers, PROPERTY_OPS as engineOps, TRIGGER_KINDS as engineTriggers } from '@moonweaveai/dsh-experimental-automations/types'
import {
  ACTION_FIELDS, ACTION_KINDS, CONDITION_FIELDS, HTTP_METHODS, MEMBER_FIELDS, PROPERTY_OPS, TRIGGER_FIELDS, TRIGGER_KINDS,
  fieldsFor, knownKind,
} from '../src/automations/vocabulary.ts'

describe('automation editor vocabulary', () => {
  it('matches the engine kinds and returns no fields for an unknown kind', () => {
    expect([...TRIGGER_KINDS]).toEqual([...engineTriggers])
    expect([...ACTION_KINDS]).toEqual([...engineActions])
    expect([...PROPERTY_OPS]).toEqual([...engineOps])
    expect([...MEMBER_FIELDS]).toEqual([...engineMembers])
    expect([...HTTP_METHODS]).toEqual([...engineMethods])
    expect(fieldsFor(TRIGGER_FIELDS, 'record.created')).toEqual([])
    expect(fieldsFor(TRIGGER_FIELDS, 'webhook').map(field => field.key)).toEqual(['hook'])
    expect(fieldsFor(CONDITION_FIELDS, 'missing')).toEqual([])
    expect(fieldsFor(ACTION_FIELDS, 'http').some(field => field.input === 'select')).toBe(true)
    expect(knownKind(TRIGGER_KINDS, 'mention')).toBe(true)
    expect(knownKind(TRIGGER_KINDS, 'nope')).toBe(false)
  })
})
