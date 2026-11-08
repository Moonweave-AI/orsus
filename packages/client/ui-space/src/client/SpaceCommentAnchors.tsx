/** Non-mutating discussion highlights over Lexical's rendered text. */
import { useEffect, useRef } from 'react'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { $getRoot, $isElementNode, $isTextNode, type LexicalNode, type LexicalEditor } from 'lexical'
import { $isListNode } from '@lexical/list'
import type { SpaceCommentSubmission } from './store.ts'

/** Persisted block-local coordinates and the exact selected quotation. */
export type SpaceCommentSelection = NonNullable<SpaceCommentSubmission['selection']>

/** The presentation fields needed to locate a discussion without reading its messages. */
export interface SpaceCommentAnchor {
  readonly id: string
  readonly anchor: string
  readonly anchorUnit: string
  readonly selection?: SpaceCommentSelection | null | undefined
  readonly resolvedAt?: string | null | undefined
  readonly deletedAt?: string | null | undefined
}

function textRange(editor: LexicalEditor, block: LexicalNode, start: number, end: number): Range[] {
  const ranges: Range[] = []
  let offset = 0
  const visit = (node: LexicalNode): void => {
    if ($isListNode(node)) return
    if ($isElementNode(node)) { node.getChildren().forEach(visit); return }
    const length = node.getTextContentSize()
    const from = Math.max(0, start - offset)
    const to = Math.min(length, end - offset)
    const element = editor.getElementByKey(node.getKey())
    if (element !== null && to > from) {
      const range = document.createRange()
      const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()
      if ($isTextNode(node) && text !== null && text.textContent !== null && text.textContent.length >= to) {
        range.setStart(text, from)
        range.setEnd(text, to)
      } else range.selectNodeContents(element)
      ranges.push(range)
    }
    offset += length
  }
  visit(block)
  return ranges
}

/**
 * Paint and activate comment ranges without inserting wrappers or changing editor state.
 * @param props - current discussion anchors, focused thread, and editor block identities.
 * @returns no DOM; the browser owns the highlight overlay.
 */
export function SpaceCommentAnchors({ comments, activeId, pending, identity, onOpen }: {
  readonly comments: readonly SpaceCommentAnchor[]
  readonly activeId: string | null
  readonly pending: SpaceCommentSelection | null
  readonly identity: ReadonlyMap<string, string>
  readonly onOpen: (id: string) => void
}) {
  const [editor] = useLexicalComposerContext()
  const previousActive = useRef<string | null>(null)
  useEffect(() => {
    if (typeof Highlight === 'undefined' || typeof CSS.highlights === 'undefined') return
    let rangesById = new Map<string, Range[]>()
    const paint = (): void => {
      const normal: Range[] = [], active: Range[] = []
      rangesById = new Map()
      editor.getEditorState().read(() => {
        const blocks = new Map<string, LexicalNode>()
        const collect = (node: LexicalNode): void => {
          const id = identity.get(node.getKey())
          if (id !== undefined) blocks.set(id, node)
          if ($isElementNode(node)) node.getChildren().forEach(collect)
        }
        $getRoot().getChildren().forEach(collect)
        for (const comment of comments) {
          if (comment.deletedAt != null || (comment.resolvedAt != null && comment.id !== activeId)) continue
          const ranges: Range[] = []
          if (comment.selection != null) {
            const pieces = comment.selection.ranges.map((part) => {
              const node = blocks.get(part.blockId)
              return node === undefined ? null : node.getTextContent().slice(part.start, part.end)
            })
            // A changed quotation remains readable in its thread; never guess a new anchor.
            const quote = comment.selection.quote
            if (pieces.some(piece => piece === null) || (pieces.join('\n') !== quote && pieces.join('\n\n') !== quote)) continue
            for (const part of comment.selection.ranges) {
              const node = blocks.get(part.blockId)
              if (node !== undefined) ranges.push(...textRange(editor, node, part.start, part.end))
            }
          } else if (comment.anchorUnit === 'block') {
            const node = blocks.get(comment.anchor)
            if (node !== undefined) ranges.push(...textRange(editor, node, 0, node.getTextContentSize()))
          }
          rangesById.set(comment.id, ranges)
          ;(comment.id === activeId ? active : normal).push(...ranges)
        }
        if (pending !== null) for (const part of pending.ranges) {
          const node = blocks.get(part.blockId)
          if (node !== undefined) active.push(...textRange(editor, node, part.start, part.end))
        }
      })
      CSS.highlights.set('space-comments', new Highlight(...normal))
      CSS.highlights.set('space-comment-active', new Highlight(...active))
      if (activeId !== previousActive.current) {
        previousActive.current = activeId
        rangesById.get(activeId ?? '')?.[0]?.startContainer.parentElement?.scrollIntoView({ block: 'nearest' })
      }
    }
    const clicked = (event: MouseEvent): void => {
      const selection = window.getSelection()
      if (selection !== null && !selection.isCollapsed) return
      for (const [id, ranges] of rangesById) {
        if (ranges.some(range => [...range.getClientRects()].some(rect => event.clientX >= rect.left
          && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom))) {
          onOpen(id)
          return
        }
      }
    }
    paint()
    const removeUpdate = editor.registerUpdateListener(paint)
    const removeRoot = editor.registerRootListener((root, previous) => {
      previous?.removeEventListener('click', clicked)
      root?.addEventListener('click', clicked)
    })
    return () => {
      removeUpdate(); removeRoot()
      CSS.highlights.delete('space-comments')
      CSS.highlights.delete('space-comment-active')
    }
  }, [editor, comments, activeId, pending, identity, onOpen])
  return null
}
