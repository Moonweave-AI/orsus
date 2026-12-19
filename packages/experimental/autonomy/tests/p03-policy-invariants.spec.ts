/** Unit assertions locking P03 unified never classes, mandatory human classes, and risk-policy ordering. */

import { describe, expect, it } from 'vitest'
import {
  MANDATORY_HUMAN_CLASSES,
  STAGE2_SENSITIVE_CLASSES,
  UNIFIED_NEVER_CLASSES,
  isMandatoryHumanClass,
} from '../src/action-classes.ts'
import { RiskPolicyEvaluator } from '../src/risk-policy.ts'
import { SessionId } from '@moonweaveai/orsus-session'

describe('P03 unified policy registries', () => {
  it('defines exactly 15 unique unified never classes after deduplicating payment', () => {
    expect(UNIFIED_NEVER_CLASSES).toHaveLength(15)
    expect(new Set(UNIFIED_NEVER_CLASSES).size).toBe(15)
    expect(UNIFIED_NEVER_CLASSES).toContain('payment')
    expect(UNIFIED_NEVER_CLASSES).toContain('delete-root')
    expect(UNIFIED_NEVER_CLASSES).toContain('NEVER_PASSWORD_MANAGER')
    expect(UNIFIED_NEVER_CLASSES).toContain('NEVER_CAPTCHA')
    expect(UNIFIED_NEVER_CLASSES).toContain('NEVER_GUARD_SETTINGS')
  })

  it('requires mandatory human confirmation for all 9 sensitive classes even in full mode', async () => {
    expect(MANDATORY_HUMAN_CLASSES).toEqual(STAGE2_SENSITIVE_CLASSES)
    expect(MANDATORY_HUMAN_CLASSES).toHaveLength(9)
    for (const cls of MANDATORY_HUMAN_CLASSES) {
      expect(isMandatoryHumanClass(cls)).toBe(true)
    }
    expect(isMandatoryHumanClass('read')).toBe(false)
    expect(isMandatoryHumanClass(undefined)).toBe(false)

    const evaluator = new RiskPolicyEvaluator()
    for (const cls of MANDATORY_HUMAN_CLASSES) {
      const decision = await evaluator.evaluate({
        sessionId: SessionId('p03-full-check'),
        mode: 'full',
        input: {
          toolName: `probe_${cls}`,
          arguments: {},
          writeRoots: ['/work'],
          actionClass: cls,
          stage2PolicyKind: 'sensitive',
        },
      })
      expect(decision.action).toBe('ask')
      expect(decision.rule).toBe(`mandatory-human:${cls}`)
    }
  })
})
