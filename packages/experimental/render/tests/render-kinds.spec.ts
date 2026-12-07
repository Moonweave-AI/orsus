/**
 * Every kind renders a fixture through a test-owned environment: the spec asserts the exact argv the process seam
 * receives, the files written into the workspace, and the attachment the caller gets back.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import LocalAttachmentStore from '@moonweaveai/cantilune-attachment-local'
import { RenderServiceImpl, resolveSettings } from '../src/index.ts'
import type { RenderKind, RenderOptions, RenderResult } from '../src/index.ts'
import { createEnvironment, PNG_1X1, WORKSPACE } from './support.ts'
import type { MemoryFileSystem } from './support.ts'

const DIR = `${WORKSPACE}/.cantilune/render`
const SVG_OUTPUT = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10" onclick="x()"/></svg>'

interface Case {
  readonly kind: RenderKind
  readonly source: string
  readonly options: RenderOptions
  /** Exact argv of every step, in order, for the first output. */
  readonly argv: readonly (readonly string[])[]
  /** Source file the renderer reads, relative to the render directory, and its exact content. */
  readonly sourceFile?: { readonly name: string; readonly content: string }
  readonly env?: Readonly<Record<string, string>>
}

const CASES: readonly Case[] = [
  {
    kind: 'mermaid', source: 'graph TD\n  A-->B', options: { name: 'fixture', width: 800, height: 600, scale: 2, background: 'transparent' },
    argv: [['mmdc', '-i', `${DIR}/fixture.mmd`, '-o', `${DIR}/fixture.png`, '-s', '2', '-w', '800', '-H', '600', '-b', 'transparent', '-p', '/opt/cantilune/puppeteer-config.json']],
    sourceFile: { name: 'fixture.mmd', content: 'graph TD\n  A-->B' },
  },
  {
    kind: 'graphviz', source: 'digraph { a -> b }', options: { name: 'fixture' },
    argv: [['dot', '-Tpng', '-o', `${DIR}/fixture.png`, `${DIR}/fixture.dot`]],
    sourceFile: { name: 'fixture.dot', content: 'digraph { a -> b }' },
  },
  {
    kind: 'd2', source: 'a -> b', options: { name: 'fixture' },
    argv: [['d2', `${DIR}/fixture.d2`, `${DIR}/fixture.png`]],
    sourceFile: { name: 'fixture.d2', content: 'a -> b' },
  },
  {
    kind: 'vega-lite', source: '{"mark":"bar"}', options: { name: 'fixture', scale: 3 },
    argv: [['vl2png', '-s', '3', `${DIR}/fixture.vl.json`, `${DIR}/fixture.png`]],
    sourceFile: { name: 'fixture.vl.json', content: '{"mark":"bar"}' },
  },
  {
    kind: 'wavedrom', source: '{signal:[{name:"clk",wave:"p."}]}', options: { name: 'fixture' },
    argv: [['wavedrom-cli', '-i', `${DIR}/fixture.json`, '-p', `${DIR}/fixture.png`]],
    sourceFile: { name: 'fixture.json', content: '{signal:[{name:"clk",wave:"p."}]}' },
  },
  {
    kind: 'svg', source: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>', options: { name: 'fixture', width: 200 },
    argv: [['rsvg-convert', '-w', '200', '-b', 'white', '-o', `${DIR}/fixture.png`, `${DIR}/fixture.svg`]],
    sourceFile: { name: 'fixture.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"></circle></svg>' },
  },
  {
    kind: 'html', source: '<h1>Hello</h1>', options: { name: 'fixture', width: 640, height: 480 },
    argv: [[
      'chromium', '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--blink-settings=scriptEnabled=false',
      '--user-data-dir=/tmp/cantilune-render-chromium', '--window-size=640,480', `--screenshot=${DIR}/fixture.png`, `file://${DIR}/fixture.html`,
    ]],
    sourceFile: { name: 'fixture.html', content: '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Hello</h1></body></html>\n' },
  },
  {
    kind: 'latex', source: '\\documentclass{article}\\begin{document}x\\end{document}', options: { name: 'fixture', dpi: 200 },
    argv: [
      ['tectonic', '-X', 'compile', '--outdir', DIR, `${DIR}/fixture.tex`],
      ['pdftoppm', '-png', '-r', '200', '-f', '1', '-l', '1', '-singlefile', `${DIR}/fixture.pdf`, `${DIR}/fixture-p1`],
    ],
    sourceFile: { name: 'fixture.tex', content: '\\documentclass{article}\\begin{document}x\\end{document}' },
  },
  {
    kind: 'excalidraw', source: '{"type":"excalidraw","elements":[]}', options: { name: 'fixture' },
    argv: [['excalidraw_export', '--png', `${DIR}/fixture.excalidraw`]],
    sourceFile: { name: 'fixture.excalidraw', content: '{"type":"excalidraw","elements":[]}' },
  },
  {
    kind: 'matplotlib', source: 'import matplotlib.pyplot as plt', options: { name: 'fixture' },
    argv: [['python3', `${DIR}/fixture.py`]],
    sourceFile: { name: 'fixture.py', content: 'import matplotlib.pyplot as plt' },
    env: { MPLBACKEND: 'Agg', RENDER_OUTPUT: `${DIR}/fixture.png`, RENDER_FORMAT: 'png' },
  },
  {
    kind: 'plotly', source: 'import plotly', options: { name: 'fixture' },
    argv: [['python3', `${DIR}/fixture.py`]],
    sourceFile: { name: 'fixture.py', content: 'import plotly' },
    env: { RENDER_OUTPUT: `${DIR}/fixture.png`, RENDER_FORMAT: 'png' },
  },
]

