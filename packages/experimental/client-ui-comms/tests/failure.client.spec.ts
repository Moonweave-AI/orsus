import { expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { failureText } from '../src/messages/failure.ts'
import { en } from '../src/messages/locales.ts'

const t = makeTranslate(en)
const text = (status: 'unavailable' | 'refused', key: string, params?: Record<string, string>): string =>
  failureText(t, { ok: false, status, reason: { key, ...(params === undefined ? {} : { params }) } } as never)

it('classifies Host errors into plain sentences without leaking raw error dumps or JSON', () => {
  const genericHost = text('unavailable', 'workspace.unavailable', { hostError: 'disk is full' })
  expect(genericHost).not.toContain('disk is full')
  expect(genericHost).toContain('Try again')
  const contextTooLong = text('unavailable', 'workspace.unavailable', {
    hostError: '400: {"message":"This model\'s maximum context length is 128000, however you requested 140000."}',
  })
  expect(contextTooLong).not.toContain('400:')
  expect(contextTooLong).not.toContain('{')
  expect(contextTooLong.toLowerCase()).toContain('too long')
  expect(text('unavailable', 'workspace.unavailable', { code: 'gateway/internal' })).toBe(en.cannotReachTheWorkspaceTry)
  expect(text('unavailable', 'workspace.unavailable', { code: 'gateway/internal', resultUnknown: 'true' })).toBe(en['err.resultUnknown'])
})

it('explains why a round could not be continued', () => {
  expect(text('refused', 'round.superseded')).toBe(en['err.roundSuperseded'])
  expect(text('refused', 'round.nothing-to-continue')).toBe(en['err.nothingToContinue'])
})
