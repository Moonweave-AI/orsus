// @vitest-environment jsdom
/** The theme bootstrap injection row and the resulting pre-plugin browser theme. */
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bootThemeInjections } from '../src/boot-theme.ts'
import type { FontSizes, ThemePreference } from '../src/theme-settings.ts'

const DARK_ATTRIBUTE = 'data-ds-dark-theme'

/** Rules that follow the scheme the body script resolved, as weak as the preference's own rules. */
const RESOLVED = ':where([data-ds-boot-scheme=light]):root{color-scheme:light}:where([data-ds-boot-scheme=light]) body{background-color:#f6f6f8;--dsw-boot-bg:#f6f6f8}'
  + ':where([data-ds-boot-scheme=dark]):root{color-scheme:dark}:where([data-ds-boot-scheme=dark]) body{background-color:#0b0b0d;--dsw-boot-bg:#0b0b0d}'

function mockSystemDark(matches: boolean): void {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches }) as MediaQueryList))
}

function executeBootstrap(preference?: ThemePreference, fontSizes?: FontSizes): void {
  for (const row of bootThemeInjections(preference, fontSizes)) {
    if (row.kind === 'script') runInNewContext(row.text, { document, matchMedia: globalThis.matchMedia })
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.dsThemeSource
  delete document.documentElement.dataset.dsBootScheme
  delete document.body.dataset.layoutFullWidth
  document.body.removeAttribute(DARK_ATTRIBUTE)
  for (const name of ['--dsw-content-font-size', '--dsw-code-font-size', '--dsw-terminal-font-size', '--dsw-font-scale']) document.body.style.removeProperty(name)
  document.documentElement.style.removeProperty('--dsw-font-scale')
  for (const kind of ['text', 'code', 'terminal']) document.body.style.removeProperty(`--dsw-font-family-${kind}`)
})

