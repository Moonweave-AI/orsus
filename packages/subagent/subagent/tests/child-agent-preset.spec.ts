/** Regression tests verifying delegated children preserve all canonical permission presets. */

import { describe, expect, it } from 'vitest'
import type { Agent } from '@moonweaveai/orsus-agent'
import { captureDelegatedPolicyOverrides } from '../src/child-agent.ts'

function fakeParent(preset: string | undefined): Agent {
  const ctx = {
    get: (name: string) => {
      if (name === 'permissionPresets') return { current: () => preset }
      if (name === 'approval') return { effectivePolicy: () => 'auto' as const }
      if (name === 'sandboxPolicy') return { overrideOf: () => undefined }
      return undefined
    },
  }
  const agent: Pick<Agent, 'ctx' | 'session'> = { ctx: ctx as Agent['ctx'], session: {} as Agent['session'] }
  return agent as Agent
}

describe('captureDelegatedPolicyOverrides', () => {
  it.each(['read-only', 'workspace-write', 'auto', 'danger-full-access'] as const)(
    'preserves canonical preset %s for delegated children',
    (preset) => {
      expect(captureDelegatedPolicyOverrides(fakeParent(preset)).permissionPreset).toBe(preset)
    },
  )

  it('drops custom or unknown presets to undefined', () => {
    expect(captureDelegatedPolicyOverrides(fakeParent('custom')).permissionPreset).toBeUndefined()
    expect(captureDelegatedPolicyOverrides(fakeParent(undefined)).permissionPreset).toBeUndefined()
  })
})
