import { expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { storeResultError } from '../src/client/projects/model.tsx'

it('names what the Host reported, and speaks of the connection only when the Host was not reached', () => {
  const t = makeTranslate(en)
  const failed = (params: Record<string, string>) => storeResultError({
    ok: false, status: 'unavailable', reason: { key: 'workspace.unavailable', params }, error: { code: 'gateway/internal', message: 'x' },
  }, t)
  expect(failed({ code: 'gateway/internal', hostError: 'disk is full' })).toBe('That failed: disk is full. Try again.')
  expect(failed({ code: 'gateway/internal' })).toBe(en['err.unavailable'])
})
