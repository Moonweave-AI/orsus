/** Projection into engine values, flat drafts, and dry-run events. */
import { describe, expect, it } from 'vitest'
import type { AutomationAction, AutomationRuleView, AutomationTrigger } from '@moonweaveai/dsh-experimental-automations/types'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { evaluateCondition } from '@moonweaveai/dsh-experimental-automations'
import { compileDraft } from '../src/automations/compile.ts'
import { draftFromRule } from '../src/automations/draft-from-rule.ts'
import { engineAction, engineCondition, engineTrigger } from '../src/automations/engine.ts'
import { sampleEvent } from '../src/automations/sample-event.ts'

const limits = { maxActions: 20, maxConditions: 20, maxFieldChars: 500 }
const resident = ResidentId('resident')
const actor = ResidentId('actor')

function rule(patch: Partial<AutomationRuleView>): AutomationRuleView {
  return {
    id: 'rule', scopePage: 'page', authorizer: 'user', name: 'Rule', enabled: true, revision: 2, createdAt: 1, updatedAt: 3,
    trigger: { kind: 'record.created' }, conditions: { kind: 'all', of: [] },
    actions: [{ kind: 'set-property', propertyId: 'status', value: 'done' }], origin: { kind: 'native' }, ...patch,
  } as AutomationRuleView
}

const triggers: readonly AutomationTrigger[] = [
  { kind: 'record.created' },
  { kind: 'record.status.changed', from: 'a', to: 'b' },
  { kind: 'record.status.changed' },
  { kind: 'record.property.changed', propertyId: 'p' },
  { kind: 'record.due', leadMinutes: 5 },
  { kind: 'record.button', propertyId: 'go' },
  { kind: 'comment.created' },
  { kind: 'mention' },
  { kind: 'chat.message', channel: 'c' },
  { kind: 'chat.message' },
  { kind: 'form.submitted', formPageId: 'form' },
  { kind: 'form.submitted' },
  { kind: 'signal', entity: 'ent' },
  { kind: 'signal' },
  { kind: 'webhook', hook: 'h' },
  { kind: 'schedule', everyMinutes: 15 },
]

const actions: readonly AutomationAction[] = [
  { kind: 'set-property', propertyId: 'status', value: 'done' },
  { kind: 'move', parentId: null },
  { kind: 'move', parentId: 'parent' },
  { kind: 'create-record', title: 'T', recordKind: 'task', parentId: 'parent' },
  { kind: 'create-record', title: 'T', recordKind: 'content' },
  { kind: 'assign', agentId: null },
  { kind: 'assign', agentId: 'agent' },
  { kind: 'notify', to: ['a', 'b'], text: 'hi' },
  { kind: 'ask-resident', resident, instruction: 'do', autonomyCap: 2, budgetCap: 1 },
  { kind: 'mcp-call', server: 's', tool: 't', args: { a: [1, { b: true }], c: null } },
  { kind: 'http', method: 'POST', url: 'https://example.test', body: 'payload' },
  { kind: 'http', method: 'GET', url: 'https://example.test' },
  { kind: 'a2a-call', peer: 'p', text: 'hi', actor, taskId: 'task', contextId: 'ctx' },
  { kind: 'a2a-call', peer: 'p', text: 'hi', actor },
]

describe('stored rules become drafts', () => {
  it('flattens leaves and locks a nested group', () => {
    for (const trigger of triggers) expect(draftFromRule(rule({ trigger })).triggerKind).toBe(trigger.kind)
    const flat = draftFromRule(rule({
      conditions: { kind: 'any', of: [
        { kind: 'property', propertyId: 'p', op: 'empty' },
        { kind: 'property', propertyId: 'p', op: 'eq', value: 'open' },
        { kind: 'member', field: 'assignee', in: ['a'] },
        { kind: 'label', mode: 'all', labels: ['x'] },
        { kind: 'time-window', days: [1, 2], fromMinute: 0, toMinute: 60, utcOffsetMinutes: 0 },
      ] },
    }))
    expect(flat.conditionsLocked).toBe(false)
    expect(flat.combiner).toBe('any')
    const leaf = draftFromRule(rule({ conditions: { kind: 'property', propertyId: 'p', op: 'eq', value: 2 } }))
    expect(leaf.conditions[0]?.fields.value).toBe('2')
    expect(compileDraft(leaf, limits)?.conditions.of[0]).toMatchObject({ kind: 'property', op: 'eq', value: 2 })
    const text = draftFromRule(rule({ conditions: { kind: 'property', propertyId: 'p', op: 'neq', value: '02' } }))
    expect(text.conditions[0]?.fields).not.toHaveProperty('valueType')
    expect(compileDraft(text, limits)?.conditions.of[0]).toMatchObject({ value: '02' })
    const demoted = { ...leaf, conditions: [{ kind: 'property', fields: { ...leaf.conditions[0]?.fields, op: 'contains' } }] }
    expect(compileDraft(demoted, limits)?.conditions.of[0]).toMatchObject({ op: 'contains', value: '2' })
    const broken = { ...leaf, conditions: [{ kind: 'property', fields: { ...leaf.conditions[0]?.fields, value: 'x' } }] }
    expect(compileDraft(broken, limits)?.conditions.of[0]).toMatchObject({ op: 'eq', value: 'x' })
    const nested = draftFromRule(rule({ conditions: { kind: 'all', of: [{ kind: 'all', of: [] }] } }))
    expect(nested).toMatchObject({ conditionsLocked: true, conditions: [], approveExternal: false })
    const drafted = draftFromRule(rule({ actions }))
    expect(drafted.actions.map(row => row.kind)).toEqual(actions.map(action => action.kind))
    expect(compileDraft(drafted, limits)).toBeDefined()
  })
})

