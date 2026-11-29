/** Operation kinds, autonomy classification, and operation selection of the `canti_*` catalog. */

import { describe, expect, it } from 'vitest'
import { OPERATION_CATALOG, classifyCantiluneCall, selectOperation } from '../src/index.ts'
import { auditedByWrapper } from '../src/catalog.ts'
import { cantiluneToolGroups } from '../src/tool-groups.ts'

describe('operation catalog', () => {
  it('selects an operation by its selector value and falls back to the wildcard row', () => {
    expect(selectOperation('canti_content_organize', { action: 'trash' })).toEqual({
      kind: 'routine', actionClass: 'write-domain', operation: 'canti_content_organize.trash' })
    expect(selectOperation('canti_content_organize', { action: 'file_trash' })).toMatchObject({ kind: 'sensitive', actionClass: 'external-send' })
    expect(selectOperation('canti_team_apply', { action: 'create' })).toMatchObject({ kind: 'sensitive', actionClass: 'workforce' })
    expect(selectOperation('canti_task_transition', { transition: 'ready' })).toMatchObject({ operation: 'canti_task_transition.ready' })
    expect(selectOperation('canti_agent_dispatch', {})).toMatchObject({ kind: 'sensitive', operation: 'canti_agent_dispatch' })
  })

  it('has no row for reads and none for an unlisted selector value without a wildcard', () => {
    expect(selectOperation('canti_task_query', { view: 'list' })).toBeUndefined()
    expect(selectOperation('toString', {})).toBeUndefined()
    expect(selectOperation('canti_team_apply', { action: 'delete' })).toBeUndefined()
    expect(selectOperation('canti_team_apply', {})).toBeUndefined()
  })

  it('classifies every Cantilune tool: reads as read, catalog operations by class, and others not at all', () => {
    for (const tool of Object.values(cantiluneToolGroups).flat()) {
      const found = classifyCantiluneCall({ toolName: tool, input: { action: 'create' } })
      expect(found, tool).toBeDefined()
      if (!Object.hasOwn(OPERATION_CATALOG, tool)) expect(found, tool).toEqual({ kind: 'class', actionClass: 'read' })
    }
    expect(classifyCantiluneCall({ toolName: 'bash', input: {} })).toBeUndefined()
    expect(classifyCantiluneCall({ toolName: 'canti_team_apply', input: { action: 'create' } })).toEqual({ kind: 'class', actionClass: 'workforce' })
    expect(classifyCantiluneCall({ toolName: 'canti_team_apply', input: 'text' })).toEqual({ kind: 'class', actionClass: 'write-domain' })
    expect(classifyCantiluneCall({ toolName: 'canti_team_apply', input: [] })).toEqual({ kind: 'class', actionClass: 'write-domain' })
  })

  it('refuses a never operation as a scope violation that no autonomy level overrides', () => {
    const catalog = { canti_spend: { selector: 'action', operations: { buy: { kind: 'never', actionClass: 'external-send' } } } } as const
    expect(classifyCantiluneCall({ toolName: 'canti_spend', input: { action: 'buy' } }, catalog)).toMatchObject({
      kind: 'scope-violation', actionClass: 'external-send', reason: 'canti_spend.buy is never allowed to an agent.' })
  })

  it('marks spending, secret values, self-approval, and self-escalation never on every tool that selects an operation', () => {
    const cases = [
      ['canti_space_apply', 'action', 'spend', 'spend'], ['canti_team_apply', 'action', 'set_budget', 'spend'],
      ['canti_team_apply', 'action', 'reveal_secret', 'read'], ['canti_space_apply', 'action', 'read_secret', 'read'],
      ['canti_review_decide', 'decision', 'approve_own', 'task'], ['canti_agent_control', 'action', 'approve_own_request', 'task'],
      ['canti_team_apply', 'action', 'grant_permissions', 'workforce'], ['canti_team_apply', 'action', 'raise_permissions', 'workforce'],
    ] as const
    for (const [tool, selector, value, actionClass] of cases) {
      expect(selectOperation(tool, { [selector]: value }), `${tool}.${value}`).toMatchObject({ kind: 'never', actionClass })
      expect(classifyCantiluneCall({ toolName: tool, input: { [selector]: value } })).toMatchObject({ kind: 'scope-violation', actionClass })
    }
    expect(selectOperation('canti_review_decide', { decision: 'approve' })).toMatchObject({ kind: 'routine' })
  })

  it('leaves the undo row to the service that records it', () => {
    expect(auditedByWrapper('canti_activity_undo')).toBe(false)
    expect(auditedByWrapper('canti_task_apply')).toBe(true)
  })
})
