/**
 * Seeded syntax errors report the location parsed from each renderer's own error output.
 * Fixtures under `fixtures/stderr` are verbatim renderer output. The Python files (`matplotlib.*`, `plotly.library`)
 * and `wavedrom.json5` were recorded from Python 3.9.6 and json5 2.2.3; their directory prefix was rewritten to the workspace path.
 * The other renderers are not installed where these fixtures were written,
 * so those files reproduce the renderer's documented message format;
 * the real-renderer e2e (`render.e2e.ts`) re-checks them against the installed tools.
 */

import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import LocalAttachmentStore from '@moonweaveai/cantilune-attachment-local'
import { excerptOfLine, parseRenderDiagnostic, RenderError, RenderServiceImpl, resolveSettings } from '../src/index.ts'
import type { RenderKind } from '../src/index.ts'
import { createEnvironment, WORKSPACE } from './support.ts'

const stderrOf = (name: string): string => readFileSync(new URL(`fixtures/stderr/${name}.txt`, import.meta.url), 'utf8')
const DIR = `${WORKSPACE}/.cantilune/render`

interface SeededError {
  readonly kind: RenderKind
  readonly fixture: string
  readonly source: string
  readonly sourceName: string
  readonly line: number
  readonly column: number | undefined
  readonly message: RegExp
}

const SEEDED: readonly SeededError[] = [
  { kind: 'mermaid', fixture: 'mermaid.parse', source: 'graph TD\n    A-->', sourceName: 'mermaid-ab12cd34ef56.mmd', line: 2, column: 9, message: /Expecting 'SEMI'/u },
  { kind: 'mermaid', fixture: 'mermaid.lexer', source: 'graph TD\n  A-->B\n  C -@- D', sourceName: 'mermaid-ab12cd34ef56.mmd', line: 3, column: 7, message: /unexpected character/u },
  { kind: 'graphviz', fixture: 'graphviz.syntax', source: 'digraph {\n  a -> b\n  }}\n', sourceName: 'graphviz-ab12cd34ef56.dot', line: 3, column: 3, message: /syntax error in line 3 near '\}'/u },
  { kind: 'd2', fixture: 'd2.compile', source: 'a -> b\nc ->\n', sourceName: 'd2-ab12cd34ef56.d2', line: 2, column: 5, message: /connection missing destination/u },
  { kind: 'vega-lite', fixture: 'vega-lite.json', source: '{\n  "mark": "bar"\n  "x": 1\n}', sourceName: 'vega-lite-ab12cd34ef56.vl.json', line: 3, column: 4, message: /Expected ',' or '\}'/u },
  { kind: 'wavedrom', fixture: 'wavedrom.json5', source: '{\n  signal: [\n    {name: "clk", wave: "p.."},\n  ]\n  foo\n}', sourceName: 'wavedrom-ab12cd34ef56.json', line: 5, column: 3, message: /invalid character 'f'/u },
  { kind: 'svg', fixture: 'svg.xml', source: '<svg>\n<g>\n</svg>', sourceName: 'svg-ab12cd34ef56.svg', line: 3, column: 14, message: /Opening and ending tag mismatch/u },
  { kind: 'latex', fixture: 'latex.tectonic', source: '\\documentclass{article}\n\\begin{document}\n\n\\badcommand{x}\n\\end{document}', sourceName: 'latex-ab12cd34ef56.tex', line: 4, column: undefined, message: /Undefined control sequence/u },
  { kind: 'latex', fixture: 'latex.classic', source: '1\n2\n3\n4\n5\n\\badcommand{x}', sourceName: 'latex-ab12cd34ef56.tex', line: 6, column: undefined, message: /Undefined control sequence/u },
  { kind: 'excalidraw', fixture: 'excalidraw.json', source: '{"type":"excalidraw",\n"elements":[}', sourceName: 'excalidraw-ab12cd34ef56.excalidraw', line: 2, column: 12, message: /Unexpected token/u },
  { kind: 'matplotlib', fixture: 'matplotlib.syntax', source: 'import matplotlib.pyplot as plt\nvalues = [1, 2, 3\nplt.plot(values)\nplt.savefig("out.png")\n', sourceName: 'matplotlib-ab12cd34ef56.py', line: 3, column: 1, message: /SyntaxError: invalid syntax/u },
  { kind: 'matplotlib', fixture: 'matplotlib.indent', source: 'import os\nfor i in range(3):\nprint(i)\n', sourceName: 'matplotlib-cd34ef56ab12.py', line: 3, column: 1, message: /IndentationError/u },
  { kind: 'matplotlib', fixture: 'matplotlib.runtime', source: 'import os\nvalues = [1, 2]\nprint(missing_values)\n', sourceName: 'matplotlib-ef56ab12cd34.py', line: 3, column: undefined, message: /NameError: name 'missing_values' is not defined/u },
  { kind: 'plotly', fixture: 'plotly.library', source: 'import json\nfig = {"data": json.loads("{")}\n', sourceName: 'plotly-ab12cd34ef56.py', line: 2, column: undefined, message: /JSONDecodeError/u },
]

