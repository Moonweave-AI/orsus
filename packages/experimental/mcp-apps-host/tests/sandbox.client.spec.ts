// @vitest-environment jsdom
/** The iframe policy denies every capability an app would need to escape: the sandbox lists only scripts and the CSP closes the network. */
import { describe, expect, it } from 'vitest'
import { APP_CSP, FORBIDDEN_SANDBOX_TOKENS, SANDBOX_TOKENS, appDocument } from '../src/client/sandbox.ts'

/** HTML sandbox semantics: the token each escape capability needs; without one the browser denies the capability. */
const REQUIRED_TOKENS: Readonly<Record<string, readonly string[]>> = {
  'localStorage and sessionStorage': ['allow-same-origin'],
  'document.cookie': ['allow-same-origin'],
  'IndexedDB and Cache storage': ['allow-same-origin'],
  'parent or top DOM access': ['allow-same-origin'],
  'top navigation': ['allow-top-navigation', 'allow-top-navigation-by-user-activation', 'allow-top-navigation-to-custom-protocols'],
  'window.open popups': ['allow-popups', 'allow-popups-to-escape-sandbox'],
  'form submission': ['allow-forms'],
  'alert, confirm and prompt': ['allow-modals'],
  'file downloads': ['allow-downloads'],
}

describe('sandbox attribute', () => {
  it('grants scripts and nothing else', () => {
    expect([...SANDBOX_TOKENS]).toEqual(['allow-scripts'])
  })

  it.each(Object.entries(REQUIRED_TOKENS))('leaves %s without its enabling token', (_capability, tokens) => {
    for (const token of tokens) expect(SANDBOX_TOKENS).not.toContain(token)
  })

  it('names every enabling token in the forbidden list', () => {
    const needed = new Set(Object.values(REQUIRED_TOKENS).flat())
    for (const token of needed) expect(FORBIDDEN_SANDBOX_TOKENS).toContain(token)
    expect(FORBIDDEN_SANDBOX_TOKENS.filter(token => SANDBOX_TOKENS.includes(token))).toEqual([])
  })
})

describe('content security policy', () => {
  const directives = new Map(APP_CSP.split('; ').map(part => [part.split(' ')[0]!, part.split(' ').slice(1).join(' ')]))

  it.each([
    ['default-src', '\'none\''], ['connect-src', '\'none\''], ['frame-src', '\'none\''], ['child-src', '\'none\''],
    ['worker-src', '\'none\''], ['object-src', '\'none\''], ['base-uri', '\'none\''], ['form-action', '\'none\''],
  ])('denies %s', (directive, value) => {
    expect(directives.get(directive)).toBe(value)
  })

  it('allows only inline script and style and local data sources', () => {
    expect(directives.get('script-src')).toBe('\'unsafe-inline\'')
    expect(directives.get('style-src')).toBe('\'unsafe-inline\'')
    expect(APP_CSP).not.toMatch(/https?:|\*|unsafe-eval/)
  })
})

describe('document wrapper', () => {
  it('places the policy in a head the host opens, before any app markup', () => {
    const document_ = appDocument('<script>window.x = 1</script><p>app</p>')
    expect(document_.startsWith('<!doctype html><html><head><meta http-equiv="Content-Security-Policy"')).toBe(true)
    expect(document_.indexOf('Content-Security-Policy')).toBeLessThan(document_.indexOf('<script>'))
    const parsed = new DOMParser().parseFromString(document_, 'text/html')
    expect(parsed.head.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toBe(APP_CSP)
  })

  it('keeps an app that supplies its own document tags under the same policy', () => {
    const own = appDocument('<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body>x</body></html>')
    const parsed = new DOMParser().parseFromString(own, 'text/html')
    const first = parsed.querySelector('meta[http-equiv="Content-Security-Policy"]')
    expect(first?.getAttribute('content')).toBe(APP_CSP)
  })
})
