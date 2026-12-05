/**
 * The model-facing `render` tool: a thin Consumer of `ctx.render`.
 * Its card is the generic tool card; the PNG outputs ride the result as image blocks the conversation already displays,
 * and `presentationMeta` keeps the workspace paths for replay.
 * @module @moonweaveai/dsh-experimental-render/tool
 */

import { AttachmentId } from '@moonweaveai/dsh-attachment'
import type { ImageAttachmentRef } from '@moonweaveai/dsh-attachment'
import { defineTool } from '@moonweaveai/dsh-tools'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import { RENDER_KINDS } from './defaults.ts'
import type { RenderService } from './service-types.ts'
import type { LookRequest, LookResult, LookTargetKind, RenderKind, RenderOptions, RenderResult } from './types.ts'

const IMAGE_REF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: true,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', const: 'image/png', required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    name: { type: 'string' },
  },
} as const

const FILE_REF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: true,
  properties: {
    attachmentId: { type: 'string', required: true },
    name: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
  },
} as const

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: RENDER_KINDS, required: true },
    sourcePath: { type: 'string', required: true, description: 'Workspace-relative path of the source file the renderer read.' },
    outputs: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true, description: 'Workspace-relative path of the raw output.' },
          format: { type: 'string', enum: ['png', 'svg'], required: true },
          bytes: { type: 'integer', required: true },
          page: { type: 'integer' },
          attachment: {
            required: true,
            oneOf: [
              { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', const: 'image', required: true }, ref: IMAGE_REF_SCHEMA } },
              { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', const: 'file', required: true }, ref: FILE_REF_SCHEMA } },
            ],
          },
        },
      },
    },
    sanitization: {
      type: 'object',
      additionalProperties: false,
      properties: {
        removedElements: { type: 'integer', required: true },
        removedAttributes: { type: 'integer', required: true },
      },
    },
  },
} as const

type ToolValue = {
  kind: RenderKind
  sourcePath: string
  outputs: {
    path: string
    format: 'png' | 'svg'
    bytes: number
    page?: number
    attachment:
      | { kind: 'image'; ref: { attachmentId: string; mediaType: 'image/png'; bytes: number; width: number; height: number; name?: string } }
      | { kind: 'file'; ref: { attachmentId: string; name: string; bytes: number } }
  }[]
  sanitization?: { removedElements: number; removedAttributes: number }
}

function toValue(result: RenderResult): ToolValue {
  return {
    kind: result.kind,
    sourcePath: result.sourcePath,
    outputs: result.outputs.map(output => ({
      path: output.path,
      format: output.format,
      bytes: output.bytes,
      ...output.page === undefined ? {} : { page: output.page },
      attachment: output.attachment.kind === 'image'
        ? {
          kind: 'image' as const,
          ref: {
            attachmentId: output.attachment.ref.attachmentId,
            // The service stores every raster output as PNG.
            mediaType: 'image/png' as const,
            bytes: output.attachment.ref.bytes,
            width: output.attachment.ref.width,
            height: output.attachment.ref.height,
            ...output.attachment.ref.name === undefined ? {} : { name: output.attachment.ref.name },
          },
        }
        : { kind: 'file' as const, ref: { attachmentId: output.attachment.ref.attachmentId, name: output.attachment.ref.name, bytes: output.attachment.ref.bytes } },
    })),
    ...result.sanitization === undefined ? {} : { sanitization: { ...result.sanitization } },
  }
}

function imageRef(ref: Extract<ToolValue['outputs'][number]['attachment'], { kind: 'image' }>['ref']): ImageAttachmentRef {
  return {
    attachmentId: AttachmentId(ref.attachmentId),
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
    ...ref.name === undefined ? {} : { name: ref.name },
  }
}

function summary(value: ToolValue): string {
  const lines = value.outputs.map((output) => {
    const dimensions = output.attachment.kind === 'image' ? `, ${output.attachment.ref.width}x${output.attachment.ref.height} px` : ''
    const page = output.page === undefined ? '' : ` page ${output.page}`
    return `${value.kind}${page} -> ${output.path} (${output.format}${dimensions}, ${output.bytes} bytes)`
  })
  const { sanitization } = value
  const note = sanitization === undefined || sanitization.removedElements + sanitization.removedAttributes === 0
    ? ''
    : `\nSanitized: removed ${sanitization.removedElements} elements and ${sanitization.removedAttributes} attributes (scripts, event handlers, external references).`
  return `${lines.join('\n')}\nSource: ${value.sourcePath}${note}`
}

