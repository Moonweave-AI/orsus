// @vitest-environment jsdom
/** The browser half registers its dictionaries, the copied-text form, and the fence renderer for its languages. */
import { expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { apply } from '../src/client/index.ts'

it('registers one renderer per fence language and writes their blocks as text', () => {
  const register = vi.fn()
  const provide = vi.fn()
  const locale = vi.fn()
  apply({
    effect: (run: () => unknown) => run(),
    locale: { register: locale },
    provide,
    slots: { inject: (_: string, run: () => unknown) => run(), register },
  } as never as Context)
  expect(locale).toHaveBeenCalledOnce()
  expect(register.mock.calls.map(call => (call[0] as { key: string }).key)).toEqual(['openui', 'openui-lang'])
  const [name, service] = provide.mock.calls[0] as [string, { readable(lang: string, code: string): string | undefined }]
  expect(name).toBe('chatFenceText')
  expect(service.readable('openui', 'root = Stack([Heading("Hi")])')).toBe('Hi')
  expect(service.readable('ts', 'root = Stack([Heading("Hi")])')).toBeUndefined()
})
