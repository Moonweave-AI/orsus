/** The `look` tool projects service results into model content and replayable metadata, and forwards only what the model gave. */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { AttachmentId } from '@moonweaveai/cantilune-attachment'
import LlmRuntime, { ToolCallId } from '@moonweaveai/cantilune-llm'
import SessionStore from '@moonweaveai/cantilune-session'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import { createLookTool } from '../src/tool.ts'
import type { LookRequest, LookResult, LookScope } from '../src/index.ts'

let contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts) await ctx.fiber.dispose()
  contexts = []
})

const RESULT: LookResult = {
  kind: 'file',
  target: 'out/chart.png',
  fullWidth: 400,
  fullHeight: 200,
  cropped: false,
  image: { attachmentId: AttachmentId('img-1'), mediaType: 'image/png', bytes: 90, width: 400, height: 200 },
}

async function boot(result: LookResult): Promise<{ ctx: Context; requests: { request: LookRequest; scope: LookScope }[] }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  const requests: { request: LookRequest; scope: LookScope }[] = []
  ctx.tools.register(createLookTool({
    look(request, scope) {
      requests.push({ request, scope })
      return Promise.resolve(result)
    },
  }))
  return { ctx, requests }
}

const call = (ctx: Context, args: object) => ctx.tools.execute({ name: 'look', callId: ToolCallId('t'), arguments: args, signal: new AbortController().signal })

describe('look tool', () => {
  it('forwards the target alone and returns a summary with the image block', async () => {
    const { ctx, requests } = await boot(RESULT)
    const result = await call(ctx, { target: 'out/chart.png' })
    expect(requests[0]?.request).toEqual({ target: 'out/chart.png' })
    expect(requests[0]?.scope.execution?.callId).toBe('t')
    expect(result.content.map(block => block.type)).toEqual(['text', 'image'])
    expect(JSON.stringify(result.content)).toContain('file out/chart.png: showing 400x200 px (full size 400x200 px).')
    expect(JSON.stringify(result.content)).toContain('crop x, y, width, and height count pixels of the full-size image')
  })

  it('forwards size and crop and says what was cropped from', async () => {
    const { ctx, requests } = await boot({
      ...RESULT, cropped: true, image: { ...RESULT.image, width: 50, height: 50, name: 'chart.png' },
    })
    const result = await call(ctx, { target: 'out/chart.png', size: 64, crop: { x: 1, y: 2, width: 3, height: 4 } })
    expect(requests[0]?.request).toEqual({ target: 'out/chart.png', size: 64, crop: { x: 1, y: 2, width: 3, height: 4 } })
    expect(JSON.stringify(result.content)).toContain('showing 50x50 px (cropped from the 400x200 px full-size image)')
  })

  it.each(['image/jpeg', 'image/webp'] as const)('logs the attachment store reference for a look normalized to %s', async (mediaType) => {
    const image = { ...RESULT.image, mediaType, originalDimensions: { width: 800, height: 400 } }
    const { ctx } = await boot({ ...RESULT, image })
    const result = await call(ctx, { target: RESULT.target })
    expect(result.isError).toBe(false)
    expect(result.content.find(block => block.type === 'image')).toEqual({ type: 'image', attachment: image })
  })

  it('declares replayable metadata and a generic read card that drops a URL query', async () => {
    const { ctx } = await boot(RESULT)
    const tool = ctx.tools.get('look')
    expect(tool?.output.presentationMeta?.({}, { kind: 'url', target: 'https://example.test/a', cropped: true, fullWidth: 1, fullHeight: 1, image: { attachmentId: 'i', mediaType: 'image/png', bytes: 1, width: 5, height: 6 } }))
      .toEqual({ kind: 'url', target: 'https://example.test/a', width: 5, height: 6, cropped: true })
    expect(tool?.presentCall?.({ target: 'https://example.test/a?token=secret#x' })).toEqual({
      card: 'generic', title: 'look https://example.test/a', kind: 'read', rawInput: { target: 'https://example.test/a?token=secret#x' },
    })
    expect(tool?.presentCall?.({ target: 'out/chart.png' })).toMatchObject({ title: 'look out/chart.png' })
  })
})
