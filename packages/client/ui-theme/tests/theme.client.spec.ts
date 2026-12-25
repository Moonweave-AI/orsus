// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { stubConfigForm, type StubConfigForm } from '@moonweaveai/orsus-client-test-runtime'
import type {
  ThemeSettings,
  ThemeSnapshot,
  ThemeTokenOverrides,
} from '@moonweaveai/orsus-client-ui-theme/client'
import { ThemeRuntime } from '@moonweaveai/orsus-client-ui-theme/client'
import { DEFAULT_APPEARANCE } from '../src/member-appearance.ts'

const make = (host = stubConfigForm<ThemeSettings>()): {
  ctx: Context
  theme: ThemeRuntime
  events: ThemeSnapshot[]
  host: StubConfigForm<ThemeSettings>
} => {
  const ctx = new Context()
  const events: ThemeSnapshot[] = []
  ctx.on('theme/change', (snapshot) => { events.push(snapshot) })
  return { ctx, theme: new ThemeRuntime(ctx, host.scope), events, host }
}

describe('ThemeRuntime', () => {
  it('defaults to the system preference resolved against prefers-color-scheme', () => {
    const { theme } = make()
    const snapshot = theme.getTheme()
    expect(snapshot.preference).toBe('system')
    expect(snapshot.fontSizes.text).toBe(14)
    // jsdom matchMedia is absent; system resolves to light.
    expect(snapshot.active.id).toBe('light')
    expect(snapshot.active.colorScheme).toBe('light')
    expect(snapshot.themes.map(t => t.id)).toEqual(['light', 'dark'])
  })

  it('applies writable Host appearance immediately and reconciles accepted settings', async () => {
    const { host, theme } = make()
    const section: ThemeSettings = { preference: 'light', density: 'default', accent: 'violet', fontSize: 14,
      codeFontSize: 11, terminalFontSize: 13, textFontFamily: '', codeFontFamily: '', terminalFontFamily: '' }
    host.publish({ status: 'ready', value: section, writable: false })
    theme.setDensity('comfortable')
    void theme.setAccent('rose')
    expect(host.set).not.toHaveBeenCalled()
    expect(theme.getTheme().appearance?.writable).toBe(false)
    host.publish({ writable: true })
    theme.setDensity('compact')
    void theme.setAccent('teal')
    expect(host.set.mock.calls).toEqual([['density', 'compact'], ['accent', 'teal']])
    expect(theme.getTheme().active.tokens).toMatchObject({ '--dsw-ui-density-offset': '-4px' })
    expect(theme.getTheme().active.tokens['--dsw-alias-bg-base']).toBeUndefined()
    host.publish({ value: { ...section, preference: 'dark', density: 'compact', accent: 'teal' } })
    await vi.waitFor(() => { expect(theme.getTheme().active.colorScheme).toBe('dark') })
    host.publish({ value: { ...section, density: 'comfortable' } })
    expect(theme.getTheme().active.tokens).toEqual({ '--dsw-ui-density-offset': '4px' })
  })

  it('seeds the initial font size from the boot-script body variable, ignoring junk', () => {
    // The Host boot script writes the durable size on body before any plugin
    // runs; the first snapshot must match it so activation never flashes 14.
    document.body.style.setProperty('--dsw-content-font-size', '22px')
    try {
      expect(make().theme.getTheme().fontSizes.text).toBe(22)
      document.body.style.setProperty('--dsw-content-font-size', '23px')
      expect(make().theme.getTheme().fontSizes.text).toBe(14)
    } finally {
      document.body.style.removeProperty('--dsw-content-font-size')
    }
  })

  it.each([10, 22])('setFontSize(%i) switches, writes through the scope, and republishes; same value is a no-op', (fontSize) => {
    const { theme, events, host } = make()
    void theme.setFontSize('text', fontSize)
    expect(theme.getTheme().fontSizes.text).toBe(fontSize)
    expect(host.set).toHaveBeenCalledWith('fontSize', fontSize)
    expect(events).toHaveLength(1)
    void theme.setFontSize('text', fontSize)
    expect(events).toHaveLength(1)
    expect(host.set).toHaveBeenCalledOnce()
  })

  it('rejects out-of-range and fractional font sizes', () => {
    const { theme, events, host } = make()
    for (const px of [9, 23, 14.5, Number.NaN]) {
      expect(() => { void theme.setFontSize('text', px) }).toThrow('outside 10..22')
    }
    expect(events).toHaveLength(0)
    expect(host.set).not.toHaveBeenCalled()
  })

  it('sets code and terminal sizes independently within their own ranges', () => {
    const { theme, host } = make()
    void theme.setFontSize('code', 16)
    void theme.setFontSize('terminal', 20)
    expect(theme.getTheme().fontSizes).toEqual({ text: 14, code: 16, terminal: 20 })
    expect(host.set).toHaveBeenCalledWith('codeFontSize', 16)
    expect(host.set).toHaveBeenCalledWith('terminalFontSize', 20)
    expect(() => { void theme.setFontSize('code', 17) }).toThrow('code font size 17 is outside 10..16')
    expect(() => { void theme.setFontSize('terminal', 9) }).toThrow('outside 10..20')
  })

  it('seeds code and terminal sizes from the boot-script body variables, ignoring junk', () => {
    document.body.style.setProperty('--dsw-code-font-size', '14px')
    document.body.style.setProperty('--dsw-terminal-font-size', '99px')
    try {
      expect(make().theme.getTheme().fontSizes).toEqual({ text: 14, code: 14, terminal: 13 })
    } finally {
      document.body.style.removeProperty('--dsw-code-font-size')
      document.body.style.removeProperty('--dsw-terminal-font-size')
    }
  })

  it('adopts a published Host font size without writing it back', () => {
    const { theme, events, host } = make()
    host.publish({ status: 'ready', value: { preference: 'system', fontSize: 12, codeFontSize: 15, terminalFontSize: 18, textFontFamily: '', codeFontFamily: '', terminalFontFamily: '' }, revision: 1, writable: true })
    expect(theme.getTheme().fontSizes).toEqual({ text: 12, code: 15, terminal: 18 })
    expect(events).toHaveLength(1)
    expect(host.set).not.toHaveBeenCalled()
  })

  it('seeds initial font lists from the boot-script body variables, normalizing them', () => {
    document.body.style.setProperty('--dsw-font-family-code-user', 'Iosevka')
    try {
      expect(make().theme.getTheme().fontFamilies).toEqual({ text: '', code: '"Iosevka"', terminal: '' })
    } finally {
      document.body.style.removeProperty('--dsw-font-family-code-user')
    }
  })

  it('setFontFamily normalizes, writes one role through the scope, and republishes; same list is a no-op', () => {
    const { theme, events, host } = make()
    void theme.setFontFamily('terminal', ' MesloLGS NF ,monospace,, ')
    expect(theme.getTheme().fontFamilies).toEqual({ text: '', code: '', terminal: '"MesloLGS NF", monospace' })
    expect(host.set).toHaveBeenCalledWith('terminalFontFamily', '"MesloLGS NF", monospace')
    expect(events).toHaveLength(1)
    void theme.setFontFamily('terminal', '"MesloLGS NF", monospace')
    expect(events).toHaveLength(1)
    void theme.setFontFamily('terminal', ' , ')
    expect(theme.getTheme().fontFamilies.terminal).toBe('')
    expect(host.set).toHaveBeenLastCalledWith('terminalFontFamily', '')
  })

  it('answers a repeated accent as saved without writing, and restores the built-in text font from an empty list', async () => {
    const { host, theme } = make()
    host.publish({ status: 'ready', revision: 1, writable: true, value: {
      preference: 'light', density: 'default', accent: 'rose', fontSize: 14, codeFontSize: 11, terminalFontSize: 13,
      textFontFamily: 'Inter', codeFontFamily: '', terminalFontFamily: '' } })
    await expect(theme.setAccent('rose')).resolves.toBe(true)
    expect(host.set).not.toHaveBeenCalled()
    void theme.setFontFamily('text', '')
    expect(host.set).toHaveBeenLastCalledWith('textFontFamily', '')
    expect(theme.getTheme().fontFamilies.text).toBe('')
  })

  it('adopts published Host font lists, normalizing hand-edited values, without writing them back', () => {
    const { theme, events, host } = make()
    host.publish({ status: 'ready', value: { preference: 'system', fontSize: 14, codeFontSize: 11, terminalFontSize: 13, textFontFamily: 'Inter', codeFontFamily: '"Fira Code"', terminalFontFamily: '' }, revision: 1, writable: true })
    expect(theme.getTheme().fontFamilies).toEqual({ text: '"Inter"', code: '"Fira Code"', terminal: '' })
    expect(events).toHaveLength(1)
    host.publish({ value: { preference: 'system', fontSize: 14, codeFontSize: 11, terminalFontSize: 13, textFontFamily: '"Inter"', codeFontFamily: 'Fira Code', terminalFontFamily: '' }, revision: 2 })
    expect(events).toHaveLength(1)
    expect(host.set).not.toHaveBeenCalled()
  })

  it('setTheme switches, writes through the scope, republishes, and keeps DOM untouched', () => {
    const { theme, events, host } = make()
    theme.setTheme('dark')
    expect(theme.getTheme().preference).toBe('dark')
    expect(theme.getTheme().active.colorScheme).toBe('dark')
    expect(host.set).toHaveBeenCalledWith('preference', 'dark')
    expect(events).toHaveLength(1)
    expect(events[0]).toBe(theme.getTheme())
    // The service never touches presentation state.
    expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(false)
    // Same-value set is a no-op (no extra event).
    theme.setTheme('dark')
    expect(events).toHaveLength(1)
    expect(host.set).toHaveBeenCalledOnce()
  })

  it('adopts a published Host section without writing it back', () => {
    const { theme, events, host } = make()
    host.publish({ status: 'ready', value: { preference: 'dark', fontSize: 14, codeFontSize: 11, terminalFontSize: 13, textFontFamily: '', codeFontFamily: '', terminalFontFamily: '' }, revision: 1, writable: true })
    expect(theme.getTheme().preference).toBe('dark')
    expect(events).toHaveLength(1)
    expect(host.set).not.toHaveBeenCalled()
    host.publish({ value: { preference: 'dark', fontSize: 14, codeFontSize: 11, terminalFontSize: 13, textFontFamily: '', codeFontFamily: '', terminalFontFamily: '' }, revision: 2 })
    expect(events).toHaveLength(1)
  })

  it('holds its own changes while writes are pending, then converges on the durable section', async () => {
    const { theme, host } = make()
    const section = { preference: 'system' as const, fontSize: 14, codeFontSize: 11, terminalFontSize: 13, textFontFamily: '', codeFontFamily: '', terminalFontFamily: '' }
    host.publish({ status: 'ready', value: section, revision: 1, writable: true })
    const write = Promise.withResolvers<boolean>()
    host.set.mockReturnValue(write.promise)
    void theme.setFontSize('code', 13)
    // A Host echo of an earlier write must not revert the pending local change.
    host.publish({ value: { ...section, terminalFontSize: 15 }, revision: 2 })
    expect(theme.getTheme().fontSizes).toEqual({ text: 14, code: 13, terminal: 13 })
    host.publish({ value: { ...section, codeFontSize: 13, terminalFontSize: 15 }, revision: 3 })
    write.resolve(true)
    await vi.waitFor(() => { expect(theme.getTheme().fontSizes).toEqual({ text: 14, code: 13, terminal: 15 }) })
  })

  it('adopts a section already standing at construction', () => {
    const host = stubConfigForm<ThemeSettings>()
    host.publish({ status: 'ready', value: { preference: 'dark', fontSize: 14, codeFontSize: 11, terminalFontSize: 13, textFontFamily: '', codeFontFamily: '', terminalFontFamily: '' }, revision: 1, writable: true })
    const { theme } = make(host)
    expect(theme.getTheme().preference).toBe('dark')
  })

  it('throws on unknown setTheme ids, duplicate registration, and the system id', () => {
    const { theme } = make()
    expect(() => { theme.setTheme('sepia') }).toThrow('not registered')
    expect(() => theme.register({ id: 'light', colorScheme: 'light', tokens: {} })).toThrow('already registered')
    expect(() => theme.register({ id: 'system', colorScheme: 'light', tokens: {} })).toThrow('preference')
  })

  it('registered themes join the snapshot; disposing the active one resets to default', () => {
    const { theme, events, host } = make()
    const dispose = theme.register({ id: 'sepia', colorScheme: 'light', tokens: { '--dsw-alias-bg-base': 'red' } })
    expect(theme.getTheme().themes.map(t => t.id)).toEqual(['light', 'dark', 'sepia'])
    theme.setTheme('sepia')
    expect(theme.getTheme().active.tokens['--dsw-alias-bg-base']).toBe('red')
    dispose()
    expect(theme.getTheme().preference).toBe('system')
    expect(theme.getTheme().themes.map(t => t.id)).toEqual(['light', 'dark'])
    // Custom ids are in-process extension themes; only the built-in product
    // preferences cross the Host settings schema.
    expect(host.set).not.toHaveBeenCalled()
    // register + set + dispose = three publishes; disposer is idempotent.
    expect(events.length).toBe(3)
    dispose()
    expect(events.length).toBe(3)
  })

  it('disposing an inactive theme keeps the active preference', () => {
    const { theme } = make()
    const dispose = theme.register({ id: 'sepia', colorScheme: 'light', tokens: {} })
    theme.setTheme('dark')
    dispose()
    expect(theme.getTheme().preference).toBe('dark')
  })

  it('revision increases monotonically across every publish', () => {
    const { theme, events } = make()
    theme.setTheme('dark')
    theme.setTheme('light')
    const dispose = theme.register({ id: 'sepia', colorScheme: 'dark', tokens: {} })
    dispose()
    expect(events.map(e => e.revision)).toEqual([1, 2, 3, 4])
  })

  it('stacks reversible token overrides in call order and selects the active palette value', () => {
    const { theme } = make()
    const firstTokens: ThemeTokenOverrides = {
      '--shared': { light: 'first-light', dark: 'first-dark' },
      '--first': { light: 'first-only-light', dark: 'first-only-dark' },
    }
    const disposeFirst = theme.overrideTokens('first', firstTokens)
    firstTokens['--shared']!.light = 'mutated-after-call'
    const disposeSecond = theme.overrideTokens('second', {
      '--shared': { light: 'second-light', dark: 'second-dark' },
    })

    expect(theme.getTheme().active.tokens).toMatchObject({
      '--first': 'first-only-light',
      '--shared': 'second-light',
    })
    theme.setTheme('dark')
    expect(theme.getTheme().active.tokens).toMatchObject({
      '--first': 'first-only-dark',
      '--shared': 'second-dark',
    })

    disposeSecond()
    expect(theme.getTheme().active.tokens['--shared']).toBe('first-dark')
    disposeFirst()
    expect(theme.getTheme().active.tokens['--shared']).toBeUndefined()
  })

  it('replacing one source leaves its stale disposer harmless', () => {
    const { theme, events } = make()
    const stale = theme.overrideTokens('package', {
      '--old': { light: 'old-light', dark: 'old-dark' },
    })
    const current = theme.overrideTokens('package', {
      '--new': { light: 'new-light', dark: 'new-dark' },
    })
    stale()
    expect(theme.getTheme().active.tokens).toEqual({ '--new': 'new-light' })
    current()
    current()
    expect(theme.getTheme().active.tokens).toEqual({})
    expect(events).toHaveLength(3)
  })

  it('exports sorted built-in, registered, and override-only token descriptions as copies', () => {
    const { theme } = make()
    theme.register({
      id: 'custom',
      colorScheme: 'light',
      tokens: {
        '--dsw-bg-canvas': 'duplicate-built-in',
        '--registered': 'registered',
      },
    })
    theme.overrideTokens('package', {
      '--registered': { light: 'duplicate-registered', dark: 'duplicate-registered' },
      semanticAccent: { light: 'pink', dark: 'red' },
    })

    const tokens = theme.exportInspectTokens()
    expect(tokens.map(token => token.name)).toEqual([...tokens.map(token => token.name)].sort())
    expect(tokens.find(token => token.name === '--registered')).toMatchObject({
      valueType: 'CSS value',
      cssVariable: '--registered',
    })
    const semantic = tokens.find(token => token.name === 'semanticAccent')
    expect(semantic).toMatchObject({ valueType: 'CSS value' })
    expect(semantic).not.toHaveProperty('cssVariable')
    expect(tokens.filter(token => token.name === '--dsw-bg-canvas')).toHaveLength(1)

    tokens[0]!.description = 'caller mutation'
    expect(theme.exportInspectTokens()[0]!.description).not.toBe('caller mutation')
  })

  it('rejects every malformed token override value with a teaching error', () => {
    const { theme } = make()
    const override = (value: unknown): void => {
      theme.overrideTokens('package', { '--bad': value } as unknown as ThemeTokenOverrides)
    }
    expect(() => { override('red') }).toThrow(/bare string.*light.*dark/)
    for (const value of [1, null, {}, { light: 1, dark: 'dark' }, { light: 'light' }]) {
      expect(() => { override(value) }).toThrow(/must map to a \{ light, dark \} pair/)
    }
  })

  it('context dispose releases the scope subscription', async () => {
    const { ctx, host } = make()
    expect(host.listenerCount()).toBe(1)
    await ctx.fiber.dispose()
    expect(host.listenerCount()).toBe(0)
  })

  describe('prefers-color-scheme resolution (stubbed matchMedia)', () => {
    type Listener = () => void
    const stubMedia = (initialMatches: boolean, initialReduceMotion = false) => {
      const makeEntry = (initial: boolean) => {
        const listeners = new Set<Listener>()
        return {
          matches: initial,
          addEventListener: (_: 'change', fn: Listener) => { listeners.add(fn) },
          removeEventListener: (_: 'change', fn: Listener) => { listeners.delete(fn) },
          flip() {
            this.matches = !this.matches
            for (const fn of listeners) fn()
          },
          listenerCount: () => listeners.size,
        }
      }
      const scheme = makeEntry(initialMatches)
      const reduceMotion = makeEntry(initialReduceMotion)
      vi.stubGlobal('matchMedia', (query: string) =>
        query.includes('prefers-reduced-motion') ? reduceMotion : scheme)
      return Object.assign(scheme, { reduceMotion })
    }

    afterEach(() => { vi.unstubAllGlobals() })

    it('system resolves against the media query and follows OS flips', () => {
      const media = stubMedia(true)
      const { theme, events } = make()
      expect(theme.getTheme().preference).toBe('system')
      expect(theme.getTheme().active.id).toBe('dark')
      media.flip()
      expect(theme.getTheme().active.id).toBe('light')
      expect(events).toHaveLength(1)
    })

    it('OS flips do not republish while a concrete preference is set', () => {
      const media = stubMedia(false)
      const { theme, events } = make()
      theme.setTheme('light')
      expect(events).toHaveLength(1)
      media.flip()
      expect(events).toHaveLength(1)
      expect(theme.getTheme().active.id).toBe('light')
    })

    it('context dispose releases the media listener', async () => {
      const media = stubMedia(false)
      const { ctx } = make()
      expect(media.listenerCount()).toBe(1)
      expect(media.reduceMotion.listenerCount()).toBe(1)
      await ctx.fiber.dispose()
      expect(media.listenerCount()).toBe(0)
      expect(media.reduceMotion.listenerCount()).toBe(0)
    })

    it('updates data-reduce-motion when prefers-reduced-motion flips dynamically', () => {
      const media = stubMedia(false, false)
      const { theme } = make()
      theme.applyMember(DEFAULT_APPEARANCE, [])
      expect(document.body.getAttribute('data-reduce-motion')).toBe('false')
      media.reduceMotion.flip()
      expect(document.body.getAttribute('data-reduce-motion')).toBe('true')
      media.reduceMotion.flip()
      expect(document.body.getAttribute('data-reduce-motion')).toBe('false')
      theme.clearMember()
    })
  })
})
