/**
 * Page tree of the Docs page, built from the `doc` entities the store holds, plus rich icon parsing & rendering.
 * @module @moonweaveai/dsh-experimental-client-ui-docs/tree
 */

import { createElement, type ReactNode } from 'react'
import {
  BookOpen, Bug, Calendar, CheckSquare, Code2, Compass, Database, FileText, Flame, Folder, Landmark, Layers,
  Map as MapIcon, NotebookPen, Rocket, ScrollText, ShieldCheck, Table, Table2, Terminal, Timer, Users, Wallet, Wrench,
  type LucideIcon,
} from 'lucide-react'
import { ICON_COLOR_MAP, VECTOR_ICON_MAP, type IconColorKey } from './icon-catalog.ts'
import type { DocEntity } from './types.ts'

/** Named monochrome Lucide icons a doc can pick or receive from the Host. */
export const DOC_ICONS = {
  'rocket': Rocket,
  'map': MapIcon,
  'shield-check': ShieldCheck,
  'table-2': Table2,
  'table': Table,
  'database': Database,
  'notebook-pen': NotebookPen,
  'scroll-text': ScrollText,
  'layers': Layers,
  'bug': Bug,
  'wrench': Wrench,
  'landmark': Landmark,
  'wallet': Wallet,
  'users': Users,
  'calendar': Calendar,
  'timer': Timer,
  'book-open': BookOpen,
  'file-text': FileText,
  'folder': Folder,
  'code': Code2,
  'terminal': Terminal,
  'flame': Flame,
  'compass': Compass,
  'check-square': CheckSquare,
} as const satisfies Record<string, LucideIcon>

/** Valid named icon keys in {@link DOC_ICONS}. */
export type DocIconKey = keyof typeof DOC_ICONS

const KIND_ICON: Readonly<Record<DocEntity['kind'], LucideIcon>> = {
  page: FileText,
  db: Table2,
  folder: Folder,
}

/** Parsed representation of a doc's persisted `icon` field. */
export type ParsedDocIcon =
  | { readonly kind: 'lucide'; readonly name: string; readonly color: IconColorKey; readonly hex?: string }
  | { readonly kind: 'image'; readonly src: string }
  | { readonly kind: 'emoji'; readonly value: string }

const LUCIDE_ICON_PREFIX = 'icon:lucide:'
const IMG_ICON_PREFIX = 'icon:img:'

function isSafeImageIconSrc(src: string): boolean {
  const trimmed = src.trim()
  return /^https?:\/\//i.test(trimmed) || /^data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml);base64,/i.test(trimmed)
}

/**
 * Parse a persisted doc `icon` value into a structured descriptor (`lucide`, `image`, or `emoji`).
 * @param icon - raw icon string from a doc entity.
 * @returns parsed icon descriptor, or null when unset.
 */
export function parseDocIcon(icon: string | undefined): ParsedDocIcon | null {
  if (icon === undefined || icon.trim() === '') return null
  if (icon.startsWith(IMG_ICON_PREFIX)) {
    const src = icon.slice(IMG_ICON_PREFIX.length).trim()
    return isSafeImageIconSrc(src) ? { kind: 'image', src } : null
  }
  if (icon.startsWith(LUCIDE_ICON_PREFIX)) {
    const rest = icon.slice(LUCIDE_ICON_PREFIX.length)
    const sep = rest.lastIndexOf(':')
    const name = sep > 0 ? rest.slice(0, sep) : rest
    const rawColor = (sep > 0 ? rest.slice(sep + 1) : 'default') as IconColorKey
    const color: IconColorKey = rawColor in ICON_COLOR_MAP ? rawColor : 'default'
    const hex = color === 'default' ? undefined : ICON_COLOR_MAP[color]
    return hex === undefined ? { kind: 'lucide', name, color } : { kind: 'lucide', name, color, hex }
  }
  if (icon in VECTOR_ICON_MAP) {
    return { kind: 'lucide', name: icon, color: 'default' }
  }
  return { kind: 'emoji', value: icon }
}

/**
 * Render a doc's icon: a mapped monochrome or colored Lucide vector icon, an uploaded/URL image icon,
 * a custom emoji glyph, or the kind's default Lucide icon when unset.
 * @param doc - doc with `kind` and optional `icon`.
 * @param size - icon edge in px.
 * @returns the icon element or custom glyph.
 */
export function docIcon(doc: Pick<DocEntity, 'kind' | 'icon'>, size = 14): ReactNode {
  const parsed = parseDocIcon(doc.icon)
  if (parsed !== null) {
    if (parsed.kind === 'image') {
      return createElement('img', {
        src: parsed.src,
        alt: '',
        'aria-hidden': true,
        style: {
          width: size,
          height: size,
          borderRadius: Math.max(3, Math.round(size * 0.22)),
          objectFit: 'cover',
          display: 'block',
          flex: 'none',
        },
      })
    }
    if (parsed.kind === 'lucide') {
      const IconComp = VECTOR_ICON_MAP[parsed.name] ?? KIND_ICON[doc.kind]
      return createElement(IconComp, {
        size,
        strokeWidth: 1.65,
        'aria-hidden': true,
        ...(parsed.hex === undefined ? {} : { style: { color: parsed.hex } }),
      })
    }
    return parsed.value
  }
  return createElement(KIND_ICON[doc.kind], { size, strokeWidth: 1.5, 'aria-hidden': true })
}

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

/** Options controlling how {@link buildTree} expands descendants. */
export interface BuildTreeOptions {
  /** When true, stop expanding children below database (`kind === 'db'`) nodes while still nesting regular pages and folders. */
  readonly stopAtDatabase?: boolean
}

/**
 * Build the tree of live docs.
 * @param docs - every doc the store holds, trashed ones included.
 * @param options - optional tree-building options.
 * @returns the top-level nodes. A doc whose parent is trashed or missing is a top-level node.
 */
export function buildTree(docs: readonly DocEntity[], options?: BuildTreeOptions): readonly TreeNode[] {
  const live = docs.filter(doc => doc.trashed !== true)
  const ids = new Set(live.map(doc => doc.id as string))
  const stopAtDatabase = options?.stopAtDatabase === true
  const make = (parent: string | null): TreeNode[] => live
    .filter(doc => (parent === null ? doc.parent === null || !ids.has(doc.parent) : doc.parent === parent))
    .toSorted((a, b) => a.order - b.order || a.title.localeCompare(b.title))
    .map(doc => ({ doc, children: stopAtDatabase && doc.kind === 'db' ? [] : make(doc.id) }))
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
