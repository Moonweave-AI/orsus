/**
 * Render vocabulary: kinds, requests, resolved specifications, and results.
 * Contains only types so Client programs can import it; the service contract lives in `./service-types.ts`.
 * @module @moonweaveai/cantilune-experimental-render/types
 */

import type { FileAttachmentRef, ImageAttachmentRef } from '@moonweaveai/cantilune-attachment'

/** Source languages `render` accepts; `pdf-page` takes a PDF path instead of source text. */
export type RenderKind =
  | 'mermaid'
  | 'graphviz'
  | 'd2'
  | 'vega-lite'
  | 'wavedrom'
  | 'svg'
  | 'html'
  | 'latex'
  | 'pdf-page'
  | 'excalidraw'
  | 'matplotlib'
  | 'plotly'

/** Output file format written to the workspace. */
export type RenderFormat = 'png' | 'svg'

/** Caller-supplied options; absent fields are filled by `resolve()` from validated config. */
export interface RenderOptions {
  /** Output format; defaults to `config.defaults.format` and must be one the kind supports. */
  readonly format?: RenderFormat | undefined
  /** Output width in pixels for raster output. */
  readonly width?: number | undefined
  /** Output height in pixels for raster output. */
  readonly height?: number | undefined
  /** Device scale factor for kinds that scale their output. */
  readonly scale?: number | undefined
  /** Rasterization resolution in dots per inch (`pdf-page`, `latex`). */
  readonly dpi?: number | undefined
  /** CSS color used behind transparent content in raster output. */
  readonly background?: string | undefined
  /** 1-based page numbers to rasterize (`pdf-page` only). */
  readonly pages?: readonly number[] | undefined
  /** Output file stem inside the render directory; defaults to a hash of the request. */
  readonly name?: string | undefined
}

/** Request passed to `ctx.render.render()`. */
export interface RenderRequest {
  /** Source language, or `pdf-page`. */
  readonly kind: RenderKind
  /** Source text, or the workspace path of a PDF for `pdf-page`. */
  readonly source: string
  /** Optional rendering options. */
  readonly options?: RenderOptions | undefined
}

/** One argv template; `{placeholder}` tokens are substituted per request. */
export type RenderCommandTemplate = readonly string[]

/** Fully resolved renderer settings of one kind. */
export interface RendererSpec {
  /** Ordered argv templates per supported output format; a missing format is unsupported. */
  readonly commands: Readonly<Partial<Record<RenderFormat, readonly RenderCommandTemplate[]>>>
  /** Wall-clock limit for all steps of one render, in milliseconds. */
  readonly timeoutMs: number
  /** Largest accepted source in UTF-8 bytes (PDF files for `pdf-page`). */
  readonly maxSourceBytes: number
  /** Largest accepted output file in bytes. */
  readonly maxOutputBytes: number
  /** Environment entries passed to every step. */
  readonly env: Readonly<Record<string, string>>
}

/** Request-independent limits applied while resolving a request. */
export interface RenderLimits {
  /** Largest `width` or `height` in pixels. */
  readonly maxDimension: number
  /** Largest `dpi`. */
  readonly maxDpi: number
  /** Largest `scale`. */
  readonly maxScale: number
  /** Most pages one `pdf-page` request may rasterize. */
  readonly maxPages: number
}

/** Values `resolve()` applies when a request omits an option. */
export interface RenderDefaults {
  /** Default output format. */
  readonly format: RenderFormat
  /** Default raster width in pixels. */
  readonly width: number
  /** Default raster height in pixels. */
  readonly height: number
  /** Default scale factor. */
  readonly scale: number
  /** Default rasterization resolution. */
  readonly dpi: number
  /** Default background color. */
  readonly background: string
}

/** Where the renderer's execution world comes from. */
export type RenderWorldMode = 'binding' | 'realm'

/** Fully resolved settings of the `look` tool. */
export interface LookSettings {
  /** Largest edge in pixels of a returned image; also the edge used when a request gives no `size`. */
  readonly maxEdge: number
  /** Largest encoded size in bytes of a returned image. */
  readonly maxBytes: number
  /** Largest workspace file in bytes accepted for a file, PDF, or render-result target. */
  readonly maxSourceBytes: number
  /** Rounds of render, look, and fix the `check-your-visual-work` skill allows before it stops. */
  readonly maxRounds: number
  /** Wall-clock limit for one `look` call in milliseconds. */
  readonly timeoutMs: number
  /** Milliseconds a URL page keeps rendering after its load event before the screenshot. */
  readonly settleMs: number
  /** Browser viewport in pixels for URL targets. */
  readonly viewport: { readonly width: number; readonly height: number }
}

