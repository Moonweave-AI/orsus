/** Configuration fails loud at load; request resolution applies the defaults and refuses options a kind cannot use. */

import { describe, expect, it } from 'vitest'
import { DEFAULT_RENDERERS, RenderError, resolveRequest, resolveSettings } from '../src/index.ts'
import type { Config } from '../src/index.ts'

const settings = resolveSettings({})

describe('resolveSettings', () => {
  it('fills every omitted value from the built-in defaults', () => {
    expect(settings.world).toBe('binding')
    expect(settings.outputDir).toBe('.orsus/render')
    expect(settings.limits).toEqual({ maxDimension: 4096, maxDpi: 600, maxScale: 4, maxPages: 8 })
    expect(settings.defaults).toEqual({ format: 'png', width: 1024, height: 768, scale: 1, dpi: 144, background: 'white' })
    expect(settings.renderers).toEqual(DEFAULT_RENDERERS)
    expect(settings.look).toEqual({
      maxEdge: 1568,
      maxBytes: 4_194_304,
      maxSourceBytes: 33_554_432,
      maxRounds: 3,
      timeoutMs: 90_000,
      settleMs: 500,
      viewport: { width: 1280, height: 800 },
    })
  })

  it('applies look overrides', () => {
    const look = {
      maxEdge: 800, maxBytes: 1000, maxSourceBytes: 2000, maxRounds: 5, timeoutMs: 3000, settleMs: 10,
      viewport: { width: 640, height: 480 },
    }
    expect(resolveSettings({ look }).look).toEqual(look)
    expect(resolveSettings({ look: { viewport: { width: 640 } } }).look.viewport).toEqual({ width: 640, height: 800 })
  })

  it('applies overrides per kind and keeps the other kinds', () => {
    const resolved = resolveSettings({
      world: 'realm',
      outputDir: 'out/render',
      graceMs: 500,
      diagnosticBytes: 4096,
      limits: { maxPages: 2 },
      defaults: { format: 'svg', width: 640, background: '#fff' },
      renderers: {
        graphviz: { timeoutMs: 5000, maxSourceBytes: 100, maxOutputBytes: 200, env: { LANG: 'C' }, commands: { svg: [['neato', '-Tsvg', '-o', '{output}', '{input}']] } },
      },
    })
    expect(resolved.world).toBe('realm')
    expect(resolved.outputDir).toBe('out/render')
    expect(resolved.limits.maxPages).toBe(2)
    expect(resolved.defaults).toMatchObject({ format: 'svg', width: 640, background: '#fff' })
    expect(resolved.renderers.graphviz).toMatchObject({ timeoutMs: 5000, maxSourceBytes: 100, maxOutputBytes: 200, env: { LANG: 'C' } })
    expect(resolved.renderers.graphviz.commands.svg).toEqual([['neato', '-Tsvg', '-o', '{output}', '{input}']])
    expect(resolved.renderers.graphviz.commands.png).toEqual(DEFAULT_RENDERERS.graphviz.commands.png)
    expect(resolved.renderers.d2).toBe(DEFAULT_RENDERERS.d2)
  })

  const failures: readonly [string, Config, RegExp][] = [
    ['an unknown top-level key', { colour: 'red' } as Config, /unknown config key "colour"/u],
    ['an unknown limits key', { limits: { maxPage: 1 } as Config['limits'] }, /unknown config key "limits.maxPage"/u],
    ['an unknown defaults key', { defaults: { dpi: 100, theme: 'x' } as Config['defaults'] }, /unknown config key "defaults.theme"/u],
    ['an unknown renderer', { renderers: { pandoc: {} } }, /unknown renderer "pandoc"/u],
    ['an unknown renderer key', { renderers: { d2: { timeout: 1 } as never } }, /unknown config key "renderers.d2.timeout"/u],
    ['an unknown command format', { renderers: { d2: { commands: { gif: [['d2']] } as never } } }, /unknown config key "renderers.d2.commands.gif"/u],
    ['a non-integer timeout', { renderers: { d2: { timeoutMs: 1.5 } } }, /renderers.d2.timeoutMs.*integer/u],
    ['a timeout beyond the timer range', { renderers: { d2: { timeoutMs: 3_000_000_000 } } }, /renderers.d2.timeoutMs/u],
    ['a zero source limit', { renderers: { d2: { maxSourceBytes: 0 } } }, /renderers.d2.maxSourceBytes/u],
    ['a zero output limit', { renderers: { d2: { maxOutputBytes: 0 } } }, /renderers.d2.maxOutputBytes/u],
    ['an unknown look key', { look: { maxEdges: 1 } as Config['look'] }, /unknown config key "look.maxEdges"/u],
    ['an unknown viewport key', { look: { viewport: { depth: 1 } as never } }, /unknown config key "look.viewport.depth"/u],
    ['a zero look edge', { look: { maxEdge: 0 } }, /look.maxEdge/u],
    ['a look edge above the ceiling', { look: { maxEdge: 20000 } }, /look.maxEdge/u],
    ['a fractional look byte limit', { look: { maxBytes: 1.5 } }, /look.maxBytes/u],
    ['a zero look source limit', { look: { maxSourceBytes: 0 } }, /look.maxSourceBytes/u],
    ['a zero round limit', { look: { maxRounds: 0 } }, /look.maxRounds/u],
    ['a round limit above the ceiling', { look: { maxRounds: 21 } }, /look.maxRounds/u],
    ['a look timeout beyond the timer range', { look: { timeoutMs: 3_000_000_000 } }, /look.timeoutMs/u],
    ['a zero settle time', { look: { settleMs: 0 } }, /look.settleMs/u],
    ['a zero viewport width', { look: { viewport: { width: 0 } } }, /look.viewport.width/u],
    ['a viewport height above the ceiling', { look: { viewport: { height: 20000 } } }, /look.viewport.height/u],
    ['a zero grace', { graceMs: 0 }, /graceMs/u],
    ['a zero diagnostic size', { diagnosticBytes: 0 }, /diagnosticBytes/u],
    ['a limit above its ceiling', { limits: { maxDpi: 5000 } }, /limits.maxDpi/u],
    ['a default scale above the scale limit', { defaults: { scale: 9 } }, /defaults.scale/u],
    ['a default width above the dimension limit', { defaults: { width: 5000 } }, /defaults.width/u],
    ['a non-finite scale limit', { limits: { maxScale: Number.NaN } }, /limits.maxScale/u],
    ['an invalid default format', { defaults: { format: 'gif' as never } }, /defaults.format/u],
    ['an unsafe default background', { defaults: { background: 'red; rm -rf /' } }, /defaults.background/u],
    ['an absolute output directory', { outputDir: '/tmp/out' }, /outputDir.*relative/u],
    ['an output directory that leaves the workspace', { outputDir: 'a/../../b' }, /outputDir/u],
    ['an empty output directory', { outputDir: '' }, /outputDir/u],
    ['a command with no steps', { renderers: { d2: { commands: { png: [] } } } }, /1 to 4 steps/u],
    ['too many steps', { renderers: { d2: { commands: { png: Array.from({ length: 5 }, () => ['d2', '{input}', '{output}']) } } } }, /1 to 4 steps/u],
    ['an empty argv', { renderers: { d2: { commands: { png: [[]] } } } }, /non-empty argv/u],
    ['an empty argument', { renderers: { d2: { commands: { png: [['d2', '', '{input}', '{output}']] } } } }, /non-empty argv/u],
    ['a placeholder program', { renderers: { d2: { commands: { png: [['{input}', '{output}']] } } } }, /name its program literally/u],
    ['an unknown placeholder', { renderers: { d2: { commands: { png: [['d2', '{input}', '{outfile}']] } } } }, /unknown placeholder "\{outfile\}"/u],
    ['a command without the source', { renderers: { d2: { commands: { png: [['d2', '{output}']] } } } }, /pass the source with \{input\}/u],
    ['a command without the output', { renderers: { d2: { commands: { png: [['d2', '{input}']] } } } }, /write the result to \{output\}/u],
    ['{intermediate} without an earlier step', { renderers: { latex: { commands: { png: [['pdftoppm', '{intermediate}', '{outputStem}']] } } } }, /without an earlier step/u],
    ['an environment name that looks like a credential', { renderers: { matplotlib: { env: { OPENAI_API_KEY: 'x' } } } }, /looks like a credential/u],
    ['a reserved environment name', { renderers: { matplotlib: { env: { RENDER_OUTPUT: '/x' } } } }, /reserved/u],
    ['an Orsus environment name', { renderers: { matplotlib: { env: { ORSUS_HOME: '/x' } } } }, /reserved/u],
    ['an invalid environment name', { renderers: { matplotlib: { env: { 'A B': 'x' } } } }, /not a valid environment variable name/u],
    ['an environment value with NUL', { renderers: { matplotlib: { env: { A: 'x\0y' } } } }, /without NUL/u],
  ]
  for (const [name, config, message] of failures) {
    it(`rejects ${name}`, () => {
      expect(() => resolveSettings(config)).toThrow(message)
    })
  }

  it('accepts a script kind whose command never names an output', () => {
    expect(() => resolveSettings({ renderers: { plotly: { commands: { png: [['python3', '{input}']] } } } })).not.toThrow()
  })

  it('applies an Excalidraw timeout without revalidating the derived filenames of the built-in commands', () => {
    const { excalidraw } = resolveSettings({ renderers: { excalidraw: { timeoutMs: 1234 } } }).renderers
    expect(excalidraw.timeoutMs).toBe(1234)
    expect(excalidraw.commands).toEqual(DEFAULT_RENDERERS.excalidraw.commands)
  })

  it('accepts a command that supports only svg', () => {
    const resolved = resolveSettings({ renderers: { svg: { commands: { svg: [['svgo', '{input}', '-o', '{output}']] } } } })
    expect(resolved.renderers.svg.commands.png).toBeDefined()
    expect(resolved.renderers.svg.commands.svg).toBeDefined()
  })
})

