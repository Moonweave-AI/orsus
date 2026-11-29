/** Pure edits of an automation draft. Unknown kinds leave the draft unchanged. */

import { NUMBER_VALUE, TRIGGER_KINDS, knownKind } from './vocabulary.ts'
import type { EditorDraft, RowDraft } from './types.ts'

const ACTION_DEFAULTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'set-property': { propertyId: '', value: '' },
  move: { parentId: '' },
  'create-record': { title: '', recordKind: 'content', parentId: '' },
  assign: { agentId: '' },
  notify: { to: '', text: '' },
  'ask-resident': { resident: '', instruction: '', autonomyCap: '0', budgetCap: '0' },
  'mcp-call': { server: '', tool: '', args: '' },
  http: { method: 'GET', url: '', body: '' },
  'a2a-call': { peer: '', text: '', actor: '', taskId: '', contextId: '' },
}

const CONDITION_DEFAULTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  property: { propertyId: '', op: 'eq', value: '' },
  member: { field: 'assignee', members: '' },
  label: { mode: 'any', labels: '' },
  'time-window': { days: '1', fromMinute: '540', toMinute: '1020', utcOffsetMinutes: '0' },
}

/**
 * A blank rule the caller can save after filling the required fields.
 * @param scopePage - initial scope page, or an empty string when none is writable.
 * @returns a disabled rule with one property action.
 */
export function blankDraft(scopePage: string): EditorDraft {
  return {
    name: '', scopePage, enabled: false, approveExternal: false, triggerKind: 'record.created', triggerFields: {},
    combiner: 'all', conditions: [], actions: [{ kind: 'set-property', fields: { propertyId: '', value: '' } }],
    conditionsLocked: false,
  }
}

/**
 * Replace the rule name.
 * @param draft - current form.
 * @param name - next name.
 * @returns the next form.
 */
export function editName(draft: EditorDraft, name: string): EditorDraft {
  return { ...draft, name }
}

/**
 * Replace the scope page of a new rule.
 * @param draft - current form.
 * @param scopePage - next page id.
 * @returns the next form.
 */
export function editScope(draft: EditorDraft, scopePage: string): EditorDraft {
  return { ...draft, scopePage }
}

/**
 * Bind the rule to a team or channel, or remove the binding.
 * @param draft - current form.
 * @param binding - next binding, or undefined for none.
 * @returns the next form.
 */
export function editBinding(draft: EditorDraft, binding: EditorDraft['binding']): EditorDraft {
  const { binding: _previous, ...rest } = draft
  return binding === undefined ? rest : { ...rest, binding }
}

/**
 * Set whether the rule is enabled.
 * @param draft - current form.
 * @param enabled - next value.
 * @returns the next form.
 */
export function editEnabled(draft: EditorDraft, enabled: boolean): EditorDraft {
  return { ...draft, enabled }
}

/**
 * Set whether this save approves external actions.
 * @param draft - current form.
 * @param approveExternal - next value.
 * @returns the next form.
 */
export function editApproval(draft: EditorDraft, approveExternal: boolean): EditorDraft {
  return { ...draft, approveExternal }
}

/**
 * Change the trigger kind and clear its parameters.
 * @param draft - current form.
 * @param kind - next kind.
 * @returns the same form when the kind is unknown.
 */
export function editTriggerKind(draft: EditorDraft, kind: string): EditorDraft {
  if (!knownKind(TRIGGER_KINDS, kind)) return draft
  return { ...draft, triggerKind: kind, triggerFields: kind === 'schedule' ? { mode: 'interval' } : {} }
}

/**
 * Set the overlap policy.
 * @param draft - current form.
 * @param overlap - policy id, or an empty string for the engine default.
 * @returns the next form.
 */
export function editOverlap(draft: EditorDraft, overlap: string): EditorDraft {
  const { overlap: _previous, ...rest } = draft
  return overlap === '' ? rest : { ...rest, overlap }
}

/**
 * Set one trigger parameter.
 * @param draft - current form.
 * @param key - field name.
 * @param value - field value.
 * @returns the next form.
 */
export function editTriggerField(draft: EditorDraft, key: string, value: string): EditorDraft {
  return { ...draft, triggerFields: { ...draft.triggerFields, [key]: value } }
}

/**
 * Change how condition rows combine.
 * @param draft - current form.
 * @param combiner - `all` or `any`.
 * @returns the same form when the combiner is unknown.
 */