let home: string
let fixture: ReturnType<typeof createEnvironment>
let service: RenderServiceImpl

function setup(script: Parameters<typeof createEnvironment>[0]): void {
  fixture = createEnvironment(script)
  const ctx: Context = fixture.ctx
  void new LocalAttachmentStore(ctx, { dshHome: home })
  service = new RenderServiceImpl(ctx, resolveSettings({}))
  service.registerWorld({ world: () => Promise.resolve({ fs: fixture.fs, subprocess: fixture.processes, workspace: WORKSPACE }) })
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-render-kinds-'))
})

afterEach(async () => {
  await service.dispose()
  await fixture.ctx.fiber.dispose()
  await rm(home, { recursive: true, force: true })
})

/** Script that writes a PNG at the output the last step names. */
function writePng(fs: MemoryFileSystem, argv: readonly string[]): void {
  const target = argv.find(arg => arg.startsWith(`${DIR}/`) && arg.endsWith('.png')) ?? argv.find(arg => arg.startsWith(`${DIR}/fixture-p`))
  if (argv[0] === 'tectonic') fs.put(`${DIR}/fixture.pdf`, '%PDF')
  else if (argv[0] === 'python3') return
  else if (argv[0] === 'pdftoppm') fs.put(`${argv.at(-1)}.png`, PNG_1X1)
  else if (argv[0] === 'chromium') fs.put(`${DIR}/fixture.png`, PNG_1X1)
  else if (argv[0] === 'excalidraw_export') fs.put(`${DIR}/fixture.png`, PNG_1X1)
  else if (target !== undefined) fs.put(target, PNG_1X1)
}

async function readFile(ctx: Context, name: string, attachment: RenderResult['outputs'][number]['attachment']): Promise<string> {
  expect(attachment.kind).toBe('file')
  if (attachment.kind !== 'file') return ''
  const chunks: Buffer[] = []
  for await (const chunk of ctx.attachments.readFileStream(attachment.ref)) chunks.push(Buffer.from(chunk))
  expect(name).toBe(attachment.ref.name)
  return Buffer.concat(chunks).toString('utf8')
}

