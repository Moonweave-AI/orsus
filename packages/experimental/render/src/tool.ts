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
import type { RenderKind, RenderOptions, RenderResult } from './types.ts'

const IMAGE_REF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: true,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], required: true },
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
      | { kind: 'image'; ref: { attachmentId: string; mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; bytes: number; width: number; height: number; name?: string } }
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
            mediaType: output.attachment.ref.mediaType,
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