export function editCombiner(draft: EditorDraft, combiner: string): EditorDraft {
  if (combiner !== 'all' && combiner !== 'any') return draft
  return { ...draft, combiner }
}

/**
 * Append a property condition.
 * @param draft - current form.
 * @returns the next form, or the same form when conditions are locked.
 */
export function addCondition(draft: EditorDraft): EditorDraft {
  if (draft.conditionsLocked) return draft
  return { ...draft, conditions: [...draft.conditions, { kind: 'property', fields: { ...CONDITION_DEFAULTS.property } }] }
}

/**
 * Remove one condition row.
 * @param draft - current form.
 * @param index - row index.
 * @returns the same form when the index is outside the list or conditions are locked.
 */
export function removeCondition(draft: EditorDraft, index: number): EditorDraft {
  if (draft.conditionsLocked || draft.conditions[index] === undefined) return draft
  return { ...draft, conditions: draft.conditions.filter((_, at) => at !== index) }
}

/**
 * Change a condition row's kind and reset its fields.
 * @param draft - current form.
 * @param index - row index.
 * @param kind - next kind.
 * @returns the same form when the row or kind is unknown, or conditions are locked.
 */
export function editConditionKind(draft: EditorDraft, index: number, kind: string): EditorDraft {
  if (draft.conditionsLocked || draft.conditions[index] === undefined) return draft
  const fields = CONDITION_DEFAULTS[kind]
  if (fields === undefined) return draft
  return { ...draft, conditions: replace(draft.conditions, index, { kind, fields: { ...fields } }) }
}

/**
 * Set one condition field.
 * @param draft - current form.
 * @param index - row index.
 * @param key - field name.
 * @param value - field value.
 * @returns the same form when the row is missing or conditions are locked. Typing a value that is not a canonical
 * number into a numeric row makes the value text.
 */
export function editConditionField(draft: EditorDraft, index: number, key: string, value: string): EditorDraft {
  const row = draft.conditions[index]
  if (draft.conditionsLocked || row === undefined) return draft
  const { valueType, ...rest } = row.fields
  const numeric = key !== 'value' || String(Number(value)) === value
  const kept = valueType === NUMBER_VALUE && numeric ? { valueType } : {}
  return { ...draft, conditions: replace(draft.conditions, index, { ...row, fields: { ...rest, ...kept, [key]: value } }) }
}

/**
 * Replace a locked condition tree with an empty editable group.
 * @param draft - current form.
 * @returns an unlocked form.
 */
export function unlockConditions(draft: EditorDraft): EditorDraft {
  return { ...draft, conditionsLocked: false, conditions: [] }
}

/**
 * Append an action row.
 * @param draft - current form.
 * @returns the next form.
 */
export function addAction(draft: EditorDraft): EditorDraft {
  return { ...draft, actions: [...draft.actions, { kind: 'set-property', fields: { ...ACTION_DEFAULTS['set-property'] } }] }
}

/**
 * Remove one action row.
 * @param draft - current form.
 * @param index - row index.
 * @returns the same form when the index is outside the list.
 */
export function removeAction(draft: EditorDraft, index: number): EditorDraft {
  if (draft.actions[index] === undefined) return draft
  return { ...draft, actions: draft.actions.filter((_, at) => at !== index) }
}

/**
 * Change an action row's kind and reset its fields.
 * @param draft - current form.
 * @param index - row index.
 * @param kind - next kind.
 * @returns the same form when the row or kind is unknown.
 */
export function editActionKind(draft: EditorDraft, index: number, kind: string): EditorDraft {
  if (draft.actions[index] === undefined) return draft
  const fields = ACTION_DEFAULTS[kind]
  if (fields === undefined) return draft
  return { ...draft, actions: replace(draft.actions, index, { kind, fields: { ...fields } }) }
}

/**
 * Set one action field.
 * @param draft - current form.
 * @param index - row index.
 * @param key - field name.
 * @param value - field value.
 * @returns the same form when the row is missing.
 */
export function editActionField(draft: EditorDraft, index: number, key: string, value: string): EditorDraft {
  const row = draft.actions[index]
  if (row === undefined) return draft
  return { ...draft, actions: replace(draft.actions, index, { ...row, fields: { ...row.fields, [key]: value } }) }
}

function replace(rows: readonly RowDraft[], index: number, row: RowDraft): readonly RowDraft[] {
  return rows.map((current, at) => at === index ? row : current)
}
