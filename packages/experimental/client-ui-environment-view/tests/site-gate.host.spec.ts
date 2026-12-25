import type { Context } from '@moonweaveai/cordis'
import { expect, it } from 'vitest'
import type { SitePolicyState } from '../src/computer-use-settings.ts'
import { matchesListedSite, registerSiteGate } from '../src/site-gate.ts'

type Gate = (exec: object, next: () => Promise<{ kind: string }>) => Promise<{ kind: string }>

function mount(policy: SitePolicyState) {
  const listeners = new Map<string, (...args: never[]) => unknown>()
  const on = (name: string, listener: (...args: never[]) => unknown): void => { listeners.set(name, listener) }
  registerSiteGate({ on } as never as Context, () => policy)
  const gate = listeners.get('tools/pre-execute') as never as Gate
  const result = listeners.get('tools/result') as never as (exec: object, outcome: { isError: boolean }) => void
  const call = (url: unknown, name = 'browser_navigate') => ({ name, arguments: { url } })
  const decide = async (url: unknown, name?: string, earlier = 'allow') => (await gate(call(url, name), async () => ({ kind: earlier }))).kind
  return { decide, visit: (url: string, isError = false, name?: string) => { result(call(url, name), { isError }) } }
}

it('asks on the first visit to a site and stays quiet after one completes', async () => {
  const gate = mount({ mode: 'ask-new', allowed: ['docs.rs'], blocked: ['bank.example'] })
  expect(await gate.decide('https://github.com/a')).toBe('ask')
  gate.visit('https://github.com/a', true)
  expect(await gate.decide('https://github.com/b')).toBe('ask')
  gate.visit('https://github.com/a')
  expect(await gate.decide('https://github.com/b')).toBe('allow')
  expect(await gate.decide('https://docs.rs/tokio')).toBe('allow')
  expect(await gate.decide('https://bank.example/pay')).toBe('deny')
})

it('refuses unlisted sites in listed-only mode and lets any site through in any mode', async () => {
  const listed = mount({ mode: 'listed-only', allowed: ['*.example.com'], blocked: [] })
  expect(await listed.decide('https://a.example.com')).toBe('allow')
  expect(await listed.decide('https://other.test')).toBe('deny')
  expect(await mount({ mode: 'any', allowed: [], blocked: [] }).decide('https://other.test')).toBe('allow')
})

it('keeps an earlier decision and ignores calls that are not web navigations', async () => {
  const gate = mount({ mode: 'ask-new', allowed: [], blocked: ['x.test'] })
  expect(await gate.decide('https://x.test', 'browser_navigate', 'deny')).toBe('deny')
  expect(await gate.decide('https://y.test', 'browser_navigate', 'ask')).toBe('ask')
  expect(await gate.decide('https://x.test', 'bash')).toBe('allow')
  expect(await gate.decide('file:///etc/passwd')).toBe('allow')
  expect(await gate.decide(7)).toBe('allow')
  expect(await gate.decide('not a url')).toBe('allow')
  gate.visit('about:blank')
  gate.visit('https://y.test', false, 'bash')
  expect(await gate.decide('https://y.test')).toBe('ask')
})

it('matches hosts, ports, wildcards and origins', () => {
  const url = new URL('https://api.example.com:8443/x')
  expect(matchesListedSite(url, 'api.example.com')).toBe(true)
  expect(matchesListedSite(url, 'API.example.com:8443')).toBe(true)
  expect(matchesListedSite(url, '*.example.com')).toBe(true)
  expect(matchesListedSite(url, 'https://api.example.com:8443')).toBe(true)
  expect(matchesListedSite(url, 'http://api.example.com:8443')).toBe(false)
  expect(matchesListedSite(url, '://bad')).toBe(false)
  expect(matchesListedSite(new URL('https://bank.example./pay'), 'bank.example')).toBe(true)
  expect(matchesListedSite(new URL('https://www.bank.example.'), '*.bank.example')).toBe(true)
  expect(matchesListedSite(new URL('https://badexample.com'), '*.example.com')).toBe(false)
})
