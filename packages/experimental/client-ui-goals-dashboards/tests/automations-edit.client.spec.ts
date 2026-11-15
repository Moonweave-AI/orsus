/** Draft edits leave unknown kinds and locked rows unchanged. */
import { describe, expect, it } from 'vitest'
import {
  addAction, addCondition, blankDraft, editActionField, editActionKind, editApproval, editCombiner, editConditionField,
  editConditionKind, editEnabled, editName, editScope, editTriggerField, editTriggerKind, removeAction, removeCondition,
  unlockConditions,
} from '../src/automations/edit.ts'

const draft = blankDraft('page')

describe('automation draft edits', () => {
  it('starts from a disabled property action and edits the rule fields', () => {
    expect(draft).toMatchObject({ scopePage: 'page', enabled: false, triggerKind: 'record.created', conditionsLocked: false })
    expect(editName(draft, 'N').name).toBe('N')
    expect(editScope(draft, 'other').scopePage).toBe('other')
    expect(editEnabled(draft, true).enabled).toBe(true)
    expect(editApproval(draft, true).approveExternal).toBe(true)
    expect(editTriggerKind(draft, 'webhook')).toMatchObject({ triggerKind: 'webhook', triggerFields: {} })
    expect(editTriggerKind(draft, 'nope')).toBe(draft)
    expect(editTriggerField(draft, 'hook', 'h').triggerFields).toEqual({ hook: 'h' })
    expect(editCombiner(draft, 'any').combiner).toBe('any')
    expect(editCombiner(draft, 'none')).toBe(draft)
  })

  it('adds, retargets, and removes rows, and refuses a locked condition tree', () => {
    const locked = { ...draft, conditionsLocked: true, conditions: [{ kind: 'property', fields: { propertyId: 'p' } }] }
    expect(addCondition(locked)).toBe(locked)
    expect(removeCondition(locked, 0)).toBe(locked)
    expect(editConditionKind(locked, 0, 'label')).toBe(locked)
    expect(editConditionField(locked, 0, 'op', 'eq')).toBe(locked)
    const added = addCondition(draft)
    expect(added.conditions).toHaveLength(1)
    expect(editConditionKind(added, 0, 'member').conditions[0]).toMatchObject({ kind: 'member', fields: { field: 'assignee' } })
    expect(editConditionKind(added, 0, 'nope')).toBe(added)
    expect(editConditionKind(added, 3, 'label')).toBe(added)
    expect(editConditionField(added, 0, 'propertyId', 'p').conditions[0]?.fields.propertyId).toBe('p')
    expect(editConditionField(added, 3, 'propertyId', 'p')).toBe(added)
    const numeric = { ...added, conditions: [{ kind: 'property', fields: { propertyId: 'p', op: 'eq', value: '2', valueType: 'number' } }] }
    expect(editConditionField(numeric, 0, 'value', '5').conditions[0]?.fields.valueType).toBe('number')
    expect(editConditionField(numeric, 0, 'op', 'neq').conditions[0]?.fields.valueType).toBe('number')
    expect(editConditionField(numeric, 0, 'value', '02').conditions[0]?.fields).not.toHaveProperty('valueType')
    expect(editConditionField(numeric, 0, 'value', 'x').conditions[0]?.fields).not.toHaveProperty('valueType')
    expect(removeCondition(added, 0).conditions).toEqual([])
    expect(removeCondition(added, 3)).toBe(added)
    expect(unlockConditions(locked)).toMatchObject({ conditionsLocked: false, conditions: [] })
    const action = editActionKind(draft, 0, 'http')
    expect(action.actions[0]).toMatchObject({ kind: 'http', fields: { method: 'GET' } })
    expect(editActionKind(draft, 0, 'nope')).toBe(draft)
    expect(editActionKind(draft, 3, 'move')).toBe(draft)
    expect(editActionField(action, 0, 'url', 'https://example.test').actions[0]?.fields.url).toBe('https://example.test')
    expect(editActionField(draft, 3, 'url', 'x')).toBe(draft)
    expect(addAction(draft).actions).toHaveLength(2)
    expect(removeAction(draft, 0).actions).toEqual([])
    expect(removeAction(draft, 3)).toBe(draft)
  })
})