/** Fully resolved plugin settings produced once at load. */
export interface RenderSettings {
  /** `binding`: the calling Agent's isolated environment; `realm`: services of the plugin's own realm. */
  readonly world: RenderWorldMode
  /** Workspace-relative directory receiving sources and outputs. */
  readonly outputDir: string
  /** Milliseconds a terminated renderer gets before force kill. */
  readonly graceMs: number
  /** Bytes of stdout and stderr kept for diagnostics. */
  readonly diagnosticBytes: number
  /** Request-independent limits. */
  readonly limits: RenderLimits
  /** Option defaults. */
  readonly defaults: RenderDefaults
  /** Settings of `look`. */
  readonly look: LookSettings
  /** Renderer settings by kind. */
  readonly renderers: Readonly<Record<RenderKind, RendererSpec>>
}

/** Fully resolved request: every option has a value. */
export interface RenderSpec {
  /** Source language. */
  readonly kind: RenderKind
  /** Output format. */
  readonly format: RenderFormat
  /** Source text, or the PDF path for `pdf-page`. */
  readonly source: string
  /** Output file stem. */
  readonly stem: string
  /** Raster width in pixels. */
  readonly width: number
  /** Raster height in pixels. */
  readonly height: number
  /** Scale factor. */
  readonly scale: number
  /** Rasterization resolution. */
  readonly dpi: number
  /** Background color. */
  readonly background: string
  /** Pages to rasterize: `[1]` unless `pdf-page` lists others. */
  readonly pages: readonly number[]
  /** Settings of the selected renderer. */
  readonly renderer: RendererSpec
}

/** Durable reference to an output the model or a human can open. */
export type RenderAttachment =
  | { readonly kind: 'image'; readonly ref: ImageAttachmentRef }
  | { readonly kind: 'file'; readonly ref: FileAttachmentRef }

/** One rendered output file. */
export interface RenderedOutput {
  /** Path of the raw output in the execution world, relative to the Session workspace. */
  readonly path: string
  /** Format of the output. */
  readonly format: RenderFormat
  /** Size of the raw output in bytes. */
  readonly bytes: number
  /** Page number for `pdf-page` outputs. */
  readonly page?: number | undefined
  /** Attachment for the output: the PNG itself, or the sanitized SVG. */
  readonly attachment: RenderAttachment
}

/** Counts of markup removed while sanitizing SVG or HTML. */
export interface SanitizationReport {
  /** Elements dropped (scripts, foreign objects, frames, unlisted tags). */
  readonly removedElements: number
  /** Attributes dropped (event handlers, script URLs, unlisted names). */
  readonly removedAttributes: number
}

/** Result of one successful render. */
export interface RenderResult {
  /** Source language. */
  readonly kind: RenderKind
  /** Workspace-relative path of the source file the renderer read; the PDF path for `pdf-page`. */
  readonly sourcePath: string
  /** Outputs in page order. */
  readonly outputs: readonly RenderedOutput[]
  /** Sanitization applied to the source or outputs, present when SVG or HTML was sanitized. */
  readonly sanitization?: SanitizationReport | undefined
}

/** What a `look` target names. */
export type LookTargetKind = 'file' | 'url' | 'render' | 'pdf-page' | 'window'

/** Pixel region of the full-size image to keep. */
export interface LookCrop {
  /** Left edge in pixels. */
  readonly x: number
  /** Top edge in pixels. */
  readonly y: number
  /** Width in pixels. */
  readonly width: number
  /** Height in pixels. */
  readonly height: number
}

/** Request passed to `ctx.render.look()`. */
export interface LookRequest {
  /**
   * What to look at: a workspace file path (image, SVG, HTML, or PDF), `path.pdf#page=N`, an `http` or `https` URL,
   * `render:<name>` for a `render` result filename or stem (with an optional `#page=N`), or `window:<appHandle>#<windowId>`.
   */
  readonly target: string
  /** Largest edge in pixels of the returned image; defaults to `look.maxEdge`. */
  readonly size?: number | undefined
  /** Region of the full-size image to keep before scaling. */
  readonly crop?: LookCrop | undefined
}

/** Result of one successful `look`. */
export interface LookResult {
  /** What the target named. */
  readonly kind: LookTargetKind
  /** The target as the caller wrote it, without a URL's query or fragment. */
  readonly target: string
  /** Width in pixels of the full-size image before cropping and scaling. */
  readonly fullWidth: number
  /** Height in pixels of the full-size image before cropping and scaling. */
  readonly fullHeight: number
  /** Whether a crop region was applied. */
  readonly cropped: boolean
  /** The image the model sees. */
  readonly image: ImageAttachmentRef
}
