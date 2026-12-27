/** The logos drawn in `brand-artwork.json`, kept out of the page bundle and loaded with the first one shown. */
import type { ReactElement } from 'react'
import artwork from './brand-artwork.json' with { type: 'json' }
import type { DrawnMarkSlug } from './brand-marks.ts'

/**
 * One drawing as an image, so gradient ids of different logos on a page stay apart.
 * @param props - `slug`, the name of the logo.
 * @returns the image without alternative text; the tile around it is decorative.
 */
export function DrawnMark({ slug }: { readonly slug: DrawnMarkSlug }): ReactElement {
  return <img src={`data:image/svg+xml,${encodeURIComponent(artwork[slug])}`} alt="" draggable={false} />
}
