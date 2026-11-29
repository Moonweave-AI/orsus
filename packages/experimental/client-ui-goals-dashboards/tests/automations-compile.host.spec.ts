/** Compile and parse every draft the editor can send, including hostile values. */
import { describe, expect, it } from 'vitest'
import { argumentRecord, compileDraft, parseDraft } from '../src/automations/compile.ts'
import type { EditorDraft, EditorLimits } from '../src/automations/types.ts'

const limits: EditorLimits = { maxActions: 3, maxConditions: 4, maxFieldChars: 40 }

function draft(patch: Partial<EditorDraft> = {}): EditorDraft {
  return {
    name: 'Name', scopePage: 'page', enabled: false, approveExternal: false, triggerKind: 'record.created',
    triggerFields: {}, combiner: 'all', conditions: [], conditionsLocked: false,
    actions: [{ kind: 'set-property', fields: { propertyId: 'status', value: 'done' } }], ...patch,
  }
}

function compile(patch: Partial<EditorDraft> = {}, caps: EditorLimits = limits) {
  return compileDraft(draft(patch), caps)
}

describe('parseDraft', () => {
  it('accepts a flat draft and rejects hostile records', () => {
    expect(parseDraft(draft())?.name).toBe('Name')
    for (const value of [null, [], 1, 'x']) expect(parseDraft(value)).toBeUndefined()
    const base = draft()
    expect(parseDraft({ ...base, name: 1 })).toBeUndefined()
    expect(parseDraft({ ...base, scopePage: 1 })).toBeUndefined()
    expect(parseDraft({ ...base, triggerKind: 1 })).toBeUndefined()
    expect(parseDraft({ ...base, triggerFields: [] })).toBeUndefined()
    expect(parseDraft({ ...base, triggerFields: { from: 1 } })).toBeUndefined()
    expect(parseDraft({ ...base, combiner: 'none' })).toBeUndefined()
    expect(parseDraft({ ...base, conditions: {} })).toBeUndefined()
    expect(parseDraft({ ...base, conditions: [null] })).toBeUndefined()
    expect(parseDraft({ ...base, conditions: [{ kind: 1, fields: {} }] })).toBeUndefined()
    expect(parseDraft({ ...base, conditions: [{ kind: 'property' }] })).toBeUndefined()
    expect(parseDraft({ ...base, conditions: [{ kind: 'property', fields: { op: 1 } }] })).toBeUndefined()
    expect(parseDraft({ ...base, actions: 'no' })).toBeUndefined()
    expect(parseDraft({ ...base, enabled: 'yes' })).toBeUndefined()
    expect(parseDraft({ ...base, approveExternal: 1 })).toBeUndefined()
    expect(parseDraft({ ...base, conditionsLocked: 'no' })).toBeUndefined()
  })
})

