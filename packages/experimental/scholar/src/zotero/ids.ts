/**
 * Branded Zotero object keys.
 * @module @moonweaveai/cantilune-experimental-scholar/zotero/ids
 */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Zotero keys are eight characters from this alphabet, which leaves out `0`, `1`, and `O`. */
const KEY_PATTERN = /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/

/** Key of one library item: a regular item, an attachment, or a note. */
export type ZoteroItemKey = Branded<'ZoteroItemKey'>

/** Key of one collection. */
export type ZoteroCollectionKey = Branded<'ZoteroCollectionKey'>

/**
 * Whether a string has the form of a Zotero object key.
 * @param value - candidate key.
 * @returns true for eight characters of the Zotero key alphabet.
 */
export function isZoteroKey(value: string): boolean {
  return KEY_PATTERN.test(value)
}

/**
 * Brand a string as an item key.
 * @param value - candidate key.
 * @returns the branded key.
 * @throws TypeError when the value is not a Zotero key.
 */
export function zoteroItemKey(value: string): ZoteroItemKey {
  if (!isZoteroKey(value)) throw new TypeError('item key must be eight characters of the Zotero key alphabet')
  return brandString<ZoteroItemKey>(value)
}

/**
 * Brand a string as a collection key.
 * @param value - candidate key.
 * @returns the branded key.
 * @throws TypeError when the value is not a Zotero key.
 */
export function zoteroCollectionKey(value: string): ZoteroCollectionKey {
  if (!isZoteroKey(value)) throw new TypeError('collection key must be eight characters of the Zotero key alphabet')
  return brandString<ZoteroCollectionKey>(value)
}
