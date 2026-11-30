/**
 * Page tree of the Docs page, built from the `doc` entities the store holds.
 * @module @moonweaveai/dsh-experimental-client-ui-docs/tree
 */

import type { DocEntity } from './types.ts'

/** A live doc with its children, siblings ordered by `order`. */
export interface TreeNode {
  readonly doc: DocEntity
  readonly children: readonly TreeNode[]
}

/** One row of a flattened tree. */
export interface TreeRow {
  readonly node: TreeNode
  readonly depth: number
  /** Ancestors from the top level down to this node's parent. */
  readonly parents: readonly TreeNode[]
}

/**
 * Build the tree of live docs.
 * @param docs - every doc the store holds, trashed ones included.
 * @returns the top-level nodes. A doc whose parent is trashed or missing is a top-level node.
 */
export function buildTree(docs: readonly DocEntity[]): readonly TreeNode[] {
  const live = docs.filter(doc => doc.trashed !== true)
  const ids = new Set(live.map(doc => doc.id as string))
  const make = (parent: string | null): TreeNode[] => live
    .filter(doc => (parent === null ? doc.parent === null || !ids.has(doc.parent) : doc.parent === parent))
    .toSorted((a, b) => a.order - b.order || a.title.localeCompare(b.title))
    .map(doc => ({ doc, children: make(doc.id) }))
  return make(null)
}

/**
 * List a tree depth first.
 * @param nodes - sibling nodes.
 * @param depth - depth of `nodes`.
 * @param parents - ancestors of `nodes`.
 * @returns every node with its depth and ancestors, parents before children.
 */
export function flatten(nodes: readonly TreeNode[], depth = 0, parents: readonly TreeNode[] = []): readonly TreeRow[] {
  return nodes.flatMap(node => [{ node, depth, parents }, ...flatten(node.children, depth + 1, [...parents, node])])
}

/**
 * Ids below a doc.
 * @param docs - every doc the store holds.
 * @param id - the ancestor.
 * @returns ids of its live descendants, children before grandchildren.
 */
export function descendantsOf(docs: readonly DocEntity[], id: string): readonly string[] {
  const children = docs.filter(doc => doc.trashed !== true && doc.parent === id).map(doc => doc.id as string)
  return [...children, ...children.flatMap(child => descendantsOf(docs, child))]
}

/**
 * Docs that link to a doc.
 * @param docs - every doc the store holds.
 * @param id - the linked doc.
 * @returns live docs whose `mentions.docs` name `id`.
 */
export function backlinksOf(docs: readonly DocEntity[], id: string): readonly DocEntity[] {
  return docs.filter(doc => doc.trashed !== true && doc.id !== id && doc.mentions.docs.includes(id))
}
