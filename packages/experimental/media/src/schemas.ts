/**
 * Parameter and result schemas of the media tools.
 * @module @moonweaveai/dsh-experimental-media/schemas
 */

const imageRef = {
  type: 'object',
  required: true,
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', required: true, enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    name: { type: 'string' },
    originalDimensions: {
      type: 'object',
      additionalProperties: false,
      properties: { width: { type: 'integer', required: true }, height: { type: 'integer', required: true } },
    },
  },
} as const

const fileRef = {
  type: 'object',
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string', required: true },
    name: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
  },
} as const

const summary = {
  jobId: { type: 'string', required: true },
  provider: { type: 'string', required: true },
  model: { type: 'string', required: true },
  units: { type: 'integer', required: true },
  costMicros: { type: 'integer', required: true, description: 'Cost in millionths of one US dollar.' },
} as const

/** Arguments of `image_generate`. */
export const GENERATE_PARAMETERS = {
  prompt: { type: 'string', required: true, description: 'What the image shows. Describe subject, setting, and style.' },
  size: { type: 'string', description: 'WIDTHxHEIGHT in pixels, for example 1024x1024. Omit for the model default.' },
  count: { type: 'integer', description: 'How many images to make. Omit for one.' },
  style: { type: 'string', description: 'Optional style hint, for example "watercolor".' },
  references: {
    type: 'array',
    description: 'Attachment ids of images this tool made earlier in this session, used as visual references.',
    items: { type: 'string' },
  },
} as const

/** Arguments of `image_edit`. */
export const EDIT_PARAMETERS = {
  image: { type: 'string', required: true, description: 'Attachment id of an image this tool made earlier in this session.' },
  prompt: { type: 'string', required: true, description: 'The change to make.' },
  mask: { type: 'string', description: 'Attachment id of a mask image whose transparent area marks where to edit.' },
  references: {
    type: 'array',
    description: 'Attachment ids of further images this tool made earlier in this session.',
    items: { type: 'string' },
  },
} as const

/** Arguments of `speech_synthesize`. */
export const SPEECH_PARAMETERS = {
  text: { type: 'string', required: true, description: 'The words to speak.' },
  voice: { type: 'string', description: 'Voice name. Omit for the model default.' },
  format: { type: 'string', description: 'Audio format, for example wav or mp3. Omit for the model default.' },
} as const

/** Result of `image_generate` and `image_edit`. */
export const IMAGE_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...summary,
    images: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { attachment: imageRef, c2pa: fileRef },
      },
    },
  },
} as const

/** Result of `speech_synthesize`. */
export const SPEECH_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...summary,
    audio: { ...fileRef, required: true },
    mediaType: { type: 'string', required: true },
    format: { type: 'string', required: true },
    c2pa: fileRef,
  },
} as const