describe('parseRenderDiagnostic recovers the location each renderer printed', () => {
  for (const seeded of SEEDED) {
    it(`${seeded.kind}: ${seeded.fixture}`, () => {
      const diagnostic = parseRenderDiagnostic(seeded.kind, { stderr: stderrOf(seeded.fixture), stdout: '', source: seeded.source, sourceName: seeded.sourceName })
      expect(diagnostic?.line).toBe(seeded.line)
      expect(diagnostic?.column).toBe(seeded.column)
      expect(diagnostic?.message).toMatch(seeded.message)
    })
  }

  it('locates a Python SyntaxError column through the original indentation', () => {
    const stderr = '  File "/work/s.py", line 2\n    x = = 1\n        ^\nSyntaxError: invalid syntax\n'
    expect(parseRenderDiagnostic('matplotlib', { stderr, stdout: '', source: 'if True:\n        x = = 1', sourceName: 's.py' })).toMatchObject({ line: 2, column: 13 })
  })

  it('converts a character offset of an older V8 JSON message to a line and column', () => {
    const stderr = 'SyntaxError: Unexpected token } in JSON at position 14\n    at JSON.parse (<anonymous>)\n'
    expect(parseRenderDiagnostic('vega-lite', { stderr, stdout: '', source: '{\n  "a": 1,\n  }', sourceName: 'x.json' })).toMatchObject({ line: 3, column: 3 })
  })

  it('keeps the message and no location when a JSON message names none', () => {
    const stderr = 'SyntaxError: Unexpected token \'}\', "{"a": }" is not valid JSON\n'
    expect(parseRenderDiagnostic('vega-lite', { stderr, stdout: '', source: '{"a": }', sourceName: 'x.json' })).toEqual({ message: 'Unexpected token \'}\', "{"a": }" is not valid JSON' })
  })

  it('returns undefined when the output holds no diagnostic', () => {
    for (const kind of ['mermaid', 'graphviz', 'd2', 'vega-lite', 'wavedrom', 'svg', 'html', 'latex', 'pdf-page', 'excalidraw', 'matplotlib', 'plotly'] as const) {
      expect(parseRenderDiagnostic(kind, { stderr: 'Segmentation fault', stdout: '', source: 'x', sourceName: 'x' })).toBeUndefined()
    }
  })

  it('reads a Python traceback whose last frame is outside the source as an unlocated failure', () => {
    expect(parseRenderDiagnostic('matplotlib', { stderr: 'Traceback (most recent call last):\n  File "/usr/lib/other.py", line 1, in <module>\nValueError: x\n', stdout: '', source: 'x', sourceName: 'mine.py' })).toBeUndefined()
  })

  it('places a Mermaid failure at the printed upcoming text, at the end of its line, or nowhere', () => {
    const at = (context: string, ruler: number, source: string) => parseRenderDiagnostic('mermaid', {
      stderr: `Parse error on line 1:\n${context}\n${'-'.repeat(ruler)}^\nExpecting 'SEMI'`, stdout: '', source, sourceName: 'm.mmd',
    })
    expect(at('graph TDZZ', 8, 'graph TDZZ')).toMatchObject({ line: 1, column: 9 })
    expect(at('graph TD', 8, 'graph TD  ')).toMatchObject({ line: 1, column: 9 })
    expect(at('graph TD', 8, 'other')).toMatchObject({ line: 1 })
    expect(at('graph TD', 8, 'other')?.column).toBeUndefined()
    expect(at('graph TD', 8, '')?.column).toBeUndefined()
  })

  it('places a Graphviz failure only when the printed token is on the source line', () => {
    const at = (stderr: string, source: string) => parseRenderDiagnostic('graphviz', { stderr, stdout: '', source, sourceName: 'g.dot' })
    expect(at("Error: g.dot: syntax error in line 1 near 'x'\n", 'a x')).toMatchObject({ line: 1, column: 3 })
    expect(at("Error: g.dot: syntax error in line 1 near 'y'\n", 'a x')?.column).toBeUndefined()
    expect(at('Error: g.dot: syntax error in line 1\n', 'a x')?.column).toBeUndefined()
  })

  it('reads a Python frame with no printed source or final exception line', () => {
    const stderr = 'Traceback (most recent call last):\n  File "/work/s.py", line 3, in <module>'
    expect(parseRenderDiagnostic('matplotlib', { stderr, stdout: '', source: 'a\nb\nc', sourceName: 's.py' })).toEqual({ message: 'error', line: 3 })
  })

  it('excerpts and bounds a source line', () => {
    expect(excerptOfLine('a\n  b  \n', 2)).toBe('  b')
    expect(excerptOfLine('a\n\n', 2)).toBeUndefined()
    expect(excerptOfLine('a', 9)).toBeUndefined()
    expect(excerptOfLine('x'.repeat(300), 1)).toHaveLength(200)
  })
})

