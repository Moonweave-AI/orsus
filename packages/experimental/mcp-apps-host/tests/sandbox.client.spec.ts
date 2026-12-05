// @vitest-environment jsdom
/**
 * The iframe policy lists only the capabilities an app needs and the CSP closes the network. These checks read the
 * policy; escape.browser.e2e.ts executes the escapes in a real browser, because jsdom does not enforce sandboxing.
 */
import { describe, expect, it } from 'vitest'
import { APP_CSP, FORBIDDEN_SANDBOX_TOKENS, SANDBOX_TOKENS, WRAPPER_CSP, appDocument } from '../src/client/sandbox.ts'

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
  const parse = (html: string) => new DOMParser().parseFromString(appDocument(html), 'text/html')
  const innerOf = (html: string): Document => new DOMParser().parseFromString(parse(html).querySelector('iframe')!.getAttribute('srcdoc')!, 'text/html')

  it('puts the wrapper policy and the relay in the outer document, before the app frame', () => {
    const outer = parse('<p>app</p>')
    expect(outer.head.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toBe(WRAPPER_CSP)
    const nodes = [...outer.body.children].map(node => node.tagName)
    expect(nodes).toEqual(['SCRIPT', 'IFRAME'])
    expect(outer.querySelector('iframe')?.getAttribute('sandbox')).toBe(SANDBOX_TOKENS.join(' '))
  })

  it('denies every navigation target to the app frame from the wrapper', () => {
    const directives = new Map(WRAPPER_CSP.split('; ').map(part => [part.split(' ')[0]!, part.split(' ').slice(1).join(' ')]))
    expect(directives.get('frame-src')).toBe('\'none\'')
    expect(directives.get('child-src')).toBe('\'none\'')
  })

  it('places the app policy in a head the host opens, before any app markup', () => {
    const inner = innerOf('<script>window.x = 1</script><p>app</p>')
    expect(inner.head.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toBe(APP_CSP)
    expect(inner.body.querySelector('p')?.textContent).toBe('app')
  })

  it('keeps an app that supplies its own document tags under the same policy', () => {
    const own = innerOf('<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body>x</body></html>')
    expect(own.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toBe(APP_CSP)
  })

  it('keeps app markup that closes the frame or the attribute inside the app document', () => {
    const hostile = '"></iframe><script id="wrapper">1</script><iframe srcdoc=\'</head>'
    const outer = parse(hostile)
    expect(outer.querySelectorAll('iframe')).toHaveLength(1)
    expect(outer.querySelectorAll('script')).toHaveLength(1)
    expect(outer.getElementById('wrapper')).toBeNull()
    expect(innerOf(hostile).getElementById('wrapper')).not.toBeNull()
  })
})
