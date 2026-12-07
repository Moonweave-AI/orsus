/** Browser attachment plugin: composer entries and independently replaceable image galleries. */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-chat/client'
import type {} from '@moonweaveai/cantilune-client-ui-conversation/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-client-ui-tool/client'
import type {} from '@moonweaveai/cantilune-client-ui-trajectory/client'
import { ComposerAttachments } from './ComposerAttachments.tsx'
import { GeneratedGallery } from './GeneratedGallery.tsx'
import { en, NS, zh } from './locales.ts'
import { MediaToolCard } from './MediaToolCard.tsx'
import { MessageImages, MessageImagesContent } from './MessageImages.tsx'

/** Slot registry and locale runtime required by the attachment presentation plugin. */
export const inject = ['slots', 'locale']

/**
 * Register composer attachments, image galleries, and the media tool cards.
 * @param ctx - client plugin context with the Slot registry.
 */
export function apply(ctx: ClientContext): void {
  ctx.slots.registerFactory({
    name: 'conversation.images.content', scope: 'root', locale: 'conversation',
  }, MessageImagesContent)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-attachment: gallery dictionaries')
  ctx.slots.registerFactory({
    name: 'attachment.gallery.content', scope: 'root', locale: NS,
  }, GeneratedGallery)
  ctx.slots.inject('conversation.input.attachments', () => ctx.slots.register({
    name: 'conversation.input.attachments',
    locale: 'conversation',
  }, ComposerAttachments))
  ctx.slots.inject('conversation.chat.message.images', () => ctx.slots.register({
    name: 'conversation.chat.message.images', priority: 100,
  }, MessageImages))
  ctx.slots.inject('conversation.chat.user.images', () => ctx.slots.register({
    name: 'conversation.chat.user.images', priority: 100,
  }, MessageImages))
  ctx.slots.inject('conversation.trajectory.images', () => ctx.slots.register({
    name: 'conversation.trajectory.images', priority: 100,
  }, MessageImages))
  ctx.slots.inject('tool.call.images', () => ctx.slots.register({
    name: 'tool.call.images', priority: 100,
  }, MessageImages))
  ctx.slots.inject('tool.call.toolview', function* () {
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'image_generate', locale: NS }, MediaToolCard)
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'image_edit', locale: NS }, MediaToolCard)
    yield ctx.slots.register({ name: 'tool.call.toolview', key: 'speech_synthesize', locale: NS }, MediaToolCard)
  })
}

export type { GeneratedGalleryInput } from './GeneratedGallery.tsx'
