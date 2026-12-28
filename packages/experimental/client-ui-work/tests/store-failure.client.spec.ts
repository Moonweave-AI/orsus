import { expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { storeResultError } from '../src/client/projects/model.tsx'

it('distinguishes a Host failure from a lost connection without leaking raw hostError text', () => {
  const t = makeTranslate(en)
  const failed = (params: Record<string, string>) => storeResultError({
    ok: false, status: 'unavailable', reason: { key: 'workspace.unavailable', params }, error: { code: 'gateway/internal', message: 'x' },
  }, t)
  expect(failed({ code: 'gateway/internal', hostError: 'disk is full' })).toBe(en['err.hostFailed'])
  expect(failed({ code: 'gateway/internal', hostError: 'disk is full' })).not.toContain('disk is full')
  expect(failed({ code: 'gateway/internal' })).toBe(en['err.unavailable'])
})
