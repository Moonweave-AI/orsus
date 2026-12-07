/** Unit tests for scripts/verify-workspace-contracts.ts proving both acceptance and rejection paths. */

import { describe, expect, it } from 'vitest'
import { checkKindRegistrationsSource, checkToolsSource } from './verify-workspace-contracts.ts'

describe('verify-workspace-contracts', () => {
  it('rejects procedural action-patching ladders and legacy sanitizers in tools.ts', () => {
    const bad = `
      const DOC_ACTION_ALIASES = { updateDoc: 'writeDoc' }
      function sanitizeActionInput(input: unknown, action: string) {
        if (action === 'updateTask') return { patch: input }
      }
    `
    const violations = checkToolsSource(bad, 'tools.ts')
    expect(violations.length).toBeGreaterThanOrEqual(2)
    expect(violations.every(v => v.rule === 'no-procedural-action-ladder')).toBe(true)

    expect(checkToolsSource('export function createWorkspaceTools() { return [] }', 'tools.ts')).toEqual([])
  })

  it('rejects registerKind() calls without a KindDescriptor summarize() and accepts compliant registrations', () => {
    const bad = `
      workspace.registerKind('widget', {
        list: () => ({ items: [], nextCursor: null }),
        get: () => undefined,
      })
    `
    expect(checkKindRegistrationsSource(bad, 'widget.ts')).toHaveLength(1)

    const good = `
      workspace.registerKind('widget', {
        descriptor: {
          summarize(entity) { return { title: String(entity.name), href: 'cantilune://widget/' + entity.id } },
        },
        list: () => ({ items: [], nextCursor: null }),
        get: () => undefined,
      })
    `
    expect(checkKindRegistrationsSource(good, 'widget.ts')).toEqual([])
  })
})
