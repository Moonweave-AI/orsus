/** The automation editor's routes are on the Space proof allowlist, and a sibling method is not. */
import { describe, expect, it } from 'vitest'
import { automationPageEndpoints } from '../src/automation-endpoints.ts'
import { spacePeerUnaryEndpoints } from '../src/protocol.ts'

describe('automation editor peer allowlist', () => {
  it('lists each editor method and leaves a sibling method off the proof', () => {
    expect(automationPageEndpoints).toEqual([
      'automationsPage/list',
      'automationsPage/listRevisions',
      'automationsPage/restoreRevision',
      'automationsPage/save',
      'automationsPage/deleteRule',
      'automationsPage/disable',
      'automationsPage/test',
      'automationsPage/history',
      'automationsPage/previewRunNow',
      'automationsPage/runNow',
    ])
    for (const endpoint of automationPageEndpoints) expect(spacePeerUnaryEndpoints).toContain(endpoint)
    expect(spacePeerUnaryEndpoints).not.toContain('automationsPage/ingest')
  })
})