describe('theme bootstrap row', () => {
  it('colors the body with head CSS before applying body state', () => {
    mockSystemDark(false)
    const [head, body] = bootThemeInjections('dark')
    expect(head).toMatchObject({ kind: 'style' })
    expect(body).toMatchObject({ kind: 'script', placement: 'body' })
    if (head?.kind !== 'style') throw new Error('theme head bootstrap row is not a style')
    expect(head.text).toBe(`:root{color-scheme:dark}body{background-color:#0b0b0d;--dsw-boot-bg:#0b0b0d}${RESOLVED}`)
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(false)
    if (body?.kind !== 'script') throw new Error('theme body bootstrap row is not a script')
    runInNewContext(body.text, { document, matchMedia: globalThis.matchMedia })
    expect(document.documentElement.dataset.dsThemeSource).toBe('dark')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(true)
  })

  it('lets durable light override a dark OS and clears stale dark state', () => {
    document.body.setAttribute(DARK_ATTRIBUTE, '')
    mockSystemDark(true)
    const [head] = bootThemeInjections('light')
    if (head?.kind !== 'style') throw new Error('theme head bootstrap row is not a style')
    expect(head.text).toBe(`:root{color-scheme:light}body{background-color:#f6f6f8;--dsw-boot-bg:#f6f6f8}${RESOLVED}`)
    executeBootstrap('light')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(false)
  })

  it.each([
    [true, true],
    [false, false],
  ] as const)('resolves system=%s for the body palette', (matches, dark) => {
    mockSystemDark(matches)
    executeBootstrap('system')
    expect(document.documentElement.dataset.dsThemeSource).toBe('system')
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(dark)
  })

  it('starts with the mode this browser last applied for a member and ignores an unusable entry', () => {
    mockSystemDark(false)
    const [, body] = bootThemeInjections('system')
    if (body?.kind !== 'script') throw new Error('theme body bootstrap row is not a script')
    const run = (getItem: () => string | null): void => {
      runInNewContext(body.text, { document, matchMedia: globalThis.matchMedia, localStorage: { getItem } })
    }
    run(() => JSON.stringify({ appearance: { mode: 'dark' } }))
    expect(document.documentElement.dataset).toMatchObject({ dsThemeSource: 'dark', dsBootScheme: 'dark' })
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(true)
    for (const entry of [() => null, () => '{', () => JSON.stringify({ appearance: { mode: 'sepia' } }), (): never => { throw new Error('blocked') }]) {
      run(entry)
      expect(document.documentElement.dataset).toMatchObject({ dsThemeSource: 'system', dsBootScheme: 'light' })
    }
  })

  it('uses a media query for the system canvas palette', () => {
    const [head] = bootThemeInjections('system')
    if (head?.kind !== 'style') throw new Error('theme head bootstrap row is not a style')
    expect(head.text).toBe(
      ':root{color-scheme:light}body{background-color:#f6f6f8;--dsw-boot-bg:#f6f6f8}'
      + '@media(prefers-color-scheme:dark){:root{color-scheme:dark}body{background-color:#0b0b0d;--dsw-boot-bg:#0b0b0d}}'
      + RESOLVED,
    )
  })

  it('defaults to system and falls back to light when matchMedia is unavailable', () => {
    vi.stubGlobal('matchMedia', undefined)
    executeBootstrap()
    expect(document.body.hasAttribute(DARK_ATTRIBUTE)).toBe(false)
  })

  it('writes the durable font sizes and their defaults', () => {
    mockSystemDark(false)
    executeBootstrap('light', { text: 22, code: 15, terminal: 18 })
    expect(document.body.style.getPropertyValue('--dsw-content-font-size')).toBe('22px')
    expect(document.documentElement.style.getPropertyValue('--dsw-font-scale')).toBe('1.5714')
    expect(document.body.style.getPropertyValue('--dsw-font-scale')).toBe('1.5714')
    expect(document.body.style.getPropertyValue('--dsw-code-font-size')).toBe('15px')
    expect(document.body.style.getPropertyValue('--dsw-terminal-font-size')).toBe('18px')
    executeBootstrap('light')
    expect(document.body.style.getPropertyValue('--dsw-content-font-size')).toBe('14px')
    expect(document.documentElement.style.getPropertyValue('--dsw-font-scale')).toBe('1')
    expect(document.body.style.getPropertyValue('--dsw-code-font-size')).toBe('11px')
    expect(document.body.style.getPropertyValue('--dsw-terminal-font-size')).toBe('13px')
  })

  it('writes normalized durable font lists and leaves empty lists unset', () => {
    mockSystemDark(false)
    const [, body] = bootThemeInjections('light', undefined, { text: 'Inter', code: '', terminal: 'MesloLGS NF</script>, monospace' })
    if (body?.kind !== 'script') throw new Error('theme body bootstrap row is not a script')
    expect(body.text).not.toContain('<')
    runInNewContext(body.text, { document, matchMedia: globalThis.matchMedia })
    expect(document.body.style.getPropertyValue('--dsw-font-family-text')).toBe('"Inter"')
    expect(document.body.style.getPropertyValue('--dsw-font-family-code-user')).toBe('')
    expect(document.body.style.getPropertyValue('--dsw-font-family-terminal')).toBe('"MesloLGS NF/script", monospace')
  })

  it('sets data-layout-full-width at boot from server flag or localStorage fallback', () => {
    mockSystemDark(false)
    const [, bodyTrue] = bootThemeInjections('light', undefined, undefined, undefined, undefined, true)
    if (bodyTrue?.kind !== 'script') throw new Error('theme body bootstrap row is not a script')
    runInNewContext(bodyTrue.text, { document, matchMedia: globalThis.matchMedia })
    expect(document.body.dataset.layoutFullWidth).toBe('true')

    const store = new Map<string, string>([['lab.pagelayout.v1', JSON.stringify({ defaultFull: true })]])
    const [, bodyStored] = bootThemeInjections('light', undefined, undefined, undefined, undefined, false)
    if (bodyStored?.kind !== 'script') throw new Error('theme body bootstrap row is not a script')
    runInNewContext(bodyStored.text, {
      document,
      matchMedia: globalThis.matchMedia,
      localStorage: { getItem: (key: string) => store.get(key) ?? null },
    })
    expect(document.body.dataset.layoutFullWidth).toBe('true')

    store.set('lab.pagelayout.v1', JSON.stringify({ defaultFull: false }))
    runInNewContext(bodyStored.text, {
      document,
      matchMedia: globalThis.matchMedia,
      localStorage: { getItem: (key: string) => store.get(key) ?? null },
    })
    expect(document.body.dataset.layoutFullWidth).toBe('false')
  })
})