describe('every kind renders a fixture through the environment process seam', () => {
  for (const testCase of CASES) {
    it(`${testCase.kind}: exact argv, written source, and a PNG attachment`, async () => {
      setup((spec, fs) => {
        if (testCase.kind === 'matplotlib' || testCase.kind === 'plotly') fs.put(spec.env?.RENDER_OUTPUT ?? '', PNG_1X1)
        else writePng(fs, spec.argv)
        return {}
      })
      const request = { kind: testCase.kind, source: testCase.source, options: testCase.options }
      const result = await service.render(request, { signal: new AbortController().signal })

      expect(fixture.processes.spawns.map(spawn => spawn.argv)).toEqual(testCase.argv)
      for (const spawn of fixture.processes.spawns) {
        expect(spawn.cwd).toBe(WORKSPACE)
        expect(spawn.stdio.stdin).toBe('ignore')
        expect(spawn.env).toEqual(testCase.env ?? {})
      }
      expect(fixture.fs.text(`${DIR}/${testCase.sourceFile?.name ?? ''}`)).toBe(testCase.sourceFile?.content)
      expect(result.kind).toBe(testCase.kind)
      expect(result.sourcePath).toBe(`.cantilune/render/${testCase.sourceFile?.name ?? ''}`)
      expect(result.outputs).toHaveLength(1)
      const [output] = result.outputs
      expect(output?.format).toBe('png')
      expect(output?.path).toMatch(/^\.cantilune\/render\/fixture(?:-p1)?\.png$/u)
      expect(output?.bytes).toBe(PNG_1X1.byteLength)
      expect(output?.attachment.kind).toBe('image')
      if (output?.attachment.kind !== 'image') throw new Error('expected an image attachment')
      const stored = await fixture.ctx.attachments.readImage(output.attachment.ref)
      expect(stored.ref.mediaType).toBe('image/png')
      expect(stored.ref.width).toBe(1)
    })
  }

  it('pdf-page rasterizes each chosen page of a workspace PDF at the chosen resolution', async () => {
    setup((spec, fs) => {
      fs.put(`${spec.argv.at(-1)}.png`, PNG_1X1)
      return {}
    })
    fixture.fs.put(`${WORKSPACE}/paper.pdf`, '%PDF-1.7')
    const result = await service.render({ kind: 'pdf-page', source: 'paper.pdf', options: { name: 'fixture', pages: [2, 5], dpi: 200 } }, { signal: new AbortController().signal })
    expect(fixture.processes.spawns.map(spawn => spawn.argv)).toEqual([
      ['pdftoppm', '-png', '-r', '200', '-f', '2', '-l', '2', '-singlefile', `${WORKSPACE}/paper.pdf`, `${DIR}/fixture-p2`],
      ['pdftoppm', '-png', '-r', '200', '-f', '5', '-l', '5', '-singlefile', `${WORKSPACE}/paper.pdf`, `${DIR}/fixture-p5`],
    ])
    expect(result.sourcePath).toBe('paper.pdf')
    expect(result.outputs.map(output => [output.path, output.page])).toEqual([
      ['.cantilune/render/fixture-p2.png', 2],
      ['.cantilune/render/fixture-p5.png', 5],
    ])
    expect(fixture.fs.files.has(`${DIR}/fixture.pdf`)).toBe(false)
  })

  it('writes SVG to the workspace unchanged and attaches a sanitized copy', async () => {
    setup((spec, fs) => {
      fs.put(spec.argv[spec.argv.indexOf('-o') + 1] ?? '', SVG_OUTPUT)
      return {}
    })
    const result = await service.render({ kind: 'graphviz', source: 'digraph {}', options: { name: 'fixture', format: 'svg' } }, { signal: new AbortController().signal })
    expect(fixture.processes.spawns[0]?.argv).toEqual(['dot', '-Tsvg', '-o', `${DIR}/fixture.svg`, `${DIR}/fixture.dot`])
    const [output] = result.outputs
    if (output === undefined) throw new Error('expected one output')
    expect(fixture.fs.text(`${DIR}/fixture.svg`)).toBe(SVG_OUTPUT)
    expect(output.format).toBe('svg')
    const attached = await readFile(fixture.ctx, 'fixture.svg', output.attachment)
    expect(attached).not.toContain('script')
    expect(attached).not.toContain('onclick')
    expect(attached).toContain('<rect')
    expect(result.sanitization).toEqual({ removedElements: 1, removedAttributes: 1 })
  })

  it('sanitizes SVG and HTML sources before the renderer reads them', async () => {
    setup((spec, fs) => {
      fs.put(`${DIR}/fixture.png`, PNG_1X1)
      void spec
      return {}
    })
    const html = await service.render({ kind: 'html', source: '<p onclick="steal()">ok</p><script>fetch("//evil")</script>', options: { name: 'fixture' } }, { signal: new AbortController().signal })
    expect(fixture.fs.text(`${DIR}/fixture.html`)).toBe('<!doctype html><html><head><meta charset="utf-8"></head><body><p>ok</p></body></html>\n')
    expect(html.sanitization).toEqual({ removedElements: 1, removedAttributes: 1 })
    const svg = await service.render({ kind: 'svg', source: '<svg xmlns="http://www.w3.org/2000/svg"><script>x</script><circle r="1"/></svg>', options: { name: 'fixture' } }, { signal: new AbortController().signal })
    expect(fixture.fs.text(`${DIR}/fixture.svg`)).not.toContain('script')
    expect(svg.sanitization).toEqual({ removedElements: 1, removedAttributes: 0 })
  })
})

describe('kinds fail loud before rendering', () => {
  it('lists every kind with a fixture', () => {
    expect(new Set([...CASES.map(testCase => testCase.kind), 'pdf-page']).size).toBe(12)
  })

  it('reports a missing renderer executable', async () => {
    setup(() => ({}))
    fixture.processes.missing.add('dot')
    await expect(service.render({ kind: 'graphviz', source: 'digraph {}' }, { signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: 'RENDER_RENDERER_MISSING', kind: 'graphviz' })
    expect(fixture.processes.spawns).toHaveLength(0)
  })
})
