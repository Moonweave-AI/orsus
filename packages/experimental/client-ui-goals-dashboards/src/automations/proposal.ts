/** Read the review payload from a completed rule-creator reply. */

import { parseDraft } from './compile.ts'
import type { EditorDraft } from './types.ts'
import { ACTION_FIELDS, ACTION_KINDS, CONDITION_FIELDS, CONDITION_KINDS, TRIGGER_FIELDS, TRIGGER_KINDS, fieldsFor, knownKind } from './vocabulary.ts'

const MAX_PROPOSAL_CODE_UNITS = 65_536

/**
 * Read one fenced payload. Scope and all authority fields are selected independently by the human reviewer.
 * @param text - the recorded assistant reply.
 * @returns a reviewable draft without a scope, or undefined for malformed or ambiguous payloads.
 */
export function readRuleProposal(text: string): EditorDraft | undefined {
  const matches = [...text.matchAll(/^```automation-rule[\t ]*\r?\n([\s\S]*?)\r?\n```[\t ]*$/gm)]
  const payload = matches[0]?.[1]
  if (matches.length !== 1 || payload === undefined || payload.length > MAX_PROPOSAL_CODE_UNITS) return undefined
  let value: unknown
  try {
    value = JSON.parse(payload)
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const draft = parseDraft({ ...value, scopePage: '', enabled: false, approveExternal: false, conditionsLocked: false })
  if (draft === undefined || draft.triggerKind === 'schedule' || !knownKind(TRIGGER_KINDS, draft.triggerKind)
    || !fieldsAllowed(TRIGGER_FIELDS, draft.triggerKind, draft.triggerFields)
    || draft.conditions.some(row => !knownKind(CONDITION_KINDS, row.kind) || !fieldsAllowed(CONDITION_FIELDS, row.kind, row.fields))
    || draft.actions.some(row => !knownKind(ACTION_KINDS, row.kind) || !fieldsAllowed(ACTION_FIELDS, row.kind, row.fields))) {
    return undefined
  }
  return draft
}

function fieldsAllowed(table: typeof TRIGGER_FIELDS, kind: string, fields: EditorDraft['triggerFields']): boolean {
  const keys = fieldsFor(table, kind).map(field => field.key)
  return Object.keys(fields).every(key => keys.includes(key))
}