describe('numeric conditions survive an unrelated save', () => {
  const snapshot = (text: string) => ({
    id: 'r', spaceId: 's', parentId: null, title: 't', status: null, assignee: null, dueAt: null, labels: [],
    creator: null, properties: { p: text },
  })
  const pass = (condition: Parameters<typeof evaluateCondition>[0], text: string) => evaluateCondition(
    condition,
    { record: snapshot(text), event: { id: 'e', kind: 'record.created', actor: 'user', at: 1, trust: 'verified', data: {} } as never, now: 0 },
  )

  it.each([1e-7, -0, 1e21, 123456789012345680000, 5e-324, 1.7976931348623157e308, -1.5e-10, 2, 0.1])(
    'keeps %s numeric through the draft and compilation', (value) => {
      for (const op of ['eq', 'neq'] as const) {
        const stored = { kind: 'property', propertyId: 'p', op, value } as const
        const drafted = { ...draftFromRule(rule({ name: 'Renamed', conditions: stored })), name: 'Other' }
        const compiled = compileDraft(drafted, limits)?.conditions.of[0]
        expect(compiled).toMatchObject({ op })
        expect((compiled as { value: unknown }).value === value).toBe(true)
        for (const text of [String(value), `${String(value)}0`, '02', '0.00000010', '1E21']) {
          expect(pass(engineCondition({ kind: 'all', of: [compiled!] }), text))
            .toBe(pass(engineCondition({ kind: 'all', of: [stored] }), text))
        }
      }
    },
  )

  it('keeps the exponent text the evaluator compares against', () => {
    const stored = { kind: 'property', propertyId: 'p', op: 'eq', value: 1e-7 } as const
    const compiled = compileDraft(draftFromRule(rule({ conditions: stored })), limits)!.conditions
    expect(pass(compiled, '0.00000010')).toBe(true)
    expect(compileDraft(draftFromRule(rule({ conditions: { ...stored, value: '1e-7' } })), limits)!.conditions.of[0])
      .toMatchObject({ value: '1e-7' })
  })

  it('compiles a numeric row whose text is no longer a number as text', () => {
    const drafted = draftFromRule(rule({ conditions: { kind: 'property', propertyId: 'p', op: 'eq', value: 2 } }))
    const row = drafted.conditions[0]!
    const blank = { ...drafted, conditions: [{ ...row, fields: { ...row.fields, value: '' } }] }
    expect(compileDraft(blank, limits)?.conditions.of[0]).toMatchObject({ value: '' })
    const huge = { ...drafted, conditions: [{ ...row, fields: { ...row.fields, value: '1e999' } }] }
    expect(compileDraft(huge, limits)?.conditions.of[0]).toMatchObject({ value: '1e999' })
  })
})

describe('compiled drafts become engine values', () => {
  it('brands resident ids and passes the other values through', () => {
    const drafted = draftFromRule(rule({ actions, trigger: { kind: 'schedule', everyMinutes: 15 } }))
    const compiled = compileDraft(drafted, limits)
    if (compiled === undefined) throw new Error('draft did not compile')
    expect(engineTrigger(compiled.trigger)).toEqual(compiled.trigger)
    expect(engineCondition(compiled.conditions).kind).toBe('all')
    for (const action of compiled.actions) {
      const stored = engineAction(action)
      expect(stored.kind).toBe(action.kind)
    }
    const ask = compiled.actions.find(action => action.kind === 'ask-resident')
    const call = compiled.actions.find(action => action.kind === 'a2a-call')
    if (ask === undefined || call === undefined) throw new Error('missing branded action')
    expect(engineAction(ask)).toMatchObject({ resident })
    expect(engineAction(call)).toMatchObject({ actor })
  })
})

describe('sample events', () => {
  it('fills the fields a trigger match needs and caps the event id', () => {
    for (const trigger of triggers) {
      const event = sampleEvent('rule', trigger, 'page', 'user', 5)
      expect(event).toMatchObject({ kind: trigger.kind, pageId: 'page', actor: 'user', trust: 'verified', at: 5 })
      if (trigger.kind === 'schedule') expect(event.data.rule).toBe('rule')
      if (trigger.kind === 'webhook') expect(event.data.hook).toBe('h')
      if (trigger.kind === 'record.due') expect(event.data.leadMinutes).toBe(5)
      if (trigger.kind === 'record.status.changed' && trigger.from !== undefined) expect(event.data.from).toBe('a')
      if (trigger.kind === 'record.property.changed' || trigger.kind === 'record.button') expect(event.data.propertyId).toBe(trigger.propertyId)
      if (trigger.kind === 'chat.message' && trigger.channel !== undefined) expect(event.data.channel).toBe('c')
      if (trigger.kind === 'form.submitted' && trigger.formPageId !== undefined) expect(event.data.formPageId).toBe('form')
      if (trigger.kind === 'signal' && trigger.entity !== undefined) expect(event.data.entity).toBe('ent')
    }
    expect(sampleEvent('x'.repeat(400), { kind: 'mention' }, 'y'.repeat(200), 'user', 1).id).toHaveLength(500)
  })
})
