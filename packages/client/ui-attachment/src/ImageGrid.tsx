import type { MessageImageLabels, MessageImageSpec, ImageLoader } from './MessageImage.tsx'
import { MessageImage } from './MessageImage.tsx'
import css from './ImageGrid.module.css'

/**
 * Responsive square-cell grid for a batch of generated images, with a count title.
 * Cells wrap by available width, so the grid stays one column on a narrow pane.
 *
 * @param props.images - durable references or local previews in source order.
 * @param props.load - session-authorized URL loader for durable references.
 * @param props.labels - resolved thumbnail, loading, retry, and lightbox strings.
 * @param props.title - localized heading naming the batch and its size.
 * @returns the titled grid, or null for an empty batch.
 */
export function ImageGrid({ images, load, labels, title }: {
  images: readonly MessageImageSpec[]
  load: ImageLoader
  labels: MessageImageLabels
  title: string
}) {
  if (images.length === 0) return null
  return (
    <section className={css.root} aria-label={title}>
      <div className={css.title}>{title}</div>
      <div className={css.cells}>
        {images.map((image, index) => (
          <MessageImage
            key={`${'attachment' in image ? image.attachment.attachmentId : image.preview.url}:${index}`}
            image={image}
            load={load}
            variant="grid"
            labels={labels}
          />
        ))}
      </div>
    </section>
  )
}
