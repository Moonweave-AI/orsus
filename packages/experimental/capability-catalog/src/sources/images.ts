/**
 * The environment image source: the digest-pinned catalog of `ctx.environmentImages`.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/sources/images
 */

import type { CatalogEntry } from '@moonweaveai/cantilune-experimental-environment-images'
import { capabilityEntryId } from '../ids.ts'
import type { CapabilityEntry, CapabilitySource } from '../types.ts'

/** The part of `ctx.environmentImages` this source reads. */
export interface ImagesPort {
  /**
   * List the catalog.
   * @returns every built image.
   */
  list(): readonly CatalogEntry[]
}

/** Source name of the environment images. */
export const IMAGES_SOURCE = 'environment-images'

/** Publisher of the images this repository builds. */
export const IMAGE_PUBLISHER = 'cantilune'

function toEntry(image: CatalogEntry): CapabilityEntry {
  return {
    id: capabilityEntryId('environment-image', image.name, image.version),
    kind: 'environment-image',
    name: image.name,
    description: `Environment image ${image.name} for ${Object.keys(image.platforms).sort().join(', ')}`,
    publisher: IMAGE_PUBLISHER,
    publisherEvidence: 'catalog',
    version: image.version,
    digest: image.ref.slice(image.ref.indexOf('@') + 1),
    permissions: ['runs-in-environment'],
    network: [],
    credentials: [],
    costNotes: '',
  }
}

/**
 * Build the environment image source.
 * @param images - the `ctx.environmentImages` service.
 * @returns the source; it never fails because the catalog was verified when the service loaded.
 */
export function imagesSource(images: ImagesPort): CapabilitySource {
  return {
    name: IMAGES_SOURCE,
    read: () => Promise.resolve({ entries: images.list().map(toEntry), rejected: [] }),
  }
}
