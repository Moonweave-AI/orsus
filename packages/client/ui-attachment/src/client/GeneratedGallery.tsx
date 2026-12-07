/** Generated-image gallery Factory: a titled grid of one tool call's or turn's images. */
import { useMemo } from 'react'
import type { MessageImageLoader, MessageImageSource } from '@moonweaveai/cantilune-client-ui-conversation/client'
import type { FactoryComponentPropsOf, TranslateNS } from '@moonweaveai/cantilune-client-ui-slots'
import { ImageGrid } from '../ImageGrid.tsx'
import type { MessageImageLabels } from '../MessageImage.tsx'
import type { AttachmentGalleryKey, NS } from './locales.ts'

/** Images and authorized loader the gallery Factory renders. */
export interface GeneratedGalleryInput {
  /** Durable references or previews in generation order. */
  readonly images: readonly MessageImageSource[]
  /** Session-authorized image URL loader for the durable arm. */
  readonly loadImage: MessageImageLoader
}

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Generated-image grid and image-control copy. */
    'attachment-gallery': AttachmentGalleryKey
  }
  interface SlotFactoryMap {
    /** Titled grid of generated images, independent of the message-image gallery. */
    'attachment.gallery.content': {
      scope: 'root'
      props: GeneratedGalleryInput
      locale: typeof NS
    }
  }
}

/**
 * Resolve gallery image strings from the gallery namespace.
 * @param t - gallery namespace translator.
 * @returns translated image labels.
 */
export function galleryImageLabels(t: TranslateNS<typeof NS>): MessageImageLabels {
  return {
    image: t('image.label'),
    open: t('image.openOriginal'),
    openNamed: label => t('image.openOriginalLabel', { label }),
    loading: t('image.loading'),
    loadFailed: t('image.loadFailed'),
    lightbox: { dialog: t('image.preview'), close: t('image.closePreview') },
  }
}

/**
 * Render the generated-image grid with localized copy.
 * @param props - images, authorized loader, and the Factory locale seat.
 * @returns the titled grid, or nothing for an empty batch.
 */
export function GeneratedGallery({ images, loadImage, t }: FactoryComponentPropsOf<'attachment.gallery.content'>) {
  const labels = useMemo(() => galleryImageLabels(t), [t])
  return <ImageGrid images={images} load={loadImage} labels={labels}
    title={t('gallery.title', { count: images.length })} />
}
