/**
 * Model tools `image_generate`, `image_edit`, and `speech_synthesize`.
 * @module @moonweaveai/dsh-experimental-media/tools
 */

import type { Agent } from '@moonweaveai/dsh-agent'
import { AttachmentId, type FileAttachmentRef, type ImageAttachmentRef } from '@moonweaveai/dsh-attachment'
import type { ContentBlock } from '@moonweaveai/dsh-llm'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/dsh-tools'
import { MediaError } from './errors.ts'
import { EDIT_PARAMETERS, GENERATE_PARAMETERS, IMAGE_OUTPUT, SPEECH_OUTPUT, SPEECH_PARAMETERS } from './schemas.ts'
import type { MediaService } from './service.ts'
import type { ImageJobResult, MediaImageOutput, SpeechJobResult } from './types.ts'

/** Names of the registered tools, in registration order. */
export const MEDIA_TOOL_NAMES = ['image_generate', 'image_edit', 'speech_synthesize'] as const

type FileValue = { attachmentId: string; name: string; bytes: number }

type ImageValue = {
  jobId: string
  provider: string
  model: string
  units: number
  costMicros: number
  images: {
    attachment: {
      attachmentId: string
      mediaType: ImageAttachmentRef['mediaType']
      bytes: number
      width: number
      height: number
      name?: string
      originalDimensions?: { width: number; height: number }
    }
    c2pa?: FileValue
  }[]
}

function agentOf(exec: ToolRunContext): Agent {
  /* v8 ignore next 3 -- the agent loop always supplies the calling Agent to a model tool call. */
  if (exec.agent === undefined) throw new MediaError('MEDIA_INVALID_REQUEST', 'Media tools need a calling session.')
  return exec.agent
}

function costText(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(4)}`
}

function imageRef(value: ImageValue['images'][number]['attachment']): ImageAttachmentRef {
  return {
    attachmentId: AttachmentId(value.attachmentId),
    mediaType: value.mediaType,
    bytes: value.bytes,
    width: value.width,
    height: value.height,
    ...value.name === undefined ? {} : { name: value.name },
    ...value.originalDimensions === undefined ? {} : { originalDimensions: value.originalDimensions },
  }
}

function fileRef(value: FileValue): FileAttachmentRef {
  return { attachmentId: AttachmentId(value.attachmentId), name: value.name, bytes: value.bytes }
}

function imageValue(result: ImageJobResult): ImageValue {
  const images = result.images.map((image: MediaImageOutput) => ({
    attachment: { ...image.attachment },
    ...image.c2pa === undefined ? {} : { c2pa: { ...image.c2pa } },
  }))
  return {
    jobId: result.jobId, provider: result.provider, model: result.model, units: result.units, costMicros: result.costMicros, images,
  }
}

function renderImages(value: ImageValue): ContentBlock[] {
  const ids = value.images.map(image => image.attachment.attachmentId).join(', ')
  const lines = [
    `Made ${value.images.length} image${value.images.length === 1 ? '' : 's'} with ${value.provider}/${value.model} for ${costText(value.costMicros)}.`,
    `Attachment ids: ${ids}. Pass an id as \`image\` or in \`references\` to build on it.`,
  ]
  if (value.images.some(image => image.c2pa !== undefined)) lines.push('The provider supplied C2PA content credentials; they are kept with the files.')
  return [
    { type: 'text', text: lines.join('\n') },
    ...value.images.map((image): ContentBlock => ({ type: 'image', attachment: imageRef(image.attachment) })),
  ]
}

function imageMeta(value: ImageValue) {
  return { images: value.images.map(image => ({ ...image.attachment })), costMicros: value.costMicros }
}

function resolveImage(media: MediaService, id: string, agent: Agent): ImageAttachmentRef {
  const found = media.imageByAttachmentId(id, agent.session.id)
  if (found === undefined) {
    throw new MediaError('MEDIA_NOT_FOUND', `No image with attachment id "${id}" was made by this tool in this session.`)
  }
  return found
}

