import { describe, expect, it } from 'vitest'
import type { Agent } from '@moonweaveai/dsh-agent'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { ToolDefinition, ToolRunContext } from '@moonweaveai/dsh-tools'
import { MEDIA_TOOL_NAMES, createMediaTools } from '../src/index.ts'
import { mountMedia, sessionOf, type MountedMedia } from './support.ts'

function agentOf(session = sessionOf('s1')): Agent {
  const partial: Partial<Agent> = { session }
  return partial as Agent
}

function exec(agent: Agent | undefined, signal = new AbortController().signal): ToolRunContext {
  const partial: Partial<ToolRunContext> = {
    ...agent === undefined ? {} : { agent }, signal, callId: ToolCallId('call-1'), name: 'tool', arguments: {},
  }
  return partial as ToolRunContext
}

function toolsOf(mounted: MountedMedia): Record<string, ToolDefinition> {
  return Object.fromEntries(createMediaTools(mounted.media).map(tool => [tool.name, tool]))
}

/** Run a tool the way the registry does: execute, then render and project the value. */
async function run(tool: ToolDefinition, args: Record<string, JsonValue>, agent: Agent | undefined = agentOf()) {
  const value = await tool.execute(args, exec(agent)) as JsonValue
  return { value, content: tool.output.render(args, value), meta: tool.output.presentationMeta?.(args, value) }
}

function field(value: JsonValue | undefined, key: string): JsonValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`expected an object with ${key}`)
  const found = value[key]
  if (found === undefined) throw new Error(`missing ${key}`)
  return found
}

