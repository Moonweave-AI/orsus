import { describe, expect, it } from 'vitest'
import { DutyId } from '../src/index.ts'
import { autonomyIssues, changedFields, protectedAmong } from '../src/charter-policy.ts'
import { AUTONOMY_CAPS, CHARTER_FIELDS, PROTECTED_FIELDS } from '../src/charter-types.ts'
import { charterDraft } from './harness.ts'

describe('changedFields', () => {
  it('lists only the fields whose value differs, in declaration order', () => {
    const base = charterDraft()
    expect(changedFields(base, structuredClone(base))).toEqual([])
    const next = charterDraft({
      purpose: 'Other',
      escalation: [],
      autonomy: { ...base.autonomy, 'read': 4 },
    })
    expect(changedFields(base, next)).toEqual(['purpose', 'autonomy', 'escalation'])
  })

  it('knows every charter field', () => {
    expect(new Set(CHARTER_FIELDS)).toEqual(new Set(Object.keys(charterDraft({
      capabilities: { model: 'test/model', systemPrompt: 'Use evidence.', skills: [], mcpServers: [], plugins: [] },
      environment: { mode: 'own' },
      heartbeat: { checklist: ['Check the calendar'] },
      harnessId: 'orsus',
    }))))
  })
})

describe('protectedAmong', () => {
  it('keeps the protected fields among the changed ones', () => {
    expect(protectedAmong(['purpose', 'budget', 'duties', 'scopes'])).toEqual(['budget', 'scopes'])
    expect(protectedAmong(['purpose'])).toEqual([])
    expect(protectedAmong(['environment', 'heartbeat', 'kpis'])).toEqual(['environment', 'heartbeat'])
    expect([...PROTECTED_FIELDS]).toEqual(['autonomy', 'budget', 'scopes', 'escalation', 'capabilities', 'environment', 'heartbeat'])
  })
})

describe('autonomyIssues', () => {
  const at = (overrides: Partial<ReturnType<typeof charterDraft>['autonomy']>): ReturnType<typeof charterDraft> => {
    const draft = charterDraft()
    return { ...draft, autonomy: { ...draft.autonomy, ...overrides } }
  }

  it('accepts levels at the caps and L4 for full-access classes', () => {
    expect(autonomyIssues(at({ 'external-send': 4, 'merge-deploy': 4, 'spend': 2, 'workforce': 4, 'read': 4 }))).toEqual([])
  })

  it.each([
    ['spend', 3],
  ] as const)('rejects %s above its cap', (action, level) => {
    const cap = AUTONOMY_CAPS[action]
    expect(autonomyIssues(at({ [action]: level }))).toEqual([{
      kind: 'autonomy-cap',
      path: `autonomy.${action}`,
      message: `level ${level} exceeds the cap L${cap} for '${action}'; lower it to L${cap} or below`,
    }])
  })

  it('rejects a duty above the highest level the charter grants and accepts one at it', () => {
    const base = charterDraft()
    const lowered = {
      ...base.autonomy,
      'read': 1 as const,
      'write-domain': 1 as const,
      'task': 1 as const,
      'message-agent': 1 as const,
      'message-human': 1 as const,
      'external-send': 1 as const,
    }
    const duty = base.duties[0]!
    const accepted = { ...base, autonomy: lowered, duties: [{ ...duty, autonomy: 1 as const }] }
    expect(autonomyIssues(accepted)).toEqual([])
    const refused = { ...accepted, duties: [{ ...duty, id: DutyId('a'), autonomy: 1 as const }, { ...duty, id: DutyId('b'), autonomy: 2 as const }] }
    expect(autonomyIssues(refused)).toEqual([{
      kind: 'duty-autonomy',
      path: 'duties.1.autonomy',
      message: 'duty \'b\' has level 2, above the highest level 1 the charter grants',
    }])
  })
})
