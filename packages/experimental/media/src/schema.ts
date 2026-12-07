/**
 * Durable schema of the `media_job` domain.
 * @module @moonweaveai/cantilune-experimental-media/schema
 */

import { z } from 'zod'
import { AttachmentId } from '@moonweaveai/cantilune-attachment'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import { SessionId } from '@moonweaveai/cantilune-session'
import { MediaJobId, type MediaJobRecord, type StoredImageRef } from './types.ts'
import type { MediaErrorCode } from './errors.ts'
import type { FileAttachmentRef } from '@moonweaveai/cantilune-attachment'

const count = z.number().int().nonnegative()
const attachmentId = z.string().min(1).transform(value => AttachmentId(value))

const imageRef: z.ZodType<StoredImageRef> = z.object({
  attachmentId,
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  bytes: count,
  width: count,
  height: count,
})

const fileRef: z.ZodType<FileAttachmentRef> = z.object({
  attachmentId,
  name: z.string().min(1),
  bytes: count,
})

const code: z.ZodType<MediaErrorCode> = z.enum([
  'MEDIA_PROVIDER_REFUSED',
  'MEDIA_PROVIDER_NOT_CONFIGURED',
  'MEDIA_INVALID_PROVIDER',
  'MEDIA_UNSUPPORTED',
  'MEDIA_INVALID_REQUEST',
  'MEDIA_BUDGET_REFUSED',
  'MEDIA_PROVIDER_FAILED',
  'MEDIA_STORAGE_FAILED',
  'MEDIA_NOT_FOUND',
])

/** Durable-row schema of one `jobs` record. */
export const mediaJobSchema: z.ZodType<MediaJobRecord> = z.object({
  id: z.string().min(1).transform(value => MediaJobId(value)),
  operation: z.enum(['generateImage', 'editImage', 'upscale', 'synthesizeSpeech']),
  status: z.enum(['succeeded', 'refused', 'failed']),
  provider: z.string().min(1),
  model: z.string(),
  at: count,
  sessionId: z.string().min(1).transform(value => SessionId(value)).optional(),
  units: count,
  costMicros: count,
  ledgerTurn: count.optional(),
  images: z.array(imageRef),
  files: z.array(fileRef),
  code: code.optional(),
})

/** Storage domain for media jobs. Version 1. */
export const mediaJobDomainSpec = defineDomain({
  name: 'media_job',
  version: 1,
  tables: {
    jobs: domainTable<string, MediaJobRecord>(mediaJobSchema),
  },
})
