/**
 * Built-in renderer command lines, limits, and option defaults. They apply only through
 * `resolveSettings()` in `./config.ts`; every value can be replaced from `cordis.yml`.
 * @module @moonweaveai/cantilune-experimental-render/defaults
 */

import type { LookSettings, RenderCommandTemplate, RenderDefaults, RenderKind, RenderLimits, RendererSpec } from './types.ts'

/** Placeholders an argv template may contain, substituted per request. */
export const PLACEHOLDERS: readonly string[] = [
  'input', 'output', 'outputStem', 'intermediate', 'dir', 'format', 'width', 'height', 'scale', 'dpi', 'page', 'background',
]

/** Kinds whose source is a script that writes the output itself through `RENDER_OUTPUT`. */
export const SCRIPT_KINDS: readonly RenderKind[] = ['matplotlib', 'plotly']

/** Environment variable names the service sets for script kinds; configuration cannot define them. */
export const RESERVED_ENV_PREFIX = 'RENDER_'

/** Every kind in a stable order. */
export const RENDER_KINDS: readonly RenderKind[] = [
  'mermaid', 'graphviz', 'd2', 'vega-lite', 'wavedrom', 'svg', 'html', 'latex', 'pdf-page', 'excalidraw', 'matplotlib', 'plotly',
]

/** Source file extension written for each kind; `pdf-page` reads an existing PDF. */
export const SOURCE_EXTENSIONS: Readonly<Record<RenderKind, string>> = {
  'mermaid': 'mmd',
  'graphviz': 'dot',
  'd2': 'd2',
  'vega-lite': 'vl.json',
  'wavedrom': 'json',
  'svg': 'svg',
  'html': 'html',
  'latex': 'tex',
  'pdf-page': 'pdf',
  'excalidraw': 'excalidraw',
  'matplotlib': 'py',
  'plotly': 'py',
}

const MIB = 1024 * 1024

const chromium: RenderCommandTemplate = [
  'chromium', '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  '--blink-settings=scriptEnabled=false', '--user-data-dir=/tmp/cantilune-render-chromium',
  '--window-size={width},{height}', '--screenshot={output}', 'file://{input}',
]

const mermaid: RenderCommandTemplate = [
  'mmdc', '-i', '{input}', '-o', '{output}', '-s', '{scale}', '-w', '{width}', '-H', '{height}', '-b', '{background}',
  '-p', '/opt/cantilune/puppeteer-config.json',
]

const pdftoppm = (source: string): RenderCommandTemplate => [
  'pdftoppm', '-png', '-r', '{dpi}', '-f', '{page}', '-l', '{page}', '-singlefile', source, '{outputStem}',
]

function spec(
  commands: RendererSpec['commands'],
  timeoutMs: number,
  extra: Partial<Pick<RendererSpec, 'maxSourceBytes' | 'env'>> = {},
): RendererSpec {
  return { commands, timeoutMs, maxSourceBytes: extra.maxSourceBytes ?? MIB, maxOutputBytes: 16 * MIB, env: extra.env ?? {} }
}

/** Built-in renderer settings by kind. */
export const DEFAULT_RENDERERS: Readonly<Record<RenderKind, RendererSpec>> = {
  'mermaid': spec({ png: [mermaid], svg: [mermaid] }, 60_000),
  'graphviz': spec({ png: [['dot', '-T{format}', '-o', '{output}', '{input}']], svg: [['dot', '-T{format}', '-o', '{output}', '{input}']] }, 30_000),
  'd2': spec({ png: [['d2', '{input}', '{output}']], svg: [['d2', '{input}', '{output}']] }, 60_000),
  'vega-lite': spec({
    png: [['vl2png', '-s', '{scale}', '{input}', '{output}']],
    svg: [['vl2svg', '{input}', '{output}']],
  }, 60_000),
  'wavedrom': spec({
    png: [['wavedrom-cli', '-i', '{input}', '-p', '{output}']],
    svg: [['wavedrom-cli', '-i', '{input}', '-s', '{output}']],
  }, 30_000),
  'svg': spec({ png: [['rsvg-convert', '-w', '{width}', '-b', '{background}', '-o', '{output}', '{input}']] }, 30_000),
  'html': spec({ png: [chromium] }, 60_000),
  'latex': spec({
    png: [
      ['tectonic', '-X', 'compile', '--outdir', '{dir}', '{input}'],
      pdftoppm('{intermediate}'),
    ],
  }, 180_000),
  'pdf-page': spec({ png: [pdftoppm('{input}')] }, 60_000, { maxSourceBytes: 64 * MIB }),
  'excalidraw': spec({ png: [['excalidraw_export', '--png', '{input}']], svg: [['excalidraw_export', '{input}']] }, 60_000),
  'matplotlib': spec({ png: [['python3', '{input}']], svg: [['python3', '{input}']] }, 120_000, { env: { MPLBACKEND: 'Agg' } }),
  'plotly': spec({ png: [['python3', '{input}']], svg: [['python3', '{input}']] }, 120_000),
}

/** Built-in request-independent limits. */
export const DEFAULT_LIMITS: RenderLimits = { maxDimension: 4096, maxDpi: 600, maxScale: 4, maxPages: 8 }

/** Built-in option defaults. */
export const DEFAULT_OPTION_VALUES: RenderDefaults = {
  format: 'png', width: 1024, height: 768, scale: 1, dpi: 144, background: 'white',
}

/** Built-in output directory, relative to the Session workspace. */
export const DEFAULT_OUTPUT_DIR = '.cantilune/render'

/** Built-in termination grace in milliseconds. */
export const DEFAULT_GRACE_MS = 2_000

/** Built-in bytes of renderer output kept for diagnostics. */
export const DEFAULT_DIAGNOSTIC_BYTES = 32_768

/** Built-in settings of `look`. */
export const DEFAULT_LOOK: LookSettings = {
  maxEdge: 1568,
  maxBytes: 4 * MIB,
  maxSourceBytes: 32 * MIB,
  maxRounds: 3,
  timeoutMs: 90_000,
  settleMs: 500,
  viewport: { width: 1280, height: 800 },
}