/**
 * Build the three media tools over one service.
 * @param media - the media service every call goes through.
 * @returns tool definitions in registration order.
 */
export function createMediaTools(media: MediaService): ToolDefinition[] {
  const generate = defineTool({
    name: 'image_generate',
    description: 'Generate one or more images from a text prompt. Each image is saved as an attachment and shown to you. '
      + 'The call costs money; ask for as many images as you need and no more.',
    parameters: GENERATE_PARAMETERS,
    output: {
      schema: IMAGE_OUTPUT,
      render: (_args, value) => renderImages(value),
      presentationMeta: (_args, value) => imageMeta(value),
    },
    async execute(args, exec) {
      const agent = agentOf(exec)
      const result = await media.generateImage({
        prompt: args.prompt,
        ...args.size === undefined ? {} : { size: args.size },
        ...args.count === undefined ? {} : { count: args.count },
        ...args.style === undefined ? {} : { style: args.style },
        ...args.references === undefined ? {} : { references: args.references.map(id => resolveImage(media, id, agent)) },
      }, { signal: exec.signal, session: agent.session })
      return imageValue(result)
    },
    presentCall: args => ({ card: 'generic', kind: 'execute', title: `Generate image: ${args.prompt.slice(0, 60)}` }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Generated images' },
  })

  const edit = defineTool({
    name: 'image_edit',
    description: 'Edit an image that image_generate or image_edit made earlier in this session. The result is saved as a new attachment and shown to you. '
      + 'The call costs money.',
    parameters: EDIT_PARAMETERS,
    output: {
      schema: IMAGE_OUTPUT,
      render: (_args, value) => renderImages(value),
      presentationMeta: (_args, value) => imageMeta(value),
    },
    async execute(args, exec) {
      const agent = agentOf(exec)
      const result = await media.editImage({
        image: resolveImage(media, args.image, agent),
        prompt: args.prompt,
        ...args.mask === undefined ? {} : { mask: resolveImage(media, args.mask, agent) },
        ...args.references === undefined ? {} : { references: args.references.map(id => resolveImage(media, id, agent)) },
      }, { signal: exec.signal, session: agent.session })
      return imageValue(result)
    },
    presentCall: args => ({ card: 'generic', kind: 'execute', title: `Edit image: ${args.prompt.slice(0, 60)}` }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Edited image' },
  })

  const speech = defineTool({
    name: 'speech_synthesize',
    description: 'Turn text into spoken audio saved as an audio attachment. The call costs money, billed per 1000 characters.',
    parameters: SPEECH_PARAMETERS,
    output: {
      schema: SPEECH_OUTPUT,
      render: (_args, value): ContentBlock[] => [
        {
          type: 'text',
          text: `Spoke ${value.units} thousand-character unit${value.units === 1 ? '' : 's'} with ${value.provider}/${value.model} as ${value.format} for ${costText(value.costMicros)}.`
            + ` Audio attachment id: ${value.audio.attachmentId}.`,
        },
        { type: 'file', attachment: fileRef(value.audio) },
      ],
      presentationMeta: (_args, value) => ({ audio: { ...value.audio }, mediaType: value.mediaType, costMicros: value.costMicros }),
    },
    async execute(args, exec) {
      const agent = agentOf(exec)
      const result: SpeechJobResult = await media.synthesizeSpeech({
        text: args.text,
        ...args.voice === undefined ? {} : { voice: args.voice },
        ...args.format === undefined ? {} : { format: args.format },
      }, { signal: exec.signal, session: agent.session })
      return {
        jobId: result.jobId, provider: result.provider, model: result.model, units: result.units, costMicros: result.costMicros,
        audio: { ...result.audio }, mediaType: result.mediaType, format: result.format,
        ...result.c2pa === undefined ? {} : { c2pa: { ...result.c2pa } },
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'execute', title: `Speak ${args.text.length} characters` }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Synthesized speech' },
  })

  return [generate, edit, speech]
}
