/** Class-name helper over the page's CSS module. */

import css from './files.module.css'

/**
 * Map a space-separated list of lab class names to their CSS-module names.
 * @param names - class names as the lab markup writes them.
 * @returns the module class names joined by spaces.
 */
export const k = (names: string): string => names.split(' ').filter(Boolean).map(n => css[n] ?? n).join(' ')
