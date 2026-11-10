/**
 * Tests for watchdog schemas and storage domain specification.
 */

import { describe, expect, it } from 'vitest'
import { WatchdogIncidentId } from '../src/types.ts'
import { autonomyCapSchema, frozenThreadSchema, watchdogDomainSpec, watchdogIncidentSchema } from '../src/schema.ts'

describe('Watchdog Schemas', () => {
  it('validates correct watchdog incident records', () => {
    const raw = {
      id: 'inc-999',
      rule: 'loop-repeat-threshold',
      evidence: { count: 4, tool: 'bash' },
      action: 'cancel-turn',
      target: 'session-xyz',
      createdAt: 1700000000000,
    }

    const parsed = watchdogIncidentSchema.parse(raw)
    expect(parsed.id).toBe(WatchdogIncidentId('inc-999'))
    expect(parsed.rule).toBe('loop-repeat-threshold')
    expect(parsed.action).toBe('cancel-turn')
    expect(parsed.target).toBe('session-xyz')
    expect(parsed.createdAt).toBe(1700000000000)
  })

  it('rejects invalid watchdog incident records', () => {
    expect(() => watchdogIncidentSchema.parse({})).toThrow()
    expect(() => watchdogIncidentSchema.parse({
      id: '',
      rule: '',
      evidence: {},
      action: '',
      createdAt: -1,
    })).toThrow()
  })

  it('defines the watchdog_incident storage domain specification', () => {
    expect(watchdogDomainSpec.name).toBe('watchdog_incident')
    expect(watchdogDomainSpec.version).toBe(1)
    expect(Object.keys(watchdogDomainSpec.tables)).toEqual(['watchdog_incidents', 'frozen_threads', 'autonomy_caps'])
  })

  it('validates remediation state records', () => {
    expect(frozenThreadSchema.parse({ threadId: 't', reason: 'loop', frozenAt: 1 })).toEqual({ threadId: 't', reason: 'loop', frozenAt: 1 })
    expect(() => frozenThreadSchema.parse({ threadId: '', reason: '', frozenAt: 1 })).toThrow()
    expect(autonomyCapSchema.parse({ residentId: 'r', level: 1, reason: 'sends', loweredAt: 2 }).residentId).toBe('r')
    expect(() => autonomyCapSchema.parse({ residentId: 'r', level: 2, reason: '', loweredAt: 2 })).toThrow()
  })
})