describe('compileDraft', () => {
  it('compiles a minimal rule and rejects empty identity fields', () => {
    expect(compile()?.name).toBe('Name')
    expect(compile({ conditionsLocked: true })?.conditionsLocked).toBe(true)
    expect(compile({ name: '  ' })).toBeUndefined()
    expect(compile({ name: 'x'.repeat(201) })).toBeUndefined()
    expect(compile({ scopePage: '' })).toBeUndefined()
    expect(compile({ triggerKind: 'nope' })).toBeUndefined()
    expect(compile({ actions: [] })).toBeUndefined()
    expect(compile({ actions: [1, 2, 3, 4].map(() => ({ kind: 'set-property', fields: { propertyId: 'a', value: '' } })) })).toBeUndefined()
    expect(compile({ conditions: [1, 2, 3, 4, 5].map(() => ({ kind: 'property', fields: { propertyId: 'a', op: 'eq', value: '' } })) })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'nope', fields: {} }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'nope', fields: {} }] })).toBeUndefined()
  })

  it('compiles every trigger and rejects a bad parameter', () => {
    expect(compile({ triggerKind: 'comment.created' })?.trigger).toEqual({ kind: 'comment.created' })
    expect(compile({ triggerKind: 'mention' })?.trigger).toEqual({ kind: 'mention' })
    expect(compile({ triggerKind: 'record.status.changed', triggerFields: { from: ' a ', to: '' } })?.trigger).toEqual({ kind: 'record.status.changed', from: ' a ' })
    expect(compile({ triggerKind: 'record.status.changed', triggerFields: { to: 'b' } })?.trigger).toEqual({ kind: 'record.status.changed', to: 'b' })
    expect(compile({ triggerKind: 'form.submitted', triggerFields: { formPageId: 'x'.repeat(201) } })).toBeUndefined()
    expect(compile({ triggerKind: 'record.due', triggerFields: {} })).toBeUndefined()
    expect(compile({ triggerKind: 'record.status.changed', triggerFields: { from: 'x'.repeat(201) } })).toBeUndefined()
    expect(compile({ triggerKind: 'record.property.changed', triggerFields: { propertyId: 'p' } })?.trigger).toEqual({ kind: 'record.property.changed', propertyId: 'p' })
    expect(compile({ triggerKind: 'record.button', triggerFields: { propertyId: '' } })).toBeUndefined()
    expect(compile({ triggerKind: 'record.due', triggerFields: { leadMinutes: '15' } })?.trigger).toEqual({ kind: 'record.due', leadMinutes: 15 })
    expect(compile({ triggerKind: 'record.due', triggerFields: { leadMinutes: '-1' } })).toBeUndefined()
    expect(compile({ triggerKind: 'record.due', triggerFields: { leadMinutes: '1.5' } })).toBeUndefined()
    expect(compile({ triggerKind: 'record.due', triggerFields: { leadMinutes: '9007199254740993' } })).toBeUndefined()
    expect(compile({ triggerKind: 'chat.message', triggerFields: {} })?.trigger).toEqual({ kind: 'chat.message' })
    expect(compile({ triggerKind: 'chat.message', triggerFields: { channel: 'c' } })?.trigger).toEqual({ kind: 'chat.message', channel: 'c' })
    expect(compile({ triggerKind: 'chat.message', triggerFields: { channel: 'x'.repeat(201) } })).toBeUndefined()
    expect(compile({ triggerKind: 'form.submitted', triggerFields: { formPageId: '  ' } })?.trigger).toEqual({ kind: 'form.submitted' })
    expect(compile({ triggerKind: 'form.submitted', triggerFields: { formPageId: 'form' } })?.trigger).toEqual({ kind: 'form.submitted', formPageId: 'form' })
    // The engine still reads stored `signal` triggers; the editor never writes a new one.
    expect(compile({ triggerKind: 'signal', triggerFields: {} })).toBeUndefined()
    expect(compile({ triggerKind: 'signal', triggerFields: { entity: 'ent' } })).toBeUndefined()
    expect(compile({ triggerKind: 'webhook', triggerFields: { hook: 'h' } })?.trigger).toEqual({ kind: 'webhook', hook: 'h' })
    expect(compile({ triggerKind: 'webhook', triggerFields: {} })).toBeUndefined()
    expect(compile({ triggerKind: 'schedule', triggerFields: { everyMinutes: '30' } })?.trigger).toEqual({ kind: 'schedule', everyMinutes: 30 })
    expect(compile({ triggerKind: 'schedule', triggerFields: { everyMinutes: '0' } })).toBeUndefined()
    expect(compile({ triggerKind: 'schedule', triggerFields: {} })).toBeUndefined()
  })

  it('compiles every condition leaf and rejects a bad one', () => {
    for (const op of ['eq', 'neq', 'contains', 'empty', 'not-empty'] as const) {
      const value = op === 'empty' || op === 'not-empty' ? {} : { value: '' }
      const leaf = compile({ conditions: [{ kind: 'property', fields: { propertyId: 'p', op, ...value } }] })?.conditions.of[0]
      expect(leaf).toMatchObject({ kind: 'property', op })
    }
    expect(compile({ conditions: [{ kind: 'property', fields: { propertyId: 'p', op: 'gt', value: '1.5' } }] })?.conditions.of[0]).toMatchObject({ value: 1.5 })
    expect(compile({ conditions: [{ kind: 'property', fields: { propertyId: 'p', op: 'gte', value: '2' } }] })?.conditions.of[0]).toMatchObject({ value: 2 })
    expect(compile({ conditions: [{ kind: 'property', fields: { propertyId: 'p', op: 'lt', value: '2' } }] })?.conditions.of[0]).toMatchObject({ value: 2 })
    expect(compile({ conditions: [{ kind: 'property', fields: { propertyId: 'p', op: 'lte', value: '-2' } }] })?.conditions.of[0]).toMatchObject({ value: -2 })
    expect(compile({ conditions: [{ kind: 'property', fields: { propertyId: 'p' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'member', fields: { field: 'actor' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'label', fields: { mode: 'any' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'label', fields: { labels: 'a' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'property', fields: { propertyId: 'p', op: 'nope' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'property', fields: { propertyId: 'p', op: 'gt', value: 'x' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'property', fields: { propertyId: 'p', op: 'eq', value: 'x'.repeat(41) } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'member', fields: { field: 'actor', members: ' a, b ' } }] })?.conditions.of[0]).toEqual({ kind: 'member', field: 'actor', in: ['a', 'b'] })
    expect(compile({ conditions: [{ kind: 'member', fields: { members: 'a' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'member', fields: { field: 'assignee', members: 'x'.repeat(41) } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'time-window', fields: { fromMinute: '0', toMinute: '1', utcOffsetMinutes: '0' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'member', fields: { field: 'creator', members: ' , ' } }] })).toBeUndefined()
    const wide: EditorLimits = { maxActions: 3, maxConditions: 4, maxFieldChars: 500 }
    expect(compile({ conditions: [{ kind: 'member', fields: { field: 'assignee', members: 'x'.repeat(201) } }] }, wide)).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'member', fields: { field: 'assignee', members: Array.from({ length: 101 }, () => 'a').join(',') } }] }, wide)).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'label', fields: { mode: 'none', labels: 'a' } }] })?.conditions.of[0]).toEqual({ kind: 'label', mode: 'none', labels: ['a'] })
    expect(compile({ conditions: [{ kind: 'label', fields: { mode: 'any', labels: 'a' } }] })?.conditions.of[0]).toMatchObject({ mode: 'any' })
    expect(compile({ conditions: [{ kind: 'label', fields: { mode: 'all', labels: 'a' } }] })?.conditions.of[0]).toMatchObject({ mode: 'all' })
    expect(compile({ conditions: [{ kind: 'label', fields: { mode: 'many', labels: 'a' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'time-window', fields: { days: '0, 1', fromMinute: '0', toMinute: '60', utcOffsetMinutes: '-60' } }] })?.conditions.of[0]).toMatchObject({ days: [0, 1], fromMinute: 0, toMinute: 60, utcOffsetMinutes: -60 })
    expect(compile({ conditions: [{ kind: 'time-window', fields: { days: '0,0', fromMinute: '0', toMinute: '1', utcOffsetMinutes: '0' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'time-window', fields: { days: '7', fromMinute: '0', toMinute: '1', utcOffsetMinutes: '0' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'time-window', fields: { days: '', fromMinute: '0', toMinute: '1', utcOffsetMinutes: '0' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'time-window', fields: { days: '0,1,2,3,4,5,6,1', fromMinute: '0', toMinute: '1', utcOffsetMinutes: '0' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'time-window', fields: { days: '0', fromMinute: '1', toMinute: '1', utcOffsetMinutes: '0' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'time-window', fields: { days: '0', fromMinute: '0', toMinute: '1', utcOffsetMinutes: '900' } }] })).toBeUndefined()
    expect(compile({ conditions: [{ kind: 'time-window', fields: { days: '0', toMinute: '1', utcOffsetMinutes: '0' } }] })).toBeUndefined()
  })

  it('compiles every action and rejects a bad field', () => {
    expect(compile({ actions: [{ kind: 'set-property', fields: { propertyId: 'p' } }] })?.actions[0]).toEqual({ kind: 'set-property', propertyId: 'p', value: '' })
    expect(compile({ actions: [{ kind: 'assign', fields: { agentId: 'x'.repeat(201) } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'notify', fields: { text: 'hi' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'create-record', fields: { title: 'T' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'ask-resident', fields: { resident: 'r', instruction: 'do' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'mcp-call', fields: { server: 's', tool: 't' } }] })?.actions[0]).toMatchObject({ args: {} })
    expect(compile({ actions: [{ kind: 'http', fields: { url: 'https://example.test' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'set-property', fields: { propertyId: 'p', value: 'x'.repeat(41) } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'move', fields: { parentId: '' } }] })?.actions[0]).toEqual({ kind: 'move', parentId: null })
    expect(compile({ actions: [{ kind: 'move', fields: { parentId: 'parent' } }] })?.actions[0]).toEqual({ kind: 'move', parentId: 'parent' })
    expect(compile({ actions: [{ kind: 'move', fields: { parentId: 'x'.repeat(201) } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'create-record', fields: { title: 'T', recordKind: 'task', parentId: 'p' } }] })?.actions[0]).toEqual({ kind: 'create-record', title: 'T', recordKind: 'task', parentId: 'p' })
    expect(compile({ actions: [{ kind: 'create-record', fields: { title: 'T', recordKind: 'content' } }] })?.actions[0]).toEqual({ kind: 'create-record', title: 'T', recordKind: 'content' })
    expect(compile({ actions: [{ kind: 'create-record', fields: { title: '', recordKind: 'task' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'create-record', fields: { title: 'T', recordKind: 'nope' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'assign', fields: { agentId: '  ' } }] })?.actions[0]).toEqual({ kind: 'assign', agentId: null })
    expect(compile({ actions: [{ kind: 'assign', fields: { agentId: 'agent' } }] })?.actions[0]).toEqual({ kind: 'assign', agentId: 'agent' })
    expect(compile({ actions: [{ kind: 'notify', fields: { to: 'a,b', text: ' hi ' } }] })?.actions[0]).toEqual({ kind: 'notify', to: ['a', 'b'], text: ' hi ' })
    expect(compile({ actions: [{ kind: 'notify', fields: { to: '', text: 'hi' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'notify', fields: { to: 'a', text: ' ' } }] })).toBeUndefined()
    for (const cap of ['0', '1', '2', '3', '4']) {
      expect(compile({ actions: [{ kind: 'ask-resident', fields: { resident: 'r', instruction: 'do', autonomyCap: cap, budgetCap: '1.5' } }] })?.actions[0]).toMatchObject({ autonomyCap: Number(cap), budgetCap: 1.5 })
    }
    expect(compile({ actions: [{ kind: 'ask-resident', fields: { resident: 'r', instruction: 'do', autonomyCap: '5', budgetCap: '0' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'ask-resident', fields: { resident: '', instruction: 'do', autonomyCap: '0', budgetCap: '0' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'ask-resident', fields: { resident: 'r', instruction: 'do', autonomyCap: '0', budgetCap: 'x' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'mcp-call', fields: { server: 's', tool: 't', args: '' } }] })?.actions[0]).toEqual({ kind: 'mcp-call', server: 's', tool: 't', args: {} })
    expect(compile({ actions: [{ kind: 'mcp-call', fields: { server: 's', tool: 't', args: '{"a":[1,{"b":true}],"c":null}' } }] })?.actions[0]).toMatchObject({ args: { a: [1, { b: true }], c: null } })
    expect(compile({ actions: [{ kind: 'mcp-call', fields: { server: 's', tool: 't', args: '[' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'mcp-call', fields: { server: 's', tool: 't', args: '[]' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'mcp-call', fields: { server: 's', tool: 't', args: 'null' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'mcp-call', fields: { server: 's', tool: 't', args: '"x"' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'mcp-call', fields: { server: 's', tool: 't', args: '1' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'mcp-call', fields: { server: '', tool: 't', args: '' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'mcp-call', fields: { server: 's', tool: 't', args: 'x'.repeat(41) } }] })).toBeUndefined()
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      const body = method === 'GET' ? {} : { body: 'payload' }
      expect(compile({ actions: [{ kind: 'http', fields: { method, url: 'https://example.test', ...body } }] })?.actions[0]).toMatchObject({ method })
    }
    expect(compile({ actions: [{ kind: 'http', fields: { method: 'GET', url: 'https://example.test', body: '' } }] })?.actions[0]).toEqual({ kind: 'http', method: 'GET', url: 'https://example.test' })
    expect(compile({ actions: [{ kind: 'http', fields: { method: 'TRACE', url: 'https://example.test' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'http', fields: { method: 'GET', url: '' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'http', fields: { method: 'GET', url: 'https://example.test', body: 'x'.repeat(41) } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'a2a-call', fields: { peer: 'p', text: 'hi', actor: 'a', taskId: ' ', contextId: 'c' } }] })?.actions[0]).toEqual({ kind: 'a2a-call', peer: 'p', text: 'hi', actor: 'a', contextId: 'c' })
    expect(compile({ actions: [{ kind: 'a2a-call', fields: { peer: 'p', text: 'hi', actor: 'a', taskId: 't' } }] })?.actions[0]).toMatchObject({ taskId: 't' })
    expect(compile({ actions: [{ kind: 'a2a-call', fields: { peer: '', text: 'hi', actor: 'a' } }] })).toBeUndefined()
    expect(compile({ actions: [{ kind: 'a2a-call', fields: { peer: 'p', text: 'hi', actor: 'a' } }] })?.actions[0]).toEqual({ kind: 'a2a-call', peer: 'p', text: 'hi', actor: 'a' })
    expect(compile({ actions: [{ kind: 'a2a-call', fields: { peer: 'p', text: 'hi', actor: 'a', taskId: 't', contextId: 'x'.repeat(201) } }] })).toBeUndefined()
  })

  it('rejects JSON values the text cannot express and rethrows a non-syntax parse failure', () => {
    expect(argumentRecord({ a: 1, b: 'x', c: true, d: null, e: [{ f: false }] })).toEqual({ a: 1, b: 'x', c: true, d: null, e: [{ f: false }] })
    expect(argumentRecord(null)).toBeUndefined()
    expect(argumentRecord([])).toBeUndefined()
    expect(argumentRecord({ bad: Number.NaN })).toBeUndefined()
    expect(argumentRecord({ bad: undefined })).toBeUndefined()
    expect(argumentRecord({ bad: () => undefined })).toBeUndefined()
    expect(argumentRecord({ bad: [Number.POSITIVE_INFINITY] })).toBeUndefined()
    const parse = JSON.parse
    JSON.parse = () => { throw new TypeError('boom') }
    try {
      expect(() => compile({ actions: [{ kind: 'mcp-call', fields: { server: 's', tool: 't', args: '{}' } }] })).toThrow(TypeError)
    } finally {
      JSON.parse = parse
    }
  })
})

describe('schedule triggers and overlap', () => {
  it('compiles interval, weekly, and cron timing and rejects bad values', () => {
    const at = (triggerFields: Record<string, string>) => compile({ triggerKind: 'schedule', triggerFields })?.trigger
    expect(at({ mode: 'weekly', days: '1,2', time: '7:05' })).toEqual({
      kind: 'schedule', weekly: { days: [1, 2], minute: 425 }, utcOffsetMinutes: 0,
    })
    expect(at({ mode: 'cron', cron: '0 9 * * 1-5', utcOffsetMinutes: '-300' })).toEqual({
      kind: 'schedule', cron: '0 9 * * 1-5', utcOffsetMinutes: -300,
    })
    expect(at({ mode: 'weekly', days: '1', time: '25:00' })).toBeUndefined()
    expect(at({ mode: 'weekly', days: '', time: '09:00' })).toBeUndefined()
    expect(at({ mode: 'weekly', days: '1', time: '09:00', utcOffsetMinutes: 'x' })).toBeUndefined()
    expect(at({ mode: 'cron', cron: '99 * * * *' })).toBeUndefined()
    expect(at({ mode: 'cron', cron: '' })).toBeUndefined()
    expect(at({ mode: 'daily' })).toBeUndefined()
    expect(at({ mode: 'weekly', days: '1' })).toBeUndefined()
    expect(at({ mode: 'weekly', time: '09:00' })).toBeUndefined()
  })

  it('accepts only the four overlap policies and round-trips through parseDraft', () => {
    expect(compile({ overlap: 'queue' })?.overlap).toBe('queue')
    expect(compile({ overlap: '' })).not.toHaveProperty('overlap')
    expect(compile({ overlap: 'later' })).toBeUndefined()
    expect(parseDraft(draft({ overlap: 'cancel' }))?.overlap).toBe('cancel')
  })
})
