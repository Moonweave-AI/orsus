import { expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { failureText } from '../src/messages/failure.ts'
import { en } from '../src/messages/locales.ts'

const t = makeTranslate(en)
const text = (status: 'unavailable' | 'refused', key: string, params?: Record<string, string>): string =>
  failureText(t, { ok: false, status, reason: { key, ...(params === undefined ? {} : { params }) } } as never)

it('names what the Host reported, and speaks of the connection only when the Host was not reached', () => {
  expect(text('unavailable', 'workspace.unavailable', { hostError: 'disk is full' })).toBe('That failed: disk is full. Try again.')
  expect(text('unavailable', 'workspace.unavailable', { code: 'gateway/internal' })).toBe(en.cannotReachTheWorkspaceTry)
  expect(text('unavailable', 'workspace.unavailable', { code: 'gateway/internal', resultUnknown: 'true' })).toBe(en['err.resultUnknown'])
})

it('explains why a round could not be continued', () => {
  expect(text('refused', 'round.superseded')).toBe(en['err.roundSuperseded'])
  expect(text('refused', 'round.nothing-to-continue')).toBe(en['err.nothingToContinue'])
})
