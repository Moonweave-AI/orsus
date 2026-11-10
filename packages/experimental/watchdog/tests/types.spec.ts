/**
 * Tests for watchdog types and branded constructors.
 */

import { describe, expect, it } from 'vitest'
import { WatchdogIncidentId } from '../src/types.ts'

describe('Watchdog Types', () => {
  it('brands incident id strings', () => {
    const id = WatchdogIncidentId('inc-123')
    expect(id).toBe('inc-123')
  })
})