describe('the service reports the seeded error as RENDER_SYNTAX_ERROR with its location', () => {
  let home: string
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'dsh-render-diagnostics-')) })
  afterEach(async () => { await rm(home, { recursive: true, force: true }) })

  for (const seeded of SEEDED) {
    it(`${seeded.kind}: ${seeded.fixture}`, async () => {
      const environment = createEnvironment(() => ({ exitCode: 1, stderr: stderrOf(seeded.fixture) }))
      void new LocalAttachmentStore(environment.ctx, { dshHome: home })
      const service = new RenderServiceImpl(environment.ctx, resolveSettings({}))
      service.registerWorld({
        world: () => Promise.resolve({ fs: environment.fs, subprocess: environment.processes, workspace: WORKSPACE }),
      })
      const name = seeded.sourceName.replace(/\.[^/]*$/u, '')
      const request = { kind: seeded.kind, source: seeded.source, options: { name } }
      const rejection = await service.render(request, { signal: new AbortController().signal })
        .then(() => undefined, (error: unknown) => error)
      expect(rejection).toBeInstanceOf(RenderError)
      const error = rejection as RenderError
      expect(error.code).toBe('RENDER_SYNTAX_ERROR')
      expect(error.kind).toBe(seeded.kind)
      expect(error.line).toBe(seeded.line)
      expect(error.column).toBe(seeded.column)
      expect(error.message).toContain(`RENDER_SYNTAX_ERROR in ${seeded.kind} source at line ${seeded.line}`)
      expect(error.message).toContain('Fix the source and call render again.')
      expect(error.message).not.toContain(DIR)
      await service.dispose()
      await environment.ctx.fiber.dispose()
    })
  }

  async function failWith(options: { exitCode: number | null; stderr?: string; stdout?: string; signal?: NodeJS.Signals | null }, kind: RenderKind = 'graphviz', source = 'digraph {}'): Promise<RenderError> {
    const environment = createEnvironment(() => options)
    void new LocalAttachmentStore(environment.ctx, { dshHome: home })
    const service = new RenderServiceImpl(environment.ctx, resolveSettings({}))
    service.registerWorld({ world: () => Promise.resolve({ fs: environment.fs, subprocess: environment.processes, workspace: WORKSPACE }) })
    const error = await service.render({ kind, source, options: { name: 'x' } }, { signal: new AbortController().signal }).then(() => undefined, (cause: unknown) => cause)
    await service.dispose()
    await environment.ctx.fiber.dispose()
    return error as RenderError
  }

  it('reports an exit code without publishing authorization headers, cookies, or absolute paths', async () => {
    const sensitive = ['Authorization: Bearer unique-token', 'Cookie: session=cookie-secret', '/Users/host/private.txt', 'API_TOKEN=abc123']
    const error = await failWith({ exitCode: 3, stderr: sensitive.join('\n') })
    expect(error.code).toBe('RENDER_FAILED')
    expect(error.message).toContain('exited with code 3')
    for (const marker of ['unique-token', 'cookie-secret', '/Users/host/private.txt', 'abc123']) {
      expect(error.message).not.toContain(marker)
    }
  })

  it('names the signal when the renderer was stopped and keeps raw stdout private', async () => {
    expect((await failWith({ exitCode: null, signal: 'SIGSEGV' })).message).toContain('was stopped by SIGSEGV')
    expect((await failWith({ exitCode: null })).message).toContain('was stopped by a signal')
    const stdoutFailure = await failWith({ exitCode: 1, stdout: 'stdout-secret' })
    expect(stdoutFailure).toMatchObject({ code: 'RENDER_FAILED' })
    expect(stdoutFailure.message).not.toContain('stdout-secret')
  })

  it('reports an unlocated syntax error without a source quotation', async () => {
    const error = await failWith({ exitCode: 1, stderr: 'SyntaxError: Unexpected token \'}\', "{"a": }" is not valid JSON\n' }, 'vega-lite')
    expect(error.code).toBe('RENDER_SYNTAX_ERROR')
    expect(error.message).toMatch(/^RENDER_SYNTAX_ERROR in vega-lite source\./u)
    expect(error.line).toBeUndefined()
  })

  it('reports a source location without publishing either the diagnostic text or the source line', async () => {
    const error = await failWith(
      { exitCode: 1, stderr: "Error: x.dot: syntax error in line 2 near 'diagnostic-secret'\n" },
      'graphviz',
      'digraph {\n  diagnostic-secret source-secret /Users/host/private.txt\n}',
    )
    expect(error).toMatchObject({ code: 'RENDER_SYNTAX_ERROR', line: 2, column: 3 })
    expect(error.excerpt).toBeUndefined()
    for (const marker of ['diagnostic-secret', 'source-secret', '/Users/host/private.txt']) {
      expect(error.message).not.toContain(marker)
    }
  })

  it('quotes nothing when the reported line lies outside the source', async () => {
    const error = await failWith({ exitCode: 1, stderr: 'Error: g.dot: syntax error in line 99\n' })
    expect(error.message).toContain('at line 99.')
    expect(error.message).not.toContain('99 |')
  })

  it('reports a pdf-page failure without reading a diagnostic from the PDF tool', async () => {
    const environment = createEnvironment(() => ({ exitCode: 1, stderr: stderrOf('pdf-page.xref') }))
    void new LocalAttachmentStore(environment.ctx, { dshHome: home })
    environment.fs.put(`${WORKSPACE}/a.pdf`, '%PDF')
    const service = new RenderServiceImpl(environment.ctx, resolveSettings({}))
    service.registerWorld({ world: () => Promise.resolve({ fs: environment.fs, subprocess: environment.processes, workspace: WORKSPACE }) })
    const error = await service.render({ kind: 'pdf-page', source: 'a.pdf' }, { signal: new AbortController().signal }).then(() => undefined, (cause: unknown) => cause as RenderError)
    expect(error).toMatchObject({ code: 'RENDER_FAILED' })
    expect(error?.message).not.toContain("Couldn't read xref table")
    await service.dispose()
    await environment.ctx.fiber.dispose()
  })
})