describe('resolveRequest', () => {
  const resolve = (kind: Parameters<typeof resolveRequest>[1]['kind'], source: string, options?: Parameters<typeof resolveRequest>[1]['options']) => resolveRequest(settings, { kind, source, options })
  const message = (action: () => unknown): string => {
    try { action() } catch (error: unknown) { return (error as RenderError).message }
    return ''
  }

  it('fills omitted options and derives a stable stem from the request', () => {
    const first = resolve('mermaid', 'graph TD\nA-->B')
    expect(first).toMatchObject({ format: 'png', width: 1024, height: 768, scale: 1, dpi: 144, background: 'white', pages: [1] })
    expect(first.stem).toMatch(/^mermaid-[0-9a-f]{12}$/u)
    expect(resolve('mermaid', 'graph TD\nA-->B').stem).toBe(first.stem)
    expect(resolve('mermaid', 'graph TD\nA-->C').stem).not.toBe(first.stem)
    expect(resolve('mermaid', 'graph TD\nA-->B', { width: 500 }).stem).not.toBe(first.stem)
  })

  it('uses the configured default format where the kind supports it and the first supported otherwise', () => {
    const svgDefault = resolveSettings({ defaults: { format: 'svg' } })
    expect(resolveRequest(svgDefault, { kind: 'graphviz', source: 'digraph {}' }).format).toBe('svg')
    expect(resolveRequest(svgDefault, { kind: 'html', source: '<p>x</p>' }).format).toBe('png')
  })

  it('refuses an unsupported format, naming what the kind supports', () => {
    expect(message(() => resolve('html', '<p>x</p>', { format: 'svg' }))).toBe('html cannot produce svg; it supports png')
  })

  it('refuses options the command lines do not use', () => {
    expect(message(() => resolve('graphviz', 'digraph {}', { width: 100 }))).toContain('options.width has no effect on graphviz png output')
    expect(message(() => resolve('mermaid', 'graph TD', { pages: [2] }))).toContain('options.pages has no effect')
    expect(message(() => resolve('d2', 'a -> b', { dpi: 100 }))).toContain('options.dpi has no effect')
    expect(message(() => resolve('d2', 'a -> b', { background: 'red' }))).toContain('options.background has no effect')
    expect(message(() => resolve('d2', 'a -> b', { height: 100 }))).toContain('options.height has no effect')
    expect(message(() => resolve('d2', 'a -> b', { scale: 2 }))).toContain('options.scale has no effect')
  })

  it('refuses values beyond the configured limits', () => {
    expect(message(() => resolve('mermaid', 'x', { width: 5000 }))).toContain('options.width must be an integer above 0 and at most 4096')
    expect(message(() => resolve('mermaid', 'x', { height: 0 }))).toContain('options.height')
    expect(message(() => resolve('mermaid', 'x', { scale: 5 }))).toContain('options.scale must be a number above 0 and at most 4')
    expect(message(() => resolve('mermaid', 'x', { width: 1.5 }))).toContain('options.width')
    expect(message(() => resolve('pdf-page', 'a.pdf', { dpi: 601 }))).toContain('options.dpi must be an integer above 0 and at most 600')
    expect(message(() => resolve('mermaid', 'x', { scale: Number.NaN }))).toContain('options.scale')
  })

  it('validates pages, names, and backgrounds', () => {
    expect(message(() => resolve('pdf-page', 'a.pdf', { pages: [] }))).toContain('1 to 8 pages')
    expect(message(() => resolve('pdf-page', 'a.pdf', { pages: [1, 2, 3, 4, 5, 6, 7, 8, 9] }))).toContain('1 to 8 pages')
    expect(message(() => resolve('pdf-page', 'a.pdf', { pages: [0] }))).toContain('distinct 1-based')
    expect(message(() => resolve('pdf-page', 'a.pdf', { pages: [2, 2] }))).toContain('distinct 1-based')
    expect(message(() => resolve('pdf-page', 'a.pdf', { pages: [1.5] }))).toContain('distinct 1-based')
    expect(message(() => resolve('mermaid', 'x', { name: '../x' }))).toContain('options.name')
    expect(message(() => resolve('mermaid', 'x', { name: '-x' }))).toContain('options.name')
    expect(message(() => resolve('mermaid', 'x', { background: 'red; x' }))).toContain('options.background')
    expect(resolve('mermaid', 'x', { name: 'diagram-1.v2' }).stem).toBe('diagram-1.v2')
    expect(resolve('pdf-page', 'a.pdf', { pages: [3, 1] }).pages).toEqual([3, 1])
  })

  it('refuses an empty source, an oversized source, and a non-path pdf source', () => {
    expect(resolve('plotly', 'x').kind).toBe('plotly')
    expect(message(() => resolve('mermaid', '   '))).toBe('source must not be empty')
    expect(message(() => resolve('pdf-page', ''))).toBe('source must be the workspace path of a PDF')
    expect(() => resolve('mermaid', 'x'.repeat(1024 * 1024 + 1))).toThrow(expect.objectContaining({ code: 'RENDER_TOO_LARGE' }))
    expect(message(() => resolve('mermaid', 'é'.repeat(600_000)))).toContain('accepts at most 1048576')
  })
})