/**
 * Build the `render` tool over a render service.
 * @param service - the service the tool consumes.
 * @returns the tool definition to register on `ctx.tools`.
 */
export function createRenderTool(service: Pick<RenderService, 'render'>): ToolDefinition {
  return defineTool({
    name: 'render',
    description: 'Render source text into an image with a deterministic renderer inside your environment, and save it in the workspace. '
      + 'kind: mermaid, graphviz (DOT), d2, vega-lite (JSON), wavedrom (JSON), svg, html (screenshot), latex (complete document), excalidraw (JSON), '
      + 'matplotlib or plotly (Python script that saves its figure to the path in the RENDER_OUTPUT environment variable), '
      + 'pdf-page (source is the workspace path of a PDF; renders the pages in options.pages). '
      + 'PNG comes back as an image; SVG is saved to the workspace and attached as a file. '
      + 'A rejected source fails with RENDER_SYNTAX_ERROR and the line and column; fix that line and call render again.',
    parameters: {
      kind: { type: 'string', enum: RENDER_KINDS, required: true, description: 'Source language.' },
      source: { type: 'string', required: true, description: 'Source text, or the workspace path of a PDF for pdf-page.' },
      options: {
        type: 'object',
        additionalProperties: false,
        description: 'Optional; an option a kind does not use is refused. Omitted values come from deployment configuration.',
        properties: {
          format: { type: 'string', enum: ['png', 'svg'], description: 'Output format; svg only where the kind produces it.' },
          width: { type: 'integer', description: 'Output width in pixels.' },
          height: { type: 'integer', description: 'Output height in pixels.' },
          scale: { type: 'number', description: 'Scale factor for kinds that scale their output.' },
          dpi: { type: 'integer', description: 'Rasterization resolution for pdf-page and latex.' },
          background: { type: 'string', description: 'CSS color behind transparent content.' },
          pages: { type: 'array', items: { type: 'integer' }, description: '1-based page numbers for pdf-page and latex.' },
          name: { type: 'string', description: 'File name stem for the saved files; defaults to a hash of the request.' },
        },
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [
        { type: 'text', text: summary(value) },
        ...value.outputs.flatMap(output => output.attachment.kind === 'image' ? [{ type: 'image' as const, attachment: imageRef(output.attachment.ref) }] : []),
      ],
      presentationMeta: (_args, value) => ({
        kind: value.kind,
        sourcePath: value.sourcePath,
        outputs: value.outputs.map(output => ({
          path: output.path,
          format: output.format,
          ...output.page === undefined ? {} : { page: output.page },
        })),
      }),
    },
    // Each call writes its own content-named files, so overlapping renders cannot conflict.
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const options: RenderOptions = {
        ...args.options?.format === undefined ? {} : { format: args.options.format },
        ...args.options?.width === undefined ? {} : { width: args.options.width },
        ...args.options?.height === undefined ? {} : { height: args.options.height },
        ...args.options?.scale === undefined ? {} : { scale: args.options.scale },
        ...args.options?.dpi === undefined ? {} : { dpi: args.options.dpi },
        ...args.options?.background === undefined ? {} : { background: args.options.background },
        ...args.options?.pages === undefined ? {} : { pages: args.options.pages },
        ...args.options?.name === undefined ? {} : { name: args.options.name },
      }
      const result = await service.render({ kind: args.kind, source: args.source, options }, { agent: exec.agent, signal: exec.signal })
      return toValue(result)
    },
    presentCall: args => ({ card: 'generic', title: `render ${args.kind}`, rawInput: args }),
  })
}

const LOOK_TARGET_KINDS = ['file', 'url', 'render', 'pdf-page', 'window'] as const