describe('media tools', () => {
  it('registers three tools in order', async () => {
    const mounted = await mountMedia()
    expect(createMediaTools(mounted.media).map(tool => tool.name)).toEqual([...MEDIA_TOOL_NAMES])
    expect(MEDIA_TOOL_NAMES).toEqual(['image_generate', 'image_edit', 'speech_synthesize'])
  })

  it('image_generate returns image blocks, ids for chaining, cost, and card metadata', async () => {
    const mounted = await mountMedia({ replay: { c2pa: true } })
    const tool = toolsOf(mounted).image_generate as ToolDefinition
    const { value, content, meta } = await run(tool, { prompt: 'a red fox', count: 2, size: '64x64', style: 'ink' })
    expect(content.map(block => block.type)).toEqual(['text', 'image', 'image'])
    const text = content[0]?.type === 'text' ? content[0].text : ''
    expect(text).toContain('Made 2 images with replay/replay-image-1 for $0.0800.')
    expect(text).toContain('C2PA content credentials')
    const images = field(value, 'images')
    expect(Array.isArray(images) && images.length).toBe(2)
    expect(meta).toMatchObject({ costMicros: 80_000 })
    expect(field(meta, 'images')).toHaveLength(2)
    const first = content[1]
    expect(first?.type === 'image' && mounted.attachments.images.has(first.attachment.attachmentId)).toBe(true)
    expect(tool.presentCall?.({ prompt: 'a red fox' })).toMatchObject({ card: 'generic', title: 'Generate image: a red fox' })
    expect(tool.presentResult?.({ prompt: 'p' }, { content: [], isError: false })).toMatchObject({ title: 'Generated images' })
    expect(tool.presentResult?.({ prompt: 'p' }, { content: [], isError: true })).toBeUndefined()
  })

  it('says one image in the singular and omits the C2PA line without credentials', async () => {
    const mounted = await mountMedia()
    const { content } = await run(toolsOf(mounted).image_generate as ToolDefinition, { prompt: 'p' })
    const text = content[0]?.type === 'text' ? content[0].text : ''
    expect(text).toContain('Made 1 image with')
    expect(text).not.toContain('C2PA')
  })

  it('image_edit builds on an image this session made, with mask and references', async () => {
    const mounted = await mountMedia()
    const tools = toolsOf(mounted)
    const made = await run(tools.image_generate as ToolDefinition, { prompt: 'base', count: 2 })
    const images = field(made.value, 'images') as JsonValue[]
    const [one, two] = images.map(image => field(field(image, 'attachment'), 'attachmentId') as string)
    const edit = tools.image_edit as ToolDefinition
    const edited = await run(edit, { image: one as string, prompt: 'bluer', mask: two as string, references: [two as string] })
    expect(edited.content.map(block => block.type)).toEqual(['text', 'image'])
    expect(field(edited.meta, 'images')).toHaveLength(1)
    expect(edit.presentCall?.({ image: 'a', prompt: 'bluer' })).toMatchObject({ title: 'Edit image: bluer' })
    expect(edit.presentResult?.({ image: 'a', prompt: 'p' }, { content: [], isError: false })).toMatchObject({ title: 'Edited image' })
    expect(edit.presentResult?.({ image: 'a', prompt: 'p' }, { content: [], isError: true })).toBeUndefined()
    const bare = await run(edit, { image: one as string, prompt: 'plain' })
    expect(bare.content).toHaveLength(2)
  })

  it('image_edit and references refuse an id from another session or an unknown id', async () => {
    const mounted = await mountMedia()
    const tools = toolsOf(mounted)
    const made = await run(tools.image_generate as ToolDefinition, { prompt: 'base' }, agentOf(sessionOf('s1')))
    const id = field(field((field(made.value, 'images') as JsonValue[])[0], 'attachment'), 'attachmentId') as string
    await expect(run(tools.image_edit as ToolDefinition, { image: id, prompt: 'x' }, agentOf(sessionOf('s2')))).rejects
      .toMatchObject({ code: 'MEDIA_NOT_FOUND' })
    await expect(run(tools.image_generate as ToolDefinition, { prompt: 'x', references: ['nope'] })).rejects
      .toThrow('No image with attachment id "nope"')
  })

  it('renders a stored reference that kept its display name and original dimensions', async () => {
    const mounted = await mountMedia()
    const tool = toolsOf(mounted).image_generate as ToolDefinition
    const value: JsonValue = {
      jobId: 'media-1', provider: 'p', model: 'm', units: 1, costMicros: 0,
      images: [{ attachment: { attachmentId: 'a1', mediaType: 'image/png', bytes: 9, width: 2, height: 2, name: 'fox.png', originalDimensions: { width: 4, height: 4 } } }],
    }
    expect(tool.output.render({ prompt: 'p' }, value)[1]).toEqual({
      type: 'image',
      attachment: { attachmentId: 'a1', mediaType: 'image/png', bytes: 9, width: 2, height: 2, name: 'fox.png', originalDimensions: { width: 4, height: 4 } },
    })
  })

  it('speech_synthesize returns an audio file block', async () => {
    const mounted = await mountMedia({ replay: { c2pa: true } })
    const tool = toolsOf(mounted).speech_synthesize as ToolDefinition
    const { value, content, meta } = await run(tool, { text: 'hello there', voice: 'echo', format: 'wav' })
    expect(content.map(block => block.type)).toEqual(['text', 'file'])
    const text = content[0]?.type === 'text' ? content[0].text : ''
    expect(text).toContain('Spoke 1 thousand-character unit with replay/replay-speech-1 as wav for $0.0150.')
    expect(field(value, 'c2pa')).toBeDefined()
    expect(meta).toMatchObject({ mediaType: 'audio/wav', costMicros: 15_000 })
    expect(tool.presentCall?.({ text: 'hello' })).toMatchObject({ title: 'Speak 5 characters' })
    expect(tool.presentResult?.({ text: 'hello' }, { content: [], isError: false })).toMatchObject({ title: 'Synthesized speech' })
    expect(tool.presentResult?.({ text: 'hello' }, { content: [], isError: true })).toBeUndefined()
    const plain = await mountMedia()
    const longer = await run(toolsOf(plain).speech_synthesize as ToolDefinition, { text: 'x'.repeat(1200) })
    expect(longer.content[0]?.type === 'text' && longer.content[0].text).toContain('Spoke 2 thousand-character units')
    expect(field(longer.value, 'audio')).toBeDefined()
  })

  it('surfaces a policy refusal as a thrown media error with a safe message', async () => {
    const mounted = await mountMedia({ config: { refuseNamedPersons: ['Ann Lee'] } })
    const tool = toolsOf(mounted).image_generate as ToolDefinition
    await expect(run(tool, { prompt: 'ann lee on a beach' })).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'policy' })
  })
})
