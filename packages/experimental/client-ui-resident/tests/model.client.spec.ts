/** Pure resident profile model. */
import { describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { ACTION_CLASSES as RESIDENT_CLASSES } from '@moonweaveai/dsh-experimental-resident/types'
import { AUTONOMY_CAPS as RESIDENT_CAPS } from '@moonweaveai/dsh-experimental-resident/src/charter-types.ts'
import {
  ACTION_CLASSES, AUTONOMY_CAPS, capOf, draftPatch, failureMessage, formatTime, initialDraft, levelChoices, levelOf, matrixRows,
  validReason,
} from '../src/profile/model.ts'
import { autonomy, profile } from './support.client.ts'

describe('autonomy caps', () => {
  it('equal the policy constants of the resident package', () => {
    expect(ACTION_CLASSES).toEqual(RESIDENT_CLASSES)
    expect(AUTONOMY_CAPS).toEqual(RESIDENT_CAPS)
  })

  it('cap uncapped categories at L4 and offer only grantable levels', () => {
    expect(capOf('read')).toBe(4)
    expect(capOf('workforce')).toBe(1)
    expect(levelChoices('read')).toEqual([0, 1, 2, 3, 4])
    expect(levelChoices('spend')).toEqual([0, 1, 2])
    expect(levelChoices('workforce')).toEqual([0, 1])
  })

  it('lists one row per category with its level and cap', () => {
    const rows = matrixRows(autonomy())
    expect(rows).toHaveLength(9)
    expect(rows.find(row => row.action === 'external-send')).toEqual({ action: 'external-send', level: 2, cap: 2 })
    expect(rows.find(row => row.action === 'read')).toEqual({ action: 'read', level: 3, cap: undefined })
  })
})

describe('charter draft patch', () => {
  const base = profile()

  it('is null when nothing changed, ignoring surrounding whitespace and blank lines', () => {
    expect(draftPatch(base, initialDraft(base))).toBeNull()
    expect(draftPatch(base, { ...initialDraft(base), purpose: '  Summarize weekly metrics ', accountabilities: 'Weekly report\n\n Metric alerts ' })).toBeNull()
  })

  it('holds only the changed fields', () => {
    const form = initialDraft(base)
    expect(draftPatch(base, { ...form, purpose: 'New purpose' })).toEqual({ purpose: 'New purpose' })
    expect(draftPatch(base, { ...form, accountabilities: 'One' })).toEqual({ accountabilities: ['One'] })
    expect(draftPatch(base, { ...form, presetId: 'alternate' })).toEqual({ presetId: 'alternate' })
    const lowered = { ...autonomy(), read: 1 as const }
    expect(draftPatch(base, { ...form, autonomy: lowered })).toEqual({ autonomy: lowered })
  })

  it('reads a level selector value', () => {
    expect(levelOf('2')).toBe(2)
  })
})

describe('reasons and failures', () => {
  it('accepts a non-blank reason of at most 500 characters', () => {
    expect(validReason('  ')).toBe(false)
    expect(validReason('x'.repeat(501))).toBe(false)
    expect(validReason('x'.repeat(500))).toBe(true)
  })

  it('maps controller failures to message keys', () => {
    expect(failureMessage(new RemoteError('resident-profile/not-found', 'm', { residentId: 'r' }))).toEqual({ key: 'error.notFound' })
    expect(failureMessage(new RemoteError('resident-profile/forbidden', 'm', { reason: 'r' }))).toEqual({ key: 'error.forbidden' })
    expect(failureMessage(new RemoteError('resident-profile/revision-conflict', 'm', { residentId: 'r', expectedRevision: 1, currentRevision: 5 })))
      .toEqual({ key: 'error.conflict', params: { revision: 5 } })
    expect(failureMessage(new RemoteError('gateway/bad-request', 'too long', {}))).toEqual({ key: 'error.badRequest', params: { message: 'too long' } })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(failureMessage(new RemoteError('gateway/internal', 'm', {}))).toEqual({ key: 'error.unmapped', params: { code: 'gateway/internal' } })
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('gateway/internal'), expect.anything())
    logged.mockRestore()
  })

  it('formats an instant with the runtime locale', () => {
    expect(formatTime(0)).toBe(new Date(0).toLocaleString())
  })
})
