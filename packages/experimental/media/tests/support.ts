/**
 * Shared setup for media tests: an in-memory attachment store, fake budget, and a mounted service.
 * @module
 */

import { createHash } from 'node:crypto'
import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  AttachmentError, AttachmentId, AttachmentStore,
  type FileAttachmentRef, type ImageAttachmentLimits, type ImageAttachmentRef, type SaveFileAttachment,
  type SaveImageAttachment, type StoredImageAttachment,
} from '@moonweaveai/cantilune-attachment'
import type { BudgetService, BudgetUsage } from '@moonweaveai/cantilune-experimental-budget'
import type { ResidentBindingService } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { SessionId, type Session, type SessionStore } from '@moonweaveai/cantilune-session'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { Config, MediaService, mediaJobDomainSpec, type Config as MediaConfig, type ConfigInput } from '../src/index.ts'
import { createReplayProvider, type Config as ReplayConfig } from '../src/replay.ts'

/** Attachment store that keeps bytes in memory and reads PNG dimensions from the header. */
export class MemoryAttachments extends AttachmentStore {
  readonly imageLimits: ImageAttachmentLimits = {
    maxImageBytes: 1 << 20, maxImagesPerMessage: 8, maxMessageImageBytes: 8 << 20, maxImagePixels: 1 << 24,
    maxImageDimension: 4096, mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
  }

  readonly images = new Map<string, { ref: ImageAttachmentRef; data: Uint8Array }>()
  readonly files = new Map<string, { ref: FileAttachmentRef; data: Uint8Array }>()
  /** When set, the next save call rejects with it. */
  failNextSave: Error | undefined

  validateImage(): Promise<void> {
    return Promise.resolve()
  }

  saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    if (this.failNextSave !== undefined) {
      const error = this.failNextSave
      this.failNextSave = undefined
      return Promise.reject(error)
    }
    const view = new DataView(input.data.buffer, input.data.byteOffset, input.data.byteLength)
    const ref: ImageAttachmentRef = {
      attachmentId: AttachmentId(createHash('sha256').update(input.data).digest('hex')),
      mediaType: input.mediaType,
      bytes: input.data.byteLength,
      width: view.getUint32(16),
      height: view.getUint32(20),
    }
    this.images.set(ref.attachmentId, { ref, data: input.data })
    return Promise.resolve(ref)
  }

  readImage(ref: ImageAttachmentRef): Promise<StoredImageAttachment> {
    const found = this.images.get(ref.attachmentId)
    if (found === undefined) return Promise.reject(new AttachmentError('missing', 'ATTACHMENT_NOT_FOUND'))
    return Promise.resolve({ ref: found.ref, data: found.data })
  }

  override saveFile(input: SaveFileAttachment): Promise<FileAttachmentRef> {
    if (this.failNextSave !== undefined) {
      const error = this.failNextSave
      this.failNextSave = undefined
      return Promise.reject(error)
    }
    const ref: FileAttachmentRef = {
      attachmentId: AttachmentId(createHash('sha256').update(input.data).digest('hex')),
      name: input.name ?? 'file',
      bytes: input.data.byteLength,
    }
    this.files.set(ref.attachmentId, { ref, data: input.data })
    return Promise.resolve(ref)
  }
}

/** Resident whose Sessions the fake bindings know. */
export const RESIDENT = ResidentId('ada')

/** A Session value with only the header fields that resident lookup reads. */
export function sessionOf(id: string, parent?: string): Session {
  const header = { id: SessionId(id), ...parent === undefined ? {} : { parentSession: SessionId(parent) } }
  return { id: header.id, header } as Session
}

/** Fake budget that records usage and answers admission from a setting. */
export interface FakeBudget {
  readonly service: BudgetService
  readonly usage: BudgetUsage[]
  /** Reason returned by `admissionRefusal`; `undefined` admits. */
  refusal: string | undefined
  /** When set, `recordUsage` rejects with it. */
  failRecord: Error | undefined
}

/** @returns a fake budget whose public methods are the two the media service calls. */
export function fakeBudget(): FakeBudget {
  const state: FakeBudget = {
    usage: [], refusal: undefined, failRecord: undefined,
    service: {
      admissionRefusal: () => state.refusal,
      recordUsage: (usage: BudgetUsage) => {
        if (state.failRecord !== undefined) return Promise.reject(state.failRecord)
        state.usage.push(usage)
        return Promise.resolve([])
      },
    } as Partial<BudgetService> as BudgetService,
  }
  return state
}

/** Everything a test needs from a mounted service. */
export interface MountedMedia {
  readonly ctx: Context
  readonly media: MediaService
  readonly attachments: MemoryAttachments
  readonly settings: MediaConfig
  readonly jobs: Domain<typeof mediaJobDomainSpec>
  readonly warnings: string[]
  /** Replace the clock reading used for job records. */
  clockMs: number
}

/** Options of {@link mountMedia}. */
export interface MountOptions {
  readonly config?: Partial<ConfigInput>
  readonly replay?: Partial<ReplayConfig>
  /** Mount a fake budget and resident bindings under these Sessions. */
  readonly budget?: FakeBudget
  /** Do not register the replay provider. */
  readonly noProvider?: boolean
}

/**
 * Mount storage, attachments, and a media service over the replay provider.
 * @param options - config and fake dependency overrides.
 * @returns the context, service, and knobs.
 */
export async function mountMedia(options: MountOptions = {}): Promise<MountedMedia> {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx)
  const attachments = new MemoryAttachments(ctx)
  const warnings: string[] = []
  const note = (...args: unknown[]): void => { warnings.push(args.map(String).join(' ')) }
  vi.spyOn(ctx.logger, 'warn').mockImplementation(note)
  vi.spyOn(ctx.logger, 'error').mockImplementation(note)
  if (options.budget !== undefined) {
    ctx.provide('budget', options.budget.service)
    const bindings: ResidentBindingService = {
      boundResidentId: id => (id === 'sess-ada' ? RESIDENT : undefined),
    }
    ctx.provide('residentBindings', bindings)
    const sessions: Partial<SessionStore> = {
      get: (id: string) => (id === 'sess-ada' ? sessionOf('sess-ada') : undefined),
    }
    ctx.provide('sessions', sessions as SessionStore)
  }
  const jobs = await ctx.storageDomain.open(mediaJobDomainSpec)
  const settings = Config({ provider: 'replay', ...options.config })
  const state = { clockMs: 1_700_000_000_000, next: 0 }
  const media = new MediaService(ctx, settings, {
    jobs,
    clock: { now: () => new Date(state.clockMs) },
    newId: () => `${++state.next}`,
  })
  if (options.noProvider !== true) {
    media.registerProvider(createReplayProvider({ id: 'replay', refusePrompts: [], c2pa: false, ...options.replay }))
  }
  return {
    ctx, media, attachments, settings, jobs, warnings,
    get clockMs() { return state.clockMs },
    set clockMs(value: number) { state.clockMs = value },
  }
}
