/** The `render` tool projects service results into model content, replayable metadata, and its generic card. */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { AttachmentId } from '@moonweaveai/cantilune-attachment'
import LlmRuntime, { ToolCallId } from '@moonweaveai/cantilune-llm'
import SessionStore from '@moonweaveai/cantilune-session'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import { createRenderTool } from '../src/tool.ts'
import type { RenderRequest, RenderResult } from '../src/index.ts'

let contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts) await ctx.fiber.dispose()
  contexts = []
})

async function boot(result: RenderResult): Promise<{ ctx: Context; requests: RenderRequest[] }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  const requests: RenderRequest[] = []
  ctx.tools.register(createRenderTool({
    render(request) {
      requests.push(request)
      return Promise.resolve(result)
    },
  }))
  return { ctx, requests }
}

const call = (ctx: Context, args: object) => ctx.tools.execute({ name: 'render', callId: ToolCallId('t'), arguments: args, signal: new AbortController().signal })

describe('render tool', () => {
  it('forwards only the options the model gave and summarizes an unnamed image without sanitization', async () => {
    const { ctx, requests } = await boot({
      kind: 'mermaid',
      sourcePath: '.cantilune/render/a.mmd',
      outputs: [{
        path: '.cantilune/render/a.png',
        format: 'png',
        bytes: 9,
        attachment: { kind: 'image', ref: { attachmentId: AttachmentId('img-1'), mediaType: 'image/png', bytes: 9, width: 3, height: 2 } },
      }],
    })
    const result = await call(ctx, { kind: 'mermaid', source: 'graph TD; a-->b' })
    expect(requests).toEqual([{ kind: 'mermaid', source: 'graph TD; a-->b', options: {} }])
    expect(result.content.map(block => block.type)).toEqual(['text', 'image'])
    expect(JSON.stringify(result.content)).toContain('mermaid -> .cantilune/render/a.png (png, 3x2 px, 9 bytes)')
    expect(JSON.stringify(result.content)).not.toContain('Sanitized')
  })

  it('reports a named image page and a sanitized file output', async () => {
    const { ctx, requests } = await boot({
      kind: 'pdf-page',
      sourcePath: 'paper.pdf',
      outputs: [
        {
          path: 'p.png',
          format: 'png',
          bytes: 9,
          page: 4,
          attachment: { kind: 'image', ref: { attachmentId: AttachmentId('img-2'), mediaType: 'image/png', bytes: 9, width: 3, height: 2, name: 'p.png' } },
        },
        { path: 'q.svg', format: 'svg', bytes: 5, attachment: { kind: 'file', ref: { attachmentId: AttachmentId('file-1'), name: 'q.svg', bytes: 5 } } },
      ],
      sanitization: { removedElements: 2, removedAttributes: 1 },
    })
    const result = await call(ctx, { kind: 'pdf-page', source: 'paper.pdf', options: { width: 1, height: 2, scale: 3, dpi: 4, background: 'red', pages: [4], name: 'p', format: 'png' } })
    expect(requests[0]?.options).toEqual({ width: 1, height: 2, scale: 3, dpi: 4, background: 'red', pages: [4], name: 'p', format: 'png' })
    const text = JSON.stringify(result.content)
    expect(text).toContain('pdf-page page 4 -> p.png')
    expect(text).toContain('q.svg (svg, 5 bytes)')
    expect(text).toContain('Sanitized: removed 2 elements and 1 attributes')
    expect(result.content.filter(block => block.type === 'image')).toHaveLength(1)
    const ref = { attachmentId: 'file-1', name: 'q.svg', bytes: 5 }
    expect(result.content.filter(block => block.type === 'file')).toEqual([{ type: 'file', attachment: ref }])
    expect(result.meta).toMatchObject({ outputs: [{ path: 'p.png' }, { path: 'q.svg', attachment: ref }] })
  })

  it('stays silent about sanitization that removed nothing and keeps replayable metadata', async () => {
    const result: RenderResult = {
      kind: 'svg',
      sourcePath: 's.svg',
      outputs: [{ path: 's.png', format: 'png', bytes: 1, page: 2, attachment: { kind: 'file', ref: { attachmentId: AttachmentId('f'), name: 's.png', bytes: 1 } } }],
      sanitization: { removedElements: 0, removedAttributes: 0 },
    }
    const { ctx } = await boot(result)
    const tool = ctx.tools.get('render')
    const callResult = await call(ctx, { kind: 'svg', source: '<svg/>' })
    expect(JSON.stringify(callResult.content)).not.toContain('Sanitized')
    expect(tool?.presentCall?.({ kind: 'svg', source: '<svg/>' })).toEqual({ card: 'generic', title: 'render svg', rawInput: { kind: 'svg', source: '<svg/>' } })
    expect(callResult.meta).toEqual({
      kind: 'svg', sourcePath: 's.svg',
      outputs: [{ path: 's.png', format: 'png', page: 2, attachment: { attachmentId: 'f', name: 's.png', bytes: 1 } }],
    })
  })
})