const LOOK_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: LOOK_TARGET_KINDS, required: true },
    target: { type: 'string', required: true, description: 'The target as written, without a URL query or fragment.' },
    fullWidth: { type: 'integer', required: true },
    fullHeight: { type: 'integer', required: true },
    cropped: { type: 'boolean', required: true },
    image: IMAGE_REF_SCHEMA,
  },
} as const

type LookValue = {
  kind: LookTargetKind
  target: string
  fullWidth: number
  fullHeight: number
  cropped: boolean
  image: { attachmentId: string; mediaType: 'image/png'; bytes: number; width: number; height: number; name?: string }
}

function lookValue(result: LookResult): LookValue {
  const { image } = result
  return {
    kind: result.kind,
    target: result.target,
    fullWidth: result.fullWidth,
    fullHeight: result.fullHeight,
    cropped: result.cropped,
    image: {
      attachmentId: image.attachmentId,
      // The service stores every look image as PNG.
      mediaType: 'image/png',
      bytes: image.bytes,
      width: image.width,
      height: image.height,
      ...image.name === undefined ? {} : { name: image.name },
    },
  }
}

function lookSummary(value: LookValue): string {
  const shown = `${value.image.width}x${value.image.height} px`
  const full = `${value.fullWidth}x${value.fullHeight} px`
  const note = value.cropped ? `cropped from the ${full} full-size image` : `full size ${full}`
  return `${value.kind} ${value.target}: showing ${shown} (${note}). crop x, y, width, and height count pixels of the full-size image.`
}

/**
 * Build the `look` tool over a render service.
 * @param service - the service the tool consumes.
 * @returns the tool definition to register on `ctx.tools`.
 */
export function createLookTool(service: Pick<RenderService, 'look'>): ToolDefinition {
  return defineTool({
    name: 'look',
    description: 'Look at an image of something you made or need to see, and receive it as an image you can inspect. '
      + 'target is one of: a workspace file path (png, jpg, webp, gif, svg, html, or pdf; a pdf shows page 1), a PDF page as path.pdf#page=N, '
      + 'an http or https URL (opened in your environment browser), render:<name> for a result of the render tool (the file name stem it reported, optionally #page=N), '
      + 'or window:<appHandle>#<windowId> for a desktop window listed by the cua tool. '
      + 'size caps the longest edge in pixels; crop keeps a region (x, y, width, height in pixels of the full-size image) so you can inspect a small detail at full resolution. '
      + 'Every result states the full-size dimensions. Paths outside the workspace are refused.',
    parameters: {
      target: { type: 'string', required: true, description: 'Workspace path, path.pdf#page=N, http(s) URL, render:<name>, or window:<appHandle>#<windowId>.' },
      size: { type: 'integer', description: 'Longest edge of the returned image in pixels; images are never enlarged. Defaults to the deployment maximum.' },
      crop: {
        type: 'object',
        additionalProperties: false,
        description: 'Region of the full-size image to keep, applied before size.',
        properties: {
          x: { type: 'integer', required: true, description: 'Left edge in pixels.' },
          y: { type: 'integer', required: true, description: 'Top edge in pixels.' },
          width: { type: 'integer', required: true, description: 'Width in pixels.' },
          height: { type: 'integer', required: true, description: 'Height in pixels.' },
        },
      },
    },
    output: {
      schema: LOOK_OUTPUT_SCHEMA,
      render: (_args, value) => [
        { type: 'text', text: lookSummary(value) },
        { type: 'image', attachment: imageRef(value.image) },
      ],
      presentationMeta: (_args, value) => ({
        kind: value.kind,
        target: value.target,
        width: value.image.width,
        height: value.image.height,
        cropped: value.cropped,
      }),
    },
    // A look reads or captures and writes nothing the next call depends on.
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const request: LookRequest = {
        target: args.target,
        ...args.size === undefined ? {} : { size: args.size },
        ...args.crop === undefined ? {} : { crop: { x: args.crop.x, y: args.crop.y, width: args.crop.width, height: args.crop.height } },
      }
      return lookValue(await service.look(request, { agent: exec.agent, signal: exec.signal, execution: exec }))
    },
    presentCall: args => ({ card: 'generic', title: `look ${args.target.replace(/^(https?:\/\/[^?#]*)[?#].*$/iu, '$1')}`, kind: 'read', rawInput: args }),
  })
}
